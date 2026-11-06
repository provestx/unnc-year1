import { randomUUID } from "node:crypto";
import { d1 } from "../../cloud-backup/cloud-api.mjs";

// Permit the normal staged path or the exact, lease-held live activation. All
// arguments are checked by each caller before this SQL fragment is used.
function acceptanceAvailability(
  sourceSha,
  candidateVersionId,
  runId,
  leaseOwner,
) {
  return `(EXISTS(SELECT 1 FROM task_sync_state m WHERE m.id='site:maintenance' AND json_valid(m.payload) AND json_extract(m.payload,'$.enabled')=1) OR EXISTS(SELECT 1 FROM task_sync_state p WHERE p.id='release:large-container-provision:v1' AND json_valid(p.payload) AND json_extract(p.payload,'$.phase')='activation-live-unverified' AND json_extract(p.payload,'$.sourceSha')='${sourceSha}' AND json_extract(p.payload,'$.activationVersionId')='${candidateVersionId}' AND json_extract(p.payload,'$.activationRunId')='${runId}' AND json_extract(p.payload,'$.activationOwner')='${leaseOwner}'))`;
}

// Register the already existing owner for one bounded candidate test. This
// never creates or changes an account, password or session, and never replaces
// another smoke registration. The caller still has to prove each operation.
export async function registerExistingOwnerCandidate({
  sourceSha,
  candidateVersionId,
  runId,
  leaseOwner,
  accountId,
  assertLease,
  query = d1,
  now = Date.now(),
} = {}) {
  const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
  if (
    !/^[a-f0-9]{40}$/.test(sourceSha ?? "") ||
    !uuid.test(candidateVersionId ?? "") ||
    !uuid.test(accountId ?? "") ||
    !/^[1-9][0-9]*$/.test(runId ?? "") ||
    !/^[a-zA-Z0-9_:.-]{1,120}$/.test(leaseOwner ?? "") ||
    typeof assertLease !== "function" ||
    !Number.isSafeInteger(now) ||
    Math.abs(now - Date.now()) > 5000
  )
    throw Error("Candidate owner registration identity invalid");
  const payload = JSON.stringify({
    accountId,
    username: "provest",
    expiresAt: new Date(now + 30 * 60_000).toISOString(),
  });
  const markerKey = `range-candidate:registration:${runId}`;
  const marker = JSON.stringify({
    version: 1,
    sourceSha,
    candidateId: candidateVersionId,
    runId,
    leaseOwner,
    accountId,
    registration: payload,
  });
  await assertLease();
  try {
    await query(
      `INSERT INTO task_sync_state(id,payload) SELECT ?,? WHERE
      EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))
      AND ${acceptanceAvailability(sourceSha, candidateVersionId, runId, leaseOwner)}
      AND EXISTS(SELECT 1 FROM auth_users u JOIN platform_owner o ON o.user_id=u.id AND o.singleton=1 WHERE u.id=? AND u.username='provest' AND u.role='user')
      AND EXISTS(SELECT 1 FROM task_sync_state WHERE id=? AND json_valid(payload) AND json_extract(payload,'$.sourceSha')=? AND json_extract(payload,'$.candidateId')=? AND json_extract(payload,'$.runId')=? AND json_extract(payload,'$.leaseOwner')=?)
      AND NOT EXISTS(SELECT 1 FROM task_sync_state WHERE id='site:release-smoke') ON CONFLICT(id) DO NOTHING`,
      [
        markerKey,
        marker,
        leaseOwner,
        accountId,
        `scan-cutover:release-evidence:v1:${runId}`,
        sourceSha,
        candidateVersionId,
        runId,
        leaseOwner,
      ],
    );
  } catch {
    /* Resolve uncertain write by exact readback. */
  }
  const marked = await query("SELECT payload FROM task_sync_state WHERE id=?", [
    markerKey,
  ]);
  if (marked?.results?.length !== 1 || marked.results[0].payload !== marker)
    throw Error(
      "Candidate owner registration unconfirmed; preserve existing registration",
    );
  await assertLease();
  try {
    await query(
      `INSERT INTO task_sync_state(id,payload) SELECT 'site:release-smoke',? WHERE
      EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))
      AND ${acceptanceAvailability(sourceSha, candidateVersionId, runId, leaseOwner)}
      AND EXISTS(SELECT 1 FROM auth_users u JOIN platform_owner o ON o.user_id=u.id AND o.singleton=1 WHERE u.id=? AND u.username='provest' AND u.role='user')
      AND EXISTS(SELECT 1 FROM task_sync_state WHERE id=? AND json_valid(payload) AND json_extract(payload,'$.sourceSha')=? AND json_extract(payload,'$.candidateId')=? AND json_extract(payload,'$.runId')=? AND json_extract(payload,'$.leaseOwner')=?)
      ON CONFLICT(id) DO NOTHING`,
      [
        payload,
        leaseOwner,
        accountId,
        `scan-cutover:release-evidence:v1:${runId}`,
        sourceSha,
        candidateVersionId,
        runId,
        leaseOwner,
      ],
    );
  } catch {
    /* A lost write response must be resolved by exact readback. */
  }
  const row = await query("SELECT payload FROM task_sync_state WHERE id=?", [
    "site:release-smoke",
  ]);
  if (row?.results?.length !== 1 || row.results[0].payload !== payload)
    throw Error(
      "Candidate owner registration unconfirmed; preserve existing registration",
    );
  await assertLease();
  return { accountId, expiresAt: JSON.parse(payload).expiresAt };
}

// Remove only the exact temporary owner registration made by this run. Never
// touch account rows, sessions or a registration that changed concurrently.
export async function unregisterExistingOwnerCandidate({
  accountId,
  expiresAt,
  leaseOwner,
  assertLease,
  query = d1,
} = {}) {
  if (
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(accountId ?? "") ||
    !Number.isFinite(Date.parse(expiresAt ?? "")) ||
    !/^[a-zA-Z0-9_:.-]{1,120}$/.test(leaseOwner ?? "") ||
    typeof assertLease !== "function"
  )
    throw Error("Candidate owner registration identity invalid");
  const payload = JSON.stringify({ accountId, username: "provest", expiresAt });
  await assertLease();
  try {
    await query(
      "DELETE FROM task_sync_state WHERE id='site:release-smoke' AND payload=? AND EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))",
      [payload, leaseOwner],
    );
  } catch {
    /* Resolve an uncertain delete by reading the row. */
  }
  const row = await query("SELECT payload FROM task_sync_state WHERE id=?", [
    "site:release-smoke",
  ]);
  if (!Array.isArray(row?.results) || row.results.length !== 0)
    throw Error("Candidate owner registration removal unconfirmed");
  await assertLease();
}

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
    state: "active",
  });
  await assertLease();
  try {
    await query(
      `INSERT INTO task_sync_state(id,payload) SELECT ?,? WHERE
    EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))
    AND ${acceptanceAvailability(sourceSha, candidateVersionId, runId, leaseOwner)}
    AND EXISTS(SELECT 1 FROM task_sync_state s JOIN auth_users u ON u.id=? WHERE s.id='site:release-smoke' AND json_valid(s.payload) AND json_extract(s.payload,'$.accountId')=u.id AND json_extract(s.payload,'$.username')=u.username AND julianday(json_extract(s.payload,'$.expiresAt'))>julianday('now') AND u.role='user' AND (u.username='release_smoke' OR (u.username='provest' AND EXISTS(SELECT 1 FROM platform_owner o WHERE o.singleton=1 AND o.user_id=u.id))))
    AND EXISTS(SELECT 1 FROM task_sync_state WHERE id=? AND json_valid(payload) AND json_extract(payload,'$.sourceSha')=? AND json_extract(payload,'$.candidateId')=? AND json_extract(payload,'$.runId')=? AND json_extract(payload,'$.leaseOwner')=?)
    AND NOT EXISTS(SELECT 1 FROM material_large_upload_operations WHERE owner_id=? AND operation_id=?)
    AND NOT EXISTS(SELECT 1 FROM task_sync_state p WHERE p.id LIKE 'range-candidate:run:%' AND CASE WHEN json_valid(p.payload) THEN COALESCE(json_extract(p.payload,'$.state'),'unknown')!='complete' ELSE 1 END)
    ON CONFLICT(id) DO NOTHING`,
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
  } catch {
    // The insert may have committed. Check the exact result, never resend it.
  }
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

// Do not mark a run complete on a client claim alone. Link the committed
// intake and its original to the newly registered operation in the same D1
// update while the shared lease is live. A lost response is reconciled by
// reading this exact payload, never by sending the upload again.
export async function completeCandidateOperation({
  sourceSha,
  candidateVersionId,
  runId,
  leaseOwner,
  accountId,
  operationId,
  result,
  assertLease,
  query = d1,
} = {}) {
  const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
  if (
    !/^[a-f0-9]{40}$/.test(sourceSha ?? "") ||
    !uuid.test(candidateVersionId ?? "") ||
    !uuid.test(accountId ?? "") ||
    !uuid.test(operationId ?? "") ||
    !uuid.test(result?.intakeId ?? "") ||
    !uuid.test(result?.materialVersionId ?? "") ||
    !/^[a-f0-9]{64}$/.test(result?.originalSha256 ?? "") ||
    result?.uploadBytes !== 100_000_000 ||
    result?.archived !== true ||
    result?.retrieved !== true ||
    !/^[1-9][0-9]*$/.test(runId ?? "") ||
    !/^[a-zA-Z0-9_:.-]{1,120}$/.test(leaseOwner ?? "") ||
    typeof assertLease !== "function"
  )
    throw Error("Candidate completion identity invalid");
  const key = `range-candidate:run:${runId}`;
  const initial = {
    version: 1,
    sourceSha,
    candidateId: candidateVersionId,
    runId,
    leaseOwner,
    accountId,
    operationId,
    state: "active",
  };
  const completed = JSON.stringify({
    ...initial,
    state: "complete",
    intakeId: result.intakeId,
    materialVersionId: result.materialVersionId,
    originalSha256: result.originalSha256,
  });
  await assertLease();
  try {
    await query(
      `UPDATE task_sync_state SET payload=? WHERE id=? AND payload=?
    AND EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))
    AND ${acceptanceAvailability(sourceSha, candidateVersionId, runId, leaseOwner)}
    AND EXISTS(SELECT 1 FROM material_large_upload_operations m JOIN material_intakes i ON i.owner_id=m.owner_id AND i.intake_id=json_extract(m.payload,'$.publishedIntakeId')
      WHERE m.owner_id=? AND m.operation_id=? AND json_valid(m.payload) AND i.intake_id=? AND i.state='committed' AND json_valid(i.payload)
      AND json_extract(i.payload,'$.autoProcess.uploadOperationId')=m.operation_id AND json_extract(i.payload,'$.status.receipt.materialVersionId')=?
      AND json_extract(i.payload,'$.status.receipt.serverSha256')=? AND json_extract(i.payload,'$.status.receipt.byteLength')=100000000)
    AND EXISTS(SELECT 1 FROM task_sync_state p WHERE p.id=? AND json_valid(p.payload)
      AND json_extract(p.payload,'$.sourceSha')=? AND json_extract(p.payload,'$.candidateId')=?
      AND json_extract(p.payload,'$.runId')=? AND json_extract(p.payload,'$.leaseOwner')=?
      AND json_extract(p.payload,'$.accountId')=? AND json_extract(p.payload,'$.operationId')=?
      AND json_extract(p.payload,'$.intakeId')=? AND json_extract(p.payload,'$.materialVersionId')=?
      AND json_extract(p.payload,'$.originalSha256')=? AND json_extract(p.payload,'$.byteLength')=100000000)`,
      [
        completed,
        key,
        JSON.stringify(initial),
        leaseOwner,
        accountId,
        operationId,
        result.intakeId,
        result.materialVersionId,
        result.originalSha256,
        `range-candidate:original-proof:${runId}`,
        sourceSha,
        candidateVersionId,
        runId,
        leaseOwner,
        accountId,
        operationId,
        result.intakeId,
        result.materialVersionId,
        result.originalSha256,
      ],
    );
  } catch {
    // The update may have committed. Check the exact result, never resend it.
  }
  const row = await query("SELECT payload FROM task_sync_state WHERE id=?", [
    key,
  ]);
  if (row?.results?.length !== 1 || row.results[0].payload !== completed)
    throw Error(
      "Candidate completion unconfirmed; reconcile without resending",
    );
  await assertLease();
}

// Read only a completion previously committed by completeCandidateOperation.
// A browser claim by itself is never treated as a completed receipt.
export async function readCompletedCandidateOperation({
  sourceSha,
  candidateVersionId,
  runId,
  leaseOwner,
  accountId,
  operationId,
  assertLease,
  query = d1,
} = {}) {
  const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
  if (
    !/^[a-f0-9]{40}$/.test(sourceSha ?? "") ||
    !uuid.test(candidateVersionId ?? "") ||
    !uuid.test(accountId ?? "") ||
    !uuid.test(operationId ?? "") ||
    !/^[1-9][0-9]*$/.test(runId ?? "") ||
    !/^[a-zA-Z0-9_:.-]{1,120}$/.test(leaseOwner ?? "") ||
    typeof assertLease !== "function"
  )
    throw Error("Candidate receipt identity invalid");
  await assertLease();
  const row = await query(
    `SELECT c.payload FROM task_sync_state c
    JOIN task_sync_state e ON e.id=? AND json_valid(e.payload)
    JOIN study_writer_lease l ON l.id='study' AND l.owner=? AND l.expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER)
    WHERE ${acceptanceAvailability(sourceSha, candidateVersionId, runId, leaseOwner)} AND c.id=? AND json_valid(c.payload) AND json_extract(c.payload,'$.state')='complete'
    AND json_extract(e.payload,'$.sourceSha')=? AND json_extract(e.payload,'$.candidateId')=? AND json_extract(e.payload,'$.runId')=? AND json_extract(e.payload,'$.leaseOwner')=?
    AND json_extract(c.payload,'$.sourceSha')=? AND json_extract(c.payload,'$.candidateId')=? AND json_extract(c.payload,'$.runId')=? AND json_extract(c.payload,'$.leaseOwner')=? AND json_extract(c.payload,'$.accountId')=? AND json_extract(c.payload,'$.operationId')=?
    AND EXISTS(SELECT 1 FROM material_large_upload_operations m JOIN material_intakes i ON i.owner_id=m.owner_id AND i.intake_id=json_extract(m.payload,'$.publishedIntakeId')
      WHERE m.owner_id=? AND m.operation_id=? AND json_valid(m.payload) AND json_valid(i.payload) AND i.state='committed'
      AND i.intake_id=json_extract(c.payload,'$.intakeId') AND json_extract(i.payload,'$.autoProcess.uploadOperationId')=m.operation_id
      AND json_extract(i.payload,'$.status.receipt.materialVersionId')=json_extract(c.payload,'$.materialVersionId')
      AND json_extract(i.payload,'$.status.receipt.serverSha256')=json_extract(c.payload,'$.originalSha256')
      AND json_extract(i.payload,'$.status.receipt.byteLength')=100000000)
    AND EXISTS(SELECT 1 FROM task_sync_state p WHERE p.id=? AND json_valid(p.payload)
      AND json_extract(p.payload,'$.sourceSha')=json_extract(c.payload,'$.sourceSha') AND json_extract(p.payload,'$.candidateId')=json_extract(c.payload,'$.candidateId')
      AND json_extract(p.payload,'$.runId')=json_extract(c.payload,'$.runId') AND json_extract(p.payload,'$.leaseOwner')=json_extract(c.payload,'$.leaseOwner')
      AND json_extract(p.payload,'$.accountId')=json_extract(c.payload,'$.accountId') AND json_extract(p.payload,'$.operationId')=json_extract(c.payload,'$.operationId')
      AND json_extract(p.payload,'$.intakeId')=json_extract(c.payload,'$.intakeId') AND json_extract(p.payload,'$.materialVersionId')=json_extract(c.payload,'$.materialVersionId')
      AND json_extract(p.payload,'$.originalSha256')=json_extract(c.payload,'$.originalSha256') AND json_extract(p.payload,'$.byteLength')=100000000)`,
    [
      `scan-cutover:release-evidence:v1:${runId}`,
      leaseOwner,
      `range-candidate:run:${runId}`,
      sourceSha,
      candidateVersionId,
      runId,
      leaseOwner,
      sourceSha,
      candidateVersionId,
      runId,
      leaseOwner,
      accountId,
      operationId,
      accountId,
      operationId,
      `range-candidate:original-proof:${runId}`,
    ],
  );
  if (!Array.isArray(row?.results) || row.results.length > 1)
    throw Error("Candidate receipt read unconfirmed");
  if (!row.results.length) return null;
  let payload;
  try {
    payload = JSON.parse(row.results[0].payload);
  } catch {
    throw Error("Candidate receipt invalid");
  }
  if (
    payload.version !== 1 ||
    !uuid.test(payload.intakeId ?? "") ||
    !uuid.test(payload.materialVersionId ?? "") ||
    !/^[a-f0-9]{64}$/.test(payload.originalSha256 ?? "") ||
    Object.keys(payload).sort().join(",") !==
      "accountId,candidateId,intakeId,leaseOwner,materialVersionId,operationId,originalSha256,runId,sourceSha,state,version"
  )
    throw Error("Candidate receipt invalid");
  await assertLease();
  return Object.freeze({
    intakeId: payload.intakeId,
    materialVersionId: payload.materialVersionId,
    originalSha256: payload.originalSha256,
  });
}
