import { d1 } from "../../cloud-backup/cloud-api.mjs";
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
// Reuse only a completed browser receipt and candidate-stream proof for the
// exact staged version. Incomplete operations are never retried or cleared.
export async function recoverPriorCandidate({
  sourceSha,
  candidateVersionId,
  runId,
  leaseOwner,
  accountId,
  assertLease,
  query = d1,
  liveCheckpoint,
} = {}) {
  if (
    !/^[a-f0-9]{40}$/.test(sourceSha ?? "") ||
    !uuid.test(candidateVersionId ?? "") ||
    !uuid.test(accountId ?? "") ||
    !/^[1-9][0-9]*$/.test(runId ?? "") ||
    !/^[a-zA-Z0-9_:.-]{1,120}$/.test(leaseOwner ?? "") ||
    typeof assertLease !== "function"
  )
    throw Error("Candidate recovery identity invalid");
  if (
    liveCheckpoint &&
    (liveCheckpoint.phase !== "activation-live-unverified" ||
      liveCheckpoint.sourceSha !== sourceSha ||
      liveCheckpoint.activationVersionId !== candidateVersionId ||
      !/^[1-9][0-9]*$/.test(liveCheckpoint.activationRunId ?? "") ||
      !/^[a-zA-Z0-9_:.-]{1,120}$/.test(liveCheckpoint.activationOwner ?? ""))
  )
    throw Error("Live recovery checkpoint invalid");
  const available = liveCheckpoint
    ? `EXISTS(SELECT 1 FROM task_sync_state WHERE id='release:large-container-provision:v1' AND json_valid(payload) AND json_extract(payload,'$.phase')='activation-live-unverified' AND json_extract(payload,'$.sourceSha')='${sourceSha}' AND json_extract(payload,'$.activationVersionId')='${candidateVersionId}' AND json_extract(payload,'$.activationRunId')='${liveCheckpoint.activationRunId}' AND json_extract(payload,'$.activationOwner')='${liveCheckpoint.activationOwner}')`
    : "EXISTS(SELECT 1 FROM task_sync_state WHERE id='site:maintenance' AND json_valid(payload) AND json_extract(payload,'$.enabled')=1)";
  await assertLease();
  const rows = await query(
    "SELECT id,payload FROM task_sync_state WHERE id LIKE 'range-candidate:run:%'",
    [],
  );
  if (!Array.isArray(rows?.results))
    throw Error("Prior candidate state unavailable");
  let pending = [],
    completed = [];
  for (const row of rows.results) {
    let item;
    try {
      item = JSON.parse(row.payload);
    } catch {
      throw Error("Prior candidate requires reconciliation; do not resend");
    }
    if (
      !item ||
      item.version !== 1 ||
      !["active", "complete"].includes(item.state) ||
      !/^[1-9][0-9]*$/.test(item.runId ?? "") ||
      row.id !== `range-candidate:run:${item.runId}`
    )
      throw Error("Prior candidate requires reconciliation; do not resend");
    if (item.state === "active") pending.push({ row, item });
    else if (
      item.sourceSha === sourceSha &&
      item.candidateId === candidateVersionId &&
      item.accountId === accountId
    )
      completed.push({ row, item });
  }
  if (pending.length > 1)
    throw Error(
      "Multiple prior candidates require reconciliation; do not resend",
    );
  const previous = pending[0] ?? completed.at(-1);
  if (
    liveCheckpoint &&
    (!previous ||
      previous.item.runId !== liveCheckpoint.activationRunId ||
      previous.item.leaseOwner !== liveCheckpoint.activationOwner)
  )
    throw Error("Live prior operation unavailable or differs; do not resend");
  if (!previous) {
    // A crash between registering the owner and creating any operation may
    // leave a temporary registration. The old run marker binds the exact row;
    // the current lease and atomic NOT EXISTS check prevent a late old insert.
    const registry = await query(
      "SELECT payload FROM task_sync_state WHERE id=?",
      ["site:release-smoke"],
    );
    if (!Array.isArray(registry?.results) || registry.results.length > 1)
      throw Error("Orphan registration state unavailable");
    if (!registry.results.length) return null;
    const markers = await query(
      "SELECT id,payload FROM task_sync_state WHERE id LIKE 'range-candidate:registration:%'",
      [],
    );
    if (!Array.isArray(markers?.results))
      throw Error("Orphan registration marker unavailable");
    const matches = [];
    for (const row of markers.results) {
      try {
        const marker = JSON.parse(row.payload);
        if (
          marker?.version === 1 &&
          marker.sourceSha === sourceSha &&
          marker.candidateId === candidateVersionId &&
          marker.accountId === accountId &&
          /^[1-9][0-9]*$/.test(marker.runId ?? "") &&
          marker.runId !== runId &&
          /^[a-zA-Z0-9_:.-]{1,120}$/.test(marker.leaseOwner ?? "") &&
          marker.leaseOwner !== leaseOwner &&
          row.id === `range-candidate:registration:${marker.runId}` &&
          marker.registration === registry.results[0].payload
        )
          matches.push({ row, marker });
      } catch {
        /* Unrelated or malformed markers cannot authorize deletion. */
      }
    }
    if (matches.length !== 1)
      throw Error(
        "Orphan registration ownership unconfirmed; preserve it and do not resend",
      );
    const { row: markerRow, marker } = matches[0];
    const auditKey = `range-candidate:registration-recovery:${runId}`;
    const audit = JSON.stringify({
      version: 1,
      sourceSha,
      candidateId: candidateVersionId,
      runId,
      leaseOwner,
      accountId,
      previousRunId: marker.runId,
      previousLeaseOwner: marker.leaseOwner,
      registration: registry.results[0].payload,
    });
    try {
      await query(
        `INSERT INTO task_sync_state(id,payload) SELECT ?,? WHERE
        EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))
        AND ${available}
        AND EXISTS(SELECT 1 FROM task_sync_state WHERE id=? AND json_valid(payload) AND json_extract(payload,'$.sourceSha')=? AND json_extract(payload,'$.candidateId')=? AND json_extract(payload,'$.runId')=? AND json_extract(payload,'$.leaseOwner')=?)
        AND EXISTS(SELECT 1 FROM task_sync_state WHERE id=? AND payload=?) AND EXISTS(SELECT 1 FROM task_sync_state WHERE id='site:release-smoke' AND payload=?)
        AND NOT EXISTS(SELECT 1 FROM task_sync_state WHERE id=?) ON CONFLICT(id) DO NOTHING`,
        [
          auditKey,
          audit,
          leaseOwner,
          `scan-cutover:release-evidence:v1:${runId}`,
          sourceSha,
          candidateVersionId,
          runId,
          leaseOwner,
          markerRow.id,
          markerRow.payload,
          registry.results[0].payload,
          `range-candidate:run:${marker.runId}`,
        ],
      );
    } catch {
      /* Resolve the exact audit row by readback. */
    }
    const audited = await query(
      "SELECT payload FROM task_sync_state WHERE id=?",
      [auditKey],
    );
    if (audited?.results?.length !== 1 || audited.results[0].payload !== audit)
      throw Error("Orphan registration audit unconfirmed; do not resend");
    try {
      await query(
        `DELETE FROM task_sync_state WHERE id='site:release-smoke' AND payload=?
        AND EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))
        AND EXISTS(SELECT 1 FROM task_sync_state WHERE id=? AND payload=?) AND EXISTS(SELECT 1 FROM task_sync_state WHERE id=? AND payload=?)
        AND NOT EXISTS(SELECT 1 FROM task_sync_state WHERE id=?)`,
        [
          registry.results[0].payload,
          leaseOwner,
          auditKey,
          audit,
          markerRow.id,
          markerRow.payload,
          `range-candidate:run:${marker.runId}`,
        ],
      );
    } catch {
      /* Resolve the exact deletion by readback. */
    }
    const after = await query(
      "SELECT payload FROM task_sync_state WHERE id=?",
      ["site:release-smoke"],
    );
    if (!Array.isArray(after?.results) || after.results.length)
      throw Error("Orphan registration cleanup unconfirmed; do not resend");
    await assertLease();
    return null;
  }
  const old = previous.item;
  if (
    old.sourceSha !== sourceSha ||
    old.candidateId !== candidateVersionId ||
    old.accountId !== accountId ||
    old.runId === runId ||
    old.leaseOwner === leaseOwner ||
    !/^[a-zA-Z0-9_:.-]{1,120}$/.test(old.leaseOwner ?? "") ||
    !uuid.test(old.operationId ?? "")
  )
    throw Error(
      "Prior candidate differs or is still current; reconcile without resending",
    );
  const receiptKey = `range-candidate:receipt:${old.runId}`,
    proofKey = `range-candidate:original-proof:${old.runId}`;
  const receiptRows = await query(
    "SELECT payload FROM task_sync_state WHERE id=?",
    [receiptKey],
  );
  const proofRows = await query(
    "SELECT payload FROM task_sync_state WHERE id=?",
    [proofKey],
  );
  if (receiptRows?.results?.length !== 1 || proofRows?.results?.length !== 1)
    throw Error(
      `Prior run ${old.runId} has no complete receipt and original proof; inspect operation ${old.operationId}, do not resend`,
    );
  let receipt, proof;
  try {
    receipt = JSON.parse(receiptRows.results[0].payload);
    proof = JSON.parse(proofRows.results[0].payload);
  } catch {
    throw Error("Prior candidate evidence invalid; do not resend");
  }
  const match = (x) =>
    x &&
    x.sourceSha === sourceSha &&
    x.candidateId === candidateVersionId &&
    x.runId === old.runId &&
    x.leaseOwner === old.leaseOwner &&
    x.accountId === accountId &&
    x.operationId === old.operationId;
  if (
    !match(receipt) ||
    !match(proof) ||
    !uuid.test(receipt.intakeId ?? "") ||
    !uuid.test(receipt.materialVersionId ?? "") ||
    !/^[a-f0-9]{64}$/.test(receipt.originalSha256 ?? "") ||
    ![90_000_000, 100_000_000].includes(receipt.uploadBytes) ||
    receipt.archived !== true ||
    receipt.retrieved !== true ||
    proof.intakeId !== receipt.intakeId ||
    proof.materialVersionId !== receipt.materialVersionId ||
    proof.originalSha256 !== receipt.originalSha256 ||
    proof.byteLength !== receipt.uploadBytes
  )
    throw Error(
      "Prior candidate evidence differs; reconcile without resending",
    );
  const result = {
    intakeId: receipt.intakeId,
    materialVersionId: receipt.materialVersionId,
    originalSha256: receipt.originalSha256,
    uploadBytes: receipt.uploadBytes,
    archived: true,
    retrieved: true,
  };
  const auditKey = `range-candidate:recovery:${runId}`;
  const audit = JSON.stringify({
    version: 1,
    sourceSha,
    candidateId: candidateVersionId,
    runId,
    leaseOwner,
    accountId,
    previousRunId: old.runId,
    previousOperationId: old.operationId,
    ...result,
  });
  await assertLease();
  try {
    await query(
      `INSERT INTO task_sync_state(id,payload) SELECT ?,? WHERE
      EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))
      AND ${available}
      AND EXISTS(SELECT 1 FROM task_sync_state WHERE id=? AND json_valid(payload) AND json_extract(payload,'$.sourceSha')=? AND json_extract(payload,'$.candidateId')=? AND json_extract(payload,'$.runId')=? AND json_extract(payload,'$.leaseOwner')=?)
      AND EXISTS(SELECT 1 FROM task_sync_state WHERE id=? AND payload=?)
      AND EXISTS(SELECT 1 FROM task_sync_state WHERE id=? AND payload=?)
      AND EXISTS(SELECT 1 FROM task_sync_state WHERE id=? AND payload=?)
      AND EXISTS(SELECT 1 FROM material_large_upload_operations m JOIN material_intakes i ON i.owner_id=m.owner_id AND i.intake_id=json_extract(m.payload,'$.publishedIntakeId')
        WHERE m.owner_id=? AND m.operation_id=? AND json_valid(m.payload) AND i.intake_id=? AND i.state='committed' AND json_valid(i.payload)
        AND json_extract(i.payload,'$.autoProcess.uploadOperationId')=m.operation_id AND json_extract(i.payload,'$.status.receipt.materialVersionId')=?
        AND json_extract(i.payload,'$.status.receipt.serverSha256')=? AND json_extract(i.payload,'$.status.receipt.byteLength')=${receipt.uploadBytes})
      ON CONFLICT(id) DO NOTHING`,
      [
        auditKey,
        audit,
        leaseOwner,
        `scan-cutover:release-evidence:v1:${runId}`,
        sourceSha,
        candidateVersionId,
        runId,
        leaseOwner,
        previous.row.id,
        previous.row.payload,
        receiptKey,
        receiptRows.results[0].payload,
        proofKey,
        proofRows.results[0].payload,
        accountId,
        old.operationId,
        receipt.intakeId,
        receipt.materialVersionId,
        receipt.originalSha256,
      ],
    );
  } catch {
    /* A lost response is resolved only by exact readback. */
  }
  const confirmed = await query(
    "SELECT payload FROM task_sync_state WHERE id=?",
    [auditKey],
  );
  if (
    confirmed?.results?.length !== 1 ||
    confirmed.results[0].payload !== audit
  )
    throw Error("Prior candidate recovery unconfirmed; do not resend");
  await assertLease();
  const completedPayload = JSON.stringify({
    ...old,
    state: "complete",
    intakeId: result.intakeId,
    materialVersionId: result.materialVersionId,
    originalSha256: result.originalSha256,
  });
  if (
    old.state === "complete" &&
    (old.intakeId !== result.intakeId ||
      old.materialVersionId !== result.materialVersionId ||
      old.originalSha256 !== result.originalSha256)
  )
    throw Error(
      "Prior candidate terminal state differs; reconcile without resending",
    );
  if (old.state === "active") {
    try {
      await query(
        `UPDATE task_sync_state SET payload=? WHERE id=? AND payload=?
        AND EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))
        AND EXISTS(SELECT 1 FROM task_sync_state WHERE id=? AND payload=?)
        AND EXISTS(SELECT 1 FROM task_sync_state WHERE id=? AND payload=?)
        AND EXISTS(SELECT 1 FROM task_sync_state WHERE id=? AND payload=?)
        AND ${available}
        AND EXISTS(SELECT 1 FROM material_large_upload_operations m JOIN material_intakes i ON i.owner_id=m.owner_id AND i.intake_id=json_extract(m.payload,'$.publishedIntakeId')
          WHERE m.owner_id=? AND m.operation_id=? AND json_valid(m.payload) AND i.intake_id=? AND i.state='committed' AND json_valid(i.payload)
          AND json_extract(i.payload,'$.autoProcess.uploadOperationId')=m.operation_id AND json_extract(i.payload,'$.status.receipt.materialVersionId')=?
          AND json_extract(i.payload,'$.status.receipt.serverSha256')=? AND json_extract(i.payload,'$.status.receipt.byteLength')=${receipt.uploadBytes})`,
        [
          completedPayload,
          previous.row.id,
          previous.row.payload,
          leaseOwner,
          auditKey,
          audit,
          receiptKey,
          receiptRows.results[0].payload,
          proofKey,
          proofRows.results[0].payload,
          accountId,
          old.operationId,
          result.intakeId,
          result.materialVersionId,
          result.originalSha256,
        ],
      );
    } catch {
      /* Reconcile the exact terminal state, without repeating the update. */
    }
    const terminal = await query(
      "SELECT payload FROM task_sync_state WHERE id=?",
      [previous.row.id],
    );
    if (
      terminal?.results?.length !== 1 ||
      terminal.results[0].payload !== completedPayload
    )
      throw Error("Prior candidate terminal state unconfirmed; do not resend");
  }
  await assertLease();
  const registry = await query(
    "SELECT payload FROM task_sync_state WHERE id=?",
    ["site:release-smoke"],
  );
  if (!Array.isArray(registry?.results) || registry.results.length > 1)
    throw Error("Prior smoke registration unavailable");
  if (registry.results.length) {
    const registryPayload = registry.results[0].payload;
    const markerRows = await query(
      "SELECT payload FROM task_sync_state WHERE id=?",
      [`range-candidate:registration:${old.runId}`],
    );
    if (!Array.isArray(markerRows?.results) || markerRows.results.length > 1)
      throw Error("Prior smoke marker unavailable");
    let attributed = false,
      expiredLegacy = false;
    try {
      const registration = JSON.parse(registryPayload);
      const marker = markerRows.results.length
        ? JSON.parse(markerRows.results[0].payload)
        : null;
      attributed =
        marker?.version === 1 &&
        marker.sourceSha === sourceSha &&
        marker.candidateId === candidateVersionId &&
        marker.runId === old.runId &&
        marker.leaseOwner === old.leaseOwner &&
        marker.accountId === accountId &&
        marker.registration === registryPayload;
      expiredLegacy =
        !marker &&
        registration.accountId === accountId &&
        registration.username === "provest" &&
        Number.isFinite(Date.parse(registration.expiresAt)) &&
        Date.parse(registration.expiresAt) <= Date.now();
    } catch {
      /* Malformed records are retained for manual reconciliation. */
    }
    if (!attributed && !expiredLegacy)
      throw Error(
        "Prior smoke registration ownership unconfirmed; preserve it and do not resend",
      );
    try {
      await query(
        `DELETE FROM task_sync_state WHERE id='site:release-smoke' AND payload=?
        AND EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))
        AND EXISTS(SELECT 1 FROM task_sync_state WHERE id=? AND payload=?)
        AND EXISTS(SELECT 1 FROM task_sync_state WHERE id=? AND payload=?)`,
        [
          registryPayload,
          leaseOwner,
          auditKey,
          audit,
          previous.row.id,
          old.state === "active" ? completedPayload : previous.row.payload,
        ],
      );
    } catch {
      /* Resolve the exact deletion by readback. */
    }
    const after = await query(
      "SELECT payload FROM task_sync_state WHERE id=?",
      ["site:release-smoke"],
    );
    if (!Array.isArray(after?.results) || after.results.length !== 0)
      throw Error("Prior smoke registration cleanup unconfirmed");
  }
  await assertLease();
  return Object.freeze({
    ...result,
    previousRunId: old.runId,
    previousOperationId: old.operationId,
  });
}
