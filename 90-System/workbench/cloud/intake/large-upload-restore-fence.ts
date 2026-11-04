import { IntakeError } from "../../lib/intake/errors";
import {
  assertReleaseOfflineAuthority,
  executeMaintenanceBatch,
  maintenanceClosedChecks,
  type ReleaseOfflineAuthority,
  type ReleaseSqlCheck,
} from "../access/release-maintenance";
import { D1LargeUploadRepository } from "./large-upload-repository";
import {
  canRestartRestoredLargeUpload,
  validateLargeUploadState,
  type LargeUploadState,
} from "./large-upload-state";
import {
  largeUploadOriginalId,
  isIsolatedLargeOriginal,
  R2LargeUploadStorage,
} from "./large-upload-storage";
import {
  assertActiveLegacyAssetsProducerSession,
  assertLegacyAssetsSessionResource,
  type LegacyAssetsProducerSession,
} from "../production-legacy-assets-producer";
import type { Statement } from "./repository";

// Database portion only. This supplies closed-epoch and live-lease checks in
// the SAME atomic D1 batch as every recovery state transition. It does not
// establish an exclusive native R2 fence and does not authorize reopening.
export async function createLargeUploadRestoreDbFence(input: {
  db: D1Database;
  authority: ReleaseOfflineAuthority;
  epoch: { revision: string; manifestHash: string; deploymentRevision: string };
  leaseOwner: string;
  authorizationChecks(
    ownerId: string,
    courseId: string,
  ): Promise<readonly Statement[]>;
}) {
  const { db, authority, epoch, leaseOwner } = input;
  if (
    !db ||
    typeof input.authorizationChecks !== "function" ||
    !/^[A-Za-z0-9_:.-]{1,120}$/.test(leaseOwner ?? "")
  )
    throw new IntakeError("INVALID_INPUT");
  assertReleaseOfflineAuthority(db, authority);
  const lease: ReleaseSqlCheck = {
    sql: "SELECT CASE WHEN EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER)) THEN 1 ELSE 0 END",
    bindings: [leaseOwner],
  };
  const checks = async () => {
    assertReleaseOfflineAuthority(db, authority);
    const closed = await maintenanceClosedChecks(db, epoch);
    if (closed.length !== 1) throw new IntakeError("UNAVAILABLE", 503);
    return [...closed, lease];
  };
  const assertRestoreFence = async () => {
    for (const check of await checks()) {
      const row = await db
        .prepare(`SELECT CASE WHEN (${check.sql})=1 THEN 1 ELSE 0 END AS ok`)
        .bind(...check.bindings)
        .first<{ ok: number }>();
      if (row?.ok !== 1) throw new IntakeError("UNAVAILABLE", 503);
    }
  };
  await assertRestoreFence();
  const offline = {
    prepare: db.prepare.bind(db),
    batch: <T>(statements: D1PreparedStatement[]) =>
      executeMaintenanceBatch<T>(db, authority, statements),
  } as D1Database;
  const repository = new D1LargeUploadRepository(
    offline,
    async (ownerId, courseId) => {
      const authorization = await input.authorizationChecks(ownerId, courseId);
      if (!Array.isArray(authorization) || authorization.length === 0)
        throw new IntakeError("FORBIDDEN", 403);
      return [...authorization, ...(await checks())];
    },
  );
  // The restored target remains closed. Enumerate every restored upload row
  // and quarantine each restartable row before considering later admission.
  // Completed and possibly completed uploads require their original objects.
  const quarantineForClientRestart = async (snapshot: LargeUploadState) => {
    const expected = validateLargeUploadState(snapshot);
    if (!canRestartRestoredLargeUpload(expected))
      throw new IntakeError("UNAVAILABLE", 503);
    await assertRestoreFence();
    const current = await repository.read(
      expected.ownerId,
      expected.operationId,
    );
    if (!current || JSON.stringify(current) !== JSON.stringify(expected))
      throw new IntakeError("REVISION_CONFLICT", 409);
    // A previous pass may have committed this quarantine before its response
    // was lost. Keep the durable revision stable when the closed restore is
    // resumed; generating a fresh revision would invalidate later evidence.
    if (current.restartRequired) {
      await assertRestoreFence();
      return current;
    }
    return repository.requireRestoredRestart(current);
  };
  const quarantineAllForClientRestart = async () => {
    await assertRestoreFence();
    const rows = await db
      .prepare(
        "SELECT owner_id,operation_id FROM material_large_upload_operations ORDER BY owner_id,operation_id LIMIT 100001",
      )
      .all<{ owner_id: string; operation_id: string }>();
    if (
      !rows.success ||
      !Array.isArray(rows.results) ||
      rows.results.length > 100000
    )
      throw new IntakeError("UNAVAILABLE", 503);
    const pending: LargeUploadState[] = [];
    // Refuse an ambiguous completion before changing any row. Complete and
    // published objects must separately pass the backup/restore verifier.
    for (const row of rows.results) {
      const current = await repository.read(row.owner_id, row.operation_id);
      if (!current) throw new IntakeError("UNAVAILABLE", 503);
      if (["complete", "published"].includes(current.state)) continue;
      if (!canRestartRestoredLargeUpload(current))
        throw new IntakeError("UNAVAILABLE", 503);
      pending.push(current);
    }
    for (const state of pending) await quarantineForClientRestart(state);
    await assertRestoreFence();
    return {
      restartRequired: pending.length,
      grantsProductionAdmission: false as const,
    };
  };
  // Caller must hold the native exclusive R2 scope for the whole operation.
  // This checks completed large-upload originals only; the aggregate backup
  // verifier must independently cover all other application objects.
  const verifyOriginalsAndQuarantine = async (
    storage: R2LargeUploadStorage,
  ) => {
    if (!(storage instanceof R2LargeUploadStorage))
      throw new IntakeError("INVALID_INPUT");
    await assertRestoreFence();
    const rows = await db
      .prepare(
        "SELECT owner_id,operation_id FROM material_large_upload_operations ORDER BY owner_id,operation_id LIMIT 100001",
      )
      .all<{ owner_id: string; operation_id: string }>();
    if (
      !rows.success ||
      !Array.isArray(rows.results) ||
      rows.results.length > 100000
    )
      throw new IntakeError("UNAVAILABLE", 503);
    let verified = 0;
    for (const row of rows.results) {
      const state = await repository.read(row.owner_id, row.operation_id);
      if (!state) throw new IntakeError("UNAVAILABLE", 503);
      if (!["complete", "published"].includes(state.state)) {
        if (!canRestartRestoredLargeUpload(state))
          throw new IntakeError("UNAVAILABLE", 503);
        continue;
      }
      if (!state.uploadId) throw new IntakeError("UNAVAILABLE", 503);
      const session = {
        ownerId: state.ownerId,
        operationId: state.operationId,
        attemptId: state.attemptId,
        uploadId: state.uploadId,
        byteLength: state.byteLength,
        originalSha256: state.originalSha256,
      };
      const originalId = await largeUploadOriginalId(session);
      let isolated = false;
      if (state.state === "published") {
        const row = await db
          .prepare(
            "SELECT owner_id,payload FROM material_intakes WHERE intake_id=?",
          )
          .bind(state.publishedIntakeId)
          .first<{ owner_id: string; payload: string }>();
        let ref: {
          ownerId: string;
          originalId: string;
          serverSha256: string;
          privateStorageKey: string;
        };
        try {
          ref = JSON.parse(row?.payload ?? "").original;
        } catch {
          throw new IntakeError("UNAVAILABLE", 503);
        }
        if (
          !row ||
          row.owner_id !== state.ownerId ||
          !ref ||
          ref.ownerId !== state.ownerId ||
          ref.originalId !== originalId ||
          ref.serverSha256 !== state.originalSha256
        )
          throw new IntakeError("UNAVAILABLE", 503);
        isolated = isIsolatedLargeOriginal(
          ref.ownerId,
          ref.originalId,
          ref.privateStorageKey,
        );
        if (
          !isolated &&
          ref.privateStorageKey !== `original/${ref.ownerId}/${ref.originalId}`
        )
          throw new IntakeError("UNAVAILABLE", 503);
      }
      const original =
        state.state === "complete"
          ? {
              ownerId: state.ownerId,
              originalId: state.operationId,
              stagingAttemptId: state.attemptId,
              byteLength: state.byteLength,
              serverSha256: state.originalSha256,
            }
          : {
              ownerId: state.ownerId,
              originalId,
              byteLength: state.byteLength,
              serverSha256: state.originalSha256,
              ...(isolated ? { isolated: true as const } : {}),
            };
      if (!(await storage.verifyOriginal(original)))
        throw new IntakeError("SOURCE_UNAVAILABLE", 503);
      verified++;
    }
    const result = await quarantineAllForClientRestart();
    return { ...result, verifiedOriginals: verified };
  };
  // Server-owned caller must bind these identities to the actual target DB and
  // bucket; this method requires the matching live native exclusive session.
  const verifyOriginalsInExclusiveScope = async (
    session: LegacyAssetsProducerSession,
    target: {
      databaseResourceId: string;
      originals: {
        resourceId: string;
        namespace: { prefix: string; evidenceRef: string } | null;
        bucket: R2Bucket;
      };
    },
  ) => {
    await assertActiveLegacyAssetsProducerSession(session);
    const scope = session.scope;
    if (
      scope.epoch.state !== "closed" ||
      scope.epoch.revision !== epoch.revision ||
      scope.epoch.manifestHash !== epoch.manifestHash ||
      scope.epoch.deploymentRevision !== epoch.deploymentRevision ||
      !target?.originals?.bucket ||
      target.originals.namespace !== null ||
      !scope.resources.some(
        (r) =>
          r.role === "target-database" &&
          r.resourceId === target.databaseResourceId &&
          r.namespace == null,
      ) ||
      !scope.resources.some(
        (r) =>
          r.role === "target-originals" &&
          r.resourceId === target.originals.resourceId &&
          (r.namespace == null
            ? target.originals.namespace === null
            : r.namespace.prefix === target.originals.namespace?.prefix &&
              r.namespace.evidenceRef ===
                target.originals.namespace?.evidenceRef),
      )
    )
      throw new IntakeError("UNAVAILABLE", 503);
    await assertLegacyAssetsSessionResource(
      session,
      "target-database",
      target.databaseResourceId,
      db,
    );
    await assertLegacyAssetsSessionResource(
      session,
      "target-originals",
      target.originals.resourceId,
      target.originals.bucket,
    );
    return session.run(async () => {
      await assertActiveLegacyAssetsProducerSession(session);
      return verifyOriginalsAndQuarantine(
        new R2LargeUploadStorage(target.originals.bucket),
      );
    });
  };
  return Object.freeze({
    repository,
    assertRestoreFence,
    quarantineForClientRestart,
    quarantineAllForClientRestart,
    verifyOriginalsInExclusiveScope,
  });
}
