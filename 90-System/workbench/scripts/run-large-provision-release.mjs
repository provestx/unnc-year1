import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { d1 } from "../../cloud-backup/cloud-api.mjs";
import { lease } from "../../cloud-backup/lease.mjs";
import { requireDispatch, releaseConfig, wrangler } from "./release-backup.mjs";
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
import {
  largeReleaseCheckpointKey,
  assertNoUnfinishedLargeRelease,
} from "./large-release-interlock.mjs";
import { largeReleaseCloudflareAdapter } from "./large-release-cloudflare-adapter.mjs";
import { coordinateOfficialLargeMigration } from "./coordinate-large-official-migration.mjs";
import { verifyScanCutoverBackup } from "./record-scan-cutover-evidence.mjs";
import {
  verifyLargeRegistryImages,
  verifyLargeRegistryImagesWithTemporaryRead,
  issueTemporaryRegistryRead,
} from "./verify-large-registry-images.mjs";
import { verifyLegacyUploadContract } from "./verify-legacy-upload-contract.mjs";
import { verifyLargeApplicationNamesAvailable } from "./large-container-inventory.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const checkpointKey = largeReleaseCheckpointKey;
const sourcePattern = /^[a-f0-9]{40}$/;
const leaseCondition =
  "EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))";

// The existing state table gives every external write a durable intent. A row
// from any earlier attempt blocks all reruns until an operator reconciles it.
export function durableLargeCheckpoint({ query = d1, owner, sha, runId }) {
  let current;
  const write = async (next, initial = false, requireMaintenance = false) => {
    const payload = JSON.stringify(next);
    const sql = initial
      ? `INSERT INTO task_sync_state(id,payload) SELECT ?,? WHERE ${leaseCondition} ON CONFLICT(id) DO NOTHING`
      : `UPDATE task_sync_state SET payload=? WHERE id=? AND payload=? AND ${leaseCondition}${requireMaintenance ? " AND EXISTS(SELECT 1 FROM task_sync_state WHERE id='site:maintenance' AND CASE WHEN json_valid(payload) THEN json_extract(payload,'$.enabled')=1 ELSE 0 END)" : ""}`;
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
    async recoverUnknown({
      expectedRunId,
      expectedActiveVersion,
      readState,
      verifyLegacy,
      verifyImages,
      verifyContainers,
      verifyBackup,
      verifySource,
      assertMaintenance,
    }) {
      const row = await query(
        "SELECT payload FROM task_sync_state WHERE id=?",
        [checkpointKey],
      );
      if (row.results?.length !== 1)
        throw Error("Unknown upload checkpoint unavailable");
      const original = row.results[0].payload;
      let prior;
      try {
        prior = JSON.parse(original);
      } catch {
        throw Error("Unknown upload checkpoint invalid");
      }
      const isResumption =
        prior.phase === "images-staged" &&
        prior.sourceSha === sha &&
        prior.recoveredUnknownUpload?.outcome === "unknown" &&
        prior.recoveredUnknownUpload?.decision ===
          "user-approved-distinct-official-migration";
      const unknown = isResumption
        ? prior.recoveredUnknownUpload.checkpoint
        : prior;
      const attempts = isResumption ? (prior.recoveryAttempts ?? []) : [];
      if (
        !Array.isArray(attempts) ||
        attempts.length >= 20 ||
        (isResumption &&
          (prior.runId === runId ||
            prior.owner === owner ||
            !/^[1-9][0-9]*$/.test(prior.runId ?? "") ||
            !/^[a-zA-Z0-9_:.-]{1,120}$/.test(prior.owner ?? "")))
      )
        throw Error("Recovery history requires reconciliation");
      if (
        unknown?.phase !== "upload-starting" ||
        unknown.runId !== expectedRunId ||
        unknown.activeVersionId !== expectedActiveVersion ||
        !/^[1-9][0-9]*$/.test(expectedRunId ?? "") ||
        !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(
          expectedActiveVersion ?? "",
        ) ||
        !unknown.images ||
        Object.keys(unknown.images).sort().join(",") !== "image,office,pdf" ||
        (isResumption &&
          (!isDeepStrictEqual(prior.images, unknown.images) ||
            prior.recoveredUnknownUpload.priorRunId !== expectedRunId ||
            prior.recoveredUnknownUpload.priorActiveVersionId !==
              expectedActiveVersion))
      )
        throw Error("Unknown upload checkpoint does not match");
      await verifySource(sha);
      await assertMaintenance();
      await verifyBackup();
      if (
        (await verifyLegacy(unknown.sourceSha, sha)) !== true ||
        (await verifyImages(unknown.images)) !== true ||
        (await verifyContainers()) !== true
      )
        throw Error("Unknown upload compatibility not established");
      const first = await readState();
      if (
        first.active?.id !== expectedActiveVersion ||
        first.latestVersionId !== expectedActiveVersion ||
        typeof first.migrationTag !== "string" ||
        !first.migrationTag ||
        first.migrationTag === "v4-large-image" ||
        (isResumption &&
          prior.recoveredUnknownUpload.priorMigrationTag !== first.migrationTag)
      )
        throw Error("Unknown upload baseline changed");
      await verifySource(sha);
      await assertMaintenance();
      await verifyBackup();
      const second = await readState();
      if (
        second.active?.id !== first.active.id ||
        second.latestVersionId !== first.latestVersionId ||
        second.migrationTag !== first.migrationTag ||
        !isDeepStrictEqual(
          second.active.version?.resources,
          first.active.version?.resources,
        )
      )
        throw Error("Unknown upload baseline changed");
      current = original;
      await write(
        {
          sourceSha: sha,
          runId,
          owner,
          phase: "images-staged",
          images: unknown.images,
          ...(isResumption
            ? {
                recoveryAttempts: [
                  ...attempts,
                  {
                    runId: prior.runId,
                    owner: prior.owner,
                    phase: prior.phase,
                  },
                ],
              }
            : {}),
          recoveredUnknownUpload: {
            checkpoint: unknown,
            priorRunId: expectedRunId,
            priorActiveVersionId: expectedActiveVersion,
            priorMigrationTag: first.migrationTag,
            outcome: "unknown",
            decision: "user-approved-distinct-official-migration",
            observedAt: new Date().toISOString(),
          },
        },
        false,
        true,
      );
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
  officialMigrate = coordinateOfficialLargeMigration,
  verifyBackup = verifyScanCutoverBackup,
  verifyImages = verifyLargeRegistryImages,
  verifyContainers = verifyLargeApplicationNamesAvailable,
  officialReadState,
  verifyLegacy = verifyLegacyUploadContract,
  verifyRecoveryImages,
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
  const official = env.OFFICIAL_DO_MIGRATION_ENABLED === "true";
  const owner = official
    ? env.UNNC_LEASE_OWNER
    : `large-provision:${randomUUID()}`;
  if (
    official &&
    (!/^[a-zA-Z0-9_:.-]{1,120}$/.test(owner ?? "") ||
      !/^[1-9][0-9]*$/.test(env.RELEASE_BACKUP_ARTIFACT_ID ?? ""))
  )
    throw Error("Official migration backup authority unavailable");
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
    const assertMaintenance = async () => {
      const result = await query(
        "SELECT payload FROM task_sync_state WHERE id='site:maintenance'",
      );
      let value;
      try {
        value = JSON.parse(result.results?.[0]?.payload ?? "null");
      } catch {
        /* closed below */
      }
      if (value?.enabled !== true) throw Error("Site maintenance unconfirmed");
    };
    const checkBackup = () =>
      verifyBackup({
        env: runtimeEnv,
        directory: env.RELEASE_BACKUP_DIR,
        artifactId: env.RELEASE_BACKUP_ARTIFACT_ID,
        lock,
      });
    const recovery = official && env.RECOVER_UNKNOWN_UPLOAD === "true";
    const readState =
      officialReadState ??
      (official
        ? largeReleaseCloudflareAdapter({
            env: runtimeEnv,
            checkpoint: checkpoint.update,
            verifySource,
          }).readState
        : undefined);
    let images, recoveryImageCheck;
    if (official) {
      if (!recovery) await assertNoUnfinishedLargeRelease({ query });
      await assertLease();
      await assertMaintenance();
      await checkBackup();
    }
    if (recovery) {
      recoveryImageCheck =
        verifyRecoveryImages ??
        ((refs) =>
          verifyLargeRegistryImagesWithTemporaryRead(refs, {
            issue: () => issueTemporaryRegistryRead({ runWrangler: wrangler }),
          }));
      await checkpoint.recoverUnknown({
        expectedRunId: env.FAILED_PROVISION_RUN_ID,
        expectedActiveVersion: env.EXPECTED_ACTIVE_VERSION,
        readState,
        verifyLegacy,
        verifyImages: recoveryImageCheck,
        verifyContainers,
        verifyBackup: checkBackup,
        verifySource,
        assertMaintenance,
      });
      images = {
        sourceSha: sha,
        images: checkpoint.state().images,
        featureSwitchChanged: false,
      };
    } else {
      await checkpoint.start();
      images = await stage({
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
      await checkpoint.update({
        phase: "images-staged",
        images: images.images,
      });
    }
    const result = official
      ? await officialMigrate({
          env: runtimeEnv,
          sha,
          checkpoint,
          assertLease,
          verifySource,
          assertMaintenance,
          verifyImages: recovery ? recoveryImageCheck : verifyImages,
          verifyContainers,
          verifyBackup: checkBackup,
          readState,
        })
      : await upload({
          sha,
          env: runtimeEnv,
          verifySource,
          checkpoint: checkpoint.update,
        });
    if (
      !result?.candidateVersionId ||
      result.featureEnabled !== false ||
      result.trafficSelected !== official
    )
      throw Error("Closed Worker deployment unconfirmed");
    const before = official ? result.previousActive : await active();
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
    if (latest.id !== (official ? result.candidateVersionId : before.id))
      throw Error("Active Worker changed before selection");
    if (!official) {
      await checkpoint.update({ phase: "closed-selection-starting" });
      directory = fs.mkdtempSync(
        path.join(os.tmpdir(), "large-release-select-"),
      );
      try {
        await select(result.candidateVersionId, releaseConfig(directory));
      } catch {
        /* Readback determines whether selection happened. */
      }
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
  } catch {
    console.error(
      "Large provisioning stopped or has an uncertain outcome. The closed candidate may serve traffic. Inspect the durable checkpoint, active and previous version, and applications. If the same candidate and source are active, the large-health workflow can recheck readiness and reconcile; otherwise stop for operator review. Do not delete the checkpoint or retry provisioning blindly. Ordinary deployment stays blocked; no automatic rollback was attempted.",
    );
    process.exitCode = 1;
  }
}
