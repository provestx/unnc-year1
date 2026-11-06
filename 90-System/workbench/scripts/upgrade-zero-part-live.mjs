// Replace the live Worker once, retaining the exact unfinished multipart upload.
// Every control-plane write is recorded before dispatch and never resent here.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { releaseConfig } from "./release-backup.mjs";
import { verifyEndedLiveRun } from "./reconcile-live-acceptance.mjs";
import { verifyCutoverRecoverySource } from "./range-closed-handoff.mjs";
import { createLiveWriteRouteAssertion } from "./range-candidate-request.mjs";
import {
  uploadRetained,
  readActiveVersion,
  readUploadedCandidate,
  selectVersion,
} from "./release-retained-upload.mjs";
import { rebindZeroPartUpload } from "./rebind-zero-part-upload.mjs";
import { finishBoundZeroPart } from "./resume-zero-part-live.mjs";
import { verifyInstalledScanFence } from "./confirm-scan-cutover.mjs";
import { candidateConfiguration } from "./release-candidate-config.mjs";

export function verifyEndedResume(checkpoint, sourceSha, run = execFileSync) {
  const value = JSON.parse(
    run(
      "gh",
      [
        "run",
        "view",
        checkpoint.zeroPartResumeRunId,
        "--repo",
        "provestx/unnc-year1",
        "--json",
        "status,conclusion,headSha,event,workflowName",
      ],
      { encoding: "utf8", timeout: 30000 },
    ),
  );
  if (
    value.status !== "completed" ||
    !["failure", "timed_out", "cancelled"].includes(value.conclusion) ||
    value.event !== "workflow_dispatch" ||
    value.workflowName !== "Publish site" ||
    (checkpoint.workerRepair && value.headSha !== checkpoint.sourceSha)
  )
    throw Error("Prior resume outcome unconfirmed");
  verifyCutoverRecoverySource(checkpoint.sourceSha, value.headSha);
  verifyCutoverRecoverySource(value.headSha, sourceSha);
}

export async function upgradeZeroPartLive({
  checkpoint,
  sourceSha,
  runId,
  leaseOwner,
  assertLease,
  query,
  verifyBackup,
  verifyEnded = verifyEndedLiveRun,
  verifyResume = verifyEndedResume,
  verifyCompatible = verifyCutoverRecoverySource,
  readActive = readActiveVersion,
  readCandidate = readUploadedCandidate,
  upload = uploadRetained,
  select = selectVersion,
  rebind = rebindZeroPartUpload,
  finish = finishBoundZeroPart,
  verifyFence = verifyInstalledScanFence,
  makeRoute = createLiveWriteRouteAssertion,
  buildDir = "dist",
  reuseUnstarted = false,
  reusePublished = false,
} = {}) {
  if (
    checkpoint?.phase !== "activation-live-unverified" ||
    (reuseUnstarted && reusePublished) ||
    !/^[1-9][0-9]*$/.test(checkpoint.zeroPartResumeRunId ?? "") ||
    (checkpoint.workerRepair !== undefined &&
      (checkpoint.workerRepair.phase !== "selected" ||
        checkpoint.workerRepair.runId !== checkpoint.zeroPartResumeRunId ||
        checkpoint.workerRepair.sourceSha !== checkpoint.sourceSha ||
        checkpoint.workerRepair.candidateVersionId !==
          checkpoint.activationVersionId)) ||
    !/^[a-f0-9]{40}$/.test(sourceSha ?? "") ||
    checkpoint.sourceSha === sourceSha ||
    !/^[1-9][0-9]*$/.test(runId ?? "") ||
    typeof assertLease !== "function" ||
    typeof query !== "function" ||
    typeof verifyBackup !== "function"
  )
    throw Error("Replacement authority unavailable");
  await assertLease();
  if (checkpoint.workerRepair === undefined) await verifyEnded(checkpoint);
  await verifyResume(checkpoint, sourceSha);
  await verifyCompatible(checkpoint.sourceSha, sourceSha);
  await verifyBackup();
  if (!(await verifyFence({ query }))) throw Error("Scan fence unconfirmed");
  const oldRoute = makeRoute({
    sourceSha: checkpoint.sourceSha,
    candidateVersionId: checkpoint.activationVersionId,
    assertLease,
    readActive,
  });
  const assertOld = () =>
    oldRoute({
      sourceSha: checkpoint.sourceSha,
      candidateVersionId: checkpoint.activationVersionId,
    });
  await assertOld();
  const active = await readActive();
  if (active.id !== checkpoint.activationVersionId)
    throw Error("Active Worker changed");
  const replacement = {
    sourceSha,
    candidateVersionId: randomUUID(),
    previousResumeRunId: checkpoint.zeroPartResumeRunId,
    ...(reusePublished
      ? { published: true }
      : reuseUnstarted
        ? { unstarted: true }
        : { newOperationId: randomUUID() }),
  };
  const check = (current, candidateVersionId) =>
    rebind({
      checkpoint: current,
      owner: leaseOwner,
      recoveryRunId: runId,
      replacement: { ...replacement, candidateVersionId },
      assertLease,
      query,
      checkOnly: true,
    });
  await check(checkpoint, replacement.candidateVersionId);
  let state = checkpoint;
  const journal = async (phase, candidateVersionId) => {
    const next = {
      ...state,
      workerRepair: {
        phase,
        runId,
        sourceSha,
        previousVersionId: checkpoint.activationVersionId,
        ...(checkpoint.workerRepair
          ? { priorRepair: checkpoint.workerRepair }
          : {}),
        ...(candidateVersionId ? { candidateVersionId } : {}),
      },
    };
    try {
      await query(
        "UPDATE task_sync_state SET payload=? WHERE id='release:large-container-provision:v1' AND payload=? AND EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER)) AND EXISTS(SELECT 1 FROM task_sync_state WHERE id='site:maintenance' AND json_valid(payload) AND json_extract(payload,'$.enabled')=1)",
        [JSON.stringify(next), JSON.stringify(state), leaseOwner],
      );
    } catch {
      /* resolve exact result */
    }
    const result = await query(
      "SELECT payload FROM task_sync_state WHERE id='release:large-container-provision:v1'",
      [],
    );
    if (
      result?.results?.length !== 1 ||
      result.results[0].payload !== JSON.stringify(next)
    )
      throw Error("Replacement journal unconfirmed; do not resend");
    state = next;
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zero-part-replacement-"));
  try {
    fs.cpSync(path.join(buildDir, "server"), path.join(dir, "server"), {
      recursive: true,
    });
    fs.cpSync(path.join(buildDir, "client"), path.join(dir, "client"), {
      recursive: true,
    });
    const candidateId = await upload({
      active,
      sha: sourceSha,
      configPath: path.join(dir, "server/wrangler.json"),
      preserveMaintenance: true,
      onUploadStarted: () => journal("upload-starting"),
      onUploaded: (id) => journal("uploaded", id),
      onUploadRejected: () => journal("upload-rejected"),
    });
    const candidate = await readCandidate(candidateId);
    const b = candidate?.resources?.bindings;
    if (
      !candidateConfiguration(active.version, candidate, {
        preserveMaintenance: true,
      }).valid ||
      candidate?.annotations?.["workers/message"] !==
        `UNNC Study 1.1 ${sourceSha}` ||
      !Array.isArray(b) ||
      [
        "LARGE_UPLOADS_ENABLED",
        "LARGE_OFFICE_UPLOADS_ENABLED",
        "LARGE_IMAGE_UPLOADS_ENABLED",
        "LARGE_RANGE_UPLOADS_ENABLED",
      ].some(
        (name) =>
          !b.some(
            (x) =>
              x.name === name && x.type === "plain_text" && x.text === "true",
          ),
      ) ||
      !b.some(
        (x) =>
          x.name === "WORKER_VERSION_METADATA" && x.type === "version_metadata",
      ) ||
      !b.some((x) => x.name === "RANGE_BROWSER" && x.type === "browser")
    )
      throw Error("Replacement candidate differs");
    await assertOld();
    await check(state, candidateId);
    await journal("selection-starting", candidateId);
    try {
      await select(candidateId, releaseConfig(dir));
    } catch {
      /* only a confirmed readback can resolve an uncertain selection */
    }
    const selected = await readActive();
    if (
      selected.id !== candidateId ||
      !isDeepStrictEqual(selected.version.resources, candidate.resources)
    )
      throw Error("Replacement selection unconfirmed; do not resend");
    const newRoute = makeRoute({
      sourceSha,
      candidateVersionId: candidateId,
      assertLease,
      readActive,
    });
    await newRoute({ sourceSha, candidateVersionId: candidateId });
    await journal("selected", candidateId);
    const beforeRebind = state;
    const bound = await rebind({
      checkpoint: state,
      owner: leaseOwner,
      recoveryRunId: runId,
      replacement: { ...replacement, candidateVersionId: candidateId },
      assertLease,
      query,
    });
    return await finish({
      checkpoint: beforeRebind,
      bound,
      runId,
      leaseOwner,
      assertLease,
      query,
      makeRoute,
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
