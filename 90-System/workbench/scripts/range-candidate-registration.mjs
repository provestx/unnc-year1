import { randomUUID } from "node:crypto";
import { d1 } from "../../cloud-backup/cloud-api.mjs";

// One new operation per release run. A pre-existing registration is never
// reused: an interrupted upload must be reconciled, not silently resent.
export async function registerCandidateOperation({
  sourceSha,
  candidateVersionId,
  runId,
  leaseOwner,
  accountId,
  assertLease,
  query = d1,
} = {}) {
  const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
  if (
    !/^[a-f0-9]{40}$/.test(sourceSha ?? "") ||
    !uuid.test(candidateVersionId ?? "") ||
    !uuid.test(accountId ?? "") ||
    !/^[1-9][0-9]*$/.test(runId ?? "") ||
    !/^[a-zA-Z0-9_:.-]{1,120}$/.test(leaseOwner ?? "") ||
    typeof assertLease !== "function"
  )
    throw Error("Candidate registration identity invalid");
  const operationId = randomUUID();
  const key = `range-candidate:run:${runId}`;
  const payload = JSON.stringify({
    version: 1,
    sourceSha,
    candidateId: candidateVersionId,
    runId,
    leaseOwner,
    accountId,
    operationId,
  });
  await assertLease();
  await query(
    `INSERT INTO task_sync_state(id,payload) SELECT ?,? WHERE
    EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))
    AND EXISTS(SELECT 1 FROM task_sync_state WHERE id='site:maintenance' AND json_valid(payload) AND json_extract(payload,'$.enabled')=1)
    AND EXISTS(SELECT 1 FROM task_sync_state s JOIN auth_users u ON u.id=? WHERE s.id='site:release-smoke' AND json_valid(s.payload) AND json_extract(s.payload,'$.accountId')=u.id AND json_extract(s.payload,'$.username')='release_smoke' AND julianday(json_extract(s.payload,'$.expiresAt'))>julianday('now') AND u.username='release_smoke' AND u.role='user')
    AND EXISTS(SELECT 1 FROM task_sync_state WHERE id=? AND json_valid(payload) AND json_extract(payload,'$.sourceSha')=? AND json_extract(payload,'$.candidateId')=? AND json_extract(payload,'$.runId')=? AND json_extract(payload,'$.leaseOwner')=?)
    AND NOT EXISTS(SELECT 1 FROM material_large_upload_operations WHERE owner_id=? AND operation_id=?) ON CONFLICT(id) DO NOTHING`,
    [
      key,
      payload,
      leaseOwner,
      accountId,
      `scan-cutover:release-evidence:v1:${runId}`,
      sourceSha,
      candidateVersionId,
      runId,
      leaseOwner,
      accountId,
      operationId,
    ],
  );
  const row = await query("SELECT payload FROM task_sync_state WHERE id=?", [
    key,
  ]);
  if (row?.results?.length !== 1 || row.results[0].payload !== payload)
    throw Error(
      "Candidate operation registration unconfirmed; reconcile existing run",
    );
  await assertLease();
  return operationId;
}
