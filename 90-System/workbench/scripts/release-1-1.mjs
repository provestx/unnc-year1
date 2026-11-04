// User-dispatched production release. Normal releases reuse validated builds.
// The two fixed hotfix exceptions perform no CI or model smoke.
// Traffic changes only after the complete recovery artifact is saved.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { d1 } from "../../cloud-backup/cloud-api.mjs";
import { lease } from "../../cloud-backup/lease.mjs";
import { bindNativeOwner } from "./bind-native-owner.mjs";
import {
  verifiedReleaseSource,
  unvalidatedReleaseMode,
} from "./release-ci-status.mjs";
import {
  requireDispatch,
  releaseConfig,
  productionOrigin,
} from "./release-backup.mjs";
import {
  releaseFailure,
  releaseFailureText,
  addFailureDiagnostic,
} from "./release-safe-diagnostics.mjs";
import {
  readActiveVersion,
  uploadRetained,
  selectVersion,
  readUploadedCandidate,
} from "./release-retained-upload.mjs";
import { candidateConfiguration } from "./release-candidate-config.mjs";
import { setReleaseMaintenance } from "./release-maintenance-setting.mjs";
import {
  prepareSmokeAccount,
  smokeRelease,
  readOnlyReleaseSmoke,
} from "./release-smoke.mjs";
import { cleanupSmokeAccount } from "./release-smoke-account.mjs";

export const EMERGENCY_KEY = "release:emergency-1.0";
const revision = (active) =>
  active.version.annotations?.["workers/message"]?.match(
    /^UNNC Study 1\.1 ([a-f0-9]{40})$/,
  )?.[1];
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

import { verifyTestedBuild } from "./release-tested-build.mjs";
export { verifyTestedBuild } from "./release-tested-build.mjs";

export async function publicVersion({
  request = fetch,
  expectedCommit,
  attempts = 1,
  wait = pause,
} = {}) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const response = await request(
        `${productionOrigin}/api/public/app-version`,
        {
          headers: { "Cache-Control": "no-cache" },
          redirect: "error",
          signal: AbortSignal.timeout(15000),
        },
      );
      const result = await response.json();
      if (
        response.ok &&
        /^[a-f0-9]{40}$/.test(result.commit ?? "") &&
        (!expectedCommit || result.commit === expectedCommit)
      )
        return result;
    } catch {
      /* A lost response is inconclusive; a later read checks live state. */
    }
    if (attempt + 1 < attempts) await wait(5000);
  }
  throw new Error("Public release version did not read back");
}

export function priorValidationLiveBase(evidence) {
  if (evidence.fullRegression === true) return undefined;
  const base = evidence.selection?.base;
  if (!/^[a-f0-9]{40}$/.test(base ?? ""))
    throw new Error(
      "Reused targeted validation lacks a verified live baseline",
    );
  return base;
}

export async function rememberEmergencyVersion({
  active,
  query = d1,
  readPublic = publicVersion,
}) {
  const existing = await query(
    "SELECT payload FROM task_sync_state WHERE id=?",
    [EMERGENCY_KEY],
  );
  if (existing.results?.length) return;
  if (revision(active)) return; // Never replace the 1.0 recovery point with 1.1.
  const visible = await readPublic();
  if (visible.version !== "1.0")
    throw new Error("The first recovery point must be the live 1.0 release");
  const message = active.version.annotations?.["workers/message"];
  if (typeof message !== "string" || !message.endsWith(` ${visible.commit}`))
    throw new Error("Live 1.0 version and public commit disagree");
  const payload = JSON.stringify({
    versionId: active.id,
    commit: visible.commit,
    version: "1.0",
    capturedAt: new Date().toISOString(),
  });
  await query(
    "INSERT INTO task_sync_state(id,payload) VALUES(?,?) ON CONFLICT(id) DO NOTHING",
    [EMERGENCY_KEY, payload],
  );
  const read = await query("SELECT payload FROM task_sync_state WHERE id=?", [
    EMERGENCY_KEY,
  ]);
  if (read.results?.[0]?.payload !== payload)
    throw new Error("Emergency recovery point did not read back");
}

export async function publishRelease({
  sha,
  mainSha,
  tree,
  backupDirectory,
  assertLease,
  query = d1,
  readActive = readActiveVersion,
  upload = uploadRetained,
  select = selectVersion,
  maintenance = setReleaseMaintenance,
  prepareSmoke = prepareSmokeAccount,
  cleanupSmoke = cleanupSmokeAccount,
  smoke = smokeRelease,
  readOnly = false,
  readOnlySmoke = readOnlyReleaseSmoke,
  reopen = false,
  readPublic = publicVersion,
  bindOwner = bindNativeOwner,
  recordEmergency = rememberEmergencyVersion,
  resumeCandidate,
  previousVersionId,
  requiredLiveBase,
  readCandidate = readUploadedCandidate,
  checkpoint = async () => {},
  assertMain = async () => {
    const unvalidated = Boolean(unvalidatedReleaseMode());
    const promoted = await verifiedReleaseSource({
      sha: mainSha,
      repository: process.env.GITHUB_REPOSITORY,
      token: process.env.GH_TOKEN,
    });
    if (
      promoted.sha !== sha ||
      (tree && promoted.tree !== tree) ||
      (unvalidated && (sha !== mainSha || !tree))
    )
      throw new Error(
        "Reviewed tested source changed before traffic selection",
      );
    return promoted;
  },
}) {
  const mode = unvalidatedReleaseMode();
  const unvalidated = Boolean(mode);
  const preserveMaintenance = mode === "timeout-ui";
  if (reopen && (!readOnly || unvalidated))
    throw new Error("Reopening requires a qualified read-only release");
  const validation = unvalidated
    ? { validationScope: "unvalidated", testsRun: false, fullRegression: false }
    : {};
  let active, candidate, result, failure, promotion, originalMaintenance;
  const readMaintenance = async () => {
    const row = await guardedQuery(
      "SELECT payload FROM task_sync_state WHERE id=?",
      ["site:maintenance"],
    );
    if (!Array.isArray(row.results) || row.results.length > 1)
      throw new Error("Maintenance setting did not read back");
    const payload = row.results[0]?.payload ?? null;
    const parsed = payload === null ? { enabled: false } : JSON.parse(payload);
    if (typeof parsed?.enabled !== "boolean")
      throw new Error("Maintenance setting did not read back");
    return { payload, enabled: parsed.enabled };
  };
  const confirmMaintenance = async () => {
    if (!preserveMaintenance) return maintenance(guardedQuery, true);
    if (
      !originalMaintenance ||
      (await readMaintenance()).payload !== originalMaintenance.payload
    )
      throw new Error("Maintenance setting did not read back");
  };
  let phase = "read-current-release";
  let config;
  try {
    config = releaseConfig(path.join(backupDirectory, "selection"));
  } catch (cause) {
    const error = releaseFailure(cause, "prepare-selection-config");
    if (unvalidated)
      error.release = { status: "failed", buildSourceSha: sha, ...validation };
    throw error;
  }
  const guardedQuery = async (...args) => {
    await assertLease();
    return query(...args);
  };
  if (requiredLiveBase) {
    await assertLease();
    const live = await readPublic({ expectedCommit: requiredLiveBase });
    if (live.commit !== requiredLiveBase)
      throw new Error("Live baseline changed since the reused validation");
  }
  try {
    await assertLease();
    active = await readActive();
    if (
      [
        "email-6f-once",
        "openai-email-once",
        "invite-openai-once",
        "grade-fix-once",
      ].includes(process.env.RELEASE_VALIDATION_SCOPE)
    ) {
      const enabled = active.version.resources.bindings.find(
        (row) => row.name === "EMAIL_VERIFICATION_ENABLED",
      );
      if (
        ["openai-email-once", "invite-openai-once", "grade-fix-once"].includes(
          process.env.RELEASE_VALIDATION_SCOPE,
        ) &&
        !["OPENAI_API_KEY", "EMAIL_CODE_SECRET"].every((name) =>
          active.version.resources.bindings.some(
            (row) => row.name === name && row.type === "secret_text",
          ),
        )
      )
        throw new Error(
          "Both approved secrets must already exist on the active version",
        );
      if (
        process.env.RELEASE_ADD_EMAIL_BINDING !== "true" ||
        (process.env.RELEASE_VALIDATION_SCOPE !== "grade-fix-once" &&
          (process.env.RELEASE_EMAIL_TEST_RECIPIENT !== "provestx@gmail.com" ||
            (enabled &&
              (enabled.type !== "plain_text" || enabled.text !== "false")))) ||
        (process.env.RELEASE_VALIDATION_SCOPE === "grade-fix-once" &&
          enabled &&
          (enabled.type !== "plain_text" ||
            !["true", "false"].includes(enabled.text)))
      )
        throw new Error(
          "Email release configuration does not match the selected scope",
        );
    }
    if (previousVersionId || resumeCandidate) {
      phase = "verify-saved-traffic";
      if (
        !previousVersionId ||
        ![previousVersionId, resumeCandidate].includes(active.id)
      )
        throw new Error(
          "Active version changed outside the saved continuation",
        );
    }
    if (resumeCandidate) {
      phase = "verify-saved-candidate";
      const savedCandidate = await readCandidate(resumeCandidate);
      if (
        savedCandidate.annotations?.["workers/message"] !==
          `UNNC Study 1.1 ${sha}` ||
        !candidateConfiguration(active.version, savedCandidate, {
          addEmailBinding: process.env.RELEASE_ADD_EMAIL_BINDING === "true",
          emailRecipient: process.env.RELEASE_EMAIL_TEST_RECIPIENT,
        }).valid
      )
        throw new Error("Saved candidate configuration or source changed");
      candidate = resumeCandidate;
    } else if (!previousVersionId)
      await checkpoint({ previousVersionId: active.id });
    if (preserveMaintenance) {
      phase = "confirm-maintenance";
      originalMaintenance = await readMaintenance();
    }
    phase = "capture-emergency-point";
    await recordEmergency({ active, query: guardedQuery, readPublic });
    phase = preserveMaintenance ? "confirm-maintenance" : "enable-maintenance";
    await confirmMaintenance();
    await assertLease();
    let credentials;
    if (!unvalidated && !readOnly) {
      phase = "prepare-owner";
      await bindOwner({ query: guardedQuery, apply: true });
      phase = "prepare-smoke";
      credentials = await prepareSmoke(guardedQuery);
    }
    phase = "upload-retained-version";
    if (!candidate) {
      candidate = await upload({
        active,
        sha,
        addEmailBinding: process.env.RELEASE_ADD_EMAIL_BINDING === "true",
        emailRecipient: process.env.RELEASE_EMAIL_TEST_RECIPIENT,
        onUploadStarted: () => checkpoint({ phase: "upload-started" }),
        onUploadRejected: () => checkpoint({ phase: "migration-confirmed" }),
        onUploaded: async (id) => {
          candidate = id;
          await checkpoint({
            phase: "candidate-uploaded",
            candidateVersionId: id,
          });
        },
      });
      await checkpoint({
        phase: "candidate-uploaded",
        candidateVersionId: candidate,
      });
    }
    await assertLease();
    phase = "verify-promoted-main";
    promotion = await assertMain();
    phase = "select-version";
    await checkpoint({
      phase: "traffic-selection-started",
      candidateVersionId: candidate,
    });
    try {
      // A response may have been lost in the original run. Read before sending.
      if ((await readActive()).id !== candidate)
        await select(candidate, config);
    } catch (cause) {
      // Cloudflare can apply traffic before the command response is lost.
      if ((await readActive()).id !== candidate) {
        const error = releaseFailure(
          new Error("Candidate traffic selection was not confirmed"),
          phase,
        );
        addFailureDiagnostic(error, cause, phase);
        throw error;
      }
    }
    if ((await readActive()).id !== candidate)
      throw new Error("Candidate traffic did not read back");
    await checkpoint({
      phase: "traffic-selected",
      candidateVersionId: candidate,
    });
    phase = "public-version-readback";
    await readPublic({ expectedCommit: sha, attempts: 12 });
    await assertLease();
    let smokeResult = { status: "not-run-user-requested", ai: "not-run" };
    if (!unvalidated) {
      phase = readOnly ? "read-only-release-smoke" : "ordinary-account-smoke";
      smokeResult = readOnly
        ? await readOnlySmoke({
            expectedCommit: sha,
            maintenance: true,
            versionOnly: [
              "grade-fix-once",
              "learning-email-20261102-once",
              "tutorial-guide-20261102-once",
              "fixes-1-20-20261102-once",
              "recall-followup-20261102-once",
              "guided-valid-feedback-20261102-once",
              "learning-batch-20261102-once",
              "temporary-unlimited-20261102-once",
              "audit-fixes-20261102-once",
              "archived-ocr-20261102-once",
              "regeneration-denied-20261103-once",
              "provider-diagnostic-20261103-once",
              "one-time-openai-diagnostic-20261103-once",
              "scheduled-openai-diagnostic-20261103-once",
              "cleanup-openai-diagnostic-20261103-once",
              "rejected-question-retry-20261103-once",
              "queue-read-deadline-20261103-once",
              "long-question-evidence-20261103-once",
              "compact-question-evidence-20261103-once",
              "background-question-queue-20261103-once",
              "today-loading-20261103-once",
              "intake-guard-read-20261103-once",
              "serial-upload-wakeup-20261103-once",
              "grade-readbacks-20261103-once",
              "idle-prefetch-20261103-once",
              "intake-stage-timing-20261103-once",
              "verified-assets-save-20261103-once",
              "grade-identity-20261103-once",
              "queue-archive-refresh-20261103-once",
              "archived-scan-pipeline-20261103-once",
              "background-question-compat-20261103-once",
            ].includes(process.env.RELEASE_VALIDATION_SCOPE),
          })
        : await smoke({
            credentials,
            expectedCommit: sha,
            ai: !revision(active) || process.env.RELEASE_AI_SMOKE === "true",
          });
    }
    await checkpoint({
      phase: "public-readback-verified",
      candidateVersionId: candidate,
    });
    // The registered ordinary account is the sole academic maintenance
    // exception. Owner acceptance and public reopening remain separate.
    phase = "confirm-maintenance";
    await confirmMaintenance();
    if (reopen) {
      phase = "verify-before-reopening";
      await assertLease();
      await assertMain();
      if ((await readActive()).id !== candidate)
        throw new Error("Candidate traffic did not read back");
      phase = "reopen-maintenance";
      await maintenance(guardedQuery, false);
      phase = "verify-reopened-access";
      await readOnlySmoke({
        expectedCommit: sha,
        maintenance: false,
        versionOnly: [
          "grade-fix-once",
          "learning-email-20261102-once",
          "tutorial-guide-20261102-once",
          "fixes-1-20-20261102-once",
          "recall-followup-20261102-once",
          "guided-valid-feedback-20261102-once",
          "learning-batch-20261102-once",
          "temporary-unlimited-20261102-once",
          "audit-fixes-20261102-once",
          "archived-ocr-20261102-once",
          "regeneration-denied-20261103-once",
          "provider-diagnostic-20261103-once",
          "one-time-openai-diagnostic-20261103-once",
          "scheduled-openai-diagnostic-20261103-once",
          "cleanup-openai-diagnostic-20261103-once",
          "rejected-question-retry-20261103-once",
          "queue-read-deadline-20261103-once",
          "long-question-evidence-20261103-once",
          "compact-question-evidence-20261103-once",
          "background-question-queue-20261103-once",
          "today-loading-20261103-once",
          "intake-guard-read-20261103-once",
          "serial-upload-wakeup-20261103-once",
          "grade-readbacks-20261103-once",
          "idle-prefetch-20261103-once",
          "intake-stage-timing-20261103-once",
          "verified-assets-save-20261103-once",
          "grade-identity-20261103-once",
          "queue-archive-refresh-20261103-once",
          "archived-scan-pipeline-20261103-once",
          "background-question-compat-20261103-once",
        ].includes(process.env.RELEASE_VALIDATION_SCOPE),
      });
      await assertLease();
      await assertMain();
      if ((await readActive()).id !== candidate)
        throw new Error("Candidate traffic did not read back");
    }
    result = {
      status: unvalidated
        ? "published-unverified-awaiting-owner-acceptance"
        : readOnly
          ? "published-read-only-verified"
          : "published-awaiting-owner-acceptance",
      commit: sha,
      ...(unvalidated
        ? {
            buildSourceSha: sha,
            prHeadSha: promotion?.prHeadSha,
            ...validation,
          }
        : [
              "grade-fix-once",
              "learning-email-20261102-once",
              "tutorial-guide-20261102-once",
              "fixes-1-20-20261102-once",
              "recall-followup-20261102-once",
              "guided-valid-feedback-20261102-once",
              "learning-batch-20261102-once",
              "temporary-unlimited-20261102-once",
              "audit-fixes-20261102-once",
              "archived-ocr-20261102-once",
              "regeneration-denied-20261103-once",
              "provider-diagnostic-20261103-once",
              "one-time-openai-diagnostic-20261103-once",
              "scheduled-openai-diagnostic-20261103-once",
              "cleanup-openai-diagnostic-20261103-once",
              "rejected-question-retry-20261103-once",
              "queue-read-deadline-20261103-once",
              "long-question-evidence-20261103-once",
              "compact-question-evidence-20261103-once",
              "background-question-queue-20261103-once",
              "today-loading-20261103-once",
              "intake-guard-read-20261103-once",
              "serial-upload-wakeup-20261103-once",
              "grade-readbacks-20261103-once",
              "idle-prefetch-20261103-once",
              "intake-stage-timing-20261103-once",
              "verified-assets-save-20261103-once",
              "grade-identity-20261103-once",
              "queue-archive-refresh-20261103-once",
              "archived-scan-pipeline-20261103-once",
              "background-question-compat-20261103-once",
            ].includes(process.env.RELEASE_VALIDATION_SCOPE)
          ? {
              buildSourceSha: sha,
              testsRunInRelease: false,
              integrationTestedInRelease: false,
            }
          : process.env.RELEASE_VALIDATION_SCOPE === "invite-openai-once"
            ? {
                buildSourceSha: sha,
                testsRunInRelease: false,
                invitationChangesTestedInRelease: false,
              }
            : process.env.RELEASE_VALIDATION_SCOPE === "openai-email-once"
              ? {
                  buildSourceSha: sha,
                  testsRunInRelease: false,
                  priorEmailTestSourceSha:
                    "6f67419627c96874043c4061827b8c728a31f599",
                  combinedChangesTestedInRelease: false,
                }
              : process.env.RELEASE_VALIDATION_SCOPE === "email-6f-once"
                ? {
                    buildSourceSha: sha,
                    priorTestSourceSha:
                      "6f67419627c96874043c4061827b8c728a31f599",
                    testsRunInRelease: false,
                  }
                : process.env.RELEASE_VALIDATION_SCOPE === "repair-9faf-once"
                  ? {
                      buildSourceSha: sha,
                      priorTestSourceSha:
                        "9fafc4cbb6fad1edd779849ef7db8323af0d42d3",
                      testsRunInRelease: false,
                    }
                  : { testedSourceSha: sha }),
      promotedMainSha: mainSha,
      sourceTree: tree,
      maintenance:
        reopen || (preserveMaintenance && !originalMaintenance.enabled)
          ? "disabled"
          : "enabled",
      ...(preserveMaintenance ? { maintenancePreserved: true } : {}),
      smoke: smokeResult,
    };
  } catch (cause) {
    // Never open public writes, including ordinary-account smoke failures.
    // Only the separate emergency workflow can select the old 1.0 release.
    let maintenanceConfirmed = false;
    try {
      await assertLease();
      await confirmMaintenance();
      maintenanceConfirmed = true;
    } catch {
      /* Report explicitly below. */
    }
    // This launch never selects a fallback automatically, including a later
    // failed 1.1 attempt. Emergency 1.0 requires the user's explicit decision.
    const rollback = "disabled-for-this-release";
    let live = "unconfirmed";
    try {
      const current = await readActive();
      if (candidate && current.id === candidate) {
        await readPublic({ expectedCommit: sha, attempts: 2 });
        live = "candidate-1.1-verified";
      } else if (active && current.id === active.id) {
        live = revision(active) ? "previous-1.1" : "previous-1.0";
      } else live = "unexpected-version-no-override";
    } catch {
      /* A missing response cannot establish whether traffic changed. */
    }
    failure = releaseFailure(cause, phase);
    failure.message = `Release failed during ${phase}; maintenance ${maintenanceConfirmed ? (preserveMaintenance && !originalMaintenance.enabled ? "disabled" : "enabled") : "unconfirmed"}; live ${live}; rollback ${rollback}; ${failure.message}`;
    failure.release = {
      status: "failed",
      phase,
      maintenance: maintenanceConfirmed
        ? preserveMaintenance && !originalMaintenance.enabled
          ? "disabled"
          : "enabled"
        : "unconfirmed",
      ...(preserveMaintenance
        ? { maintenancePreserved: maintenanceConfirmed }
        : {}),
      rollback,
      live,
    };
  }
  // Includes preparation/upload/selection/smoke errors. The preparation helper
  // also cleans internally if INSERT applied but credentials never returned.
  if (preserveMaintenance || readOnly) {
    if (failure) failure.release.cleanup = "not-created";
    else result.cleanup = "not-created";
  } else
    try {
      const cleanup = await cleanupSmoke(guardedQuery);
      if (failure) failure.release.cleanup = cleanup.status;
      else result.cleanup = cleanup.status;
    } catch (cause) {
      if (!failure) {
        failure = releaseFailure(cause, "smoke-account-cleanup");
        failure.message = `Release failed during smoke-account-cleanup; maintenance enabled; ${failure.message}`;
        failure.release = {
          status: "failed",
          phase: "smoke-account-cleanup",
          maintenance: "enabled",
          live: "candidate-1.1-verified",
        };
      } else addFailureDiagnostic(failure, cause, "smoke-account-cleanup");
      failure.release.cleanup = "unconfirmed";
      failure.message += "; cleanup=unconfirmed";
    }
  if (failure) {
    if (unvalidated)
      failure.release = {
        ...failure.release,
        buildSourceSha: sha,
        ...validation,
        smoke: { status: "not-run-user-requested", ai: "not-run" },
      };
    throw failure;
  }
  return result;
}

function assertBackup(directory, sha) {
  const record = JSON.parse(
    fs.readFileSync(path.join(directory, "recovery.json"), "utf8"),
  );
  if (
    record.sha !== sha ||
    !record.recovery?.bookmark ||
    !fs.statSync(path.join(directory, "database.sql")).size
  )
    throw new Error("Complete current-release database backup is required");
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const mode = unvalidatedReleaseMode();
  const unvalidated = Boolean(mode);
  const preserveMaintenance = mode === "timeout-ui";
  let phase = "authorize-dispatch";
  try {
    requireDispatch();
    phase = "verify-source";
    const mainSha = process.env.GITHUB_SHA,
      sha = process.env.RELEASE_SOURCE_SHA,
      tree = process.env.RELEASE_SOURCE_TREE;
    if (!/^[a-f0-9]{40}$/.test(sha ?? "") || !/^[a-f0-9]{40}$/.test(tree ?? ""))
      throw new Error("Reviewed tested source identity is required");
    if (unvalidated && sha !== mainSha)
      throw new Error("Invalid release source");
    phase = unvalidated ? "verify-source" : "verify-tested-build";
    const build = verifyTestedBuild({ sha, tree });
    if (process.argv[2] === "--verify-live-baseline") {
      if (process.env.RELEASE_REUSE_PRIOR_VALIDATION !== "true")
        throw new Error(
          "Live baseline preflight requires prior validation reuse",
        );
      const evidence = JSON.parse(
        fs.readFileSync("outputs/release-build/regression/build.json", "utf8"),
      );
      const base = priorValidationLiveBase(evidence);
      if (base) await publicVersion({ expectedCommit: base });
      console.log(JSON.stringify({ liveBaseline: base ?? "full-regression" }));
    } else if (process.argv[2] === "--verify-build")
      console.log(
        JSON.stringify(
          unvalidated
            ? {
                ...build,
                buildSourceSha: sha,
                validationScope: "unvalidated",
                testsRun: false,
                fullRegression: false,
              }
            : build,
        ),
      );
    else {
      let requiredLiveBase;
      if (process.env.RELEASE_REUSE_PRIOR_VALIDATION === "true") {
        const evidence = JSON.parse(
          fs.readFileSync(
            "outputs/release-build/regression/build.json",
            "utf8",
          ),
        );
        requiredLiveBase = priorValidationLiveBase(evidence);
      }
      phase = "verify-backup";
      assertBackup(process.env.RELEASE_BACKUP_DIR, mainSha);
      phase = "publish-release";
      const result = await publishRelease({
        sha,
        mainSha,
        tree,
        requiredLiveBase,
        readOnly: true,
        reopen: process.env.RELEASE_REOPEN_AFTER_VERIFICATION === "true",
        backupDirectory: process.env.RELEASE_BACKUP_DIR,
        assertLease: async () => {
          await lease("renew", process.env.UNNC_LEASE_OWNER);
        },
      });
      phase = "write-summary";
      fs.appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        unvalidated
          ? `1.1 已发布但未经验证，等待 owner 验收：本次构建 main ${result.buildSourceSha}，PR head ${result.prHeadSha}，tree ${result.sourceTree}；validationScope=unvalidated，testsRun=false，fullRegression=false；未运行 GitHub CI 或学术/AI smoke；${preserveMaintenance ? "完整维护设置只读核对，未改动；真实样本另行验证。" : "维护全程开启。验收后由 owner 本人开放网站。"}\n`
          : [
                "grade-fix-once",
                "learning-email-20261102-once",
                "tutorial-guide-20261102-once",
                "fixes-1-20-20261102-once",
                "recall-followup-20261102-once",
                "guided-valid-feedback-20261102-once",
                "learning-batch-20261102-once",
                "temporary-unlimited-20261102-once",
                "audit-fixes-20261102-once",
                "archived-ocr-20261102-once",
                "regeneration-denied-20261103-once",
                "provider-diagnostic-20261103-once",
                "one-time-openai-diagnostic-20261103-once",
                "scheduled-openai-diagnostic-20261103-once",
                "cleanup-openai-diagnostic-20261103-once",
                "rejected-question-retry-20261103-once",
                "queue-read-deadline-20261103-once",
                "long-question-evidence-20261103-once",
                "compact-question-evidence-20261103-once",
                "background-question-queue-20261103-once",
                "today-loading-20261103-once",
                "intake-guard-read-20261103-once",
                "serial-upload-wakeup-20261103-once",
                "grade-readbacks-20261103-once",
                "idle-prefetch-20261103-once",
                "intake-stage-timing-20261103-once",
                "verified-assets-save-20261103-once",
                "grade-identity-20261103-once",
                "queue-archive-refresh-20261103-once",
                "archived-scan-pipeline-20261103-once",
                "background-question-compat-20261103-once",
              ].includes(process.env.RELEASE_VALIDATION_SCOPE)
            ? `Learning and email release ${result.commit}; no tests run in release; only version and maintenance read back; maintenance ${result.maintenance}. No AI or email sent.\n`
            : process.env.RELEASE_VALIDATION_SCOPE === "invite-openai-once"
              ? `Invitation release ${result.commit}; no tests run in release; earlier evidence remains scoped to original sources; maintenance ${result.maintenance}. No email or AI sent.\n`
              : process.env.RELEASE_VALIDATION_SCOPE === "openai-email-once"
                ? `Combined release ${result.commit}; no tests run in release; prior evidence remains scoped to its original sources; maintenance ${result.maintenance}. No email or AI sent.\n`
                : process.env.RELEASE_VALIDATION_SCOPE === "email-6f-once"
                  ? `1.1 已发布：本次构建 main ${result.commit}；复用 6f674196 的 11 项本地测试，发布脚本未运行新测试；维护状态 ${result.maintenance}。验证码入口保持关闭，未发送邮件。\n`
                  : process.env.RELEASE_VALIDATION_SCOPE === "repair-9faf-once"
                    ? `1.1 已发布：本次构建 main ${result.commit}；复用 9fafc4c 的 7 项本地测试，发布脚本未运行新的测试；版本、页面及接口只读冒烟通过；维护状态 ${result.maintenance}。未登录账号，未运行学术流程或 AI。\n`
                    : `1.1 已发布：受测 source ${result.commit}，提升 main ${result.promotedMainSha}；版本、页面及接口只读冒烟通过；维护状态 ${result.maintenance}。未登录账号，未运行学术流程或 AI，未创建/注销账号。\n`,
      );
      console.log(JSON.stringify(result));
    }
  } catch (error) {
    const message =
      (unvalidated
        ? "未经验证发布；validationScope=unvalidated; testsRun=false; fullRegression=false; smoke=not-run-user-requested; "
        : "") + releaseFailureText(error, phase);
    console.error(message);
    try {
      if (process.env.GITHUB_STEP_SUMMARY)
        fs.appendFileSync(
          process.env.GITHUB_STEP_SUMMARY,
          `${message}\n本次失败不自动回滚；${preserveMaintenance ? "未改写维护设置，停止并报告。" : "保持维护并按上述 live 状态修复。"}只有用户明确要求回滚后才运行应急流程。\n`,
        );
    } catch (summaryError) {
      console.error(releaseFailureText(summaryError, "write-summary"));
    }
    process.exitCode = 1;
  }
}
