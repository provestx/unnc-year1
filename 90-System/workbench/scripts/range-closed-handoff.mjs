// Transition a confirmed rejected container attempt to a closed range Worker.
// Every provider write is journaled first; uncertain responses remain blocked.
import { isDeepStrictEqual } from "node:util";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import { d1 } from "../../cloud-backup/cloud-api.mjs";
import { lease } from "../../cloud-backup/lease.mjs";
import { requireDispatch, releaseConfig } from "./release-backup.mjs";
import { largeReleaseCheckpointKey } from "./large-release-interlock.mjs";
import {
  verifyMain,
  verifyRejectedContainerRun,
} from "./run-large-provision-release.mjs";
import { verifyEmptyLargeApplicationInventory } from "./large-container-inventory.mjs";
import { verifyScanCutoverBackup } from "./record-scan-cutover-evidence.mjs";
import {
  readActiveVersion,
  readUploadedCandidate,
  readZeroTrafficCandidate,
  uploadRetained,
  selectVersion,
} from "./release-retained-upload.mjs";
import {
  assertClosedRangeCandidate,
  validateRangeActivatedCandidate,
} from "./serialize-range-activation.mjs";
import { personalDatabase } from "./personal-release-workflow.mjs";
import { migrateLargeUploads } from "./large-upload-0024.mjs";
import { verifyInstalledScanFence } from "./confirm-scan-cutover.mjs";
import { reconcileUnstartedCandidate } from "./reconcile-unstarted-candidate.mjs";
import {
  closedRangeCandidateConfiguration,
  closedUploadFlags,
} from "./release-range-browser-binding.mjs";

// This candidate remains quarantined. The known incident produced all four
// enabled flags from the latest uploaded version; inspect every other property
// as if those flags had been explicitly closed, then create a new version.
export function matchesQuarantinedCandidate(before, candidate, sourceSha) {
  const bindings = candidate?.resources?.bindings;
  if (
    !Array.isArray(bindings) ||
    !closedUploadFlags.every((name) => {
      const rows = bindings.filter((row) => row?.name === name);
      return (
        rows.length === 1 &&
        rows[0].type === "plain_text" &&
        rows[0].text === "true"
      );
    })
  )
    return false;
  const normalized = {
    ...candidate,
    resources: {
      ...candidate.resources,
      bindings: bindings.map((row) =>
        closedUploadFlags.includes(row?.name) ? { ...row, text: "false" } : row,
      ),
    },
  };
  return closedRangeCandidateConfiguration(before, normalized, {
    sourceSha,
    preserveMaintenance: true,
  });
}
export function assertPreparedClosedCandidate(
  id,
  version,
  sha,
  before,
  matches = closedRangeCandidateConfiguration,
) {
  if (version?.id !== id) throw Error("Uploaded candidate version id mismatch");
  assertClosedRangeCandidate({ id, version }, sha);
  if (
    !closedUploadFlags.every((name) =>
      version.resources.bindings.some(
        (row) =>
          row.name === name &&
          row.type === "plain_text" &&
          row.text === "false",
      ),
    )
  )
    throw Error("Uploaded candidate switches not closed");
  if (
    !matches(before.version, version, {
      sourceSha: sha,
      preserveMaintenance: true,
    })
  )
    throw Error("Uploaded candidate configuration differs");
}

// Recovery is limited to release-script changes over the exact closed Worker.
// The previous migration run must have failed and released its lease; no
// candidate migration is sent by this handoff.
export function verifyMigrationRecoverySource(
  oldSha,
  newSha,
  { run = execFileSync } = {},
) {
  if (
    !/^[a-f0-9]{40}$/.test(oldSha ?? "") ||
    !/^[a-f0-9]{40}$/.test(newSha ?? "")
  )
    throw Error("Migration recovery source unavailable");
  const allowed = new Set([
    ".github/workflows/publish-site.yml",
    "90-System/workbench/scripts/large-upload-0024.mjs",
    "90-System/workbench/scripts/range-closed-handoff.mjs",
    "90-System/workbench/tests/large-upload-0024-candidate.mjs",
    "90-System/workbench/tests/range-closed-handoff.mjs",
    "90-System/workbench/docs/ci-lessons.md",
  ]);
  try {
    run("git", ["merge-base", "--is-ancestor", oldSha, newSha], {
      stdio: "ignore",
    });
    const names = run(
      "git",
      ["diff", "--name-only", "-z", oldSha, newSha, "--"],
      { encoding: "utf8", maxBuffer: 1024 * 1024 },
    )
      .split("\0")
      .filter(Boolean);
    if (names.some((name) => !allowed.has(name))) throw Error("diff");
  } catch {
    throw Error("Migration recovery source changes unconfirmed");
  }
}
export function verifyFailedMigrationRun(
  previous,
  { run = execFileSync } = {},
) {
  let metadata;
  try {
    metadata = JSON.parse(
      run(
        "gh",
        [
          "run",
          "view",
          previous.migrationRunId,
          "--repo",
          "provestx/unnc-year1",
          "--json",
          "status,conclusion,headSha,event,workflowName,jobs",
        ],
        { encoding: "utf8", timeout: 30000, maxBuffer: 2000000 },
      ),
    );
  } catch {
    throw Error("Previous migration run unavailable");
  }
  const jobs =
    metadata?.jobs?.filter((item) => item.name === "large-migrate") ?? [];
  if (
    metadata?.status !== "completed" ||
    metadata.conclusion !== "failure" ||
    metadata.event !== "workflow_dispatch" ||
    metadata.workflowName !== "Publish site" ||
    metadata.headSha !== previous.sourceSha ||
    jobs.length !== 1 ||
    jobs[0].steps?.filter(
      (step) =>
        step.name === "Apply and read back initial 0024 migration" &&
        step.conclusion === "failure",
    ).length !== 1 ||
    jobs[0].steps?.filter(
      (step) =>
        step.name === "Release own lease" && step.conclusion === "success",
    ).length !== 1
  )
    throw Error("Previous migration outcome unconfirmed");
}
export function verifyCutoverRecoverySource(
  oldSha,
  newSha,
  { run = execFileSync } = {},
) {
  if (
    !/^[a-f0-9]{40}$/.test(oldSha ?? "") ||
    !/^[a-f0-9]{40}$/.test(newSha ?? "")
  )
    throw Error("Cutover recovery source unavailable");
  const allowed = new Set([
    ".github/workflows/publish-site.yml",
    "90-System/workbench/app/account/site-maintenance.tsx",
    "90-System/workbench/app/account/owner-dispatch-cutover.tsx",
    "90-System/workbench/lib/intake/owner-dispatch-cutover.ts",
    "90-System/workbench/scripts/range-closed-handoff.mjs",
    "90-System/workbench/scripts/large-upload-0024.mjs",
    "90-System/workbench/scripts/confirm-scan-cutover.mjs",
    "90-System/workbench/cloud/intake/dispatch-cutover.ts",
    "90-System/workbench/lib/intake/dispatch-cutover-limits.mjs",
    "90-System/workbench/tests/scan-cutover-database-fence.mjs",
    "90-System/workbench/scripts/reconcile-unstarted-candidate.mjs",
    "90-System/workbench/scripts/run-large-activation-release.mjs",
    "90-System/workbench/scripts/range-candidate-request.mjs",
    "90-System/workbench/scripts/range-remote-receipt.mjs",
    "90-System/workbench/scripts/range-candidate-registration.mjs",
    "90-System/workbench/scripts/range-candidate-recovery.mjs",
    "90-System/workbench/scripts/reconcile-live-acceptance.mjs",
    "90-System/workbench/scripts/rebind-zero-part-upload.mjs",
    "90-System/workbench/scripts/upgrade-zero-part-live.mjs",
    "90-System/workbench/app/intake/IntakePanel.tsx",
    "90-System/workbench/cloud/access/identity.ts",
    "90-System/workbench/cloud/intake/large-upload-service.ts",
    "90-System/workbench/cloud/intake/large-upload-repository.ts",
    "90-System/workbench/cloud/intake/repository.ts",
    "90-System/workbench/cloud/intake/service.ts",
    "90-System/workbench/cloud/learning/ocr-preparation.ts",
    "90-System/workbench/hooks/use-background-intake-uploads.tsx",
    "90-System/workbench/lib/intake/large-upload-client.ts",
    "90-System/workbench/lib/intake/pdf-upload.ts",
    "90-System/workbench/lib/intake/upload-limits.ts",
    "90-System/workbench/lib/intake/range-candidate-acceptance.ts",
    "90-System/workbench/lib/intake/range-runtime-acceptance.ts",
    "90-System/workbench/scripts/range-candidate-acceptance.mjs",
    "90-System/workbench/scripts/range-local-integration-evidence.mjs",
    "90-System/workbench/scripts/range-remote-browser.mjs",
    "90-System/workbench/scripts/range-runtime-owner-acceptance.mjs",
    "90-System/workbench/tests/background-intake-uploads.mjs",
    "90-System/workbench/tests/large-upload-runtime.mjs",
    "90-System/workbench/tests/large-upload-service.mjs",
    "90-System/workbench/tests/large-upload-repository.mjs",
    "90-System/workbench/tests/upload-resource-errors.mjs",
    "90-System/workbench/tests/intake-expired-capacity.mjs",
    "90-System/workbench/tests/archived-ocr-preparation.mjs",
    "90-System/workbench/tests/pdf-preparation-fallback.mjs",
    "90-System/workbench/tests/stage2-access-identity.mjs",
    "90-System/workbench/tests/range-candidate-acceptance.mjs",
    "90-System/workbench/tests/range-remote-browser.mjs",
    "90-System/workbench/tests/range-remote-receipt.mjs",
    "90-System/workbench/tests/range-local-integration-evidence.mjs",
    "90-System/workbench/tests/range-runtime-owner-acceptance.mjs",
    "90-System/workbench/tests/phase15-production-model-ports.mjs",
    "90-System/workbench/cloud/intake/large-upload-service.ts",
    "90-System/workbench/cloud/intake/large-upload-storage.ts",
    "90-System/workbench/tests/large-upload-storage.mjs",
    "90-System/workbench/tests/upgrade-zero-part-live.mjs",
    "90-System/workbench/scripts/resume-zero-part-live.mjs",
    "90-System/workbench/cloud/access/site-maintenance.ts",
    "90-System/workbench/app/account/site-maintenance.tsx",
    "90-System/workbench/tests/large-activation-release.mjs",
    "90-System/workbench/tests/range-candidate-request.mjs",
    "90-System/workbench/tests/range-candidate-registration.mjs",
    "90-System/workbench/tests/range-candidate-recovery.mjs",
    "90-System/workbench/tests/reconcile-live-acceptance.mjs",
    "90-System/workbench/tests/rebind-zero-part-upload.mjs",
    "90-System/workbench/tests/resume-zero-part-live.mjs",
    "90-System/workbench/tests/stage6-maintenance-http.mjs",
    "90-System/workbench/tests/fixtures/stage4-runtime-fixture.mjs",
    "90-System/workbench/tests/fixtures/stage6-runtime-fixture.mjs",
    "90-System/workbench/tests/release-smoke-maintenance.mjs",
    "90-System/workbench/tests/large-release-interlock.mjs",
    "90-System/workbench/tests/reconcile-unstarted-candidate.mjs",
    "90-System/workbench/lib/intake/range-runtime-acceptance.ts",
    "90-System/workbench/app/account/range-acceptance.tsx",
    "90-System/workbench/tests/range-runtime-acceptance.mjs",
    "90-System/workbench/tests/large-upload-0024-candidate.mjs",
    "90-System/workbench/tests/range-closed-handoff.mjs",
    "90-System/workbench/tests/owner-dispatch-cutover.mjs",
    "90-System/workbench/tests/owner-dispatch-cutover-browser.mjs",
    "90-System/workbench/scripts/read-large-release-state.mjs",
    "90-System/workbench/scripts/release-candidate-config.mjs",
    "90-System/workbench/scripts/release-range-browser-binding.mjs",
    "90-System/workbench/tests/read-large-release-state.mjs",
    "90-System/workbench/tests/cutover-readonly-details.mjs",
    "90-System/workbench/tests/email-release-binding.mjs",
    "90-System/workbench/tests/release-range-browser-binding.mjs",
    "90-System/workbench/docs/ci-lessons.md",
  ]);
  try {
    run("git", ["merge-base", "--is-ancestor", oldSha, newSha], {
      stdio: "ignore",
    });
    const names = run(
      "git",
      ["diff", "--name-only", "-z", oldSha, newSha, "--"],
      { encoding: "utf8", maxBuffer: 1024 * 1024 },
    )
      .split("\0")
      .filter(Boolean);
    if (names.some((name) => !allowed.has(name))) throw Error("diff");
  } catch {
    throw Error("Cutover recovery source changes unconfirmed");
  }
}
export function verifyFailedHandoffRun(previous, { run = execFileSync } = {}) {
  let result;
  try {
    result = JSON.parse(
      run(
        "gh",
        [
          "run",
          "view",
          previous.runId,
          "--repo",
          "provestx/unnc-year1",
          "--json",
          "status,conclusion,headSha,event,workflowName,jobs",
        ],
        { encoding: "utf8", timeout: 30000, maxBuffer: 2000000 },
      ),
    );
  } catch {
    throw Error("Previous handoff run unavailable");
  }
  const jobs =
    result?.jobs?.filter((job) => job.name === "large-range-prepare") ?? [];
  if (
    result.status !== "completed" ||
    result.conclusion !== "failure" ||
    result.event !== "workflow_dispatch" ||
    result.workflowName !== "Publish site" ||
    result.headSha !== previous.sourceSha ||
    jobs.length !== 1 ||
    jobs[0].steps?.filter(
      (step) =>
        step.name ===
          "Reconcile rejected container and select closed range candidate" &&
        step.conclusion === "failure",
    ).length !== 1 ||
    jobs[0].steps?.filter(
      (step) =>
        step.name === "Release own lease" && step.conclusion === "success",
    ).length !== 1
  )
    throw Error("Previous handoff outcome unconfirmed");
}
export function verifyFailedActivationRun(
  previous,
  { run = execFileSync } = {},
) {
  let metadata;
  try {
    metadata = JSON.parse(
      run(
        "gh",
        [
          "run",
          "view",
          previous.activationRunId,
          "--repo",
          "provestx/unnc-year1",
          "--json",
          "status,conclusion,headSha,event,workflowName,jobs",
        ],
        { encoding: "utf8", timeout: 30000, maxBuffer: 2000000 },
      ),
    );
  } catch {
    throw Error("Previous activation run unavailable");
  }
  const jobs =
    metadata?.jobs?.filter((item) => item.name === "large-activate") ?? [];
  if (
    metadata?.status !== "completed" ||
    metadata.conclusion !== "failure" ||
    metadata.event !== "workflow_dispatch" ||
    metadata.workflowName !== "Publish site" ||
    metadata.headSha !== previous.sourceSha ||
    jobs.length !== 1 ||
    jobs[0].steps?.filter(
      (step) =>
        step.name === "Activate after coordinated checks" &&
        step.conclusion === "failure",
    ).length !== 1 ||
    jobs[0].steps?.filter(
      (step) =>
        step.name === "Release own lease" && step.conclusion === "success",
    ).length !== 1
  )
    throw Error("Previous activation outcome unconfirmed");
}
export async function runRangeClosedHandoff({
  env = process.env,
  query = d1,
  lock = lease,
  verifySource = verifyMain,
  verifyRejected = verifyRejectedContainerRun,
  verifyMigrationRun = verifyFailedMigrationRun,
  verifyRecoverySource = verifyMigrationRecoverySource,
  verifyCutoverSource = verifyCutoverRecoverySource,
  verifyActivationRun = verifyFailedActivationRun,
  verifyHandoffRun = verifyFailedHandoffRun,
  verifyInstalledFence = verifyInstalledScanFence,
  reconcileUnstarted = reconcileUnstartedCandidate,
  database = personalDatabase,
  inspectMigration = migrateLargeUploads,
  readStaged = readZeroTrafficCandidate,
  verifyInventory = verifyEmptyLargeApplicationInventory,
  verifyBackup = verifyScanCutoverBackup,
  readActive = readActiveVersion,
  readCandidate = readUploadedCandidate,
  matchesClosedConfiguration = closedRangeCandidateConfiguration,
  matchesQuarantined = matchesQuarantinedCandidate,
  upload = uploadRetained,
  select = selectVersion,
  checkout = () =>
    execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  config,
} = {}) {
  requireDispatch(env);
  const sha = env.GITHUB_SHA,
    owner = env.UNNC_LEASE_OWNER,
    runId = env.GITHUB_RUN_ID;
  if (
    !/^[a-f0-9]{40}$/.test(sha ?? "") ||
    env.EXPECTED_RELEASE_SHA !== sha ||
    checkout() !== sha ||
    env.GITHUB_RUN_ATTEMPT !== "1" ||
    !/^[1-9][0-9]*$/.test(runId ?? "") ||
    !/^[a-zA-Z0-9_:.-]{1,120}$/.test(owner ?? "") ||
    !/^[1-9][0-9]*$/.test(env.RELEASE_BACKUP_ARTIFACT_ID ?? "") ||
    typeof config !== "string" ||
    !config
  )
    throw Error("Exact handoff authority required");
  const read = async () => {
    const row = await query("SELECT payload FROM task_sync_state WHERE id=?", [
      largeReleaseCheckpointKey,
    ]);
    if (
      row?.results?.length !== 1 ||
      typeof row.results[0].payload !== "string"
    )
      throw Error("Handoff checkpoint unavailable");
    return row.results[0].payload;
  };
  const maintenance = async () => {
    const row = await query(
      "SELECT payload FROM task_sync_state WHERE id='site:maintenance'",
    );
    let value;
    try {
      value = JSON.parse(row?.results?.[0]?.payload ?? "null");
    } catch {
      /* fail closed */
    }
    if (value?.enabled !== true) throw Error("Site maintenance unconfirmed");
  };
  const backup = () =>
    verifyBackup({
      env,
      directory: env.RELEASE_BACKUP_DIR,
      artifactId: env.RELEASE_BACKUP_ARTIFACT_ID,
      lock,
    });
  await lock("assert", owner);
  await verifySource(sha, env);
  await maintenance();
  const previous = await read();
  let prior;
  try {
    prior = JSON.parse(previous);
  } catch {
    throw Error("Handoff checkpoint invalid");
  }
  const recoveryRun = env.RECOVER_MIGRATION_0024_RUN_ID ?? "";
  const recovering = recoveryRun !== "";
  const cutoverRun = env.RECOVER_CUTOVER_RUN_ID ?? "";
  const handoffRun = env.RECOVER_HANDOFF_RUN_ID ?? "";
  const unstartedRun = env.RECOVER_UNSTARTED_RUN_ID ?? "";
  const recoveringUnstarted = unstartedRun !== "";
  const recoveringHandoff = handoffRun !== "";
  const recoveringCutover =
    cutoverRun !== "" || recoveringHandoff || recoveringUnstarted;
  if (
    Number(recovering) +
      Number(cutoverRun !== "") +
      Number(recoveringHandoff) +
      Number(recoveringUnstarted) >
    1
  )
    throw Error("Only one recovery mode allowed");
  const rejected =
    recovering || recoveringCutover
      ? prior?.rangeHandoff?.priorCheckpoint
      : prior;
  if (
    rejected?.phase !== "container-create-rejected" ||
    rejected.httpStatus !== 400 ||
    !/^[1-9][0-9]*$/.test(rejected.runId ?? "") ||
    !/^[a-f0-9]{40}$/.test(rejected.sourceSha ?? "")
  )
    throw Error("Confirmed rejected container checkpoint required");
  const assertMigrationAbsent = async () => {
    const journal = await query(
      "SELECT count(*) AS n FROM workbench_migration_journal WHERE migration_id='0024'",
    );
    const table = await query(
      "SELECT count(*) AS n FROM sqlite_schema WHERE name='material_large_upload_operations'",
    );
    if (
      journal?.results?.length !== 1 ||
      journal.results[0].n !== 0 ||
      table?.results?.length !== 1 ||
      table.results[0].n !== 0
    )
      throw Error("0024 result differs; reconcile without resending");
  };
  if (recovering) {
    if (
      !/^[1-9][0-9]*$/.test(recoveryRun) ||
      prior.phase !== "migration-0024-starting" ||
      prior.migrationRunId !== recoveryRun ||
      !/^[a-f0-9]{40}$/.test(prior.sourceSha ?? "") ||
      prior.migrationOwner === owner ||
      prior.migration0024Verified === true ||
      !/^[a-f0-9]{64}$/.test(prior.migrationBackupSha256 ?? "") ||
      !/^[1-9][0-9]*$/.test(prior.migrationBackupArtifactId ?? "")
    )
      throw Error("Interrupted migration checkpoint unconfirmed");
    await verifyMigrationRun(prior);
    await verifyRecoverySource(prior.sourceSha, sha);
    await assertMigrationAbsent();
  }
  let recoveryDb;
  const assertCutoverStable = async () => {
    const result = await query(`SELECT
      (SELECT COUNT(*) FROM workbench_migration_journal WHERE migration_id='0024') AS journal_count,
      (SELECT COUNT(*) FROM sqlite_schema WHERE type='table' AND name='material_large_upload_operations') AS table_count,
      (SELECT COUNT(*) FROM workbench_snapshot WHERE id='model-dispatch-fence:v1') AS marker_count,
      (SELECT COUNT(*) FROM sqlite_schema WHERE name IN ('model_dispatch_permit_precedes_attempt','model_dispatch_fence_update','model_dispatch_fence_insert','model_dispatch_permit_finish')) AS trigger_count`);
    const row = result?.results?.[0];
    if (
      result?.results?.length !== 1 ||
      row.journal_count !== 1 ||
      row.table_count !== 1 ||
      row.marker_count !== (recoveringUnstarted ? 1 : 0) ||
      row.trigger_count !== (recoveringUnstarted ? 4 : 0)
    )
      throw Error("Cutover or migration outcome requires reconciliation");
    if (recoveringUnstarted && !(await verifyInstalledFence({ query })))
      throw Error("Installed scan fence differs");
    const migration = await inspectMigration(recoveryDb, {
      leaseOwner: owner,
      sourceRevision: sha,
      readOnly: true,
    });
    if (
      migration?.state !== "already-applied-readback-confirmed" ||
      migration.migration !== "0024"
    )
      throw Error("0024 receipt unconfirmed");
  };
  let oldStaged, cutover;
  if (recoveringCutover) {
    cutover = recoveringHandoff
      ? prior?.rangeHandoff?.priorCutoverAttempt
      : prior;
    if (recoveringHandoff) {
      if (
        !/^[1-9][0-9]*$/.test(handoffRun) ||
        prior.phase !== "range-closed-uploaded" ||
        prior.runId !== handoffRun ||
        prior.owner === owner ||
        !/^[a-f0-9]{40}$/.test(prior.sourceSha ?? "") ||
        !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(
          prior.candidateVersionId ?? "",
        ) ||
        !cutover ||
        prior.activeVersionId !== cutover.candidateVersionId
      )
        throw Error("Interrupted handoff checkpoint unconfirmed");
      await verifyHandoffRun(prior);
      await verifyCutoverSource(prior.sourceSha, sha);
    }
    if (
      !/^[1-9][0-9]*$/.test(cutover?.activationRunId ?? "") ||
      (!recoveringHandoff &&
        cutover.activationRunId !==
          (recoveringUnstarted ? unstartedRun : cutoverRun)) ||
      cutover.phase !==
        (recoveringUnstarted
          ? "cutover-fence-confirmed"
          : "cutover-zero-selected") ||
      !/^[a-f0-9]{40}$/.test(cutover.sourceSha ?? "") ||
      cutover.activationOwner === owner ||
      cutover.migration0024Verified !== true ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(
        cutover.activationVersionId ?? "",
      )
    )
      throw Error("Interrupted cutover checkpoint unconfirmed");
    await verifyActivationRun(cutover);
    await verifyCutoverSource(cutover.sourceSha, sha);
    recoveryDb = await database(undefined, { diagnostics: true });
    await assertCutoverStable();
    oldStaged = await readStaged(
      cutover.candidateVersionId,
      cutover.activationVersionId,
    );
    assertClosedRangeCandidate(oldStaged.active, cutover.sourceSha);
    if (oldStaged.candidate?.id !== cutover.activationVersionId)
      throw Error("Previous staged candidate unavailable");
    validateRangeActivatedCandidate(
      oldStaged.active,
      oldStaged.candidate.version,
      cutover.sourceSha,
    );
    if (recoveringHandoff) {
      const uploaded = await readCandidate(prior.candidateVersionId);
      if (
        !matchesQuarantined(
          oldStaged.active.version,
          uploaded,
          prior.sourceSha,
        ) &&
        !matchesClosedConfiguration(oldStaged.active.version, uploaded, {
          sourceSha: prior.sourceSha,
          preserveMaintenance: true,
        })
      )
        throw Error("Previous candidate configuration requires reconciliation");
    }
  }
  await verifyRejected(rejected);
  if ((await verifyInventory()) !== true)
    throw Error("Container inventory unconfirmed");
  // During a confirmed 100%/0% deployment readActiveVersion deliberately
  // rejects the two-version shape. Reuse the exact staged readback until the
  // newly selected closed version has replaced that deployment.
  const activeBaseline = async () =>
    recoveringCutover
      ? (
          await readStaged(
            cutover.candidateVersionId,
            cutover.activationVersionId,
          )
        ).active
      : readActive();
  const before = recoveringCutover ? oldStaged.active : await readActive();
  if (
    before.id !==
    (recoveringCutover ? cutover.candidateVersionId : prior.candidateVersionId)
  )
    throw Error("Previous candidate is no longer active");
  if (recovering || recoveringCutover)
    assertClosedRangeCandidate(
      before,
      recoveringCutover ? cutover.sourceSha : prior.sourceSha,
    );
  if (recoveringCutover && !isDeepStrictEqual(before, oldStaged.active))
    throw Error("Previous staged baseline changed");
  const backupSha256 = await backup();
  if (!/^[a-f0-9]{64}$/.test(backupSha256 ?? ""))
    throw Error("Handoff backup unconfirmed");
  await lock("assert", owner);
  await verifySource(sha, env);
  await maintenance();
  if (
    !isDeepStrictEqual(await activeBaseline(), before) ||
    (await read()) !== previous ||
    (recoveringCutover &&
      !isDeepStrictEqual(
        await readStaged(
          cutover.candidateVersionId,
          cutover.activationVersionId,
        ),
        oldStaged,
      ))
  )
    throw Error("Handoff baseline changed");
  const assertUnstarted = () =>
    reconcileUnstarted({
      previous: cutover,
      owner,
      assertLease: () => lock("assert", owner),
      query,
    });
  if (recoveringUnstarted) await assertUnstarted();
  let raw = previous,
    state = {
      phase: "range-handoff-prepared",
      sourceSha: sha,
      activeVersionId: before.id,
      runId,
      owner,
      ...(recoveringCutover
        ? {
            migration0024Verified: true,
            migrationRunId: prior.migrationRunId,
            migrationBackupSha256: prior.migrationBackupSha256,
            migrationBackupArtifactId: prior.migrationBackupArtifactId,
          }
        : {}),
      rangeHandoff: {
        priorCheckpoint: rejected,
        ...(recovering ? { priorMigrationAttempt: prior } : {}),
        ...(recoveringCutover ? { priorCutoverAttempt: cutover } : {}),
        ...(recoveringHandoff ? { priorHandoffAttempt: prior } : {}),
        backupSha256,
        backupArtifactId: env.RELEASE_BACKUP_ARTIFACT_ID,
      },
    };
  const write = async (next) => {
    const payload = JSON.stringify(next);
    await query(
      `UPDATE task_sync_state SET payload=? WHERE id=? AND payload=? AND EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))${recovering ? " AND NOT EXISTS(SELECT 1 FROM workbench_migration_journal WHERE migration_id='0024') AND NOT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='material_large_upload_operations')" : ""}${recoveringCutover ? " AND EXISTS(SELECT 1 FROM workbench_migration_journal WHERE migration_id='0024') AND EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='material_large_upload_operations')" : ""}${recoveringCutover && !recoveringUnstarted ? " AND NOT EXISTS(SELECT 1 FROM workbench_snapshot WHERE id='model-dispatch-fence:v1') AND NOT EXISTS(SELECT 1 FROM sqlite_schema WHERE name IN ('model_dispatch_permit_precedes_attempt','model_dispatch_fence_update','model_dispatch_fence_insert','model_dispatch_permit_finish'))" : ""}${recoveringUnstarted ? " AND EXISTS(SELECT 1 FROM workbench_snapshot WHERE id='model-dispatch-fence:v1' AND payload='{\"version\":1}') AND (SELECT COUNT(*) FROM sqlite_schema WHERE type='trigger' AND name IN ('model_dispatch_permit_precedes_attempt','model_dispatch_fence_update','model_dispatch_fence_insert','model_dispatch_permit_finish'))=4" : ""}`,
      [payload, largeReleaseCheckpointKey, raw, owner],
    );
    if ((await read()) !== payload) throw Error("Handoff checkpoint changed");
    raw = payload;
    state = next;
  };
  await write(state);
  const candidate = await upload({
    active: before,
    sha,
    prepareRangeBrowser: true,
    preserveMaintenance: true,
    onUploadStarted: async () => {
      await lock("assert", owner);
      await maintenance();
      await backup();
      if (recovering) await assertMigrationAbsent();
      if (recoveringCutover) await assertCutoverStable();
      if (recoveringUnstarted) await assertUnstarted();
      await write({ ...state, phase: "range-closed-upload-starting" });
    },
    onUploaded: async (id) => {
      if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id ?? ""))
        throw Error("Range candidate id unavailable");
      await write({
        ...state,
        phase: "range-closed-uploaded",
        candidateVersionId: id,
      });
    },
  });
  if (
    candidate !== state.candidateVersionId ||
    state.phase !== "range-closed-uploaded"
  )
    throw Error("Range upload receipt unconfirmed");
  const uploadedVersion = await readCandidate(candidate);
  assertPreparedClosedCandidate(
    candidate,
    uploadedVersion,
    sha,
    before,
    matchesClosedConfiguration,
  );
  await lock("assert", owner);
  await verifySource(sha, env);
  await maintenance();
  await backup();
  if (recovering) await assertMigrationAbsent();
  if (recoveringCutover) await assertCutoverStable();
  if (recoveringUnstarted) await assertUnstarted();
  if (
    !isDeepStrictEqual(await activeBaseline(), before) ||
    (recoveringCutover &&
      !isDeepStrictEqual(
        await readStaged(
          cutover.candidateVersionId,
          cutover.activationVersionId,
        ),
        oldStaged,
      ))
  )
    throw Error("Handoff active baseline changed");
  const preselectVersion = await readCandidate(candidate);
  assertPreparedClosedCandidate(
    candidate,
    preselectVersion,
    sha,
    before,
    matchesClosedConfiguration,
  );
  if (!isDeepStrictEqual(preselectVersion.resources, uploadedVersion.resources))
    throw Error("Uploaded candidate resources changed");
  await write({ ...state, phase: "range-closed-selection-starting" });
  try {
    await select(candidate, config);
  } catch {
    /* resolve through readback */
  }
  const selected = await readActive();
  if (selected.id !== candidate || selected.version?.id !== candidate)
    throw Error("Closed range selection outcome unconfirmed");
  assertPreparedClosedCandidate(
    candidate,
    selected.version,
    sha,
    before,
    matchesClosedConfiguration,
  );
  if (!isDeepStrictEqual(selected.version.resources, uploadedVersion.resources))
    throw Error("Closed range selected resources changed");
  await lock("assert", owner);
  await maintenance();
  await write({ ...state, phase: "range-ready" });
  return {
    phase: "range-ready",
    sourceSha: sha,
    candidateVersionId: candidate,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "range-handoff-"));
  try {
    console.log(
      JSON.stringify(
        await runRangeClosedHandoff({ config: releaseConfig(directory) }),
      ),
    );
  } catch {
    console.error(
      "Range handoff stopped; reconcile its checkpoint and active version before any retry.",
    );
    process.exitCode = 1;
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}
