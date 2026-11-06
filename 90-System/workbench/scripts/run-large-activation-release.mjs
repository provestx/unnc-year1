// Coordinated activation. External writes are journaled before dispatch and
// are never retried automatically after an uncertain response.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { pathToFileURL } from "node:url";
import { d1 } from "../../cloud-backup/cloud-api.mjs";
import { lease } from "../../cloud-backup/lease.mjs";
import {
  cloudflare,
  requireDispatch,
  releaseConfig,
  workerName,
  productionOrigin,
} from "./release-backup.mjs";
import { verifyMain } from "./run-large-provision-release.mjs";
import { largeReleaseCheckpointKey } from "./large-release-interlock.mjs";
import { checkLargeActivation } from "./large-activation-preflight.mjs";
import { checkRangeActivationReadiness } from "./range-activation-readiness.mjs";
import {
  checkRangeActivation,
  assertRangeAcceptance,
} from "./range-activation-preflight.mjs";
import { runRangeBrowserAcceptance } from "./range-browser-acceptance.mjs";
import { verifyLocalRangeIntegration } from "./range-local-integration-evidence.mjs";
import { verifyRemoteReceipt } from "./range-remote-receipt.mjs";
import { reconcileLiveAcceptance } from "./reconcile-live-acceptance.mjs";
import { resumeZeroPartLive } from "./resume-zero-part-live.mjs";
import { upgradeZeroPartLive } from "./upgrade-zero-part-live.mjs";
import { verifyRuntimeOwnerCandidateAcceptance } from "./range-runtime-owner-acceptance.mjs";
import {
  serializeRangeActivation,
  validateRangeActivatedCandidate,
} from "./serialize-range-activation.mjs";
import { closedWorkerSource } from "./large-closed-source.mjs";
import { migrateLargeUploads } from "./large-upload-0024.mjs";
import { personalDatabase } from "./personal-release-workflow.mjs";
import { verifyLargeContainerApplications } from "./large-release-cloudflare-adapter.mjs";
import { runLargePrivateHealth } from "./run-large-private-health.mjs";
import {
  readActiveVersion,
  readUploadedCandidate,
  selectVersion,
  serializeRetained,
  stageZeroTrafficCandidate,
  readZeroTrafficCandidate,
} from "./release-retained-upload.mjs";
import {
  recordScanCutoverEvidence,
  verifyScanCutoverBackup,
} from "./record-scan-cutover-evidence.mjs";
import { confirmScanCutover } from "./confirm-scan-cutover.mjs";
import { serializeLargeActivation } from "./serialize-large-activation.mjs";
import {
  compareLargeUploadBindingTransition,
  inspectLargeUploadResourceBindings,
} from "./large-upload-resource-check.mjs";

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const flags = new Set([
  "LARGE_UPLOADS_ENABLED",
  "LARGE_OFFICE_UPLOADS_ENABLED",
  "LARGE_IMAGE_UPLOADS_ENABLED",
]);
// This adapter is available only when the publisher and the existing browser
// are on the same host. A hosted workflow without that session stays blocked.
export function runtimeCandidateVerifier(
  env,
  verify = verifyRuntimeOwnerCandidateAcceptance,
) {
  const endpoint = env.RANGE_OWNER_BROWSER_ENDPOINT;
  const courseId = env.RANGE_OWNER_COURSE_ID;
  if (!endpoint && !courseId) return undefined;
  let address;
  try {
    address = new URL(endpoint);
  } catch {
    throw Error("Local owner browser endpoint required");
  }
  if (
    address.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(address.hostname) ||
    !address.port ||
    address.username ||
    address.password ||
    address.pathname !== "/" ||
    address.search ||
    address.hash ||
    !uuid.test(courseId ?? "")
  )
    throw Error("Local owner browser and course identity required");
  return (context) => verify({ ...context, endpoint: address.href, courseId });
}
export function validateActivatedCandidate(
  before,
  after,
  sha,
  scanCutover = false,
) {
  let comparable = after;
  if (scanCutover) {
    const metadata = after.resources.bindings.filter(
      (row) => row.name === "WORKER_VERSION_METADATA",
    );
    if (
      metadata.length !== 1 ||
      metadata[0].type !== "version_metadata" ||
      before.resources.bindings.some(
        (row) => row.name === "WORKER_VERSION_METADATA",
      )
    )
      throw Error("Candidate version metadata unconfirmed");
    comparable = structuredClone(after);
    comparable.resources.bindings = comparable.resources.bindings.filter(
      (row) => row.name !== "WORKER_VERSION_METADATA",
    );
  }
  const cmp = compareLargeUploadBindingTransition(before, comparable);
  const ready = inspectLargeUploadResourceBindings(after);
  const old = before.resources.bindings,
    next = after.resources.bindings;
  const preserved = old
    .filter((x) => !flags.has(x.name))
    .every((x) => {
      const y = next.find((row) => row.name === x.name);
      return (
        y?.type === x.type && (x.type !== "plain_text" || y.text === x.text)
      );
    });
  const assets = (v) => v.resources.script_runtime?.assets;
  const retained = (v) =>
    Object.fromEntries(
      Object.entries(assets(v) ?? {}).filter(
        ([k]) => !["raw_run_worker_first", "run_worker_first"].includes(k),
      ),
    );
  if (
    !cmp.noUnexpectedAdditions ||
    !cmp.existingNamesAndTypesRetained ||
    !cmp.knownResourceCoordinatesRetained ||
    !ready.workerMetadataReady ||
    !preserved ||
    !assets(before) ||
    !assets(after) ||
    !isDeepStrictEqual(retained(before), retained(after)) ||
    !(
      assets(after).run_worker_first === true ||
      assets(after).raw_run_worker_first === true
    ) ||
    after.annotations?.["workers/message"] !== `UNNC Study 1.1 ${sha}`
  )
    throw Error("Activation candidate readback differs from closed baseline");
}

async function prepare({
  active,
  sha,
  scanCutover = false,
  rangeMode = false,
}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "large-activation-build-"));
  try {
    fs.cpSync("dist/server", path.join(dir, "server"), { recursive: true });
    fs.cpSync("dist/client", path.join(dir, "client"), { recursive: true });
    const retained = await serializeRetained({
      active,
      sha,
      configPath: path.join(dir, "server/wrangler.json"),
      preserveMaintenance: true,
    });
    if (rangeMode)
      return await serializeRangeActivation({ retained, active, sha });
    return await serializeLargeActivation({
      retained,
      active,
      sha,
      includeDispatchMetadata: scanCutover,
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export async function runLargeActivation({
  env = process.env,
  query = d1,
  lock = lease,
  checkout = () =>
    execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  verifySource = (sha) => verifyMain(sha, env),
  readActive = readActiveVersion,
  dbFactory = personalDatabase,
  migration = migrateLargeUploads,
  verifyApps = verifyLargeContainerApplications,
  closedSource = closedWorkerSource,
  health = runLargePrivateHealth,
  verifyRangeAcceptance = runRangeBrowserAcceptance,
  verifyRangeEndToEnd = verifyLocalRangeIntegration,
  verifyCandidateAcceptance,
  reconcileLive = reconcileLiveAcceptance,
  resumeZeroPart = resumeZeroPartLive,
  upgradeZeroPart = upgradeZeroPartLive,
  build = prepare,
  post = (artifact) =>
    cloudflare(
      `/workers/scripts/${workerName}/versions?bindings_inherit=strict`,
      {
        method: "POST",
        body: artifact.bytes,
        headers: { "Content-Type": artifact.contentType },
      },
    ),
  readCandidate = readUploadedCandidate,
  select = selectVersion,
  request = fetch,
  stageZero = stageZeroTrafficCandidate,
  readStaged = readZeroTrafficCandidate,
  verifyBackup = verifyScanCutoverBackup,
  recordEvidence = recordScanCutoverEvidence,
  confirmFence = confirmScanCutover,
  pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  requireDispatch(env);
  const sha = env.GITHUB_SHA;
  if (
    !/^[a-f0-9]{40}$/.test(sha ?? "") ||
    env.EXPECTED_RELEASE_SHA !== sha ||
    checkout() !== sha ||
    !/^[1-9][0-9]*$/.test(env.GITHUB_RUN_ID ?? "") ||
    env.GITHUB_RUN_ATTEMPT !== "1" ||
    !env.GH_TOKEN
  )
    throw Error("Exact reviewed first-run source required");
  const scanCutover = env.SCAN_CUTOVER_ENABLED === "true";
  const rangeMode = env.RANGE_ACTIVATION_ENABLED === "true";
  const liveBeforeAcceptance = env.LIVE_BEFORE_ACCEPTANCE === "true";
  if (
    [
      env.RECOVER_LIVE_RUN_ID,
      env.RESUME_ZERO_PART_RUN_ID,
      env.UPGRADE_ZERO_PART_RUN_ID,
    ].filter(Boolean).length > 1
  )
    throw Error("Choose one live recovery mode");
  if (![undefined, "", "false", "true"].includes(env.LIVE_BEFORE_ACCEPTANCE))
    throw Error("Live acceptance mode invalid");
  if (liveBeforeAcceptance && !rangeMode)
    throw Error("Live acceptance mode requires range activation");
  if (rangeMode && !scanCutover)
    throw Error("Range activation requires the parallel cutover");
  const candidateAcceptance =
    verifyCandidateAcceptance ??
    (rangeMode && env.RANGE_REMOTE_ACCEPTANCE === "true"
      ? verifyRemoteReceipt
      : undefined) ??
    (rangeMode ? runtimeCandidateVerifier(env) : undefined);
  if (rangeMode && typeof candidateAcceptance !== "function")
    throw Error("Credential-free staged candidate acceptance unavailable");
  // A Browser Run capability probe is not proof of the assembled upload,
  // vision, archive and retrieval chain. Keep production activation closed
  // until that full chain has a trusted acceptance path.
  if (
    rangeMode &&
    !env.RESUME_ZERO_PART_RUN_ID &&
    !env.UPGRADE_ZERO_PART_RUN_ID
  ) {
    if (typeof verifyRangeEndToEnd !== "function")
      throw Error("Range end-to-end acceptance unconfirmed");
    const proof = await verifyRangeEndToEnd({ sourceSha: sha });
    if (
      proof?.sourceSha !== sha ||
      proof.uploadBytes !== 90_000_000 ||
      proof.archived !== true ||
      proof.retrieved !== true ||
      proof.localBrowser !== true ||
      proof.rangeConfiguration !== true ||
      proof.syntheticModel !== true
    )
      throw Error("Range end-to-end acceptance unconfirmed");
  }
  const owner = scanCutover
    ? env.UNNC_LEASE_OWNER
    : `large-activation:${randomUUID()}`;
  if (
    scanCutover &&
    (!/^[a-zA-Z0-9_:.-]{1,120}$/.test(owner ?? "") ||
      !/^[1-9][0-9]*$/.test(env.RELEASE_BACKUP_ARTIFACT_ID ?? ""))
  )
    throw Error("Cutover backup authority unavailable");
  const acquired = await lock("acquire", owner);
  if (!acquired.held) throw Error("Shared lease unavailable");
  const assertLease = () => lock("assert", owner);
  const readCheckpoint = async () => {
    const result = await query(
      "SELECT payload FROM task_sync_state WHERE id=?",
      [largeReleaseCheckpointKey],
    );
    if (result?.results?.length !== 1)
      throw Error("Large checkpoint unavailable");
    return JSON.parse(result.results[0].payload);
  };
  const update = async (previous, change) => {
    const old = JSON.stringify(previous),
      next = { ...previous, ...change };
    const payload = JSON.stringify(next);
    await query(
      "UPDATE task_sync_state SET payload=? WHERE id=? AND payload=? AND EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))",
      [payload, largeReleaseCheckpointKey, old, owner],
    );
    if (!isDeepStrictEqual(await readCheckpoint(), next))
      throw Error("Activation checkpoint changed");
    return next;
  };
  let dir, finalFenceCheck;
  try {
    let acceptance;
    const verifyRangeOnce =
      typeof verifyRangeAcceptance === "function"
        ? (identity) => {
            if (!acceptance) acceptance = verifyRangeAcceptance(identity);
            return acceptance;
          }
        : undefined;
    const db = await dbFactory(undefined, { diagnostics: true });
    const readMigration = () =>
      migration(db, { leaseOwner: owner, sourceRevision: sha, readOnly: true });
    const preflight = () =>
      rangeMode
        ? checkRangeActivation({
            sha,
            owner,
            db,
            assertLease,
            verifySource,
            readActive,
            readCheckpoint,
            inspectMigration: migration,
            verifyAcceptance: verifyRangeOnce,
          })
        : checkLargeActivation({
            sha,
            assertLease,
            verifySource,
            readActive,
            readCheckpoint,
            readMigration,
            verifyApps,
            checkHealth: health,
            closedSource,
          });
    const checkpoint = await readCheckpoint();
    if (env.UPGRADE_ZERO_PART_RUN_ID) {
      if (
        !liveBeforeAcceptance ||
        !rangeMode ||
        env.UPGRADE_ZERO_PART_RUN_ID !== checkpoint.activationRunId
      )
        throw Error("Exact zero-part replacement run required");
      await assertLease();
      await verifySource(sha);
      return await upgradeZeroPart({
        checkpoint,
        sourceSha: sha,
        runId: env.GITHUB_RUN_ID,
        leaseOwner: owner,
        assertLease,
        query,
        reuseUnstarted: env.UPGRADE_UNSTARTED_UPLOAD === "true",
        reusePublished: env.UPGRADE_PUBLISHED_UPLOAD === "true",
        readActive,
        readCandidate,
        select,
        verifyBackup: () =>
          verifyBackup({
            env,
            directory: env.RELEASE_BACKUP_DIR,
            artifactId: env.RELEASE_BACKUP_ARTIFACT_ID,
            lock,
          }),
      });
    }
    if (env.RESUME_ZERO_PART_RUN_ID) {
      if (
        !liveBeforeAcceptance ||
        !rangeMode ||
        env.RESUME_ZERO_PART_RUN_ID !== checkpoint.activationRunId
      )
        throw Error("Exact zero-part resume run required");
      await assertLease();
      await verifySource(sha);
      return await resumeZeroPart({
        checkpoint,
        sourceSha: sha,
        runId: env.GITHUB_RUN_ID,
        leaseOwner: owner,
        assertLease,
        query,
      });
    }
    if (env.RECOVER_LIVE_RUN_ID) {
      if (
        !liveBeforeAcceptance ||
        !rangeMode ||
        env.RECOVER_LIVE_RUN_ID !== checkpoint.activationRunId
      )
        throw Error("Exact live recovery run required");
      await assertLease();
      await verifySource(sha);
      return await reconcileLive({
        checkpoint,
        sourceSha: sha,
        runId: env.GITHUB_RUN_ID,
        leaseOwner: owner,
        assertLease,
        query,
      });
    }
    const workerSha = rangeMode ? sha : closedSource(checkpoint, sha);
    const resume =
      scanCutover &&
      ["cutover-zero-selected", "cutover-fence-confirmed"].includes(
        checkpoint.phase,
      );
    const validate = (before, after) =>
      rangeMode
        ? validateRangeActivatedCandidate(before, after, sha)
        : validateActivatedCandidate(before.version, after, sha, scanCutover);
    let before, state, uploaded;
    if (resume) {
      if (
        !uuid.test(checkpoint.candidateVersionId ?? "") ||
        !uuid.test(checkpoint.activationVersionId ?? "") ||
        !/^[1-9][0-9]*$/.test(checkpoint.activationRunId ?? "") ||
        checkpoint.activationRunId === env.GITHUB_RUN_ID ||
        !/^[a-zA-Z0-9_:.-]{1,120}$/.test(checkpoint.activationOwner ?? "") ||
        checkpoint.activationOwner === owner ||
        (rangeMode
          ? checkpoint.sourceSha !== sha
          : !checkpoint.images ||
            !Array.isArray(checkpoint.applications) ||
            checkpoint.applications.length !== 3)
      )
        throw Error("Previous cutover checkpoint cannot be resumed");
      await assertLease();
      await verifySource(sha);
      const staged = await readStaged(
        checkpoint.candidateVersionId,
        checkpoint.activationVersionId,
      );
      before = staged.active;
      uploaded = { id: checkpoint.activationVersionId };
      if (
        before.version.annotations?.["workers/message"] !==
        `UNNC Study 1.1 ${workerSha}`
      )
        throw Error("Previous active source changed");
      validate(before, staged.candidate.version);
      await readMigration();
      if (rangeMode) {
        await checkRangeActivationReadiness({
          db,
          leaseOwner: owner,
          sourceRevision: sha,
          assertLease,
          inspectMigration: migration,
        });
        await assertRangeAcceptance(verifyRangeOnce, sha, before.id);
      } else {
        await verifyApps({
          version: before.version,
          images: checkpoint.images,
          applications: checkpoint.applications,
        });
        const ready = await health();
        if (
          ready?.allPrivateContainersReady !== true ||
          ready.uploadEnabled !== false ||
          ready.fullUploadVerified !== false
        )
          throw Error("Container health unconfirmed");
      }
      const history = checkpoint.cutoverResumeHistory ?? [];
      if (
        !Array.isArray(history) ||
        history.length >= 20 ||
        history.some(
          (item) =>
            !item ||
            !/^[1-9][0-9]*$/.test(item.runId ?? "") ||
            !/^[a-zA-Z0-9_:.-]{1,120}$/.test(item.owner ?? "") ||
            !["cutover-zero-selected", "cutover-fence-confirmed"].includes(
              item.phase,
            ),
        )
      )
        throw Error("Cutover history requires reconciliation");
      const maintenance = await query(
        "SELECT payload FROM task_sync_state WHERE id='site:maintenance'",
      );
      let maintenanceState;
      try {
        maintenanceState = JSON.parse(
          maintenance.results?.[0]?.payload ?? "null",
        );
      } catch {
        /* closed below */
      }
      if (maintenanceState?.enabled !== true)
        throw Error("Site maintenance unconfirmed");
      await verifyBackup({
        env,
        directory: env.RELEASE_BACKUP_DIR,
        artifactId: env.RELEASE_BACKUP_ARTIFACT_ID,
        lock,
      });
      await readStaged(
        checkpoint.candidateVersionId,
        checkpoint.activationVersionId,
      );
      await assertLease();
      state = await update(checkpoint, {
        phase: "cutover-zero-selected",
        activationOwner: owner,
        activationRunId: env.GITHUB_RUN_ID,
        cutoverResumeHistory: [
          ...history,
          {
            runId: checkpoint.activationRunId,
            owner: checkpoint.activationOwner,
            phase: checkpoint.phase,
          },
        ],
      });
    } else {
      const proof = await preflight();
      before = await readActive();
      if (before.id !== proof.activeVersionId)
        throw Error("Active version changed");
      const artifact = await build({
        active: before,
        sha,
        scanCutover,
        rangeMode,
      });
      if (
        artifact?.deployable !== false ||
        artifact.activeVersionId !== before.id ||
        !(artifact.bytes instanceof Uint8Array) ||
        !/^multipart\/form-data; boundary=[A-Za-z0-9_-]+$/.test(
          artifact.contentType ?? "",
        )
      )
        throw Error("Activation artifact invalid");
      await preflight();
      state = await update(checkpoint, {
        phase: "activation-upload-starting",
        activationOwner: owner,
        activationRunId: env.GITHUB_RUN_ID,
      });
      await assertLease();
      uploaded = await post(artifact);
      if (!uuid.test(uploaded?.id ?? ""))
        throw Error("Activation upload outcome unconfirmed");
      state = await update(state, {
        phase: "activation-uploaded",
        activationVersionId: uploaded.id,
      });
      const candidate = await readCandidate(uploaded.id);
      validate(before, candidate);
      await assertLease();
      await verifySource(sha);
      const current = await readActive();
      if (
        current.id !== before.id ||
        !isDeepStrictEqual(current.version.resources, before.version.resources)
      )
        throw Error("Active baseline changed");
      await readMigration();
      if (!rangeMode) {
        await verifyApps({
          version: before.version,
          images: checkpoint.images,
          applications: checkpoint.applications,
        });
        const ready = await health();
        if (
          ready?.allPrivateContainersReady !== true ||
          ready.uploadEnabled !== false ||
          ready.fullUploadVerified !== false
        )
          throw Error("Container health unconfirmed");
      }
      await assertLease();
      await verifySource(sha);
      const selectionBaseline = await readActive();
      if (
        selectionBaseline.id !== before.id ||
        !isDeepStrictEqual(
          selectionBaseline.version.resources,
          before.version.resources,
        )
      )
        throw Error("Active baseline changed before selection");
    }
    if (scanCutover) {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), "large-cutover-stage-"));
      const config = releaseConfig(dir);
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
        if (value?.enabled !== true)
          throw Error("Site maintenance unconfirmed");
      };
      const backupOptions = {
        env,
        directory: env.RELEASE_BACKUP_DIR,
        artifactId: env.RELEASE_BACKUP_ARTIFACT_ID,
        lock,
      };
      if (!resume)
        await stageZero({
          activeId: before.id,
          candidateId: uploaded.id,
          config,
          assertLease,
          assertMaintenance,
          assertBackup: () => verifyBackup(backupOptions),
          verifyCandidate: async () =>
            validate(before, await readCandidate(uploaded.id)),
          recordDispatch: async () => {
            state = await update(state, {
              phase: "cutover-zero-selection-starting",
            });
          },
        });
      if (!resume)
        state = await update(state, { phase: "cutover-zero-selected" });
      const receipt = await recordEvidence({
        ...backupOptions,
        activeId: before.id,
        candidateId: uploaded.id,
        query,
        staged: readStaged,
      });
      console.log(
        JSON.stringify({ event: "scan-cutover-await-owner", handoff: receipt }),
      );
      let confirmed = false;
      for (let attempt = 0; attempt < 60; attempt++) {
        await assertLease();
        await assertMaintenance();
        await readStaged(before.id, uploaded.id);
        if (await confirmFence(receipt, { query })) {
          confirmed = true;
          break;
        }
        await pause(10000);
      }
      if (!confirmed) throw Error("Owner fence installation not confirmed");
      await verifyBackup(backupOptions);
      await readStaged(before.id, uploaded.id);
      if (!(await confirmFence(receipt, { query })))
        throw Error("Fence changed before selection");
      finalFenceCheck = async () => {
        await assertLease();
        await assertMaintenance();
        await verifyBackup(backupOptions);
        await readStaged(before.id, uploaded.id);
        try {
          await checkRangeActivationReadiness({
            db,
            leaseOwner: owner,
            sourceRevision: sha,
            assertLease,
            requireParallel: true,
            cutoverReceipt: receipt,
            candidateVersionId: uploaded.id,
            inspectMigration: migration,
            confirmFence: (current) => confirmFence(current, { query }),
          });
        } catch {
          throw Error(
            "Fence changed or migration unconfirmed before selection",
          );
        }
      };
      state = await update(state, { phase: "cutover-fence-confirmed" });
      if (rangeMode && !liveBeforeAcceptance) {
        if (typeof candidateAcceptance !== "function")
          throw Error(
            "Staged candidate acceptance unavailable; traffic remains unchanged",
          );
        const acceptance = await candidateAcceptance({
          sourceSha: sha,
          candidateVersionId: uploaded.id,
          activeVersionId: before.id,
          leaseOwner: owner,
          runId: env.GITHUB_RUN_ID,
          assertLease,
          env,
        });
        if (
          acceptance?.sourceSha !== sha ||
          acceptance.candidateVersionId !== uploaded.id ||
          acceptance.activeVersionId !== before.id ||
          acceptance.leaseOwner !== owner ||
          acceptance.runId !== env.GITHUB_RUN_ID ||
          acceptance.actualCandidateVerified !== true ||
          acceptance.uploadBytes !== 90_000_000 ||
          acceptance.archived !== true ||
          acceptance.retrieved !== true
        )
          throw Error(
            "Staged candidate acceptance unconfirmed; traffic remains unchanged",
          );
        await finalFenceCheck();
      }
      fs.rmSync(dir, { recursive: true, force: true });
      dir = undefined;
    }
    state = await update(state, { phase: "activation-selection-starting" });
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "large-activation-select-"));
    if (scanCutover) await finalFenceCheck();
    try {
      await select(uploaded.id, releaseConfig(dir));
    } catch {
      /* resolve through readback */
    }
    const selected = await readActive();
    if (selected.id !== uploaded.id)
      throw Error("Activation selection outcome unconfirmed");
    validate(before, selected.version);
    const homepage = await request(productionOrigin + "/", {
      redirect: "manual",
      signal: AbortSignal.timeout(30000),
    });
    if (
      rangeMode
        ? homepage.status !== 503 ||
          homepage.headers?.get("X-Workbench-Maintenance") !== "1"
        : homepage.status !== 200
    )
      throw Error("Activated homepage unavailable");
    await assertLease();
    state = await update(state, {
      phase: liveBeforeAcceptance
        ? "activation-live-unverified"
        : "activation-verified",
      sourceSha: sha,
      activatedFromSourceSha: workerSha,
    });
    if (liveBeforeAcceptance) {
      const liveReceipt = await candidateAcceptance({
        sourceSha: sha,
        candidateVersionId: uploaded.id,
        activeVersionId: uploaded.id,
        leaseOwner: owner,
        runId: env.GITHUB_RUN_ID,
        assertLease,
        live: true,
        env,
      });
      if (
        liveReceipt?.sourceSha !== sha ||
        liveReceipt.candidateVersionId !== uploaded.id ||
        liveReceipt.activeVersionId !== uploaded.id ||
        liveReceipt.leaseOwner !== owner ||
        liveReceipt.runId !== env.GITHUB_RUN_ID ||
        liveReceipt.actualCandidateVerified !== true ||
        liveReceipt.uploadBytes !== 90_000_000 ||
        liveReceipt.archived !== true ||
        liveReceipt.retrieved !== true ||
        (await readActive()).id !== uploaded.id
      )
        throw Error("Live acceptance unconfirmed; release remains interlocked");
      await assertLease();
      state = await update(state, {
        phase: "activation-verified",
        liveAcceptanceRunId: env.GITHUB_RUN_ID,
      });
    }
    return {
      sourceSha: sha,
      candidateVersionId: uploaded.id,
      featureEnabled: true,
      fullUploadVerified: liveBeforeAcceptance,
    };
  } finally {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    await lock("release", owner);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    console.log(JSON.stringify(await runLargeActivation()));
  } catch {
    console.error(
      "Activation stopped or outcome uncertain. Reconcile checkpoint and active version before retrying; no automatic rollback was attempted.",
    );
    process.exitCode = 1;
  }
}
