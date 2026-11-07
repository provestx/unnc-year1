import { d1 } from "../../cloud-backup/cloud-api.mjs";
import { accountId } from "./release-backup.mjs";
export const largeReleaseCheckpointKey = "release:large-container-provision:v1";

// An interrupted provisioning attempt must be reconciled before any ordinary
// deployment can touch the database or select another Worker version.
export async function assertNoUnfinishedLargeRelease({
  query = d1,
  allowLiveUnverified = false,
} = {}) {
  const result = await query("SELECT payload FROM task_sync_state WHERE id=?", [
    largeReleaseCheckpointKey,
  ]);
  if (!Array.isArray(result?.results) || result.results.length > 1)
    throw Error("Large release checkpoint unavailable");
  if (result.results.length === 0) return;
  let record;
  try {
    record = JSON.parse(result.results[0].payload);
  } catch {
    throw Error("Large release checkpoint invalid");
  }
  if (
    allowLiveUnverified === true &&
    record?.phase === "activation-live-unverified" &&
    /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(
      record.activationVersionId ?? "",
    ) &&
    /^[a-f0-9]{40}$/.test(record.sourceSha ?? "") &&
    /^[1-9][0-9]*$/.test(record.activationRunId ?? "")
  ) {
    const later = record.ordinaryCodeRelease;
    const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
    if (
      later &&
      (!uuid.test(later.versionId ?? "") ||
        !uuid.test(later.previousVersionId ?? "") ||
        !/^[a-f0-9]{40}$/.test(later.sourceSha ?? "") ||
        !["selecting", "selected"].includes(later.status) ||
        later.previousVersionId === later.versionId)
    )
      throw Error("Unverified release record invalid");
    return {
      unverifiedVersionId:
        later?.status === "selected"
          ? later.versionId
          : (later?.previousVersionId ?? record.activationVersionId),
      selection: later?.status === "selecting" ? later : undefined,
      checkpointPayload: result.results[0].payload,
    };
  }
  if (
    !record ||
    !["container-health-verified", "activation-verified"].includes(record.phase)
  )
    throw Error(
      "Unfinished large release requires reconciliation before ordinary deployment",
    );
}

// Keep the original unverified identity, recording only the code version that
// actually took traffic. A failed/uncertain write never implies acceptance.
export async function recordUnverifiedCodeRelease({
  query = d1,
  checkpointPayload,
  owner,
  versionId,
  previousVersionId,
  sourceSha,
  status,
}) {
  const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
  if (
    typeof checkpointPayload !== "string" ||
    !/^[a-zA-Z0-9_:.-]{1,120}$/.test(owner ?? "") ||
    !uuid.test(versionId ?? "") ||
    !uuid.test(previousVersionId ?? "") ||
    previousVersionId === versionId ||
    !/^[a-f0-9]{40}$/.test(sourceSha ?? "") ||
    !["selecting", "selected"].includes(status)
  )
    throw Error("Unverified code release identity invalid");
  let prior;
  try {
    prior = JSON.parse(checkpointPayload);
  } catch {
    throw Error("Unverified checkpoint invalid");
  }
  if (prior?.phase !== "activation-live-unverified")
    throw Error("Unverified checkpoint changed");
  const old = prior.ordinaryCodeRelease;
  if (
    status === "selected" &&
    (!old ||
      old.status !== "selecting" ||
      old.versionId !== versionId ||
      old.previousVersionId !== previousVersionId ||
      old.sourceSha !== sourceSha)
  )
    throw Error("Unverified selection intent differs");
  if (
    status === "selecting" &&
    (old?.status === "selecting" ||
      (old?.status === "selected"
        ? old.versionId
        : prior.activationVersionId) !== previousVersionId)
  )
    throw Error("Unverified selection intent conflicts");
  const next = JSON.stringify({
    ...prior,
    ordinaryCodeRelease: { status, versionId, previousVersionId, sourceSha },
  });
  try {
    await query(
      "UPDATE task_sync_state SET payload=? WHERE id=? AND payload=? AND EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))",
      [next, largeReleaseCheckpointKey, checkpointPayload, owner],
    );
  } catch {
    /* Resolve an uncertain write by reading back the exact state. */
  }
  const confirmed = await query(
    "SELECT payload FROM task_sync_state WHERE id=?",
    [largeReleaseCheckpointKey],
  );
  if (confirmed?.results?.length !== 1 || confirmed.results[0].payload !== next)
    throw Error(
      "Unverified code release record unconfirmed; inspect current state",
    );
  return next;
}

// A successful private recheck can resolve a selected candidate's failed or
// interrupted health phase. It cannot resolve an uncertain upload or selection
// where the candidate is not actually active, and it never changes traffic.
export async function reconcileLargeHealth({
  query = d1,
  owner,
  sha,
  active,
  verifyApps,
  readActive,
} = {}) {
  const row = await query("SELECT payload FROM task_sync_state WHERE id=?", [
    largeReleaseCheckpointKey,
  ]);
  if (!Array.isArray(row?.results) || row.results.length > 1)
    throw Error("Large release checkpoint unavailable");
  if (row.results.length === 0) return false;
  const previous = row.results[0].payload;
  let record;
  try {
    record = JSON.parse(previous);
  } catch {
    throw Error("Large release checkpoint invalid");
  }
  if (record?.phase === "container-health-verified") return false;
  if (
    !record ||
    ![
      "closed-selection-starting",
      "closed-candidate-selected",
      "container-health-starting",
      "container-health-failed",
    ].includes(record.phase) ||
    record.sourceSha !== sha ||
    record.candidateVersionId !== active?.id ||
    !record.images ||
    !Array.isArray(record.applications) ||
    typeof verifyApps !== "function" ||
    typeof readActive !== "function"
  )
    throw Error("Large release requires operator reconciliation");
  await verifyApps({
    version: active.version,
    images: record.images,
    applications: record.applications,
  });
  if ((await readActive())?.id !== active.id)
    throw Error("Active version changed during reconciliation");
  const payload = JSON.stringify({
    ...record,
    phase: "container-health-verified",
  });
  await query(
    `UPDATE task_sync_state SET payload=? WHERE id=? AND payload=? AND EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))`,
    [payload, largeReleaseCheckpointKey, previous, owner],
  );
  const confirmed = await query(
    "SELECT payload FROM task_sync_state WHERE id=?",
    [largeReleaseCheckpointKey],
  );
  if (
    confirmed?.results?.length !== 1 ||
    confirmed.results[0].payload !== payload
  )
    throw Error("Large release reconciliation not confirmed");
  return true;
}

// Manual investigation only. It records a verified observation under the
// existing lease but intentionally leaves upload-starting blocking all writes.
// A version-list observation is not proof that an earlier request terminated.
export async function recordUnknownUploadObservation({
  query = d1,
  owner,
  runId,
  sha,
  expectedActiveVersion,
  expectedRunId,
  readState,
  verifySource,
  verifyImages,
  verifyContainers,
} = {}) {
  const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
  if (
    !/^[a-zA-Z0-9_:.-]{1,120}$/.test(owner ?? "") ||
    !/^[1-9][0-9]*$/.test(runId ?? "") ||
    !/^[1-9][0-9]*$/.test(expectedRunId ?? "") ||
    runId === expectedRunId ||
    !/^[a-f0-9]{40}$/.test(sha ?? "") ||
    !uuid.test(expectedActiveVersion ?? "") ||
    [readState, verifySource, verifyImages, verifyContainers].some(
      (f) => typeof f !== "function",
    )
  )
    throw Error("Exact recovery authority and readers required");
  const key = largeReleaseCheckpointKey;
  const first = await query("SELECT payload FROM task_sync_state WHERE id=?", [
    key,
  ]);
  if (first.results?.length !== 1)
    throw Error("Recovery checkpoint unavailable");
  const previous = first.results[0].payload;
  let record;
  try {
    record = JSON.parse(previous);
  } catch {
    throw Error("Recovery checkpoint invalid");
  }
  if (
    record.phase !== "upload-starting" ||
    record.sourceSha !== sha ||
    record.runId !== expectedRunId ||
    record.activeVersionId !== expectedActiveVersion ||
    !record.images ||
    Object.keys(record.images).sort().join(",") !== "image,office,pdf"
  )
    throw Error("Recovery checkpoint mismatch");
  for (const kind of ["pdf", "office", "image"])
    if (
      !new RegExp(
        `^registry\\.cloudflare\\.com/${accountId}/unnc-${kind}@sha256:[a-f0-9]{64}$`,
      ).test(record.images[kind] ?? "")
    )
      throw Error("Image digest unconfirmed");
  const history = record.uploadObservations ?? [];
  if (
    !Array.isArray(history) ||
    history.length >= 20 ||
    history.some((item) => item?.runId === runId)
  )
    throw Error("Recovery history conflict");
  await verifySource(sha);
  const before = await readState();
  if (
    before.active?.id !== expectedActiveVersion ||
    before.latestVersionId !== expectedActiveVersion ||
    typeof before.migrationTag !== "string" ||
    !before.migrationTag
  )
    throw Error("Active or latest Worker version changed");
  if (
    (await verifyImages(record.images)) !== true ||
    (await verifyContainers()) !== true
  )
    throw Error("Image or container inventory unconfirmed");
  await verifySource(sha);
  const after = await readState();
  if (
    after.active?.id !== before.active.id ||
    after.latestVersionId !== before.latestVersionId ||
    after.migrationTag !== before.migrationTag ||
    JSON.stringify(after.active.version?.resources) !==
      JSON.stringify(before.active.version?.resources)
  )
    throw Error("Worker baseline changed during recovery inspection");
  const observation = {
    runId,
    owner,
    activeVersionId: expectedActiveVersion,
    latestVersionId: after.latestVersionId,
    migrationTag: after.migrationTag,
    images: record.images,
    outcome: "upload-result-unknown",
    observedAt: new Date().toISOString(),
  };
  const payload = JSON.stringify({
    ...record,
    uploadObservations: [...history, observation],
  });
  await query(
    `UPDATE task_sync_state SET payload=? WHERE id=? AND payload=?
    AND EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))
    AND EXISTS(SELECT 1 FROM task_sync_state WHERE id='site:maintenance' AND CASE WHEN json_valid(payload) THEN json_extract(payload,'$.enabled')=1 ELSE 0 END)`,
    [payload, key, previous, owner],
  );
  const confirmed = await query(
    "SELECT payload FROM task_sync_state WHERE id=?",
    [key],
  );
  if (
    confirmed.results?.length !== 1 ||
    confirmed.results[0].payload !== payload
  )
    throw Error("Recovery observation not confirmed");
  return {
    phase: "upload-starting",
    outcome: "upload-result-unknown",
    retryAllowed: false,
  };
}
