import { d1 } from "../../cloud-backup/cloud-api.mjs";
export const largeReleaseCheckpointKey = "release:large-container-provision:v1";

// An interrupted provisioning attempt must be reconciled before any ordinary
// deployment can touch the database or select another Worker version.
export async function assertNoUnfinishedLargeRelease({ query = d1 } = {}) {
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
    !record ||
    !["container-health-verified", "activation-verified"].includes(record.phase)
  )
    throw Error(
      "Unfinished large release requires reconciliation before ordinary deployment",
    );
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
