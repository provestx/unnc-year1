import { randomUUID, createHash } from "node:crypto";
import {
  releasePhase,
  SafeReleaseDiagnostic,
} from "./release-safe-diagnostics.mjs";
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
import {
  verifyLargeApplicationNamesAvailable,
  verifyEmptyLargeApplicationInventory,
} from "./large-container-inventory.mjs";
import { prepareContainerApplicationRequests } from "./large-container-application-candidate.mjs";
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
    async recoverRejectedContainer({ expectedRunId, verifyFailure, check }) {
      const row = await query(
        "SELECT payload FROM task_sync_state WHERE id=?",
        [checkpointKey],
      );
      if (row?.results?.length !== 1)
        throw Error("Recovery checkpoint unavailable");
      const original = row.results[0].payload;
      let prior;
      try {
        prior = JSON.parse(original);
      } catch {
        throw Error("Recovery checkpoint invalid");
      }
      const repeated = prior?.phase === "container-create-rejected";
      const previousRecovery = prior?.rejectedContainerRecovery;
      if (
        repeated &&
        (prior.httpStatus !== 400 ||
          !isDeepStrictEqual(prior.providerCodes, [1607]) ||
          previousRecovery?.status !== 400 ||
          previousRecovery.additionalRetry === true ||
          previousRecovery.recoveryRunId !== prior.runId ||
          !sourcePattern.test(previousRecovery.recoverySourceSha ?? "") ||
          previousRecovery.reconstructedRequestSha256 !== prior.requestSha256 ||
          previousRecovery.originalRequestHashRecorded !==
            (previousRecovery.priorCheckpoint?.requestSha256 !== undefined) ||
          previousRecovery.requestEvidenceMethod !==
            (previousRecovery.priorCheckpoint?.requestSha256 === undefined
              ? "legacy-source-reconstruction"
              : "recorded-hash") ||
          (previousRecovery.priorCheckpoint?.requestSha256 !== undefined &&
            previousRecovery.priorCheckpoint.requestSha256 !==
              prior.requestSha256) ||
          previousRecovery.priorCheckpoint?.phase !==
            "container-create-starting" ||
          previousRecovery.priorCheckpoint?.kind !== "pdf" ||
          previousRecovery.priorCheckpoint?.name !== "unnc-study-large-pdf" ||
          previousRecovery.priorCheckpoint?.sourceSha !== prior.sourceSha ||
          previousRecovery.priorCheckpoint?.candidateVersionId !==
            prior.candidateVersionId)
      )
        throw Error("Prior rejected creation cannot be resumed");
      if (
        !["container-create-starting", "container-create-rejected"].includes(
          prior?.phase,
        ) ||
        prior.kind !== "pdf" ||
        prior.name !== "unnc-study-large-pdf" ||
        (prior.requestSha256 !== undefined &&
          !/^[a-f0-9]{64}$/.test(prior.requestSha256)) ||
        prior.runId !== expectedRunId ||
        !/^[1-9][0-9]*$/.test(expectedRunId ?? "") ||
        expectedRunId === runId ||
        !sourcePattern.test(prior.sourceSha ?? "") ||
        !prior.images ||
        !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(
          prior.candidateVersionId ?? "",
        ) ||
        typeof verifyFailure !== "function" ||
        typeof check !== "function"
      )
        throw Error("Rejected creation checkpoint mismatch");
      await verifyFailure(prior);
      const requestEvidence = await check(prior);
      if (
        !requestEvidence ||
        !/^[a-f0-9]{64}$/.test(
          requestEvidence.reconstructedRequestSha256 ?? "",
        ) ||
        requestEvidence.originalRequestHashRecorded !==
          (prior.requestSha256 !== undefined) ||
        requestEvidence.requestEvidenceMethod !==
          (prior.requestSha256 === undefined
            ? "legacy-source-reconstruction"
            : "recorded-hash") ||
        (prior.requestSha256 !== undefined &&
          prior.requestSha256 !== requestEvidence.reconstructedRequestSha256)
      )
        throw Error("Recovery request evidence unavailable");
      current = original;
      await write(
        {
          ...prior,
          owner,
          runId,
          phase: "container-recovery-authorized",
          rejectedContainerRecovery: {
            priorCheckpoint: repeated
              ? previousRecovery.priorCheckpoint
              : prior,
            status: 400,
            ...(repeated
              ? {
                  reconstructedRequestSha256:
                    previousRecovery.reconstructedRequestSha256,
                  originalRequestHashRecorded:
                    previousRecovery.originalRequestHashRecorded,
                  requestEvidenceMethod: previousRecovery.requestEvidenceMethod,
                  previousRejectedCheckpoint: prior,
                  additionalRetry: true,
                }
              : requestEvidence),
            recoveryRunId: runId,
            recoverySourceSha: sha,
            observedAt: new Date().toISOString(),
          },
        },
        false,
        true,
      );
      return prior;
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
      const row = await releasePhase("checkpoint-read", async () => {
        const result = await query(
          "SELECT payload FROM task_sync_state WHERE id=?",
          [checkpointKey],
        );
        if (result.results?.length !== 1)
          throw Error("Unknown upload checkpoint unavailable");
        return result;
      });
      const original = row.results[0].payload;
      const { prior, isResumption, unknown, attempts } = await releasePhase(
        "checkpoint-validate",
        async () => {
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
            Object.keys(unknown.images).sort().join(",") !==
              "image,office,pdf" ||
            (isResumption &&
              (!isDeepStrictEqual(prior.images, unknown.images) ||
                prior.recoveredUnknownUpload.priorRunId !== expectedRunId ||
                prior.recoveredUnknownUpload.priorActiveVersionId !==
                  expectedActiveVersion))
          )
            throw Error("Unknown upload checkpoint does not match");
          return { prior, isResumption, unknown, attempts };
        },
      );
      await releasePhase("source", () => verifySource(sha));
      await releasePhase("maintenance", assertMaintenance);
      await releasePhase("backup", verifyBackup);
      await releasePhase("legacy-contract", async () => {
        if ((await verifyLegacy(unknown.sourceSha, sha)) !== true)
          throw Error("Unknown upload compatibility not established");
      });
      await releasePhase("image-verification", async () => {
        if ((await verifyImages(unknown.images)) !== true)
          throw Error("Image verification unconfirmed");
      });
      await releasePhase("container-inventory", async () => {
        if ((await verifyContainers()) !== true)
          throw Error("Container inventory unconfirmed");
      });
      const first = await releasePhase("baseline-read", async () => {
        const first = await readState();
        if (
          first.active?.id !== expectedActiveVersion ||
          first.latestVersionId !== expectedActiveVersion ||
          typeof first.migrationTag !== "string" ||
          !first.migrationTag ||
          first.migrationTag === "v4-large-image" ||
          (isResumption &&
            prior.recoveredUnknownUpload.priorMigrationTag !==
              first.migrationTag)
        )
          throw Error("Unknown upload baseline changed");
        return first;
      });
      await releasePhase("source", () => verifySource(sha));
      await releasePhase("maintenance", assertMaintenance);
      await releasePhase("backup", verifyBackup);
      await releasePhase("baseline-recheck", async () => {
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
      });
      current = original;
      await releasePhase("checkpoint-write", () =>
        write(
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
        ),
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

// The historical checkpoint predates persisted response codes. Bind the
// completed GitHub run's single failed creation phase to its recorded source.
export function verifyRejectedContainerRun(prior, { run = execFileSync } = {}) {
  let metadata, runDetails, log;
  try {
    metadata = JSON.parse(
      run(
        "gh",
        [
          "run",
          "view",
          prior.runId,
          "--repo",
          "provestx/unnc-year1",
          "--json",
          "status,conclusion,headSha,event,workflowName,jobs",
        ],
        { encoding: "utf8", timeout: 30000, maxBuffer: 2_000_000 },
      ),
    );
    runDetails = JSON.parse(
      run(
        "gh",
        ["api", `repos/provestx/unnc-year1/actions/runs/${prior.runId}`],
        { encoding: "utf8", timeout: 30000, maxBuffer: 2_000_000 },
      ),
    );
    log = run(
      "gh",
      [
        "run",
        "view",
        prior.runId,
        "--repo",
        "provestx/unnc-year1",
        "--log-failed",
      ],
      { encoding: "utf8", timeout: 30000, maxBuffer: 10_000_000 },
    );
  } catch {
    throw Error("Prior run evidence unavailable");
  }
  const job =
    metadata?.jobs?.filter((item) => item.name === "large-provision") ?? [];
  if (
    metadata?.status !== "completed" ||
    metadata.conclusion !== "failure" ||
    metadata.event !== "workflow_dispatch" ||
    metadata.workflowName !== "Publish site" ||
    metadata.headSha !==
      (prior.phase === "container-create-rejected"
        ? prior.rejectedContainerRecovery?.recoverySourceSha
        : prior.sourceSha) ||
    runDetails?.run_attempt !== 1 ||
    runDetails.head_sha !== metadata.headSha ||
    job.length !== 1 ||
    job[0].conclusion !== "failure"
  )
    throw Error("Prior run evidence mismatch");
  const lines = log
    .split("\n")
    .filter(
      (line) =>
        line.startsWith("large-provision\t") &&
        line.includes('"event":"release-step"') &&
        line.includes('"phase":"container-create"'),
    );
  if (
    lines.length !== 2 ||
    !lines[0].includes('"outcome":"started"') ||
    !lines[1].includes('"outcome":"failed","code":"PROVIDER_HTTP_400"')
  )
    throw Error("Prior container response unconfirmed");
  if (prior.phase === "container-create-rejected") {
    let data;
    try {
      data = JSON.parse(lines[1].slice(lines[1].indexOf("{")));
    } catch {
      throw Error("Prior container response unconfirmed");
    }
    if (!isDeepStrictEqual(data.providerCodes, [1607]))
      throw Error("Prior container error code unconfirmed");
  }
}

export function verifyContainerRecoveryInputs(oldSha, newSha) {
  try {
    execFileSync(
      "git",
      [
        "diff",
        "--quiet",
        oldSha,
        newSha,
        "--",
        "90-System/workbench/services",
        "90-System/workbench/lib",
        "90-System/workbench/package-lock.json",
        "90-System/workbench/scripts/large-container-application-candidate.mjs",
        "90-System/workbench/scripts/prepare-large-office-context.mjs",
        "90-System/workbench/scripts/prepare-large-image-context.mjs",
      ],
      { stdio: "ignore" },
    );
  } catch {
    throw Error("Recovery image or request inputs changed");
  }
}

// This recognizes the older create implementation, which saved the intent
// before serializing the fixed request and did not persist a request hash.
export function verifyLegacyContainerRequestCode(
  oldSha,
  { run = execFileSync } = {},
) {
  if (!sourcePattern.test(oldSha ?? "")) throw Error("Legacy source invalid");
  let source;
  try {
    source = run(
      "git",
      [
        "show",
        `${oldSha}:90-System/workbench/scripts/large-release-cloudflare-adapter.mjs`,
      ],
      { encoding: "utf8", maxBuffer: 1024 * 1024 },
    );
  } catch {
    throw Error("Legacy container source unavailable");
  }
  const expected = `const specs = prepareContainerApplicationRequests({ version, images });
  await assertLease();
  await assertAvailable(specs);
  const result = [];
  for (const { kind, request } of specs) {
    await assertLease();
    await checkpoint({
      phase: "container-create-starting",
      kind,
      name: request.name,
    });
    // No retry: response loss is uncertain and requires reconciliation.
    const created = await read("/containers/applications", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
    });`;
  if (source.includes("requestSha256") || source.split(expected).length !== 2)
    throw Error("Legacy container request contract unavailable");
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
  verifyEmptyContainers = verifyEmptyLargeApplicationInventory,
  officialReadState,
  verifyLegacy = verifyLegacyUploadContract,
  verifyRecoveryImages,
  verifyRejectedRun = verifyRejectedContainerRun,
  verifyContainerInputs = verifyContainerRecoveryInputs,
  verifyLegacyContainer = verifyLegacyContainerRequestCode,
} = {}) {
  const sha = env.GITHUB_SHA;
  await releasePhase("dispatch", async () => {
    requireDispatch(env);
    if (
      !sourcePattern.test(sha ?? "") ||
      checkout() !== sha ||
      !/^[1-9][0-9]*$/.test(env.GITHUB_RUN_ID ?? "") ||
      env.GITHUB_RUN_ATTEMPT !== "1" ||
      !env.GH_TOKEN
    )
      throw Error("Exact first-run source required");
  });
  await releasePhase("source", () => verifySource(sha));
  const official = env.OFFICIAL_DO_MIGRATION_ENABLED === "true";
  const owner = official
    ? env.UNNC_LEASE_OWNER
    : `large-provision:${randomUUID()}`;
  await releasePhase("dispatch", async () => {
    if (
      official &&
      (!/^[a-zA-Z0-9_:.-]{1,120}$/.test(owner ?? "") ||
        !/^[1-9][0-9]*$/.test(env.RELEASE_BACKUP_ARTIFACT_ID ?? ""))
    )
      throw Error("Official migration backup authority unavailable");
  });
  await releasePhase("lease", async () => {
    const acquired = await lock("acquire", owner);
    if (!acquired.held)
      throw Error("Another production operation holds the study lease");
  });
  const checkpoint = durableLargeCheckpoint({
    query,
    owner,
    sha,
    runId: env.GITHUB_RUN_ID,
  });
  const assertLease = () => releasePhase("lease", () => lock("assert", owner));
  const runtimeEnv = {
    ...env,
    UNNC_LEASE_OWNER: owner,
    EXPECTED_RELEASE_SHA: sha,
  };
  let directory;
  try {
    const assertMaintenance = () =>
      releasePhase("maintenance", async () => {
        const result = await query(
          "SELECT payload FROM task_sync_state WHERE id='site:maintenance'",
        );
        let value;
        try {
          value = JSON.parse(result.results?.[0]?.payload ?? "null");
        } catch {
          /* closed below */
        }
        if (value?.enabled !== true)
          throw Error("Site maintenance unconfirmed");
      });
    const checkBackup = () =>
      releasePhase("backup", () =>
        verifyBackup({
          env: runtimeEnv,
          directory: env.RELEASE_BACKUP_DIR,
          artifactId: env.RELEASE_BACKUP_ARTIFACT_ID,
          lock,
        }),
      );
    const recovery = official && env.RECOVER_UNKNOWN_UPLOAD === "true";
    const containerRecovery =
      official && env.RECOVER_REJECTED_CONTAINER === "true";
    if (recovery && containerRecovery)
      throw Error("Conflicting recovery modes");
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
      if (!recovery && !containerRecovery)
        await releasePhase("checkpoint-validate", () =>
          assertNoUnfinishedLargeRelease({ query }),
        );
      await assertLease();
      await assertMaintenance();
      await checkBackup();
    }
    let recoveredContainer;
    if (containerRecovery) {
      recoveryImageCheck =
        verifyRecoveryImages ??
        ((refs) =>
          verifyLargeRegistryImagesWithTemporaryRead(refs, {
            issue: () => issueTemporaryRegistryRead({ runWrangler: wrangler }),
          }));
      recoveredContainer = await checkpoint.recoverRejectedContainer({
        expectedRunId: env.FAILED_PROVISION_RUN_ID,
        verifyFailure: verifyRejectedRun,
        check: async (prior) => {
          await verifySource(sha);
          await assertLease();
          await assertMaintenance();
          await checkBackup();
          await verifyContainerInputs(prior.sourceSha, sha);
          if (prior.requestSha256 === undefined)
            await verifyLegacyContainer(prior.sourceSha);
          if (
            (await recoveryImageCheck(prior.images)) !== true ||
            (await verifyEmptyContainers()) !== true
          )
            throw Error("Recovery resources unavailable");
          const state = await readState();
          if (
            state.active?.id !== prior.candidateVersionId ||
            state.latestVersionId !== prior.candidateVersionId ||
            state.migrationTag !== "v4-large-image" ||
            state.active.version?.annotations?.["workers/message"] !==
              `UNNC Study 1.1 ${prior.sourceSha}`
          )
            throw Error("Recovery active version changed");
          const specs = prepareContainerApplicationRequests({
            version: state.active.version,
            images: prior.images,
          });
          const request = specs.find(
            (item) => item.kind === prior.kind,
          )?.request;
          if (!request) throw Error("Rejected container request unavailable");
          const reconstructedRequestSha256 = createHash("sha256")
            .update(JSON.stringify(request))
            .digest("hex");
          if (
            prior.requestSha256 !== undefined &&
            reconstructedRequestSha256 !== prior.requestSha256
          )
            throw Error("Rejected container request changed or unconfirmed");
          const checks = compareLargeUploadBindingTransition(
            await candidate(prior.activeVersionId),
            state.active.version,
          );
          if (
            !checks.noUnexpectedAdditions ||
            !checks.existingNamesAndTypesRetained ||
            !checks.knownResourceCoordinatesRetained ||
            !checks.bindingsReady ||
            !checks.switchesDisabled
          )
            throw Error("Recovery bindings unavailable");
          await assertMaintenance();
          await assertLease();
          const again = await readState();
          if (!isDeepStrictEqual(again, state))
            throw Error("Recovery baseline changed");
          return {
            reconstructedRequestSha256,
            originalRequestHashRecorded: prior.requestSha256 !== undefined,
            requestEvidenceMethod:
              prior.requestSha256 === undefined
                ? "legacy-source-reconstruction"
                : "recorded-hash",
          };
        },
      });
      images = {
        sourceSha: recoveredContainer.sourceSha,
        images: recoveredContainer.images,
        featureSwitchChanged: false,
      };
    } else if (recovery) {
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
      await releasePhase("checkpoint-write", () => checkpoint.start());
      images = await releasePhase("image-stage", () =>
        stage({
          env: runtimeEnv,
          collectDigests: true,
          assertLease,
          checkpoint: checkpoint.update,
        }),
      );
      await releasePhase("image-stage", async () => {
        if (
          images.sourceSha !== sha ||
          !images.images ||
          images.featureSwitchChanged !== false
        )
          throw Error("Image staging unconfirmed");
      });
      await releasePhase("checkpoint-write", () =>
        checkpoint.update({ phase: "images-staged", images: images.images }),
      );
    }
    const result = recoveredContainer
      ? {
          candidateVersionId: recoveredContainer.candidateVersionId,
          previousActive: {
            id: recoveredContainer.activeVersionId,
            version: await candidate(recoveredContainer.activeVersionId),
          },
          featureEnabled: false,
          trafficSelected: true,
        }
      : official
        ? await releasePhase("migration-prepare", () =>
            officialMigrate({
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
            }),
          )
        : await upload({
            sha,
            env: runtimeEnv,
            verifySource,
            checkpoint: checkpoint.update,
          });
    const { before, version } = await releasePhase(
      "migration-readback",
      async () => {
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
          version.annotations?.["workers/message"] !==
            `UNNC Study 1.1 ${recoveredContainer?.sourceSha ?? sha}`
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
          !isDeepStrictEqual(
            retained(originalAssets),
            retained(candidateAssets),
          ) ||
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
        return { before, version };
      },
    );
    if (recoveredContainer) {
      await assertLease();
      await assertMaintenance();
      const latest = await readState();
      if (
        latest.active?.id !== recoveredContainer.candidateVersionId ||
        latest.latestVersionId !== recoveredContainer.candidateVersionId ||
        latest.migrationTag !== "v4-large-image" ||
        !isDeepStrictEqual(latest.active.version.resources, version.resources)
      )
        throw Error("Recovery baseline changed before creation");
      if ((await verifyEmptyContainers()) !== true)
        throw Error("Recovery container inventory changed");
    }
    const apps = await releasePhase("container-create", () =>
      create({
        env: runtimeEnv,
        version,
        images: images.images,
        assertLease: recoveredContainer
          ? async () => {
              await assertLease();
              await assertMaintenance();
            }
          : assertLease,
        checkpoint: checkpoint.update,
      }),
    );
    await releasePhase("container-verify", async () => {
      if (
        !Array.isArray(apps?.applications) ||
        apps.applications.length !== 3 ||
        apps.featureEnabled !== false
      )
        throw Error("Container applications unconfirmed");
    });
    await releasePhase("checkpoint-write", () =>
      checkpoint.update({
        phase: "container-applications-verified",
        applications: apps.applications,
      }),
    );
    await releasePhase("container-verify", () =>
      verifyApps({
        version,
        images: images.images,
        applications: apps.applications,
      }),
    );
    await releasePhase("source", () => verifySource(sha));
    await assertLease();
    await releasePhase("baseline-recheck", async () => {
      const latest = await active();
      if (latest.id !== (official ? result.candidateVersionId : before.id))
        throw Error("Active Worker changed before selection");
    });
    if (!official) {
      await releasePhase("checkpoint-write", () =>
        checkpoint.update({ phase: "closed-selection-starting" }),
      );
      directory = fs.mkdtempSync(
        path.join(os.tmpdir(), "large-release-select-"),
      );
      try {
        await select(result.candidateVersionId, releaseConfig(directory));
      } catch {
        /* Readback determines whether selection happened. */
      }
    }
    await releasePhase("migration-readback", async () => {
      const selected = await active();
      if (selected.id !== result.candidateVersionId)
        throw Error("Closed selection outcome unconfirmed");
    });
    await releasePhase("checkpoint-write", () =>
      checkpoint.update({ phase: "closed-candidate-selected" }),
    );
    await assertLease();
    await releasePhase("checkpoint-write", () =>
      checkpoint.update({ phase: "container-health-starting" }),
    );
    let ready;
    try {
      ready = await releasePhase("health", async () => {
        const result = await health();
        if (
          result?.allPrivateContainersReady !== true ||
          result.uploadEnabled !== false ||
          result.fullUploadVerified !== false
        )
          throw Error("Private container readiness unconfirmed");
        return result;
      });
    } catch (error) {
      // The closed candidate may already serve traffic. Do not automatically
      // roll back; persist both version IDs and block ordinary releases until
      // an authorized operator checks the active version and reconciles it.
      await releasePhase("checkpoint-write", () =>
        checkpoint.update({ phase: "container-health-failed" }),
      );
      throw error;
    }
    await assertLease();
    await releasePhase("baseline-recheck", async () => {
      if ((await active()).id !== result.candidateVersionId)
        throw Error("Active Worker changed during health check");
    });
    await releasePhase("checkpoint-write", () =>
      checkpoint.update({ phase: "container-health-verified" }),
    );
    return {
      containerHealthVerified: true,
      featureEnabled: false,
      migration0024Verified: false,
      fullUploadVerified: false,
    };
  } finally {
    if (directory) fs.rmSync(directory, { recursive: true, force: true });
    await releasePhase("lease-release", () => lock("release", owner));
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    console.log(JSON.stringify(await runLargeProvisionRelease()));
  } catch (error) {
    if (error instanceof SafeReleaseDiagnostic)
      console.error(
        JSON.stringify({
          event: "release-stopped",
          phase: error.phase,
          code: error.code,
        }),
      );
    console.error(
      "Large provisioning stopped or has an uncertain outcome. The closed candidate may serve traffic. Inspect the durable checkpoint, active and previous version, and applications. If the same candidate and source are active, the large-health workflow can recheck readiness and reconcile; otherwise stop for operator review. Do not delete the checkpoint or retry provisioning blindly. Ordinary deployment stays blocked; no automatic rollback was attempted.",
    );
    process.exitCode = 1;
  }
}
