import { IntakeError } from "../../lib/intake/errors";
import {
  assertReleaseOfflineAuthority, executeMaintenanceBatch, maintenanceClosedChecks,
  type ReleaseOfflineAuthority, type ReleaseSqlCheck,
} from "../access/release-maintenance";
import { D1LargeUploadRepository } from "./large-upload-repository";
import { canRestartRestoredLargeUpload, validateLargeUploadState, type LargeUploadState } from "./large-upload-state";
import type { Statement } from "./repository";

// Database portion only. This supplies closed-epoch and live-lease checks in
// the SAME atomic D1 batch as every recovery state transition. It does not
// establish an exclusive native R2 fence and does not authorize reopening.
export async function createLargeUploadRestoreDbFence(input: {
  db: D1Database;
  authority: ReleaseOfflineAuthority;
  epoch: { revision: string; manifestHash: string; deploymentRevision: string };
  leaseOwner: string;
  authorizationChecks(ownerId: string, courseId: string): Promise<readonly Statement[]>;
}) {
  const { db, authority, epoch, leaseOwner } = input;
  if (!db || typeof input.authorizationChecks !== "function" || !/^[A-Za-z0-9_:.-]{1,120}$/.test(leaseOwner ?? ""))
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
      const row = await db.prepare(`SELECT CASE WHEN (${check.sql})=1 THEN 1 ELSE 0 END AS ok`).bind(...check.bindings).first<{ ok: number }>();
      if (row?.ok !== 1) throw new IntakeError("UNAVAILABLE", 503);
    }
  };
  await assertRestoreFence();
  const offline = {
    prepare: db.prepare.bind(db),
    batch: <T>(statements: D1PreparedStatement[]) => executeMaintenanceBatch<T>(db, authority, statements),
  } as D1Database;
  const repository = new D1LargeUploadRepository(offline, async (ownerId, courseId) => {
    const authorization = await input.authorizationChecks(ownerId, courseId);
    if (!Array.isArray(authorization) || authorization.length === 0) throw new IntakeError("FORBIDDEN", 403);
    return [...authorization, ...await checks()];
  });
  // The restored target remains closed. Enumerate every restored upload row
  // and quarantine each restartable row before considering later admission.
  // Completed and possibly completed uploads require their original objects.
  const quarantineForClientRestart = async (snapshot: LargeUploadState) => {
    const expected = validateLargeUploadState(snapshot);
    if (!canRestartRestoredLargeUpload(expected)) throw new IntakeError("UNAVAILABLE", 503);
    await assertRestoreFence();
    const current = await repository.read(expected.ownerId, expected.operationId);
    if (!current || JSON.stringify(current) !== JSON.stringify(expected)) throw new IntakeError("REVISION_CONFLICT", 409);
    return repository.requireRestoredRestart(current);
  };
  const quarantineAllForClientRestart = async () => {
    await assertRestoreFence();
    const rows = await db.prepare("SELECT owner_id,operation_id FROM material_large_upload_operations ORDER BY owner_id,operation_id LIMIT 100001")
      .all<{ owner_id: string; operation_id: string }>();
    if (!rows.success || !Array.isArray(rows.results) || rows.results.length > 100000) throw new IntakeError("UNAVAILABLE", 503);
    const pending: LargeUploadState[] = [];
    // Refuse an ambiguous completion before changing any row. Complete and
    // published objects must separately pass the backup/restore verifier.
    for (const row of rows.results) {
      const current = await repository.read(row.owner_id, row.operation_id);
      if (!current) throw new IntakeError("UNAVAILABLE", 503);
      if (["complete", "published"].includes(current.state)) continue;
      if (!canRestartRestoredLargeUpload(current)) throw new IntakeError("UNAVAILABLE", 503);
      pending.push(current);
    }
    for (const state of pending) await quarantineForClientRestart(state);
    await assertRestoreFence();
    return { restartRequired: pending.length, grantsProductionAdmission: false as const };
  };
  return Object.freeze({ repository, assertRestoreFence, quarantineForClientRestart, quarantineAllForClientRestart });
}
