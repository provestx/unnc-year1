import { execFileSync } from "node:child_process";
import { d1 } from "../../cloud-backup/cloud-api.mjs";
import { recoverPriorCandidate } from "./range-candidate-recovery.mjs";
import { createLiveWriteRouteAssertion } from "./range-candidate-request.mjs";
import { largeReleaseCheckpointKey } from "./large-release-interlock.mjs";

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export function verifyEndedLiveRun(checkpoint, run = execFileSync) {
  const result = JSON.parse(
    run(
      "gh",
      [
        "run",
        "view",
        checkpoint.activationRunId,
        "--repo",
        "provestx/unnc-year1",
        "--json",
        "status,conclusion,headSha,event,workflowName",
      ],
      { encoding: "utf8", timeout: 30000 },
    ),
  );
  if (
    result.status !== "completed" ||
    !["failure", "timed_out", "cancelled"].includes(result.conclusion) ||
    result.headSha !== checkpoint.sourceSha ||
    result.event !== "workflow_dispatch" ||
    result.workflowName !== "Publish site"
  )
    throw Error("Previous activation outcome unconfirmed");
}

// Reconcile an already selected version. No upload, selection, or retry is
// performed; without both the stored original proof and receipt it stops.
export async function reconcileLiveAcceptance({
  checkpoint,
  sourceSha,
  runId,
  leaseOwner,
  assertLease,
  query = d1,
  verifyEnded = verifyEndedLiveRun,
  makeRoute = createLiveWriteRouteAssertion,
  recover = recoverPriorCandidate,
} = {}) {
  if (
    checkpoint?.phase !== "activation-live-unverified" ||
    checkpoint.sourceSha !== sourceSha ||
    !/^[a-f0-9]{40}$/.test(sourceSha ?? "") ||
    !uuid.test(checkpoint.activationVersionId ?? "") ||
    !/^[1-9][0-9]*$/.test(checkpoint.activationRunId ?? "") ||
    !/^[1-9][0-9]*$/.test(runId ?? "") ||
    checkpoint.activationRunId === runId ||
    !/^[a-zA-Z0-9_:.-]{1,120}$/.test(leaseOwner ?? "") ||
    leaseOwner === checkpoint.activationOwner ||
    typeof assertLease !== "function"
  )
    throw Error("Live recovery identity invalid");
  await assertLease();
  await verifyEnded(checkpoint);
  const verify = makeRoute({
    sourceSha,
    candidateVersionId: checkpoint.activationVersionId,
    assertLease,
  });
  await verify({
    sourceSha,
    candidateVersionId: checkpoint.activationVersionId,
  });
  const owner = await query(
    "SELECT u.id FROM auth_users u JOIN platform_owner o ON o.user_id=u.id AND o.singleton=1 WHERE u.username='provest' AND u.role='user'",
    [],
  );
  if (owner?.results?.length !== 1 || !uuid.test(owner.results[0].id ?? ""))
    throw Error("Existing owner unavailable");
  const accountId = owner.results[0].id;
  const oldKey = `scan-cutover:release-evidence:v1:${checkpoint.activationRunId}`;
  const oldRows = await query(
    "SELECT payload FROM task_sync_state WHERE id=?",
    [oldKey],
  );
  if (oldRows?.results?.length !== 1)
    throw Error("Original cutover evidence unavailable");
  let old;
  try {
    old = JSON.parse(oldRows.results[0].payload);
  } catch {
    throw Error("Original cutover evidence invalid");
  }
  if (
    old?.version !== 1 ||
    old.sourceSha !== sourceSha ||
    old.candidateId !== checkpoint.activationVersionId ||
    old.runId !== checkpoint.activationRunId ||
    old.leaseOwner !== checkpoint.activationOwner ||
    !/^[a-f0-9]{64}$/.test(old.backupSha256 ?? "") ||
    !/^[1-9][0-9]*$/.test(old.artifactId ?? "")
  )
    throw Error("Original cutover evidence differs");
  const key = `scan-cutover:release-evidence:v1:${runId}`;
  const payload = JSON.stringify({ ...old, runId, leaseOwner });
  const prior = JSON.stringify(checkpoint);
  try {
    await query(
      `INSERT INTO task_sync_state(id,payload) SELECT ?,? WHERE EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER)) AND EXISTS(SELECT 1 FROM task_sync_state WHERE id=? AND payload=?) AND EXISTS(SELECT 1 FROM task_sync_state WHERE id=? AND payload=?) ON CONFLICT(id) DO NOTHING`,
      [
        key,
        payload,
        leaseOwner,
        largeReleaseCheckpointKey,
        prior,
        oldKey,
        oldRows.results[0].payload,
      ],
    );
  } catch {
    /* resolve by exact readback */
  }
  const saved = await query("SELECT payload FROM task_sync_state WHERE id=?", [
    key,
  ]);
  if (saved?.results?.length !== 1 || saved.results[0].payload !== payload)
    throw Error("Recovery evidence unconfirmed");
  const result = await recover({
    sourceSha,
    candidateVersionId: checkpoint.activationVersionId,
    runId,
    leaseOwner,
    accountId,
    assertLease,
    query,
    liveCheckpoint: checkpoint,
  });
  if (
    !result ||
    ![90_000_000, 100_000_000].includes(result.uploadBytes) ||
    result.archived !== true ||
    result.retrieved !== true
  )
    throw Error("No complete live receipt; do not resend");
  await verify({
    sourceSha,
    candidateVersionId: checkpoint.activationVersionId,
  });
  const next = JSON.stringify({
    ...checkpoint,
    phase: "activation-verified",
    liveAcceptanceRunId: runId,
    recoveredAcceptanceRunId: result.previousRunId,
  });
  try {
    await query(
      `UPDATE task_sync_state SET payload=? WHERE id=? AND payload=? AND EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER)) AND EXISTS(SELECT 1 FROM task_sync_state WHERE id=? AND json_valid(payload) AND json_extract(payload,'$.previousRunId')=?)`,
      [
        next,
        largeReleaseCheckpointKey,
        prior,
        leaseOwner,
        `range-candidate:recovery:${runId}`,
        result.previousRunId,
      ],
    );
  } catch {
    /* resolve by exact readback */
  }
  const final = await query("SELECT payload FROM task_sync_state WHERE id=?", [
    largeReleaseCheckpointKey,
  ]);
  if (final?.results?.length !== 1 || final.results[0].payload !== next)
    throw Error("Live completion unconfirmed; do not resend");
  await assertLease();
  return {
    sourceSha,
    candidateVersionId: checkpoint.activationVersionId,
    featureEnabled: true,
    fullUploadVerified: true,
    recoveredAcceptanceRunId: result.previousRunId,
  };
}
