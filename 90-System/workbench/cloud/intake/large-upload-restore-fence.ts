import { IntakeError } from "../../lib/intake/errors";
import {
  assertReleaseOfflineAuthority, executeMaintenanceBatch, maintenanceClosedChecks,
  type ReleaseOfflineAuthority, type ReleaseSqlCheck,
} from "../access/release-maintenance";
import { D1LargeUploadRepository } from "./large-upload-repository";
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
  return Object.freeze({ repository, assertRestoreFence });
}
