import { d1 } from "../../cloud-backup/cloud-api.mjs";

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
// A registration is abandoned only after its upload reservation is absent
// under a new lease. The upload service reserves before creating R2 multipart.
export async function reconcileUnstartedCandidate({
  previous,
  owner,
  assertLease,
  query = d1,
} = {}) {
  const runId = previous?.activationRunId,
    source = previous?.sourceSha,
    candidate = previous?.activationVersionId;
  if (
    !/^[1-9][0-9]*$/.test(runId ?? "") ||
    previous?.phase !== "cutover-fence-confirmed" ||
    !/^[a-f0-9]{40}$/.test(source ?? "") ||
    !uuid.test(candidate ?? "") ||
    !/^[a-zA-Z0-9_:.-]{1,120}$/.test(previous.activationOwner ?? "") ||
    !/^[a-zA-Z0-9_:.-]{1,120}$/.test(owner ?? "") ||
    typeof assertLease !== "function" ||
    previous.activationOwner === owner
  )
    throw Error("Unstarted reconciliation authority unavailable");
  await assertLease();
  const runKey = `range-candidate:run:${runId}`,
    markerKey = `range-candidate:registration:${runId}`,
    auditKey = `range-candidate:unstarted:${runId}`;
  const read = async (key) => {
    const value = await query(
      "SELECT payload FROM task_sync_state WHERE id=?",
      [key],
    );
    if (!Array.isArray(value?.results) || value.results.length > 1)
      throw Error("Unstarted reconciliation state unavailable");
    return value.results[0]?.payload ?? null;
  };
  const runPayload = await read(runKey),
    markerPayload = await read(markerKey),
    registration = await read("site:release-smoke"),
    existingAudit = await read(auditKey);
  let prior, marker, audit, registered;
  try {
    prior = JSON.parse(runPayload);
    marker = JSON.parse(markerPayload);
    audit = JSON.parse(existingAudit);
    registered = JSON.parse(registration);
  } catch {
    throw Error("Unstarted reconciliation metadata invalid");
  }
  if (
    !runPayload &&
    !registration &&
    audit?.version === 1 &&
    audit.sourceSha === source &&
    audit.candidateId === candidate &&
    audit.runId === runId &&
    audit.marker === markerPayload
  ) {
    let old, oldMarker, oldRegistration;
    try {
      old = JSON.parse(audit.run);
      oldMarker = JSON.parse(audit.marker);
      oldRegistration = JSON.parse(audit.registration);
    } catch {
      throw Error("Unstarted audit invalid");
    }
    if (
      old?.version !== 1 ||
      old.state !== "active" ||
      old?.runId !== runId ||
      old?.sourceSha !== source ||
      old?.candidateId !== candidate ||
      old?.leaseOwner !== previous.activationOwner ||
      !uuid.test(old.accountId ?? "") ||
      !uuid.test(old.operationId ?? "") ||
      oldMarker?.version !== 1 ||
      oldMarker.runId !== runId ||
      oldMarker.sourceSha !== source ||
      oldMarker.candidateId !== candidate ||
      oldMarker.leaseOwner !== old.leaseOwner ||
      oldMarker.accountId !== old.accountId ||
      oldMarker.registration !== audit.registration ||
      oldRegistration?.accountId !== old.accountId ||
      oldRegistration?.username !== "provest"
    )
      throw Error("Unstarted audit identity invalid");
    const check = await query(
      `SELECT CASE WHEN EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER)) AND EXISTS(SELECT 1 FROM task_sync_state WHERE id='site:maintenance' AND json_valid(payload) AND json_extract(payload,'$.enabled')=1) AND EXISTS(SELECT 1 FROM auth_users u JOIN platform_owner p ON p.user_id=u.id AND p.singleton=1 WHERE u.id=? AND u.username='provest' AND u.role='user') AND NOT EXISTS(SELECT 1 FROM material_large_upload_operations WHERE owner_id=? AND operation_id=?) AND NOT EXISTS(SELECT 1 FROM material_intake_operations WHERE actor_id=? AND operation_id=?) AND NOT EXISTS(SELECT 1 FROM task_sync_state WHERE id IN (?,?)) THEN 1 ELSE 0 END AS safe`,
      [
        owner,
        old.accountId,
        old.accountId,
        old.operationId,
        old.accountId,
        old.operationId,
        `range-candidate:receipt:${runId}`,
        `range-candidate:original-proof:${runId}`,
      ],
    );
    if (check?.results?.length !== 1 || check.results[0].safe !== 1)
      throw Error("Unstarted replay no longer safe");
    return { auditKey };
  }
  if (
    !prior ||
    prior.version !== 1 ||
    prior.state !== "active" ||
    prior.runId !== runId ||
    prior.sourceSha !== source ||
    prior.candidateId !== candidate ||
    prior.leaseOwner !== previous.activationOwner ||
    !uuid.test(prior.accountId ?? "") ||
    !uuid.test(prior.operationId ?? "") ||
    !marker ||
    marker.version !== 1 ||
    marker.runId !== runId ||
    marker.sourceSha !== source ||
    marker.candidateId !== candidate ||
    marker.leaseOwner !== prior.leaseOwner ||
    marker.accountId !== prior.accountId ||
    marker.registration !== registration ||
    typeof registration !== "string" ||
    registered?.accountId !== prior.accountId ||
    registered?.username !== "provest"
  )
    throw Error("Unstarted registration ownership unconfirmed");
  const auditPayload = JSON.stringify({
    version: 1,
    sourceSha: source,
    candidateId: candidate,
    runId,
    run: runPayload,
    marker: markerPayload,
    registration,
  });
  const guards = `EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))
    AND EXISTS(SELECT 1 FROM task_sync_state WHERE id='site:maintenance' AND json_valid(payload) AND json_extract(payload,'$.enabled')=1)
    AND EXISTS(SELECT 1 FROM auth_users u JOIN platform_owner p ON p.user_id=u.id AND p.singleton=1 WHERE u.id=? AND u.username='provest' AND u.role='user')
    AND EXISTS(SELECT 1 FROM task_sync_state WHERE id=? AND payload=?) AND EXISTS(SELECT 1 FROM task_sync_state WHERE id=? AND payload=?) AND EXISTS(SELECT 1 FROM task_sync_state WHERE id='site:release-smoke' AND payload=?)
    AND NOT EXISTS(SELECT 1 FROM material_large_upload_operations WHERE owner_id=? AND operation_id=?)
    AND NOT EXISTS(SELECT 1 FROM material_intake_operations WHERE actor_id=? AND operation_id=?)
    AND NOT EXISTS(SELECT 1 FROM task_sync_state WHERE id IN (?,?))`;
  const values = [
    owner,
    prior.accountId,
    runKey,
    runPayload,
    markerKey,
    markerPayload,
    registration,
    prior.accountId,
    prior.operationId,
    prior.accountId,
    prior.operationId,
    `range-candidate:receipt:${runId}`,
    `range-candidate:original-proof:${runId}`,
  ];
  try {
    await query(
      `INSERT INTO task_sync_state(id,payload) SELECT ?,? WHERE ${guards} ON CONFLICT(id) DO NOTHING`,
      [auditKey, auditPayload, ...values],
    );
  } catch {
    /* exact readback decides */
  }
  if ((await read(auditKey)) !== auditPayload)
    throw Error("Unstarted audit unconfirmed");
  await assertLease();
  try {
    await query(
      `DELETE FROM task_sync_state WHERE ((id=? AND payload=?) OR (id='site:release-smoke' AND payload=?)) AND ${guards} AND EXISTS(SELECT 1 FROM task_sync_state WHERE id=? AND payload=?)`,
      [runKey, runPayload, registration, ...values, auditKey, auditPayload],
    );
  } catch {
    /* exact readback decides */
  }
  if (
    (await read(runKey)) !== null ||
    (await read("site:release-smoke")) !== null ||
    (await read(auditKey)) !== auditPayload
  )
    throw Error("Unstarted cleanup unconfirmed");
  await assertLease();
  return { auditKey };
}
