import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { childOutcome, regressionProvenance } from "./node-regression.mjs";
import { createHash } from "node:crypto";

// A single reviewed digest is stored in the matching release workflow entry.
// Neither the parent nor digest can be selected by a dispatch input.
const identityIncidentBase = "b4bf22be747eab3e8cd16724d6e62b1ccece208d";
const identityIncidentFiles = [
  "tests/runtime-configuration-1-1.mjs",
  "tests/stage8-model-domain-bridges.mjs",
  "tests/phase15-production-model-ports.mjs",
  "tests/stage4-daily-usage.mjs",
  "tests/stage3-learning-client.mjs",
  "tests/stage3-integration-http.mjs",
];
const identityIncidentPattern =
  "model status|D1 account identity remains|maintenance immediately rejects|maintenance keeps the admin login|maintenance setting refuses|configured OpenAI runtime|new Luna question|old Luna question|completed old Luna|unavailable Luna|production root synthetic Luna intake|altered source, cancelled job|cancellation during transport|concurrent monthly admission|concurrent whole rounds|known not-sent refunds";
function identityIncidentSelection(cwd, head, env) {
  if (env.RELEASE_VALIDATION_SCOPE !== "targeted-main") return false;
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" });
  if (git("rev-parse", `${head}^1`).trim() !== identityIncidentBase)
    return false;
  const workflow = git("show", `${head}:.github/workflows/publish-site.yml`);
  const match = workflow.match(
    /^\s*\['b4bf22be747eab3e8cd16724d6e62b1ccece208d', '([a-f0-9]{64})'\],$/gm,
  );
  if (!match || match.length !== 1)
    throw Error("Incident validation scope missing");
  const expected = match[0].match(/[a-f0-9]{64}/)[0];
  const patch = git(
    "diff",
    "--no-ext-diff",
    "--no-color",
    "--no-renames",
    "--binary",
    "--full-index",
    identityIncidentBase,
    head,
  );
  if (/^0+$/.test(expected) || patch.split(expected).length !== 2)
    throw Error("Incident validation patch is not bound");
  const normalized = patch.replace(
    /^index [a-f0-9]{40}\.\.[a-f0-9]{40}(?: \d+)?$/gm,
    "index <normalized>",
  );
  if (
    createHash("sha256")
      .update(normalized.replace(expected, "<scope-hash>"))
      .digest("hex") !== expected
  )
    throw Error("Incident validation patch differs from reviewed scope");
  return true;
}

// Both workflow entry points execute this implementation. No credentials or
// dispatch are needed; all database and browser fixtures are disposable/local.
export function checkReleaseSource({
  cwd = process.cwd(),
  env = process.env,
} = {}) {
  const head = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd,
    encoding: "utf8",
  }).trim();
  if (
    !/^[a-f0-9]{40}$/.test(env.EXPECTED_SOURCE_SHA || "") ||
    head !== env.EXPECTED_SOURCE_SHA
  )
    throw Error("Expected source SHA differs from actual checkout");
  if (env.GITHUB_SHA && head !== env.GITHUB_SHA)
    throw Error("Event SHA differs from actual checkout");
  if (
    env.GITHUB_ACTIONS === "true" &&
    (env.GITHUB_REF !== "refs/heads/main" ||
      env.GITHUB_EVENT_NAME !== "workflow_dispatch")
  )
    throw Error("Release validation requires an exact main dispatch");
  return head;
}

const repairScope = "repair-9faf-once";
const repairBase = "9fafc4cbb6fad1edd779849ef7db8323af0d42d3";
const productionBase = "6ead2129a32a80995a7e2804f7fe88e10c24490a";
const repairFiles = [
  ".github/workflows/publish-site.yml",
  "90-System/workbench/scripts/release-1-1.mjs",
  "90-System/workbench/scripts/release-ci-status.mjs",
  "90-System/workbench/scripts/release-tested-build.mjs",
  "90-System/workbench/scripts/release-validation.mjs",
];
function checkOneTimeRepair(cwd, head) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8", timeout: 10000 }).trim();
  if (
    git("rev-parse", `${head}^1`) !== productionBase ||
    git("rev-parse", `${head}^2^`) !== repairBase ||
    git("diff", "--name-only", repairBase, head)
      .split("\n")
      .sort()
      .join("\n") !== repairFiles.join("\n")
  )
    throw Error(
      "One-time repair source does not match the approved candidate and release-only changes",
    );
}
const recallFollowupScope = "recall-followup-20261102-once";
const recallFollowupBase = "4d2eaa916f5f366e52d2cd613e0027c2c94c1ec2";
function checkRecallFollowup(cwd, head) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const files = [
    ".github/workflows/publish-site.yml",
    "90-System/workbench/scripts/prepare-openai-records.mjs",
    "90-System/workbench/scripts/release-1-1.mjs",
    "90-System/workbench/scripts/release-candidate-config.mjs",
    "90-System/workbench/scripts/release-ci-status.mjs",
    "90-System/workbench/scripts/release-maintenance-setting.mjs",
    "90-System/workbench/scripts/release-openai-records.mjs",
    "90-System/workbench/scripts/release-tested-build.mjs",
    "90-System/workbench/scripts/release-validation.mjs",
  ]
    .sort()
    .join("\n");
  if (
    git("rev-parse", `${head}^1`) !==
      "bd6048d0683d18685a4cd3687e3c5e806cb03ac0" ||
    git("rev-parse", `${head}^2^`) !== recallFollowupBase ||
    git("rev-parse", `${recallFollowupBase}^{tree}`) !==
      "2dcc4e355429eeca9837f67f2c001a239f7fb4f5" ||
    git("rev-parse", `${head}^{tree}`) !==
      git("rev-parse", `${head}^2^{tree}`) ||
    git("diff", "--name-only", recallFollowupBase, head)
      .split("\n")
      .sort()
      .join("\n") !== files
  )
    throw Error(
      "Recall/followup source does not match the authorized candidate and release-only changes",
    );
}
const guidedFeedbackScope = "guided-valid-feedback-20261102-once";
const guidedFeedbackBase = "515a8d9a39919c543d8b55e22103f115e30a8991";
function checkGuidedFeedback(cwd, head) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const files = [
    ".github/workflows/publish-site.yml",
    "90-System/workbench/scripts/prepare-openai-records.mjs",
    "90-System/workbench/scripts/release-1-1.mjs",
    "90-System/workbench/scripts/release-candidate-config.mjs",
    "90-System/workbench/scripts/release-ci-status.mjs",
    "90-System/workbench/scripts/release-maintenance-setting.mjs",
    "90-System/workbench/scripts/release-openai-records.mjs",
    "90-System/workbench/scripts/release-tested-build.mjs",
    "90-System/workbench/scripts/release-validation.mjs",
  ]
    .sort()
    .join("\n");
  if (
    git("rev-parse", `${head}^1`) !==
      "8c1e3920b9b75588d5a46f68c33e4db4648938ec" ||
    git("rev-parse", `${head}^2^`) !== guidedFeedbackBase ||
    git("rev-parse", `${guidedFeedbackBase}^{tree}`) !==
      "7d04d6e77c15fb59d01215c4574aaefcb68060fc" ||
    git("rev-parse", `${head}^{tree}`) !==
      git("rev-parse", `${head}^2^{tree}`) ||
    git("diff", "--name-only", guidedFeedbackBase, head)
      .split("\n")
      .sort()
      .join("\n") !== files
  )
    throw Error(
      "Guided feedback source does not match the authorized candidate and release-only changes",
    );
}
const learningBatchScope = "learning-batch-20261102-once";
const learningBatchBase = "231b715500fca2b95db8873960eb23315f29e157";
function checkLearningBatch(cwd, head) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const files = [
    ".github/workflows/publish-site.yml",
    "90-System/workbench/scripts/prepare-openai-records.mjs",
    "90-System/workbench/scripts/release-1-1.mjs",
    "90-System/workbench/scripts/release-candidate-config.mjs",
    "90-System/workbench/scripts/release-ci-status.mjs",
    "90-System/workbench/scripts/release-maintenance-setting.mjs",
    "90-System/workbench/scripts/release-openai-records.mjs",
    "90-System/workbench/scripts/release-tested-build.mjs",
    "90-System/workbench/scripts/release-validation.mjs",
  ]
    .sort()
    .join("\n");
  if (
    git("rev-parse", `${head}^1`) !==
      "74a889a1a2a2e8e0f0468eab0af876daa0bda034" ||
    git("rev-parse", `${head}^2^`) !== learningBatchBase ||
    git("rev-parse", `${learningBatchBase}^{tree}`) !==
      "055e158e7c6dbdc3f40fdd4f6c742ae731e44a16" ||
    git("rev-parse", `${head}^{tree}`) !==
      git("rev-parse", `${head}^2^{tree}`) ||
    git("diff", "--name-only", learningBatchBase, head)
      .split("\n")
      .sort()
      .join("\n") !== files
  )
    throw Error(
      "Learning batch source does not match the authorized candidate and release-only changes",
    );
}
const temporaryQuotaScope = "temporary-unlimited-20261102-once";
const temporaryQuotaBase = "ebe2916f752a5b04a96f2a2a9d6bb8f22f6816cd";
function checkTemporaryQuota(cwd, head) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const files = [
    ".github/workflows/publish-site.yml",
    "90-System/workbench/scripts/prepare-openai-records.mjs",
    "90-System/workbench/scripts/release-1-1.mjs",
    "90-System/workbench/scripts/release-candidate-config.mjs",
    "90-System/workbench/scripts/release-ci-status.mjs",
    "90-System/workbench/scripts/release-maintenance-setting.mjs",
    "90-System/workbench/scripts/release-openai-records.mjs",
    "90-System/workbench/scripts/release-tested-build.mjs",
    "90-System/workbench/scripts/release-validation.mjs",
  ]
    .sort()
    .join("\n");
  if (
    git("rev-parse", `${head}^1`) !==
      "a0aa1d08b0d079f628795430f02846de6a271cb5" ||
    git("rev-parse", `${head}^2^`) !== temporaryQuotaBase ||
    git("rev-parse", `${temporaryQuotaBase}^{tree}`) !==
      "ad3cecda1092eeb218333e7dff52d37596dce6c5" ||
    git("rev-parse", `${head}^{tree}`) !==
      git("rev-parse", `${head}^2^{tree}`) ||
    git("diff", "--name-only", temporaryQuotaBase, head)
      .split("\n")
      .sort()
      .join("\n") !== files
  )
    throw Error(
      "Learning batch source does not match the authorized candidate and release-only changes",
    );
}
const auditFixesScope = "audit-fixes-20261102-once";
const auditFixesBase = "6fecbe870dbbc709297bc276d2bf92c43b212a2e";
function checkAuditFixes(cwd, head) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const files = [
    ".github/workflows/publish-site.yml",
    "90-System/workbench/scripts/prepare-openai-records.mjs",
    "90-System/workbench/scripts/release-1-1.mjs",
    "90-System/workbench/scripts/release-candidate-config.mjs",
    "90-System/workbench/scripts/release-ci-status.mjs",
    "90-System/workbench/scripts/release-maintenance-setting.mjs",
    "90-System/workbench/scripts/release-openai-records.mjs",
    "90-System/workbench/scripts/release-tested-build.mjs",
    "90-System/workbench/scripts/release-validation.mjs",
  ]
    .sort()
    .join("\n");
  if (
    git("rev-parse", `${head}^1`) !==
      "15d9489d2f1884847fe75a16d9e3a8454b9957fc" ||
    git("rev-parse", `${head}^2^`) !== auditFixesBase ||
    git("rev-parse", `${auditFixesBase}^{tree}`) !==
      "fdc54706ac40470a9a2c8dc59de6831b06c4ff94" ||
    git("rev-parse", `${head}^{tree}`) !==
      git("rev-parse", `${head}^2^{tree}`) ||
    git("diff", "--name-only", auditFixesBase, head)
      .split("\n")
      .sort()
      .join("\n") !== files
  )
    throw Error(
      "Audit fixes source does not match the authorized candidate and release-only changes",
    );
}
const archivedOcrScope = "archived-ocr-20261102-once";
const archivedOcrBase = "bd550d62d0a5b81005e259699d136bba46dd3455";
function checkArchivedOcr(cwd, head) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const files = [
    ".github/workflows/publish-site.yml",
    "90-System/workbench/scripts/prepare-openai-records.mjs",
    "90-System/workbench/scripts/release-1-1.mjs",
    "90-System/workbench/scripts/release-candidate-config.mjs",
    "90-System/workbench/scripts/release-ci-status.mjs",
    "90-System/workbench/scripts/release-maintenance-setting.mjs",
    "90-System/workbench/scripts/release-openai-records.mjs",
    "90-System/workbench/scripts/release-tested-build.mjs",
    "90-System/workbench/scripts/release-validation.mjs",
  ]
    .sort()
    .join("\n");
  if (
    git("rev-parse", `${head}^1`) !==
      "fa2c6ba7044acedd4c1e38198e24d5a314d6f45d" ||
    git("rev-parse", `${head}^2^`) !== archivedOcrBase ||
    git("rev-parse", `${archivedOcrBase}^{tree}`) !==
      "fa83f0659f8339c427ba8b52e1bceba64ea53fdd" ||
    git("rev-parse", `${head}^{tree}`) !==
      git("rev-parse", `${head}^2^{tree}`) ||
    git("diff", "--name-only", archivedOcrBase, head)
      .split("\n")
      .sort()
      .join("\n") !== files
  )
    throw Error(
      "Archived OCR source does not match the authorized candidate and release-only changes",
    );
}
const providerDenialScope = "regeneration-denied-20261103-once";
const providerDenialBase = "4e944ad32693ee5eb08361e37fba3a5788d34f6c";
function checkProviderDenial(cwd, head) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const files = [
    ".github/workflows/publish-site.yml",
    "90-System/workbench/scripts/prepare-openai-records.mjs",
    "90-System/workbench/scripts/release-1-1.mjs",
    "90-System/workbench/scripts/release-candidate-config.mjs",
    "90-System/workbench/scripts/release-ci-status.mjs",
    "90-System/workbench/scripts/release-maintenance-setting.mjs",
    "90-System/workbench/scripts/release-openai-records.mjs",
    "90-System/workbench/scripts/release-tested-build.mjs",
    "90-System/workbench/scripts/release-validation.mjs",
  ]
    .sort()
    .join("\n");
  if (
    git("rev-parse", `${head}^1`) !==
      "6605a0aed63b19969f13a89ff72eb4d5308e5e58" ||
    git("rev-parse", `${head}^2^`) !== providerDenialBase ||
    git("rev-parse", `${providerDenialBase}^{tree}`) !==
      "7a8be249e8ea5c21dd062268df9277f7a2450026" ||
    git("rev-parse", `${head}^{tree}`) !==
      git("rev-parse", `${head}^2^{tree}`) ||
    git("diff", "--name-only", providerDenialBase, head)
      .split("\n")
      .sort()
      .join("\n") !== files
  )
    throw Error(
      "Provider denial source does not match the authorized candidate and release-only changes",
    );
}
const safeProviderScope = "provider-diagnostic-20261103-once";
const safeProviderBase = "6ec39fa9c2c2740d3eefade20677b877b6e24382";
function checkSafeProvider(cwd, head) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const files = [
    ".github/workflows/publish-site.yml",
    "90-System/workbench/scripts/prepare-openai-records.mjs",
    "90-System/workbench/scripts/release-1-1.mjs",
    "90-System/workbench/scripts/release-candidate-config.mjs",
    "90-System/workbench/scripts/release-ci-status.mjs",
    "90-System/workbench/scripts/release-maintenance-setting.mjs",
    "90-System/workbench/scripts/release-openai-records.mjs",
    "90-System/workbench/scripts/release-tested-build.mjs",
    "90-System/workbench/scripts/release-validation.mjs",
  ]
    .sort()
    .join("\n");
  if (
    git("rev-parse", `${head}^1`) !==
      "3c96461c867d44d2b7f912d76b68205c9593fde9" ||
    git("rev-parse", `${head}^2^`) !== safeProviderBase ||
    git("rev-parse", `${safeProviderBase}^{tree}`) !==
      "758a5c2ee84e1041ebffe29925d263d08c9c486d" ||
    git("rev-parse", `${head}^{tree}`) !==
      git("rev-parse", `${head}^2^{tree}`) ||
    git("diff", "--name-only", safeProviderBase, head)
      .split("\n")
      .sort()
      .join("\n") !== files
  )
    throw Error(
      "Safe provider diagnostic source does not match the authorized candidate and release-only changes",
    );
}
const oneTimeDiagnosticScope = "one-time-openai-diagnostic-20261103-once";
const oneTimeDiagnosticBase = "3cba59578df05e1700254e9d3820acec65f308c6";
function checkOneTimeDiagnostic(cwd, head) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const files = [
    ".github/workflows/publish-site.yml",
    "90-System/workbench/scripts/prepare-openai-records.mjs",
    "90-System/workbench/scripts/release-1-1.mjs",
    "90-System/workbench/scripts/release-candidate-config.mjs",
    "90-System/workbench/scripts/release-ci-status.mjs",
    "90-System/workbench/scripts/release-maintenance-setting.mjs",
    "90-System/workbench/scripts/release-openai-records.mjs",
    "90-System/workbench/scripts/release-tested-build.mjs",
    "90-System/workbench/scripts/release-validation.mjs",
  ]
    .sort()
    .join("\n");
  if (
    git("rev-parse", `${head}^1`) !==
      "7df30679afd37ae68d5e0c547c3374b08460b40e" ||
    git("rev-parse", `${head}^2^`) !== oneTimeDiagnosticBase ||
    git("rev-parse", `${oneTimeDiagnosticBase}^{tree}`) !==
      "5be3a7e1b1de75712d82a8978277e4baaac8e860" ||
    git("rev-parse", `${head}^{tree}`) !==
      git("rev-parse", `${head}^2^{tree}`) ||
    git("diff", "--name-only", oneTimeDiagnosticBase, head)
      .split("\n")
      .sort()
      .join("\n") !== files
  )
    throw Error(
      "One-time diagnostic source does not match the authorized candidate and release-only changes",
    );
}
const scheduledDiagnosticScope = "scheduled-openai-diagnostic-20261103-once";
const scheduledDiagnosticBase = "b2767ea711e93a96494f64813cdcd5898dc42c6d";
function checkScheduledDiagnostic(cwd, head) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const files = [
    ".github/workflows/publish-site.yml",
    "90-System/workbench/scripts/prepare-openai-records.mjs",
    "90-System/workbench/scripts/release-1-1.mjs",
    "90-System/workbench/scripts/release-candidate-config.mjs",
    "90-System/workbench/scripts/release-ci-status.mjs",
    "90-System/workbench/scripts/release-maintenance-setting.mjs",
    "90-System/workbench/scripts/release-openai-records.mjs",
    "90-System/workbench/scripts/release-tested-build.mjs",
    "90-System/workbench/scripts/release-validation.mjs",
  ]
    .sort()
    .join("\n");
  if (
    git("rev-parse", `${head}^1`) !==
      "4e065478fd824c3e1cdde648559f7bd168c361f4" ||
    git("rev-parse", `${head}^2^`) !== scheduledDiagnosticBase ||
    git("rev-parse", `${scheduledDiagnosticBase}^{tree}`) !==
      "ab2df94fc8f51f45e9cc00023a321ef7f5abfff2" ||
    git("rev-parse", `${head}^{tree}`) !==
      git("rev-parse", `${head}^2^{tree}`) ||
    git("diff", "--name-only", scheduledDiagnosticBase, head)
      .split("\n")
      .sort()
      .join("\n") !== files
  )
    throw Error(
      "Scheduled diagnostic source does not match the authorized candidate and release-only changes",
    );
}
const cleanupDiagnosticScope = "cleanup-openai-diagnostic-20261103-once";
const cleanupDiagnosticBase = "956f7ac307c962f4e5a155b9a85287fafefba2e2";
function checkCleanupDiagnostic(cwd, head) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const files = [
    ".github/workflows/publish-site.yml",
    "90-System/workbench/scripts/prepare-openai-records.mjs",
    "90-System/workbench/scripts/release-1-1.mjs",
    "90-System/workbench/scripts/release-candidate-config.mjs",
    "90-System/workbench/scripts/release-ci-status.mjs",
    "90-System/workbench/scripts/release-maintenance-setting.mjs",
    "90-System/workbench/scripts/release-openai-records.mjs",
    "90-System/workbench/scripts/release-tested-build.mjs",
    "90-System/workbench/scripts/release-validation.mjs",
  ]
    .sort()
    .join("\n");
  if (
    git("rev-parse", `${head}^1`) !==
      "15f127685639c7059998b6dabb061437eb65d69a" ||
    git("rev-parse", `${head}^2^`) !== cleanupDiagnosticBase ||
    git("rev-parse", `${cleanupDiagnosticBase}^{tree}`) !==
      "e194cb2f01e26bad7f80d00e1b765dbc72946a3d" ||
    git("rev-parse", `${head}^{tree}`) !==
      git("rev-parse", `${head}^2^{tree}`) ||
    git("diff", "--name-only", cleanupDiagnosticBase, head)
      .split("\n")
      .sort()
      .join("\n") !== files
  )
    throw Error(
      "Diagnostic cleanup source does not match the authorized candidate and release-only changes",
    );
}
const retryProviderScope = "rejected-question-retry-20261103-once";
const retryProviderBase = "065924e18716fbfa09c5e947904ae6502614738f";
function checkRetryProvider(cwd, head) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const files = [
    ".github/workflows/publish-site.yml",
    "90-System/workbench/scripts/prepare-openai-records.mjs",
    "90-System/workbench/scripts/release-1-1.mjs",
    "90-System/workbench/scripts/release-candidate-config.mjs",
    "90-System/workbench/scripts/release-ci-status.mjs",
    "90-System/workbench/scripts/release-maintenance-setting.mjs",
    "90-System/workbench/scripts/release-openai-records.mjs",
    "90-System/workbench/scripts/release-tested-build.mjs",
    "90-System/workbench/scripts/release-validation.mjs",
  ]
    .sort()
    .join("\n");
  if (
    git("rev-parse", `${head}^1`) !==
      "6d6cd304c72caa5e4154603fa2ade7c90048ce1e" ||
    git("rev-parse", `${head}^2^`) !== retryProviderBase ||
    git("rev-parse", `${retryProviderBase}^{tree}`) !==
      "451d7e4810fdec3a6cfb84ae1986b538929a3d7c" ||
    git("rev-parse", `${head}^{tree}`) !==
      git("rev-parse", `${head}^2^{tree}`) ||
    git("diff", "--name-only", retryProviderBase, head)
      .split("\n")
      .sort()
      .join("\n") !== files
  )
    throw Error(
      "Rejected question retry source does not match the authorized candidate and release-only changes",
    );
}
const queueReadScope = "queue-read-deadline-20261103-once";
const queueReadBase = "9f8485b96fac77884c756fc03b3964811a7c8f72";
function checkQueueRead(cwd, head) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const files = [
    ".github/workflows/publish-site.yml",
    "90-System/workbench/scripts/prepare-openai-records.mjs",
    "90-System/workbench/scripts/release-1-1.mjs",
    "90-System/workbench/scripts/release-candidate-config.mjs",
    "90-System/workbench/scripts/release-ci-status.mjs",
    "90-System/workbench/scripts/release-maintenance-setting.mjs",
    "90-System/workbench/scripts/release-openai-records.mjs",
    "90-System/workbench/scripts/release-tested-build.mjs",
    "90-System/workbench/scripts/release-validation.mjs",
  ]
    .sort()
    .join("\n");
  if (
    git("rev-parse", `${head}^1`) !==
      "2ce7ae06de2c461de7fc90e56eed16e51470024e" ||
    git("rev-parse", `${head}^2^`) !== queueReadBase ||
    git("rev-parse", `${queueReadBase}^{tree}`) !==
      "cc754869131a71f7bccf93c8d307e57d2d970ac0" ||
    git("rev-parse", `${head}^{tree}`) !==
      git("rev-parse", `${head}^2^{tree}`) ||
    git("diff", "--name-only", queueReadBase, head)
      .split("\n")
      .sort()
      .join("\n") !== files
  )
    throw Error(
      "Rejected question retry source does not match the authorized candidate and release-only changes",
    );
}
const longEvidenceScope = "long-question-evidence-20261103-once";
const longEvidenceBase = "041d24c86d8d65d160cbb75623908818b349dbe1";
function checkLongEvidence(cwd, head) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const files = [
    ".github/workflows/publish-site.yml",
    "90-System/workbench/scripts/prepare-openai-records.mjs",
    "90-System/workbench/scripts/release-1-1.mjs",
    "90-System/workbench/scripts/release-candidate-config.mjs",
    "90-System/workbench/scripts/release-ci-status.mjs",
    "90-System/workbench/scripts/release-maintenance-setting.mjs",
    "90-System/workbench/scripts/release-openai-records.mjs",
    "90-System/workbench/scripts/release-tested-build.mjs",
    "90-System/workbench/scripts/release-validation.mjs",
  ]
    .sort()
    .join("\n");
  if (
    git("rev-parse", `${head}^1`) !==
      "9838a657d196a036675325938c43912126f67374" ||
    git("rev-parse", `${head}^2^`) !== longEvidenceBase ||
    git("rev-parse", `${longEvidenceBase}^{tree}`) !==
      "4bb1c55fcf4314b1099fb4f0fd76a2e892978aaa" ||
    git("rev-parse", `${head}^{tree}`) !==
      git("rev-parse", `${head}^2^{tree}`) ||
    git("diff", "--name-only", longEvidenceBase, head)
      .split("\n")
      .sort()
      .join("\n") !== files
  )
    throw Error(
      "Long question evidence source does not match the authorized candidate and release-only changes",
    );
}
const backgroundCompatScope = "background-question-compat-20261103-once";
const backgroundCompatBase = "4963f1c01bd96f0fe7b87255226273a9f27dbad7";
function checkBackgroundCompat(cwd, head) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const files = [
    ".github/workflows/publish-site.yml",
    "90-System/workbench/scripts/prepare-openai-records.mjs",
    "90-System/workbench/scripts/release-1-1.mjs",
    "90-System/workbench/scripts/release-candidate-config.mjs",
    "90-System/workbench/scripts/release-ci-status.mjs",
    "90-System/workbench/scripts/release-maintenance-setting.mjs",
    "90-System/workbench/scripts/release-openai-records.mjs",
    "90-System/workbench/scripts/release-tested-build.mjs",
    "90-System/workbench/scripts/release-validation.mjs",
  ]
    .sort()
    .join("\n");
  if (
    git("rev-parse", `${head}^1`) !==
      "51d678ab13f7d69fe1b8a87395a3f6778c9f786a" ||
    git("rev-parse", `${head}^2^`) !== backgroundCompatBase ||
    git("rev-parse", `${backgroundCompatBase}^{tree}`) !==
      "530651dde900f7d92db78546d584f5bf98cb733f" ||
    git("rev-parse", `${head}^{tree}`) !==
      git("rev-parse", `${head}^2^{tree}`) ||
    git("diff", "--name-only", backgroundCompatBase, head)
      .split("\n")
      .sort()
      .join("\n") !== files
  )
    throw Error(
      "Background question compatibility source does not match the authorized candidate and release-only changes",
    );
}
const todayLoadingScope = "today-loading-20261103-once";
const todayLoadingBase = "ef87ebdaeaa6f1601b47f39db404a1afa713e26a";
function checkTodayLoading(cwd, head) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const files = [
    ".github/workflows/publish-site.yml",
    "90-System/workbench/scripts/prepare-openai-records.mjs",
    "90-System/workbench/scripts/release-1-1.mjs",
    "90-System/workbench/scripts/release-candidate-config.mjs",
    "90-System/workbench/scripts/release-ci-status.mjs",
    "90-System/workbench/scripts/release-maintenance-setting.mjs",
    "90-System/workbench/scripts/release-openai-records.mjs",
    "90-System/workbench/scripts/release-tested-build.mjs",
    "90-System/workbench/scripts/release-validation.mjs",
  ]
    .sort()
    .join("\n");
  if (
    git("rev-parse", `${head}^1`) !==
      "8d0b720b39e0be02cbe87d57949558a539e263a5" ||
    git("rev-parse", `${head}^2^`) !== todayLoadingBase ||
    git("rev-parse", `${todayLoadingBase}^{tree}`) !==
      "1341c1cddfb196cda1002d5b2465e595d4cf6719" ||
    git("rev-parse", `${head}^{tree}`) !==
      git("rev-parse", `${head}^2^{tree}`) ||
    git("diff", "--name-only", todayLoadingBase, head)
      .split("\n")
      .sort()
      .join("\n") !== files
  )
    throw Error(
      "Today loading source does not match the authorized candidate and release-only changes",
    );
}
const intakeGuardReadScope = "intake-guard-read-20261103-once";
const intakeGuardReadBase = "1f5a2526e08ee740ed19754474c45d792fb1d5ab";
function checkIntakeGuardRead(cwd, head) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const files = [
    ".github/workflows/publish-site.yml",
    "90-System/workbench/scripts/prepare-openai-records.mjs",
    "90-System/workbench/scripts/release-1-1.mjs",
    "90-System/workbench/scripts/release-candidate-config.mjs",
    "90-System/workbench/scripts/release-ci-status.mjs",
    "90-System/workbench/scripts/release-maintenance-setting.mjs",
    "90-System/workbench/scripts/release-openai-records.mjs",
    "90-System/workbench/scripts/release-tested-build.mjs",
    "90-System/workbench/scripts/release-validation.mjs",
  ]
    .sort()
    .join("\n");
  if (
    git("rev-parse", `${head}^1`) !==
      "dfc318f4874b35e371bf9df9d2826c278e5837f7" ||
    git("rev-parse", `${head}^2^`) !== intakeGuardReadBase ||
    git("rev-parse", `${intakeGuardReadBase}^{tree}`) !==
      "3ac5d36a14cc19a188295770ad07985e30f7c9fe" ||
    git("rev-parse", `${head}^{tree}`) !==
      git("rev-parse", `${head}^2^{tree}`) ||
    git("diff", "--name-only", intakeGuardReadBase, head)
      .split("\n")
      .sort()
      .join("\n") !== files
  )
    throw Error(
      "Intake guard read source does not match the authorized candidate and release-only changes",
    );
}
const serialUploadScope = "serial-upload-wakeup-20261103-once";
const serialUploadBase = "cb54f357dd9ca04d5c9633726ace841d8bdf4ac7";
function checkSerialUpload(cwd, head) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const files = [
    ".github/workflows/publish-site.yml",
    "90-System/workbench/scripts/prepare-openai-records.mjs",
    "90-System/workbench/scripts/release-1-1.mjs",
    "90-System/workbench/scripts/release-candidate-config.mjs",
    "90-System/workbench/scripts/release-ci-status.mjs",
    "90-System/workbench/scripts/release-maintenance-setting.mjs",
    "90-System/workbench/scripts/release-openai-records.mjs",
    "90-System/workbench/scripts/release-tested-build.mjs",
    "90-System/workbench/scripts/release-validation.mjs",
  ]
    .sort()
    .join("\n");
  if (
    git("rev-parse", `${head}^1`) !==
      "999e408480c4821f9ddcb08d92e86e091d59645c" ||
    git("rev-parse", `${head}^2^`) !== serialUploadBase ||
    git("rev-parse", `${serialUploadBase}^{tree}`) !==
      "c573fb21d3b57e936641143bdb6f4f8344d7ba01" ||
    git("rev-parse", `${head}^{tree}`) !==
      git("rev-parse", `${head}^2^{tree}`) ||
    git("diff", "--name-only", serialUploadBase, head)
      .split("\n")
      .sort()
      .join("\n") !== files
  )
    throw Error(
      "Serial upload source does not match the authorized candidate and release-only changes",
    );
}
const gradeReadbacksScope = "grade-readbacks-20261103-once";
const gradeReadbacksBase = "6bef9a492d73abe6681632bbbd9078692cd2a063";
function checkGradeReadbacks(cwd, head) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const files = [
    ".github/workflows/publish-site.yml",
    "90-System/workbench/scripts/prepare-openai-records.mjs",
    "90-System/workbench/scripts/release-1-1.mjs",
    "90-System/workbench/scripts/release-candidate-config.mjs",
    "90-System/workbench/scripts/release-ci-status.mjs",
    "90-System/workbench/scripts/release-maintenance-setting.mjs",
    "90-System/workbench/scripts/release-openai-records.mjs",
    "90-System/workbench/scripts/release-tested-build.mjs",
    "90-System/workbench/scripts/release-validation.mjs",
  ]
    .sort()
    .join("\n");
  if (
    git("rev-parse", `${head}^1`) !==
      "1af612da562594ae5220a1b1d05e1d5eb4a0a5eb" ||
    git("rev-parse", `${head}^2^`) !== gradeReadbacksBase ||
    git("rev-parse", `${gradeReadbacksBase}^{tree}`) !==
      "9b065912ac568495ccda205496a8cbafd8a5173d" ||
    git("rev-parse", `${head}^{tree}`) !==
      git("rev-parse", `${head}^2^{tree}`) ||
    git("diff", "--name-only", gradeReadbacksBase, head)
      .split("\n")
      .sort()
      .join("\n") !== files
  )
    throw Error(
      "Grade readbacks source does not match the authorized candidate and release-only changes",
    );
}
const idlePrefetchScope = "idle-prefetch-20261103-once";
const idlePrefetchBase = "6aa5f6abc026b14dc73913d15efe6586cd6061f0";
function checkIdlePrefetch(cwd, head) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const files = [
    ".github/workflows/publish-site.yml",
    "90-System/workbench/scripts/prepare-openai-records.mjs",
    "90-System/workbench/scripts/release-1-1.mjs",
    "90-System/workbench/scripts/release-candidate-config.mjs",
    "90-System/workbench/scripts/release-ci-status.mjs",
    "90-System/workbench/scripts/release-maintenance-setting.mjs",
    "90-System/workbench/scripts/release-openai-records.mjs",
    "90-System/workbench/scripts/release-tested-build.mjs",
    "90-System/workbench/scripts/release-validation.mjs",
  ]
    .sort()
    .join("\n");
  if (
    git("rev-parse", `${head}^1`) !==
      "b1f9abb52d39cd1a992b25e409a56386a8bd57bd" ||
    git("rev-parse", `${head}^2^`) !== idlePrefetchBase ||
    git("rev-parse", `${idlePrefetchBase}^{tree}`) !==
      "d082cb556b20d21d1bb616411db69c5d602e6ded" ||
    git("rev-parse", `${head}^{tree}`) !==
      git("rev-parse", `${head}^2^{tree}`) ||
    git("diff", "--name-only", idlePrefetchBase, head)
      .split("\n")
      .sort()
      .join("\n") !== files
  )
    throw Error(
      "Idle prefetch source does not match the authorized candidate and release-only changes",
    );
}
const verifiedAssetsScope = "verified-assets-save-20261103-once";
const verifiedAssetsBase = "d546f0fc0927d318d1a1a5b331f01b6d9d90d098";
function checkVerifiedAssets(cwd, head) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const files = [
    ".github/workflows/publish-site.yml",
    "90-System/workbench/scripts/prepare-openai-records.mjs",
    "90-System/workbench/scripts/release-1-1.mjs",
    "90-System/workbench/scripts/release-candidate-config.mjs",
    "90-System/workbench/scripts/release-ci-status.mjs",
    "90-System/workbench/scripts/release-maintenance-setting.mjs",
    "90-System/workbench/scripts/release-openai-records.mjs",
    "90-System/workbench/scripts/release-tested-build.mjs",
    "90-System/workbench/scripts/release-validation.mjs",
  ]
    .sort()
    .join("\n");
  if (
    git("rev-parse", `${head}^1`) !==
      "54ef2e6ebc98efccacde7a14b4a60da749347f71" ||
    git("rev-parse", `${head}^2^`) !== verifiedAssetsBase ||
    git("rev-parse", `${verifiedAssetsBase}^{tree}`) !==
      "7ec76d3564ffe866c2252b6379c5547f179755e8" ||
    git("rev-parse", `${head}^{tree}`) !==
      git("rev-parse", `${head}^2^{tree}`) ||
    git("diff", "--name-only", verifiedAssetsBase, head)
      .split("\n")
      .sort()
      .join("\n") !== files
  )
    throw Error(
      "Verified assets source does not match the authorized candidate and release-only changes",
    );
}
const intakeTimingScope = "intake-stage-timing-20261103-once";
const intakeTimingBase = "1f120d5dc8ad4d8b562babc7728cd25480a7eaf7";
function checkIntakeTiming(cwd, head) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const files = [
    ".github/workflows/publish-site.yml",
    "90-System/workbench/scripts/prepare-openai-records.mjs",
    "90-System/workbench/scripts/release-1-1.mjs",
    "90-System/workbench/scripts/release-candidate-config.mjs",
    "90-System/workbench/scripts/release-ci-status.mjs",
    "90-System/workbench/scripts/release-maintenance-setting.mjs",
    "90-System/workbench/scripts/release-openai-records.mjs",
    "90-System/workbench/scripts/release-tested-build.mjs",
    "90-System/workbench/scripts/release-validation.mjs",
  ]
    .sort()
    .join("\n");
  if (
    git("rev-parse", `${head}^1`) !==
      "834f4bcdab57948b7a0c2af44e2ac6241933a8dc" ||
    git("rev-parse", `${head}^2^`) !== intakeTimingBase ||
    git("rev-parse", `${intakeTimingBase}^{tree}`) !==
      "2ff1f85eb72e793c7e3a51d713e76e88d45169a5" ||
    git("rev-parse", `${head}^{tree}`) !==
      git("rev-parse", `${head}^2^{tree}`) ||
    git("diff", "--name-only", intakeTimingBase, head)
      .split("\n")
      .sort()
      .join("\n") !== files
  )
    throw Error(
      "Intake timing source does not match the authorized candidate and release-only changes",
    );
}
const gradeIdentityScope = "grade-identity-20261103-once";
const gradeIdentityBase = "bca2e77f050030667f8ce3e8b0bb3ba797626efe";
function checkGradeIdentity(cwd, head) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const files = [
    ".github/workflows/publish-site.yml",
    "90-System/workbench/scripts/prepare-openai-records.mjs",
    "90-System/workbench/scripts/release-1-1.mjs",
    "90-System/workbench/scripts/release-candidate-config.mjs",
    "90-System/workbench/scripts/release-ci-status.mjs",
    "90-System/workbench/scripts/release-maintenance-setting.mjs",
    "90-System/workbench/scripts/release-openai-records.mjs",
    "90-System/workbench/scripts/release-tested-build.mjs",
    "90-System/workbench/scripts/release-validation.mjs",
  ]
    .sort()
    .join("\n");
  if (
    git("rev-parse", `${head}^1`) !==
      "b354b6c2d79504fc8d467963ff9636be584e39e9" ||
    git("rev-parse", `${head}^2^`) !== gradeIdentityBase ||
    git("rev-parse", `${gradeIdentityBase}^{tree}`) !==
      "c36cef1052a21e7873317b17eb2f75e3b63f11e4" ||
    git("rev-parse", `${head}^{tree}`) !==
      git("rev-parse", `${head}^2^{tree}`) ||
    git("diff", "--name-only", gradeIdentityBase, head)
      .split("\n")
      .sort()
      .join("\n") !== files
  )
    throw Error(
      "Grade identity source does not match the authorized candidate and release-only changes",
    );
}
const archivedScanScope = "archived-scan-pipeline-20261103-once";
const archivedScanBase = "e9a2ed6cd77ee143b7f16c58bf33a2d22f89c355";
function checkArchivedScan(cwd, head) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const files = [
    ".github/workflows/publish-site.yml",
    "90-System/workbench/scripts/prepare-openai-records.mjs",
    "90-System/workbench/scripts/release-1-1.mjs",
    "90-System/workbench/scripts/release-candidate-config.mjs",
    "90-System/workbench/scripts/release-ci-status.mjs",
    "90-System/workbench/scripts/release-maintenance-setting.mjs",
    "90-System/workbench/scripts/release-openai-records.mjs",
    "90-System/workbench/scripts/release-tested-build.mjs",
    "90-System/workbench/scripts/release-validation.mjs",
  ]
    .sort()
    .join("\n");
  if (
    git("rev-parse", `${head}^1`) !==
      "aeb38b6410108c99a810ad37dca0ce8318aeda63" ||
    git("rev-parse", `${head}^2^`) !== archivedScanBase ||
    git("rev-parse", `${archivedScanBase}^{tree}`) !==
      "b158cef714c81ce13d16830d10690cbb5ba68e6e" ||
    git("rev-parse", `${head}^{tree}`) !==
      git("rev-parse", `${head}^2^{tree}`) ||
    git("diff", "--name-only", archivedScanBase, head)
      .split("\n")
      .sort()
      .join("\n") !== files
  )
    throw Error(
      "Archived scan source does not match the authorized candidate and release-only changes",
    );
}
const queueRefreshScope = "queue-archive-refresh-20261103-once";
const queueRefreshBase = "b01dbd4ee3207e9033b4a84631c8dd7f2d424379";
function checkQueueRefresh(cwd, head) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const files = [
    ".github/workflows/publish-site.yml",
    "90-System/workbench/scripts/prepare-openai-records.mjs",
    "90-System/workbench/scripts/release-1-1.mjs",
    "90-System/workbench/scripts/release-candidate-config.mjs",
    "90-System/workbench/scripts/release-ci-status.mjs",
    "90-System/workbench/scripts/release-maintenance-setting.mjs",
    "90-System/workbench/scripts/release-openai-records.mjs",
    "90-System/workbench/scripts/release-tested-build.mjs",
    "90-System/workbench/scripts/release-validation.mjs",
  ]
    .sort()
    .join("\n");
  if (
    git("rev-parse", `${head}^1`) !==
      "f8bbcb5ea3793b1e4848c7acba63d076c1843bf8" ||
    git("rev-parse", `${head}^2^`) !== queueRefreshBase ||
    git("rev-parse", `${queueRefreshBase}^{tree}`) !==
      "d64b73748e45ce85e372cf91e383ced7522d1e70" ||
    git("rev-parse", `${head}^{tree}`) !==
      git("rev-parse", `${head}^2^{tree}`) ||
    git("diff", "--name-only", queueRefreshBase, head)
      .split("\n")
      .sort()
      .join("\n") !== files
  )
    throw Error(
      "Queue refresh source does not match the authorized candidate and release-only changes",
    );
}
const backgroundQueueScope = "background-question-queue-20261103-once";
const backgroundQueueBase = "876cc8aece88518c2efec6fd5343fd3775c8c713";
function checkBackgroundQueue(cwd, head) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const files = [
    ".github/workflows/publish-site.yml",
    "90-System/workbench/scripts/prepare-openai-records.mjs",
    "90-System/workbench/scripts/release-1-1.mjs",
    "90-System/workbench/scripts/release-candidate-config.mjs",
    "90-System/workbench/scripts/release-ci-status.mjs",
    "90-System/workbench/scripts/release-maintenance-setting.mjs",
    "90-System/workbench/scripts/release-openai-records.mjs",
    "90-System/workbench/scripts/release-tested-build.mjs",
    "90-System/workbench/scripts/release-validation.mjs",
  ]
    .sort()
    .join("\n");
  if (
    git("rev-parse", `${head}^1`) !==
      "3e0dc0bdba2b040f905a88657a45d474ca961ea6" ||
    git("rev-parse", `${head}^2^`) !== backgroundQueueBase ||
    git("rev-parse", `${backgroundQueueBase}^{tree}`) !==
      "72c7a391f647bbc8b28b3b43ed37953ee81ca262" ||
    git("rev-parse", `${head}^{tree}`) !==
      git("rev-parse", `${head}^2^{tree}`) ||
    git("diff", "--name-only", backgroundQueueBase, head)
      .split("\n")
      .sort()
      .join("\n") !== files
  )
    throw Error(
      "Background question queue source does not match the authorized candidate and release-only changes",
    );
}
const compactEvidenceScope = "compact-question-evidence-20261103-once";
const compactEvidenceBase = "328c088748de06db83374707e749644df13dba76";
function checkCompactEvidence(cwd, head) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const files = [
    ".github/workflows/publish-site.yml",
    "90-System/workbench/scripts/prepare-openai-records.mjs",
    "90-System/workbench/scripts/release-1-1.mjs",
    "90-System/workbench/scripts/release-candidate-config.mjs",
    "90-System/workbench/scripts/release-ci-status.mjs",
    "90-System/workbench/scripts/release-maintenance-setting.mjs",
    "90-System/workbench/scripts/release-openai-records.mjs",
    "90-System/workbench/scripts/release-tested-build.mjs",
    "90-System/workbench/scripts/release-validation.mjs",
  ]
    .sort()
    .join("\n");
  if (
    git("rev-parse", `${head}^1`) !==
      "25e1ea6e70e9aba2423e1e76e0a9efdfa037a248" ||
    git("rev-parse", `${head}^2^`) !== compactEvidenceBase ||
    git("rev-parse", `${compactEvidenceBase}^{tree}`) !==
      "c1709c8fe3d9c517d878d3bc167da89dc3f2f15c" ||
    git("rev-parse", `${head}^{tree}`) !==
      git("rev-parse", `${head}^2^{tree}`) ||
    git("diff", "--name-only", compactEvidenceBase, head)
      .split("\n")
      .sort()
      .join("\n") !== files
  )
    throw Error(
      "Compact question evidence source does not match the authorized candidate and release-only changes",
    );
}
const fixesScope = "fixes-1-20-20261102-once";
const fixesBase = "90237bf30bc3df6b64c677912485d892cb3772ff";
function checkFixes(cwd, head) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const files = [
    ".github/workflows/publish-site.yml",
    "90-System/workbench/scripts/prepare-openai-records.mjs",
    "90-System/workbench/scripts/release-1-1.mjs",
    "90-System/workbench/scripts/release-candidate-config.mjs",
    "90-System/workbench/scripts/release-ci-status.mjs",
    "90-System/workbench/scripts/release-maintenance-setting.mjs",
    "90-System/workbench/scripts/release-openai-records.mjs",
    "90-System/workbench/scripts/release-tested-build.mjs",
    "90-System/workbench/scripts/release-validation.mjs",
  ]
    .sort()
    .join("\n");
  if (
    git("rev-parse", `${head}^1`) !==
      "6c8f8c3a03ac0391c80a534f980258020d08b595" ||
    git("rev-parse", `${head}^2^`) !== fixesBase ||
    git("rev-parse", `${head}^{tree}`) !==
      git("rev-parse", `${head}^2^{tree}`) ||
    git("diff", "--name-only", fixesBase, head)
      .split("\n")
      .sort()
      .join("\n") !== files
  )
    throw Error(
      "Fixes 1–20 source does not match the authorized candidate and release-only changes",
    );
}
const tutorialGuideScope = "tutorial-guide-20261102-once";
const tutorialGuideBase = "5d5a7d4f105c88f3fbbdc184359056f3d0ca0c6a";
function checkTutorialGuide(cwd, head) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const files = [
    ".github/workflows/publish-site.yml",
    "90-System/workbench/scripts/prepare-openai-records.mjs",
    "90-System/workbench/scripts/release-1-1.mjs",
    "90-System/workbench/scripts/release-candidate-config.mjs",
    "90-System/workbench/scripts/release-ci-status.mjs",
    "90-System/workbench/scripts/release-maintenance-setting.mjs",
    "90-System/workbench/scripts/release-openai-records.mjs",
    "90-System/workbench/scripts/release-tested-build.mjs",
    "90-System/workbench/scripts/release-validation.mjs",
  ]
    .sort()
    .join("\n");
  if (
    git("rev-parse", `${head}^1`) !==
      "0d73ec96bd5929264c31e7d832e458cdcda91b83" ||
    git("rev-parse", `${head}^2^`) !== tutorialGuideBase ||
    git("rev-parse", `${head}^{tree}`) !==
      git("rev-parse", `${head}^2^{tree}`) ||
    git("diff", "--name-only", tutorialGuideBase, head)
      .split("\n")
      .sort()
      .join("\n") !== files
  )
    throw Error(
      "Tutorial release source does not match the authorized candidate and release-only changes",
    );
}
const learningEmailScope = "learning-email-20261102-once";
const learningEmailBase = "744c95aedf2a4a294ebe90f5602b0eba0d724b31";
function checkLearningEmail(cwd, head) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const files = [
    ".github/workflows/publish-site.yml",
    "90-System/workbench/scripts/prepare-openai-records.mjs",
    "90-System/workbench/scripts/release-1-1.mjs",
    "90-System/workbench/scripts/release-candidate-config.mjs",
    "90-System/workbench/scripts/release-ci-status.mjs",
    "90-System/workbench/scripts/release-maintenance-setting.mjs",
    "90-System/workbench/scripts/release-openai-records.mjs",
    "90-System/workbench/scripts/release-tested-build.mjs",
    "90-System/workbench/scripts/release-validation.mjs",
  ]
    .sort()
    .join("\n");
  if (
    git("rev-parse", `${head}^1`) !==
      "88c42d22aded7a5e5ca76228c8e97daecca4cf50" ||
    git("rev-parse", `${head}^2^`) !== learningEmailBase ||
    git("rev-parse", `${head}^{tree}`) !==
      git("rev-parse", `${head}^2^{tree}`) ||
    git("diff", "--name-only", learningEmailBase, head)
      .split("\n")
      .sort()
      .join("\n") !== files
  )
    throw Error(
      "Learning/email release source does not match the authorized candidate and release-only changes",
    );
}
const gradeFixScope = "grade-fix-once";
const gradeFixBase = "3551f60066a3517851762271d2d47b1fc8547a74";
function checkGradeFix(cwd, head) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const files = [
    "90-System/workbench/scripts/release-1-1.mjs",
    "90-System/workbench/scripts/release-ci-status.mjs",
    "90-System/workbench/scripts/release-maintenance-setting.mjs",
    "90-System/workbench/scripts/release-smoke.mjs",
    "90-System/workbench/scripts/release-validation.mjs",
  ]
    .sort()
    .join("\n");
  if (
    git("rev-parse", `${head}^1`) !==
      "39227d266a28d244a3753b64b76eee94ed68fbfb" ||
    git("rev-parse", `${head}^2^`) !== gradeFixBase ||
    git("diff", "--name-only", gradeFixBase, head)
      .split("\n")
      .sort()
      .join("\n") !== files
  )
    throw Error("Email login source does not match the approved integration");
}
const invitationScope = "invite-openai-once";
const invitationBase = "201442f2ab0d5b64be4910d11be69a1ba1443038";
function checkInvitation(cwd, head) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const files = [
    ".github/workflows/publish-site.yml",
    "90-System/workbench/scripts/prepare-openai-records.mjs",
    "90-System/workbench/scripts/release-1-1.mjs",
    "90-System/workbench/scripts/release-candidate-config.mjs",
    "90-System/workbench/scripts/release-ci-status.mjs",
    "90-System/workbench/scripts/release-openai-records.mjs",
    "90-System/workbench/scripts/release-tested-build.mjs",
    "90-System/workbench/scripts/release-validation.mjs",
  ]
    .sort()
    .join("\n");
  if (
    git("rev-parse", `${head}^1`) !==
      "f51c96397aaf17e77054af72da749360b68acf95" ||
    git("rev-parse", `${head}^2^`) !== invitationBase ||
    git("diff", "--name-only", invitationBase, head)
      .split("\n")
      .sort()
      .join("\n") !== files
  )
    throw Error(
      "Invitation release source does not match the approved integration",
    );
}
const combinedScope = "openai-email-once";
const combinedBase = "20dd14e3cc57bca431a0a903948965e82bceb104";
function checkCombined(cwd, head) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const files = [
    ".github/workflows/publish-site.yml",
    "90-System/workbench/scripts/release-1-1.mjs",
    "90-System/workbench/scripts/release-candidate-config.mjs",
    "90-System/workbench/scripts/release-ci-status.mjs",
    "90-System/workbench/scripts/release-openai-records.mjs",
    "90-System/workbench/scripts/release-tested-build.mjs",
    "90-System/workbench/scripts/release-validation.mjs",
  ]
    .sort()
    .join("\n");
  if (
    git("diff", "--name-only", combinedBase, head)
      .split("\n")
      .sort()
      .join("\n") !== files ||
    git("rev-parse", `${head}^1`) !==
      "5237c79965e5a71a61df3cffe7394fad17ce3124" ||
    git("rev-parse", `${head}^2^`) !== combinedBase ||
    git("rev-parse", `${combinedBase}^2`) !==
      "6dc4a76441154feb0b23392b0dbdb55c3dc4ea72"
  )
    throw Error(
      "Combined release source does not match the authorized integration",
    );
}
const emailScope = "email-6f-once";
const emailBase = "6f67419627c96874043c4061827b8c728a31f599";
const emailProductionBase = "649225a0c1384bdfe5838eb1562fa3b91ad275fe";
const emailIntegratedCandidate = "3b9c65789d2028cee7222faabc0c391c603331ac";
const emailDiagnosticsCandidate = "49fb0662c713b435ca96a51f3c626e8ce713ffe8";
const emailPriorProductionBase = "ca66814ddc84cccb4a4316eb597f716b8f477bcb";
const emailPriorCandidate = "f3c3c709a5ef5f31bbcff9fca385967049c2fd17";
const emailEnvFixMerge = "756709fa421fa953c6ed754719bbde0f6b4dffb6";
const emailSchemaFix = "f25c329beb32ccd4968a370559455f66d74d0eb7";
const emailOriginalMerge = "509865af8563d5ee140a9a0d66210054ff623400";
const emailPinFiles = [
  "90-System/workbench/scripts/release-ci-status.mjs",
  "90-System/workbench/scripts/release-validation.mjs",
];
const emailReleaseFiles = [
  ".github/workflows/publish-site.yml",
  "90-System/workbench/app/account/status-view.tsx",
  "90-System/workbench/app/learning/PrivateLearningPanel.tsx",
  "90-System/workbench/scripts/email-forward-migration.mjs",
  "90-System/workbench/scripts/email-migration-workflow.mjs",
  "90-System/workbench/scripts/migrate-cloud.mjs",
  "90-System/workbench/scripts/personal-release-workflow.mjs",
  "90-System/workbench/scripts/release-1-1.mjs",
  "90-System/workbench/scripts/release-ci-status.mjs",
  "90-System/workbench/scripts/release-tested-build.mjs",
  "90-System/workbench/scripts/release-validation.mjs",
  "90-System/workbench/scripts/review-task-migration-ledger.mjs",
];
function checkOneTimeEmail(cwd, head) {
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8", timeout: 10000 }).trim();
  if (
    git("rev-parse", `${head}^1`) !== emailProductionBase ||
    git("rev-parse", `${head}^2^`) !== emailIntegratedCandidate ||
    git("rev-parse", `${emailIntegratedCandidate}^`) !== emailProductionBase ||
    git("rev-parse", `${emailProductionBase}^1`) !== emailPriorProductionBase ||
    git("rev-parse", `${emailProductionBase}^2^`) !==
      emailDiagnosticsCandidate ||
    git("rev-parse", `${emailDiagnosticsCandidate}^`) !==
      emailPriorProductionBase ||
    git("rev-parse", `${emailPriorProductionBase}^1`) !== emailEnvFixMerge ||
    git("rev-parse", `${emailPriorProductionBase}^2^`) !==
      emailPriorCandidate ||
    git("rev-parse", `${emailPriorCandidate}^`) !== emailSchemaFix ||
    git("rev-parse", `${emailSchemaFix}^`) !== emailEnvFixMerge ||
    git("rev-parse", `${emailEnvFixMerge}^1`) !== emailOriginalMerge ||
    git("rev-parse", `${emailOriginalMerge}^2^`) !== emailBase ||
    git("diff", "--name-only", emailIntegratedCandidate, head)
      .split("\n")
      .sort()
      .join("\n") !== emailPinFiles.join("\n") ||
    git("diff", "--name-only", emailBase, head)
      .split("\n")
      .sort()
      .join("\n") !== emailReleaseFiles.join("\n")
  )
    throw Error("One-time email source does not match the approved candidate");
}
async function checkRepairSchema() {
  const { requireDispatch, databaseId } = await import("./release-backup.mjs");
  const { d1 } = await import("../../cloud-backup/cloud-api.mjs");
  const { lease } = await import("../../cloud-backup/lease.mjs");
  requireDispatch();
  if (
    process.env.RELEASE_VALIDATION_SCOPE !== repairScope ||
    JSON.parse(fs.readFileSync("data/cloud-settings.json", "utf8"))
      .database_id !== databaseId
  )
    throw Error("Wrong repair scope or database target");
  await lease("assert", process.env.UNNC_LEASE_OWNER);
  if (process.env.RELEASE_REOPEN_AFTER_VERIFICATION !== "true")
    throw Error("One-time repair requires reopening after successful readback");
  const maintenance = await d1(
    "SELECT payload FROM task_sync_state WHERE id=?",
    ["site:maintenance"],
  );
  if (!Array.isArray(maintenance.results) || maintenance.results.length > 1)
    throw Error("Maintenance state is unavailable");
  const payload = maintenance.results[0]?.payload;
  if (payload !== undefined && JSON.parse(payload)?.enabled !== false)
    throw Error("Current maintenance state is not confirmed disabled");
  const result = await d1(
    "SELECT type,name,sql FROM sqlite_schema WHERE name IN (?,?,?,?,?,?) ORDER BY name",
    [
      "private_learning_review_preferences",
      "private_learning_review_preference_ops",
      "private_learning_review_preference_ops_no_delete",
      "private_learning_review_preference_ops_no_replace",
      "private_learning_review_preference_ops_no_update",
      "task_manual_material_links",
    ],
  );
  const rows = result.results;
  const expectedNames = [
    "private_learning_review_preference_ops",
    "private_learning_review_preference_ops_no_delete",
    "private_learning_review_preference_ops_no_replace",
    "private_learning_review_preference_ops_no_update",
    "private_learning_review_preferences",
    "task_manual_material_links",
  ];
  if (
    !Array.isArray(rows) ||
    rows.length !== expectedNames.length ||
    rows.some(
      (row, i) =>
        row.name !== expectedNames[i] ||
        row.type !== (row.name.includes("_no_") ? "trigger" : "table"),
    )
  )
    throw Error("Expected existing 0014 and 0015 structure not present");
  const normalize = (sql) =>
    sql
      .replace(/--[^\n]*/g, "")
      .replace(/\bIF\s+NOT\s+EXISTS\b/gi, "")
      .replace(/[\s;]/g, "")
      .toLowerCase();
  const expected = fs.readFileSync(
    "cloud/migrations/0015-task-manual-material.sql",
    "utf8",
  );
  if (normalize(rows.at(-1).sql) !== normalize(expected))
    throw Error("0015 table definition differs from the approved SQL");
  console.log(
    "Verified existing 0014 objects and exact 0015 table on the fixed release database; no schema write was issued.",
  );
}

export async function runReleaseValidation({
  cwd = process.cwd(),
  env = process.env,
  spawn = spawnSync,
  select,
  provenance = regressionProvenance,
} = {}) {
  const head = checkReleaseSource({ cwd, env });
  const directory = path.resolve(
    cwd,
    env.REGRESSION_EVIDENCE_DIR || "outputs/targeted",
  );
  fs.mkdirSync(directory, { recursive: true });
  fs.mkdirSync(path.join(cwd, "outputs/regression"), { recursive: true });
  if (!env.STUDY_ROOT) throw Error("An isolated STUDY_ROOT is required");
  fs.mkdirSync(env.STUDY_ROOT, { recursive: true });
  const childEnv = { ...env };
  delete childEnv.NODE_TEST_CONTEXT;
  const report = {
    head,
    runId: env.GITHUB_RUN_ID || null,
    runAttempt: env.GITHUB_RUN_ATTEMPT || null,
    phase: "selection",
    commands: [],
    result: "running",
  };
  const save = () =>
    fs.writeFileSync(
      path.join(directory, "result.json"),
      JSON.stringify(report, null, 2) + "\n",
    );
  const command = (phase, executable, args, timeout = 180000) => {
    report.phase = phase;
    save();
    const outcome = childOutcome(
      spawn(executable, args, {
        cwd,
        env: childEnv,
        stdio: "inherit",
        timeout,
      }),
    );
    report.commands.push({ phase, executable, args, ...outcome });
    save();
    if (outcome.exitCode !== 0)
      throw Error(
        `Release validation failed at ${phase}: ${JSON.stringify(outcome)}`,
      );
  };
  const stableTests = (phase, run) => {
    const before = provenance(cwd, childEnv, true);
    try {
      run();
    } finally {
      const after = provenance(cwd, childEnv, true);
      const stable = JSON.stringify(before) === JSON.stringify(after);
      report.provenance ??= {};
      report.provenance[phase] = { before, after, stable };
      save();
      if (!stable)
        throw Error(
          `Source, dependencies or tested build changed during ${phase}`,
        );
    }
  };
  try {
    const identityIncident = identityIncidentSelection(cwd, head, env);
    const isRepair = env.RELEASE_VALIDATION_SCOPE === repairScope;
    const isEmail = env.RELEASE_VALIDATION_SCOPE === emailScope;
    const isCombined = env.RELEASE_VALIDATION_SCOPE === combinedScope;
    const isInvitation = env.RELEASE_VALIDATION_SCOPE === invitationScope;
    const isBackgroundCompat =
      env.RELEASE_VALIDATION_SCOPE === backgroundCompatScope;
    if (isBackgroundCompat) checkBackgroundCompat(cwd, head);
    const isTodayLoading = env.RELEASE_VALIDATION_SCOPE === todayLoadingScope;
    if (isTodayLoading) checkTodayLoading(cwd, head);
    const isIntakeGuardRead =
      env.RELEASE_VALIDATION_SCOPE === intakeGuardReadScope;
    if (isIntakeGuardRead) checkIntakeGuardRead(cwd, head);
    const isSerialUpload = env.RELEASE_VALIDATION_SCOPE === serialUploadScope;
    if (isSerialUpload) checkSerialUpload(cwd, head);
    const isGradeReadbacks =
      env.RELEASE_VALIDATION_SCOPE === gradeReadbacksScope;
    if (isGradeReadbacks) checkGradeReadbacks(cwd, head);
    const isIdlePrefetch = env.RELEASE_VALIDATION_SCOPE === idlePrefetchScope;
    if (isIdlePrefetch) checkIdlePrefetch(cwd, head);
    const isIntakeTiming = env.RELEASE_VALIDATION_SCOPE === intakeTimingScope;
    if (isIntakeTiming) checkIntakeTiming(cwd, head);
    const isVerifiedAssets =
      env.RELEASE_VALIDATION_SCOPE === verifiedAssetsScope;
    if (isVerifiedAssets) checkVerifiedAssets(cwd, head);
    const isGradeIdentity = env.RELEASE_VALIDATION_SCOPE === gradeIdentityScope;
    if (isGradeIdentity) checkGradeIdentity(cwd, head);
    const isQueueRefresh = env.RELEASE_VALIDATION_SCOPE === queueRefreshScope;
    if (isQueueRefresh) checkQueueRefresh(cwd, head);
    const isArchivedScan = env.RELEASE_VALIDATION_SCOPE === archivedScanScope;
    if (isArchivedScan) checkArchivedScan(cwd, head);
    const isBackgroundQueue =
      env.RELEASE_VALIDATION_SCOPE === backgroundQueueScope;
    if (isBackgroundQueue) checkBackgroundQueue(cwd, head);
    const isCompactEvidence =
      env.RELEASE_VALIDATION_SCOPE === compactEvidenceScope;
    if (isCompactEvidence) checkCompactEvidence(cwd, head);
    const isLongEvidence = env.RELEASE_VALIDATION_SCOPE === longEvidenceScope;
    if (isLongEvidence) checkLongEvidence(cwd, head);
    const isQueueRead = env.RELEASE_VALIDATION_SCOPE === queueReadScope;
    if (isQueueRead) checkQueueRead(cwd, head);
    const isRetryProvider = env.RELEASE_VALIDATION_SCOPE === retryProviderScope;
    if (isRetryProvider) checkRetryProvider(cwd, head);
    const isCleanupDiagnostic =
      env.RELEASE_VALIDATION_SCOPE === cleanupDiagnosticScope;
    if (isCleanupDiagnostic) checkCleanupDiagnostic(cwd, head);
    const isScheduledDiagnostic =
      env.RELEASE_VALIDATION_SCOPE === scheduledDiagnosticScope;
    if (isScheduledDiagnostic) checkScheduledDiagnostic(cwd, head);
    const isOneTimeDiagnostic =
      env.RELEASE_VALIDATION_SCOPE === oneTimeDiagnosticScope;
    if (isOneTimeDiagnostic) checkOneTimeDiagnostic(cwd, head);
    const isSafeProvider = env.RELEASE_VALIDATION_SCOPE === safeProviderScope;
    if (isSafeProvider) checkSafeProvider(cwd, head);
    const isProviderDenial =
      env.RELEASE_VALIDATION_SCOPE === providerDenialScope;
    if (isProviderDenial) checkProviderDenial(cwd, head);
    const isArchivedOcr = env.RELEASE_VALIDATION_SCOPE === archivedOcrScope;
    if (isArchivedOcr) checkArchivedOcr(cwd, head);
    const isAuditFixes = env.RELEASE_VALIDATION_SCOPE === auditFixesScope;
    if (isAuditFixes) checkAuditFixes(cwd, head);
    const isTemporaryQuota =
      env.RELEASE_VALIDATION_SCOPE === temporaryQuotaScope;
    if (isTemporaryQuota) checkTemporaryQuota(cwd, head);
    const isLearningBatch = env.RELEASE_VALIDATION_SCOPE === learningBatchScope;
    if (isLearningBatch) checkLearningBatch(cwd, head);
    const isGuidedFeedback =
      env.RELEASE_VALIDATION_SCOPE === guidedFeedbackScope;
    if (isGuidedFeedback) checkGuidedFeedback(cwd, head);
    const isRecallFollowup =
      env.RELEASE_VALIDATION_SCOPE === recallFollowupScope;
    if (isRecallFollowup) checkRecallFollowup(cwd, head);
    const isFixes = env.RELEASE_VALIDATION_SCOPE === fixesScope;
    if (isFixes) checkFixes(cwd, head);
    const isTutorialGuide = env.RELEASE_VALIDATION_SCOPE === tutorialGuideScope;
    if (isTutorialGuide) checkTutorialGuide(cwd, head);
    const isLearningEmail = env.RELEASE_VALIDATION_SCOPE === learningEmailScope;
    if (isLearningEmail) checkLearningEmail(cwd, head);
    const isGradeFix = env.RELEASE_VALIDATION_SCOPE === gradeFixScope;
    const oneTimeRepair =
      isRepair ||
      isEmail ||
      isCombined ||
      isInvitation ||
      isGradeFix ||
      isLearningEmail ||
      isTutorialGuide ||
      isFixes ||
      isRecallFollowup ||
      isGuidedFeedback ||
      isLearningBatch ||
      isTemporaryQuota ||
      isAuditFixes ||
      isArchivedOcr ||
      isProviderDenial ||
      isSafeProvider ||
      isOneTimeDiagnostic ||
      isScheduledDiagnostic ||
      isCleanupDiagnostic ||
      isRetryProvider ||
      isQueueRead ||
      isLongEvidence ||
      isCompactEvidence ||
      isBackgroundCompat ||
      isBackgroundQueue ||
      isTodayLoading ||
      isArchivedScan ||
      isQueueRefresh ||
      isGradeIdentity ||
      isVerifiedAssets ||
      isIntakeTiming ||
      isIdlePrefetch ||
      isGradeReadbacks ||
      isSerialUpload ||
      isIntakeGuardRead;
    if (isGradeFix) checkGradeFix(cwd, head);
    if (isInvitation) checkInvitation(cwd, head);
    if (isCombined) checkCombined(cwd, head);
    if (isRepair) checkOneTimeRepair(cwd, head);
    if (isEmail) checkOneTimeEmail(cwd, head);
    if (!select && !oneTimeRepair && !identityIncident) {
      const { resolveReleaseBaseline, selectCandidateRegression } =
        await import("./related-regression.mjs");
      select = async () => {
        const baseline = await resolveReleaseBaseline({});
        return selectCandidateRegression({
          cwd,
          head,
          base: baseline.base,
          kind: "release",
          baselineReason: baseline.reason,
        });
      };
    }
    if (identityIncident)
      select = async () => ({
        nodeFiles: [
          "tests/production-runtime.mjs",
          "tests/fixed-learning-erasure.mjs",
          "tests/model-status-authorization-race.mjs",
        ],
        browserFiles: [],
        fullRegression: false,
        reason:
          "exact identity incident: session, AI assembly, model safeguards and erasure fixture only",
        filteredNodeFiles: identityIncidentFiles,
        testNamePattern: identityIncidentPattern,
      });
    report.selection = oneTimeRepair
      ? {
          nodeFiles: [],
          browserFiles: [],
          fullRegression: false,
          reason: isIntakeGuardRead
            ? "authorized intake guard reads candidate; no tests run in this release"
            : isSerialUpload
              ? "authorized serial upload candidate; no tests run in this release"
              : isGradeReadbacks
                ? "authorized grade readbacks candidate; no tests run in this release"
                : isIdlePrefetch
                  ? "authorized idle prefetch candidate; no tests run in this release"
                  : isIntakeTiming
                    ? "authorized intake timing candidate; no tests run in this release"
                    : isVerifiedAssets
                      ? "authorized verified assets and save candidate; no tests run in this release"
                      : isGradeIdentity
                        ? "authorized grade identity candidate; no tests run in this release"
                        : isQueueRefresh
                          ? "authorized queue refresh candidate; no tests run in this release"
                          : isArchivedScan
                            ? "authorized archived scan pipeline; no tests run in this release"
                            : isTodayLoading
                              ? "authorized today loading candidate; no tests run in this release"
                              : isBackgroundQueue
                                ? "authorized background queue candidate; no tests run in this release"
                                : isBackgroundCompat
                                  ? "authorized background compatibility candidate; no tests run in this release"
                                  : isCompactEvidence
                                    ? "authorized compact evidence candidate; no tests run in this release"
                                    : isLongEvidence
                                      ? "authorized long evidence candidate; no tests run in this release"
                                      : isQueueRead
                                        ? "authorized queue read deadline candidate; no tests run in this release"
                                        : isRetryProvider
                                          ? "authorized rejected question retry candidate; no tests run in this release"
                                          : isCleanupDiagnostic
                                            ? "authorized diagnostic cleanup candidate; no tests run in this release"
                                            : isScheduledDiagnostic
                                              ? "authorized scheduled diagnostic candidate; no tests run in this release"
                                              : isOneTimeDiagnostic
                                                ? "authorized one-time diagnostic candidate; no tests run in this release"
                                                : isSafeProvider
                                                  ? "authorized safe provider diagnostic candidate; no tests run in this release"
                                                  : isProviderDenial
                                                    ? "authorized provider denial candidate; no tests run in this release"
                                                    : isArchivedOcr
                                                      ? "authorized archived OCR candidate; no tests run in this release"
                                                      : isAuditFixes
                                                        ? "authorized audit fixes candidate; no tests run in this release"
                                                        : isTemporaryQuota
                                                          ? "authorized temporary quota candidate; no tests run in this release"
                                                          : isLearningBatch
                                                            ? "authorized learning batch candidate; no tests run in this release"
                                                            : isGuidedFeedback
                                                              ? "authorized guided feedback candidate; no tests run in this release"
                                                              : isRecallFollowup
                                                                ? "authorized recall/followup candidate; no tests run in this release"
                                                                : isFixes
                                                                  ? "authorized fixes 1–20 candidate; no tests run in this release"
                                                                  : isTutorialGuide
                                                                    ? "authorized tutorial guide candidate; no tests run in this release"
                                                                    : isLearningEmail
                                                                      ? "authorized learning and email candidate; no tests run in this release"
                                                                      : isGradeFix
                                                                        ? "email login and 60-second resend build; no tests run"
                                                                        : isInvitation
                                                                          ? "one-time invitation build; no new tests; prior evidence remains scoped to original sources"
                                                                          : isCombined
                                                                            ? "one-time combined build; no new tests; previous evidence applies only to its original sources"
                                                                            : isEmail
                                                                              ? "one-time email build; reuse 11 local tests at " +
                                                                                emailBase
                                                                              : "one-time repair build; reuse the seven local tests at " +
                                                                                repairBase,
          priorEvidence: {
            source: isIntakeGuardRead
              ? intakeGuardReadBase
              : isSerialUpload
                ? serialUploadBase
                : isGradeReadbacks
                  ? gradeReadbacksBase
                  : isIdlePrefetch
                    ? idlePrefetchBase
                    : isIntakeTiming
                      ? intakeTimingBase
                      : isVerifiedAssets
                        ? verifiedAssetsBase
                        : isGradeIdentity
                          ? gradeIdentityBase
                          : isQueueRefresh
                            ? queueRefreshBase
                            : isArchivedScan
                              ? archivedScanBase
                              : isTodayLoading
                                ? todayLoadingBase
                                : isBackgroundQueue
                                  ? backgroundQueueBase
                                  : isBackgroundCompat
                                    ? backgroundCompatBase
                                    : isCompactEvidence
                                      ? compactEvidenceBase
                                      : isLongEvidence
                                        ? longEvidenceBase
                                        : isQueueRead
                                          ? queueReadBase
                                          : isRetryProvider
                                            ? retryProviderBase
                                            : isCleanupDiagnostic
                                              ? cleanupDiagnosticBase
                                              : isScheduledDiagnostic
                                                ? scheduledDiagnosticBase
                                                : isOneTimeDiagnostic
                                                  ? oneTimeDiagnosticBase
                                                  : isSafeProvider
                                                    ? safeProviderBase
                                                    : isProviderDenial
                                                      ? providerDenialBase
                                                      : isArchivedOcr
                                                        ? archivedOcrBase
                                                        : isAuditFixes
                                                          ? auditFixesBase
                                                          : isTemporaryQuota
                                                            ? temporaryQuotaBase
                                                            : isLearningBatch
                                                              ? learningBatchBase
                                                              : isGuidedFeedback
                                                                ? guidedFeedbackBase
                                                                : isRecallFollowup
                                                                  ? recallFollowupBase
                                                                  : isFixes
                                                                    ? fixesBase
                                                                    : isTutorialGuide
                                                                      ? tutorialGuideBase
                                                                      : isLearningEmail
                                                                        ? learningEmailBase
                                                                        : isGradeFix
                                                                          ? "c9a481a8f8bfec9b7a226ef6c5015ee23e9f69f4"
                                                                          : isInvitation ||
                                                                              isCombined
                                                                            ? "6f67419627c96874043c4061827b8c728a31f599"
                                                                            : isEmail
                                                                              ? emailBase
                                                                              : repairBase,
            passed:
              isIntakeGuardRead ||
              isSerialUpload ||
              isGradeReadbacks ||
              isIdlePrefetch ||
              isIntakeTiming ||
              isVerifiedAssets ||
              isGradeIdentity ||
              isQueueRefresh ||
              isArchivedScan ||
              isTodayLoading ||
              isBackgroundQueue ||
              isBackgroundCompat ||
              isCompactEvidence ||
              isLongEvidence ||
              isQueueRead ||
              isRetryProvider ||
              isCleanupDiagnostic ||
              isScheduledDiagnostic ||
              isOneTimeDiagnostic ||
              isSafeProvider ||
              isProviderDenial ||
              isArchivedOcr ||
              isAuditFixes ||
              isTemporaryQuota ||
              isLearningBatch ||
              isGuidedFeedback ||
              isRecallFollowup ||
              isFixes ||
              isTutorialGuide ||
              isLearningEmail ||
              isGradeFix
                ? 0
                : isInvitation || isCombined || isEmail
                  ? 11
                  : 7,
            scope: isIntakeGuardRead
              ? "integration build only; live intake guard timing not tested"
              : isSerialUpload
                ? "integration build only; live serial upload not tested"
                : isGradeReadbacks
                  ? "integration build only; live grading readbacks not tested"
                  : isIdlePrefetch
                    ? "integration build only; live idle prefetch not tested"
                    : isIntakeTiming
                      ? "integration build only; production timing not tested"
                      : isVerifiedAssets
                        ? "integration build only; live assets and save not tested"
                        : isGradeIdentity
                          ? "integration build only; live grading not tested"
                          : isQueueRefresh
                            ? "integration build only; live queue refresh not tested"
                            : isArchivedScan
                              ? "integration build only; live scanned PDF flow not tested"
                              : isTodayLoading
                                ? "integration build only; live user flows not tested"
                                : isBackgroundQueue
                                  ? "integration build only; production question generation not tested"
                                  : isBackgroundCompat
                                    ? "integration build only; production question generation not tested"
                                    : isCompactEvidence
                                      ? "integration build only; production question generation not tested in this release"
                                      : isLongEvidence
                                        ? "integration build only; production question generation not tested in this release"
                                        : isQueueRead
                                          ? "integration build only; production question generation not tested in this release"
                                          : isRetryProvider
                                            ? "integration build only; production question generation not tested in this release"
                                            : isCleanupDiagnostic
                                              ? "integration build only; production interactions not tested in this release"
                                              : isScheduledDiagnostic
                                                ? "integration build only; production interactions not tested in this release"
                                                : isOneTimeDiagnostic
                                                  ? "integration build only; production interactions not tested in this release"
                                                  : isSafeProvider
                                                    ? "integration build only; production interactions not tested in this release"
                                                    : isProviderDenial
                                                      ? "integration build only; production interactions not tested in this release"
                                                      : isArchivedOcr
                                                        ? "integration build only; production interactions not tested in this release"
                                                        : isAuditFixes
                                                          ? "integration build only; production interactions not tested in this release"
                                                          : isTemporaryQuota
                                                            ? "integration build only; production interactions not tested in this release"
                                                            : isLearningBatch
                                                              ? "integration build only; production interactions not tested in this release"
                                                              : isGuidedFeedback
                                                                ? "integration build only; production interactions not tested in this release"
                                                                : isRecallFollowup
                                                                  ? "integration build only; production user flows not tested in this release"
                                                                  : isFixes
                                                                    ? "integration build only; production user flows not tested in this release"
                                                                    : isTutorialGuide
                                                                      ? "integration build only; tutorial interactions not tested in this release"
                                                                      : isLearningEmail
                                                                        ? "integration build only; no tests or production interaction in this release"
                                                                        : isGradeFix
                                                                          ? "previous candidate built locally; this release includes a later countdown change and runs no tests"
                                                                          : isInvitation
                                                                            ? "prior email tests only; invitation integration and release wiring not tested in this run"
                                                                            : isCombined
                                                                              ? "prior email tests only; API integration and release wiring not tested in this run"
                                                                              : isEmail
                                                                                ? "email migration, restricted binding, local Worker flows"
                                                                                : "manual material SQLite/D1, review receipt, isolated schema and followup actions",
            runInThisJob: false,
          },
        }
      : await select();
    save();
    command(
      "install",
      "npm",
      [
        "ci",
        "--workspaces=false",
        "--include=dev",
        "--include=optional",
        "--no-audit",
        "--no-fund",
      ],
      480000,
    );
    if (identityIncident) {
      command("typescript", "npm", ["exec", "tsc", "--", "--noEmit"]);
    } else if (!oneTimeRepair) {
      for (const task of ["test:release-docs", "test:release-runtime"])
        command(task, "npm", ["run", task]);
      command("typescript", "npm", ["exec", "tsc", "--", "--noEmit"]);
      command("lint", "npm", ["run", "lint"]);
      command("format", "npm", ["run", "format:check"]);
    }
    if (report.selection.browserFiles.length > 0) {
      command(
        "chromium-install",
        "npm",
        ["exec", "playwright", "--", "install", "--no-shell", "chromium"],
        300000,
      );
      // Verify the real browser and renderer without forcing unrelated hosted
      // runner system package/font upgrades. Missing runtime libraries fail closed.
      command("chromium-executable", process.execPath, [
        "scripts/verify-chromium-runtime.mjs",
      ]);
    }
    const chromiumPath = path.join(cwd, "outputs/targeted/chromium.json");
    if (report.selection.browserFiles.length > 0 && fs.existsSync(chromiumPath))
      childEnv.CHROMIUM_EXECUTABLE = JSON.parse(
        fs.readFileSync(chromiumPath),
      ).executable;
    command("build", "npm", ["run", "build"], 480000);
    const manifest = {
      ...provenance(cwd, childEnv, true),
      runId: report.runId,
      runAttempt: report.runAttempt,
      validationScope: env.RELEASE_VALIDATION_SCOPE || "targeted-main",
      fullRegression: report.selection.fullRegression,
      selection: report.selection,
    };
    const manifestPath = path.join(cwd, "outputs/regression/build.json");
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
    // Seal original bytes before the retained fixture changes build bindings.
    command("seal-original-build", "tar", [
      "-czf",
      "outputs/workbench-build.tar.gz",
      "dist",
    ]);
    if (report.selection.nodeFiles.length)
      stableTests("selected-node", () => {
        // Bound each child independently so an otherwise progressing broad
        // selection cannot exhaust one shared 30-minute process deadline.
        // Every selected file must still pass before validation succeeds.
        const files = report.selection.nodeFiles;
        for (let start = 0; start < files.length; start += 8)
          command(
            "selected-node",
            process.execPath,
            [
              "--test",
              report.selection.fullRegression
                ? "--test-concurrency=2"
                : "--test-concurrency=1",
              ...files.slice(start, start + 8),
            ],
            1800000,
          );
      });
    if (identityIncident)
      stableTests("identity-incident-safeguards", () => {
        command(
          "identity-incident-safeguards",
          process.execPath,
          [
            "--test",
            "--test-concurrency=1",
            `--test-name-pattern=${identityIncidentPattern}`,
            ...identityIncidentFiles,
          ],
          1800000,
        );
      });
    if (report.selection.browserFiles.length) {
      command("retained-fixture", process.execPath, [
        "scripts/prepare-retained-test-build.mjs",
      ]);
      // The fixture deliberately adjusts bindings; establish its own baseline
      // after wrapping, then retain the same before/after stability safeguard.
      stableTests("selected-browser", () => {
        for (const file of report.selection.browserFiles)
          command("selected-browser", process.execPath, [file]);
      });
    }
    report.result = "success";
    report.phase = "complete";
    manifest.validation = { result: report.result, commands: report.commands };
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
    save();
    if (env.GITHUB_STEP_SUMMARY)
      fs.appendFileSync(
        env.GITHUB_STEP_SUMMARY,
        `Build ${head}; ${report.selection.reason}; ${report.selection.nodeFiles.length} complete Node files, ${report.selection.filteredNodeFiles?.length ?? 0} name-filtered Node files and ${report.selection.browserFiles.length} browser files executed in this run. Prior local evidence is not a new test run. Original build sealed once.\n`,
      );
    return report;
  } catch (error) {
    report.result = "failure";
    report.error = error.message;
    save();
    throw error;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  try {
    if (process.argv[2] === "check-source") checkReleaseSource();
    else if (process.argv[2] === "validate") await runReleaseValidation();
    else if (process.argv[2] === "check-repair-schema")
      await checkRepairSchema();
    else
      throw Error(
        "Usage: node scripts/release-validation.mjs check-source|validate",
      );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
