import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { d1 } from "../../cloud-backup/cloud-api.mjs";
import { lease } from "../../cloud-backup/lease.mjs";
import { requireDispatch, releaseConfig } from "./release-backup.mjs";
import { stageLargeContainerImages } from "./stage-large-container-images.mjs";
import {
  uploadLargeWorkerInCoordinatedRelease,
  createLargeContainerApplications,
  verifyLargeContainerApplications,
} from "./large-release-cloudflare-adapter.mjs";
import {
  readActiveVersion,
  readUploadedCandidate,
  selectVersion,
} from "./release-retained-upload.mjs";
import { compareLargeUploadBindingTransition } from "./large-upload-resource-check.mjs";
import { runLargePrivateHealth } from "./run-large-private-health.mjs";
import { largeReleaseCheckpointKey } from "./large-release-interlock.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const checkpointKey = largeReleaseCheckpointKey;
const sourcePattern = /^[a-f0-9]{40}$/;
const safeProvisionErrors = new Set([
  "Worker metadata unavailable",
  "Durable Object migration tag unavailable",
  "Worker baseline not confirmed",
  "Worker baseline changed before upload",
  "Exact active/latest version and previously observed migration tag required",
  "Existing binding or class conflicts with large upload candidate",
  "Large upload switches must be explicitly off or absent",
  "Prepared Worker metadata changed before upload",
  "Worker upload outcome unconfirmed",
  "Uploaded Worker bindings did not read back; do not select traffic",
]);

// Never print request bodies, binding values, tokens or provider error text.
export function safeProvisionFailure(error) {
  const result = { event: "large-provision-failure" };
  if (safeProvisionErrors.has(error?.message)) result.reason = error.message;
  if (
    Number.isInteger(error?.httpStatus) &&
    error.httpStatus >= 400 &&
    error.httpStatus <= 599
  )
    result.httpStatus = error.httpStatus;
  if (Array.isArray(error?.serviceCodes)) {
    const codes = error.serviceCodes.filter(
      (code) => Number.isSafeInteger(code) && code > 0 && code <= 999999,
    );
    if (codes.length) result.serviceCodes = codes.slice(0, 8);
  }
  return result;
}
const leaseCondition =
  "EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))";

// The existing state table gives every external write a durable intent. A row
// from any earlier attempt blocks all reruns until an operator reconciles it.
export function durableLargeCheckpoint({ query = d1, owner, sha, runId }) {
  let current;
  const write = async (next, initial = false) => {
    const payload = JSON.stringify(next);
    const sql = initial
      ? `INSERT INTO task_sync_state(id,payload) SELECT ?,? WHERE ${leaseCondition} ON CONFLICT(id) DO NOTHING`
      : `UPDATE task_sync_state SET payload=? WHERE id=? AND payload=? AND ${leaseCondition}`;
    const params = initial
      ? [checkpointKey, payload, owner]
      : [payload, checkpointKey, current, owner];
    await query(sql, params);
    const row = await query("SELECT payload FROM task_sync_state WHERE id=?", [
      checkpointKey,
    ]);
    if (row?.results?.length !== 1 || row.results[0].payload !== payload)
      throw Error("Large provisioning checkpoint unavailable or changed");
    current = payload;
  };
  return {
    async start() {
      await write({ sourceSha: sha, runId, owner, phase: "started" }, true);
    },
    state() {
      if (!current) throw Error("Large provisioning checkpoint not started");
      return JSON.parse(current);
    },
    async update(update) {
      if (!current) throw Error("Large provisioning checkpoint not started");
      await write({ ...JSON.parse(current), ...update });
    },
  };
}

export async function verifyMain(sha, env, request = fetch) {
  const response = await request(
    "https://api.github.com/repos/provestx/unnc-year1/git/ref/heads/main",
    {
      headers: {
        Authorization: `Bearer ${env.GH_TOKEN}`,
        Accept: "application/vnd.github+json",
      },
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    },
  );
  if (!response.ok || (await response.json())?.object?.sha !== sha)
    throw Error("Remote main changed or cannot be verified");
}

export async function runLargeProvisionRelease({
  env = process.env,
  query = d1,
  lock = lease,
  checkout = () =>
    execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  verifySource = (sha) => verifyMain(sha, env),
  stage = stageLargeContainerImages,
  upload = uploadLargeWorkerInCoordinatedRelease,
  create = createLargeContainerApplications,
  active = readActiveVersion,
  candidate = readUploadedCandidate,
  verifyApps = verifyLargeContainerApplications,
  select = selectVersion,
  health = runLargePrivateHealth,
} = {}) {
  requireDispatch(env);
  const sha = env.GITHUB_SHA;
  if (
    !sourcePattern.test(sha ?? "") ||
    checkout() !== sha ||
    !/^[1-9][0-9]*$/.test(env.GITHUB_RUN_ID ?? "") ||
    env.GITHUB_RUN_ATTEMPT !== "1" ||
    !env.GH_TOKEN
  )
    throw Error("Exact first-run source required");
  await verifySource(sha);
  const owner = `large-provision:${randomUUID()}`;
  const acquired = await lock("acquire", owner);
  if (!acquired.held)
    throw Error("Another production operation holds the study lease");
  const checkpoint = durableLargeCheckpoint({
    query,
    owner,
    sha,
    runId: env.GITHUB_RUN_ID,
  });
  const assertLease = () => lock("assert", owner);
  const runtimeEnv = {
    ...env,
    UNNC_LEASE_OWNER: owner,
    EXPECTED_RELEASE_SHA: sha,
  };
  let directory;
  try {
    await checkpoint.start();
    const images = await stage({
      env: runtimeEnv,
      collectDigests: true,
      assertLease,
      checkpoint: checkpoint.update,
    });
    if (
      images.sourceSha !== sha ||
      !images.images ||
      images.featureSwitchChanged !== false
    )
      throw Error("Image staging unconfirmed");
    await checkpoint.update({ phase: "images-staged", images: images.images });
    const result = await upload({
      sha,
      env: runtimeEnv,
      verifySource,
      checkpoint: checkpoint.update,
    });
    if (
      !result?.candidateVersionId ||
      result.featureEnabled !== false ||
      result.trafficSelected !== false
    )
      throw Error("Closed Worker upload unconfirmed");
    const before = await active();
    const version = await candidate(result.candidateVersionId);
    if (
      before.id !== checkpoint.state().activeVersionId ||
      version.annotations?.["workers/message"] !== `UNNC Study 1.1 ${sha}`
    )
      throw Error("Active baseline or candidate source changed");
    const originalAssets = before.version.resources?.script_runtime?.assets;
    const candidateAssets = version.resources?.script_runtime?.assets;
    const retained = (assets) =>
      Object.fromEntries(
        Object.entries(assets).filter(
          ([key]) =>
            !["run_worker_first", "raw_run_worker_first"].includes(key),
        ),
      );
    if (
      !originalAssets ||
      !candidateAssets ||
      !isDeepStrictEqual(retained(originalAssets), retained(candidateAssets)) ||
      !(
        candidateAssets.run_worker_first === true ||
        candidateAssets.raw_run_worker_first === true
      )
    )
      throw Error("Candidate did not preserve private assets and routing");
    const comparison = compareLargeUploadBindingTransition(
      before.version,
      version,
    );
    if (
      !comparison.noUnexpectedAdditions ||
      !comparison.existingNamesAndTypesRetained ||
      !comparison.knownResourceCoordinatesRetained ||
      !comparison.bindingsReady ||
      !comparison.switchesDisabled
    )
      throw Error("Closed candidate binding verification failed");
    const apps = await create({
      env: runtimeEnv,
      version,
      images: images.images,
      assertLease,
      checkpoint: checkpoint.update,
    });
    if (
      !Array.isArray(apps?.applications) ||
      apps.applications.length !== 3 ||
      apps.featureEnabled !== false
    )
      throw Error("Container applications unconfirmed");
    await checkpoint.update({
      phase: "container-applications-verified",
      applications: apps.applications,
    });
    await verifyApps({
      version,
      images: images.images,
      applications: apps.applications,
    });
    await verifySource(sha);
    await assertLease();
    const latest = await active();
    if (latest.id !== before.id)
      throw Error("Active Worker changed before selection");
    await checkpoint.update({ phase: "closed-selection-starting" });
    directory = fs.mkdtempSync(path.join(os.tmpdir(), "large-release-select-"));
    try {
      await select(result.candidateVersionId, releaseConfig(directory));
    } catch {
      /* Readback determines whether selection happened. */
    }
    const selected = await active();
    if (selected.id !== result.candidateVersionId)
      throw Error("Closed selection outcome unconfirmed");
    await checkpoint.update({ phase: "closed-candidate-selected" });
    await assertLease();
    await checkpoint.update({ phase: "container-health-starting" });
    let ready;
    try {
      ready = await health();
      if (
        ready?.allPrivateContainersReady !== true ||
        ready.uploadEnabled !== false ||
        ready.fullUploadVerified !== false
      )
        throw Error("Private container readiness unconfirmed");
    } catch (error) {
      // The closed candidate may already serve traffic. Do not automatically
      // roll back; persist both version IDs and block ordinary releases until
      // an authorized operator checks the active version and reconciles it.
      await checkpoint.update({ phase: "container-health-failed" });
      throw error;
    }
    await assertLease();
    if ((await active()).id !== result.candidateVersionId)
      throw Error("Active Worker changed during health check");
    await checkpoint.update({ phase: "container-health-verified" });
    return {
      containerHealthVerified: true,
      featureEnabled: false,
      migration0024Verified: false,
      fullUploadVerified: false,
    };
  } finally {
    if (directory) fs.rmSync(directory, { recursive: true, force: true });
    await lock("release", owner);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    console.log(JSON.stringify(await runLargeProvisionRelease()));
  } catch (error) {
    console.error(JSON.stringify(safeProvisionFailure(error)));
    console.error(
      "Large provisioning stopped or has an uncertain outcome. The closed candidate may serve traffic. Inspect the durable checkpoint, active and previous version, and applications. If the same candidate and source are active, the large-health workflow can recheck readiness and reconcile; otherwise stop for operator review. Do not delete the checkpoint or retry provisioning blindly. Ordinary deployment stays blocked; no automatic rollback was attempted.",
    );
    process.exitCode = 1;
  }
}
