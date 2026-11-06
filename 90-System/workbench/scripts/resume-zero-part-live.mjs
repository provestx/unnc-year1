import { d1 } from "../../cloud-backup/cloud-api.mjs";
import { createLiveWriteRouteAssertion } from "./range-candidate-request.mjs";
import { verifyEndedLiveRun } from "./reconcile-live-acceptance.mjs";
import { verifyCutoverRecoverySource } from "./range-closed-handoff.mjs";
import { rebindZeroPartUpload } from "./rebind-zero-part-upload.mjs";
import { verifyRemoteReceipt } from "./range-remote-receipt.mjs";

// Reuse the existing operation and R2 multipart upload; no file bytes are
// sent by this coordinator. A second automatic resume is deliberately blocked.
export async function resumeZeroPartLive({
  checkpoint,
  sourceSha,
  runId,
  leaseOwner,
  assertLease,
  query = d1,
  verifyEnded = verifyEndedLiveRun,
  verifyCompatible = verifyCutoverRecoverySource,
  makeRoute = createLiveWriteRouteAssertion,
  rebind = rebindZeroPartUpload,
  accept = verifyRemoteReceipt,
} = {}) {
  if (
    !checkpoint ||
    checkpoint.phase !== "activation-live-unverified" ||
    !/^[a-f0-9]{40}$/.test(sourceSha ?? "") ||
    !/^[1-9][0-9]*$/.test(runId ?? "") ||
    typeof assertLease !== "function"
  )
    throw Error("Live resume unavailable");
  await assertLease();
  await verifyEnded(checkpoint);
  await verifyCompatible(checkpoint.sourceSha, sourceSha);
  const verify = makeRoute({
    sourceSha: checkpoint.sourceSha,
    candidateVersionId: checkpoint.activationVersionId,
    assertLease,
  });
  await verify({
    sourceSha: checkpoint.sourceSha,
    candidateVersionId: checkpoint.activationVersionId,
  });
  const bound = await rebind({
    checkpoint,
    owner: leaseOwner,
    recoveryRunId: runId,
    assertLease,
    query,
  });
  return finishBoundZeroPart({
    checkpoint,
    bound,
    runId,
    leaseOwner,
    assertLease,
    query,
    makeRoute,
    accept,
  });
}

export async function finishBoundZeroPart({
  checkpoint,
  bound,
  runId,
  leaseOwner,
  assertLease,
  query = d1,
  makeRoute = createLiveWriteRouteAssertion,
  accept = verifyRemoteReceipt,
} = {}) {
  const verify = makeRoute({
    sourceSha: bound.sourceSha,
    candidateVersionId: bound.candidateVersionId,
    assertLease,
  });
  await verify({
    sourceSha: bound.sourceSha,
    candidateVersionId: bound.candidateVersionId,
  });
  const receipt = await accept({
    sourceSha: bound.sourceSha,
    candidateVersionId: bound.candidateVersionId,
    activeVersionId: bound.candidateVersionId,
    runId: bound.runId,
    leaseOwner,
    assertLease,
    query,
    resumeIntakeId: bound.intakeId,
    live: true,
    recover: async () => null,
    registerOwner: async (context) => {
      if (context.accountId !== bound.accountId)
        throw Error("Resumed owner changed");
      return { expiresAt: bound.expiresAt };
    },
    register: async (context) => {
      if (context.accountId !== bound.accountId)
        throw Error("Resumed owner changed");
      return bound.operationId;
    },
  });
  if (
    receipt?.sourceSha !== bound.sourceSha ||
    receipt.candidateVersionId !== bound.candidateVersionId ||
    receipt.activeVersionId !== bound.candidateVersionId ||
    receipt.runId !== bound.runId ||
    receipt.leaseOwner !== leaseOwner ||
    receipt.actualCandidateVerified !== true ||
    receipt.uploadBytes !== 90000000 ||
    receipt.archived !== true ||
    receipt.retrieved !== true
  )
    throw Error("Resumed live acceptance unconfirmed");
  await verify({
    sourceSha: bound.sourceSha,
    candidateVersionId: bound.candidateVersionId,
  });
  const previous = JSON.stringify({
    ...checkpoint,
    sourceSha: bound.sourceSha,
    activationVersionId: bound.candidateVersionId,
    activationOwner: leaseOwner,
    zeroPartResumeRunId: runId,
  });
  const next = JSON.stringify({
    ...checkpoint,
    sourceSha: bound.sourceSha,
    activationVersionId: bound.candidateVersionId,
    activationOwner: leaseOwner,
    zeroPartResumeRunId: runId,
    phase: "activation-verified",
    liveAcceptanceRunId: runId,
  });
  try {
    await query(
      `UPDATE task_sync_state SET payload=? WHERE id='release:large-container-provision:v1' AND payload=? AND EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER)) AND EXISTS(SELECT 1 FROM task_sync_state WHERE id=? AND json_valid(payload) AND json_extract(payload,'$.state')='complete' AND json_extract(payload,'$.operationId')=? AND json_extract(payload,'$.leaseOwner')=?)`,
      [
        next,
        previous,
        leaseOwner,
        `range-candidate:run:${bound.runId}`,
        bound.operationId,
        leaseOwner,
      ],
    );
  } catch {
    /* readback decides */
  }
  const row = await query("SELECT payload FROM task_sync_state WHERE id=?", [
    "release:large-container-provision:v1",
  ]);
  if (row?.results?.length !== 1 || row.results[0].payload !== next)
    throw Error("Resumed checkpoint unconfirmed; do not resend");
  await assertLease();
  return {
    sourceSha: bound.sourceSha,
    candidateVersionId: bound.candidateVersionId,
    featureEnabled: true,
    fullUploadVerified: true,
  };
}
