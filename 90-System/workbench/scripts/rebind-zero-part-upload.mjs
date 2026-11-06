import { d1 } from "../../cloud-backup/cloud-api.mjs";
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

// Rebind only the exact existing zero-part operation. The old lease must have
// ended and the caller must independently confirm the live Worker and run.
export async function rebindZeroPartUpload({
  checkpoint,
  owner,
  recoveryRunId,
  replacement,
  checkOnly = false,
  assertLease,
  query = d1,
  now = Date.now(),
} = {}) {
  const runId = checkpoint?.activationRunId,
    sourceSha = checkpoint?.sourceSha,
    candidateId = checkpoint?.activationVersionId,
    oldOwner = checkpoint?.activationOwner;
  const replacing = replacement !== undefined;
  if (
    checkpoint?.phase !== "activation-live-unverified" ||
    !/^[1-9][0-9]*$/.test(runId ?? "") ||
    !/^[a-f0-9]{40}$/.test(sourceSha ?? "") ||
    !uuid.test(candidateId ?? "") ||
    !/^[a-zA-Z0-9_:.-]{1,120}$/.test(oldOwner ?? "") ||
    !/^[a-zA-Z0-9_:.-]{1,120}$/.test(owner ?? "") ||
    owner === oldOwner ||
    !/^[1-9][0-9]*$/.test(recoveryRunId ?? "") ||
    (replacing
      ? !/^[a-f0-9]{40}$/.test(replacement?.sourceSha ?? "") ||
        !uuid.test(replacement?.candidateVersionId ?? "") ||
        replacement.candidateVersionId === candidateId ||
        !/^[1-9][0-9]*$/.test(replacement.previousResumeRunId ?? "") ||
        replacement.previousResumeRunId !== checkpoint.zeroPartResumeRunId
      : checkpoint.zeroPartResumeRunId !== undefined) ||
    typeof assertLease !== "function" ||
    !Number.isSafeInteger(now) ||
    Math.abs(now - Date.now()) > 5000
  )
    throw Error("Zero-part recovery authority invalid");
  await assertLease();
  const runKey = `range-candidate:run:${runId}`,
    markerKey = `range-candidate:registration:${runId}`,
    evidenceKey = `scan-cutover:release-evidence:v1:${runId}`,
    checkpointKey = "release:large-container-provision:v1",
    smokeKey = "site:release-smoke";
  const read = async (key) => {
    const result = await query(
      "SELECT payload FROM task_sync_state WHERE id=?",
      [key],
    );
    if (
      result?.results?.length !== 1 ||
      typeof result.results[0].payload !== "string"
    )
      throw Error("Recovery state unavailable");
    return result.results[0].payload;
  };
  const [priorRun, priorMarker, priorEvidence, priorCheckpoint, priorSmoke] =
    await Promise.all(
      [runKey, markerKey, evidenceKey, checkpointKey, smokeKey].map(read),
    );
  let run, marker, evidence, smoke;
  try {
    run = JSON.parse(priorRun);
    marker = JSON.parse(priorMarker);
    evidence = JSON.parse(priorEvidence);
    smoke = JSON.parse(priorSmoke);
  } catch {
    throw Error("Recovery state invalid");
  }
  if (
    priorCheckpoint !== JSON.stringify(checkpoint) ||
    run?.version !== 1 ||
    run.state !== "active" ||
    run.runId !== runId ||
    run.sourceSha !== sourceSha ||
    run.candidateId !== candidateId ||
    run.leaseOwner !== oldOwner ||
    !uuid.test(run.accountId ?? "") ||
    !uuid.test(run.operationId ?? "") ||
    (replacement?.newOperationId !== undefined &&
      (!uuid.test(replacement.newOperationId) ||
        replacement.newOperationId === run.operationId)) ||
    marker?.version !== 1 ||
    marker.runId !== runId ||
    marker.sourceSha !== sourceSha ||
    marker.candidateId !== candidateId ||
    marker.leaseOwner !== oldOwner ||
    marker.accountId !== run.accountId ||
    marker.registration !== priorSmoke ||
    smoke?.accountId !== run.accountId ||
    smoke.username !== "provest" ||
    !Number.isFinite(Date.parse(smoke.expiresAt ?? "")) ||
    evidence?.version !== 1 ||
    evidence.runId !== runId ||
    evidence.sourceSha !== sourceSha ||
    evidence.candidateId !== candidateId ||
    evidence.leaseOwner !== oldOwner ||
    !/^[a-f0-9]{64}$/.test(evidence.backupSha256 ?? "") ||
    !/^[1-9][0-9]*$/.test(evidence.artifactId ?? "")
  )
    throw Error("Recovery identity differs");
  const registration = JSON.stringify({
    accountId: run.accountId,
    username: "provest",
    expiresAt: new Date(now + 30 * 60_000).toISOString(),
  });
  const nextSource = replacing ? replacement.sourceSha : sourceSha;
  const nextCandidate = replacing
    ? replacement.candidateVersionId
    : candidateId;
  const nextOperation = replacement?.newOperationId ?? run.operationId;
  if (replacement?.unstarted === true && nextOperation !== run.operationId)
    throw Error("Unstarted operation identity differs");
  if (
    replacement?.published === true &&
    (replacement?.unstarted === true || nextOperation !== run.operationId)
  )
    throw Error("Published operation identity differs");
  let published;
  if (replacement?.published === true) {
    const rows = await query(
      `SELECT m.payload AS upload_payload, i.payload AS intake_payload, i.intake_id FROM material_large_upload_operations m JOIN material_intakes i ON i.owner_id=m.owner_id AND i.intake_id=json_extract(m.payload,'$.publishedIntakeId') WHERE m.owner_id=? AND m.operation_id=? AND m.state='published' AND json_valid(m.payload) AND json_extract(m.payload,'$.state')='published' AND json_extract(m.payload,'$.byteLength')=90000000 AND json_array_length(m.payload,'$.parts')=18 AND json_type(m.payload,'$.pending')='null' AND json_extract(m.payload,'$.filename')='candidate-acceptance.pdf' AND i.state='staged' AND json_valid(i.payload) AND json_extract(i.payload,'$.status.state')='staged' AND json_type(i.payload,'$.status.receipt')='null' AND json_extract(i.payload,'$.autoProcess.uploadOperationId')=m.operation_id AND json_extract(i.payload,'$.autoProcess.state')='queued' AND json_extract(i.payload,'$.autoProcess.stage')='parse' AND json_type(i.payload,'$.autoProcess.lease')='null' AND json_extract(i.payload,'$.original.serverSha256')=json_extract(m.payload,'$.originalSha256') AND NOT EXISTS(SELECT 1 FROM material_model_calls c WHERE c.intake_id=i.intake_id)`,
      [run.accountId, run.operationId],
    );
    if (
      rows?.results?.length !== 1 ||
      !uuid.test(rows.results[0].intake_id ?? "")
    )
      throw Error("Published intake cannot be safely resumed");
    published = rows.results[0];
  }
  const changes = [
    [
      runKey,
      priorRun,
      JSON.stringify({
        ...run,
        operationId: nextOperation,
        sourceSha: nextSource,
        candidateId: nextCandidate,
        leaseOwner: owner,
      }),
    ],
    [
      markerKey,
      priorMarker,
      JSON.stringify({
        ...marker,
        sourceSha: nextSource,
        candidateId: nextCandidate,
        leaseOwner: owner,
        registration,
      }),
    ],
    [
      evidenceKey,
      priorEvidence,
      JSON.stringify({
        ...evidence,
        sourceSha: nextSource,
        candidateId: nextCandidate,
        leaseOwner: owner,
      }),
    ],
    [
      checkpointKey,
      priorCheckpoint,
      JSON.stringify({
        ...checkpoint,
        sourceSha: nextSource,
        activationVersionId: nextCandidate,
        activationOwner: owner,
        zeroPartResumeRunId: recoveryRunId,
      }),
    ],
    [smokeKey, priorSmoke, registration],
  ];
  const auditKey = `range-candidate:zero-part-rebind:${runId}:${owner}`;
  const audit = JSON.stringify({
    version: 1,
    runId,
    sourceSha,
    candidateId,
    replacement: replacing ? replacement : null,
    oldOwner,
    owner,
    records: changes.map(([key, before]) => ({ key, before })),
  });
  const lease = `EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))`;
  const unchanged = changes
    .map(() => "EXISTS(SELECT 1 FROM task_sync_state WHERE id=? AND payload=?)")
    .join(" AND ");
  const unchangedArgs = changes.flatMap(([key, before]) => [key, before]);
  const uploadGuard =
    replacement?.published === true
      ? "EXISTS(SELECT 1 FROM material_large_upload_operations m JOIN material_intakes i ON i.owner_id=m.owner_id AND i.intake_id=json_extract(m.payload,'$.publishedIntakeId') WHERE m.owner_id=? AND m.operation_id=? AND m.state='published' AND m.payload=? AND i.intake_id=? AND i.state='staged' AND i.payload=? AND NOT EXISTS(SELECT 1 FROM material_model_calls c WHERE c.intake_id=i.intake_id))"
      : replacement?.unstarted === true
        ? "NOT EXISTS(SELECT 1 FROM material_large_upload_operations WHERE owner_id=? AND operation_id=?) AND NOT EXISTS(SELECT 1 FROM material_intake_operations WHERE actor_id=? AND operation_id=?)"
        : "EXISTS(SELECT 1 FROM material_large_upload_operations WHERE owner_id=? AND operation_id=? AND state='uploading' AND json_valid(payload) AND json_extract(payload,'$.state')='uploading' AND json_extract(payload,'$.ownerId')=owner_id AND json_extract(payload,'$.operationId')=operation_id AND json_extract(payload,'$.filename')='candidate-acceptance.pdf' AND json_type(payload,'$.uploadId')='text' AND length(json_extract(payload,'$.uploadId'))>0 AND json_type(payload,'$.parts')='array' AND json_array_length(payload,'$.parts')=0 AND json_type(payload,'$.pending')='null' AND json_extract(payload,'$.byteLength')=100000000)";
  const guards = `${lease} AND ${unchanged} AND EXISTS(SELECT 1 FROM auth_users u JOIN platform_owner p ON p.user_id=u.id AND p.singleton=1 WHERE u.id=? AND u.username='provest' AND u.role='user') AND ${uploadGuard} AND NOT EXISTS(SELECT 1 FROM task_sync_state WHERE id IN (?,?))${nextOperation === run.operationId ? "" : " AND NOT EXISTS(SELECT 1 FROM material_large_upload_operations WHERE owner_id=? AND operation_id=?) AND NOT EXISTS(SELECT 1 FROM material_intake_operations WHERE actor_id=? AND operation_id=?)"}`;
  const guardArgs = [
    owner,
    ...unchangedArgs,
    run.accountId,
    run.accountId,
    run.operationId,
    ...(published
      ? [
          published.upload_payload,
          published.intake_id,
          published.intake_payload,
        ]
      : []),
    ...(replacement?.unstarted === true
      ? [run.accountId, run.operationId]
      : []),
    `range-candidate:receipt:${runId}`,
    `range-candidate:original-proof:${runId}`,
    ...(nextOperation === run.operationId
      ? []
      : [run.accountId, nextOperation, run.accountId, nextOperation]),
  ];
  if (checkOnly) {
    const result = await query(
      `SELECT CASE WHEN ${guards} THEN 1 ELSE 0 END AS safe`,
      guardArgs,
    );
    if (result?.results?.length !== 1 || result.results[0].safe !== 1)
      throw Error("Zero-part recovery state changed");
    return {
      accountId: run.accountId,
      operationId: nextOperation,
      ...(published ? { intakeId: published.intake_id } : {}),
    };
  }
  try {
    await query(
      `INSERT INTO task_sync_state(id,payload) SELECT ?,? WHERE ${guards} ON CONFLICT(id) DO NOTHING`,
      [auditKey, audit, ...guardArgs],
    );
  } catch {
    /* exact readback resolves uncertain response */
  }
  if ((await read(auditKey)) !== audit)
    throw Error("Zero-part recovery audit unconfirmed");
  await assertLease();
  const cases = changes.map(() => "WHEN ? THEN ?").join(" ");
  const ids = changes.map(() => "?").join(",");
  const sql = `WITH allowed AS MATERIALIZED (SELECT CASE WHEN ${guards} AND EXISTS(SELECT 1 FROM task_sync_state WHERE id=? AND payload=?) THEN 1 ELSE 0 END AS ok) UPDATE task_sync_state SET payload=CASE id ${cases} ELSE payload END WHERE id IN (${ids}) AND (SELECT ok FROM allowed)=1`;
  try {
    await query(sql, [
      ...guardArgs,
      auditKey,
      audit,
      ...changes.flatMap(([key, , after]) => [key, after]),
      ...changes.map(([key]) => key),
    ]);
  } catch {
    /* never resend; read all exact rows */
  }
  for (const [key, , after] of changes)
    if ((await read(key)) !== after)
      throw Error("Zero-part rebind unconfirmed; do not resend");
  await assertLease();
  return {
    sourceSha: nextSource,
    candidateVersionId: nextCandidate,
    runId,
    leaseOwner: owner,
    accountId: run.accountId,
    operationId: nextOperation,
    ...(published ? { intakeId: published.intake_id } : {}),
    expiresAt: JSON.parse(registration).expiresAt,
  };
}
