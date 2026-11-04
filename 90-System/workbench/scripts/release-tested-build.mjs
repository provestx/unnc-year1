import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
export function verifyTestedBuild({
  sha,
  tree,
  evidence = "outputs/release-build/regression/build.json",
  root = process.cwd(),
  runId = process.env.RELEASE_VALIDATION_RUN_ID,
  runAttempt = process.env.RELEASE_VALIDATION_RUN_ATTEMPT,
}) {
  const record = JSON.parse(fs.readFileSync(evidence, "utf8"));
  if (
    record.actualCheckout !== sha ||
    record.githubSha !== sha ||
    (tree !== undefined &&
      (!/^[a-f0-9]{40}$/.test(tree) || record.gitTree !== tree)) ||
    record.packageLockSha256 !==
      digest(fs.readFileSync(path.join(root, "package-lock.json"))) ||
    !record.buildHashes ||
    !Object.keys(record.buildHashes).length
  )
    throw new Error("Tested build does not belong to the release commit");
  if (runId !== undefined || runAttempt !== undefined) {
    if (
      !Number.isSafeInteger(Number(runId)) ||
      Number(runId) <= 0 ||
      !Number.isSafeInteger(Number(runAttempt)) ||
      Number(runAttempt) <= 0 ||
      Number(record.runId) !== Number(runId) ||
      Number(record.runAttempt) !== Number(runAttempt) ||
      ![
        "targeted-main",
        "repair-9faf-once",
        "email-6f-once",
        "openai-email-once",
        "invite-openai-once",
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
      ].includes(record.validationScope) ||
      record.validationScope !==
        (process.env.RELEASE_VALIDATION_SCOPE || "targeted-main") ||
      typeof record.fullRegression !== "boolean"
    )
      throw new Error(
        "Tested build does not belong to the qualified validation attempt",
      );
    if (
      record.buildManifestSha256 !==
        digest(JSON.stringify(record.buildHashes)) ||
      record.validation?.result !== "success" ||
      !Array.isArray(record.validation.commands) ||
      !record.validation.commands.length ||
      record.validation.commands.some(
        (command) =>
          command.exitCode !== 0 || command.signal || command.errorCode,
      )
    )
      throw new Error(
        "Qualified build validation evidence or aggregate digest is incomplete",
      );
  }
  const actual = {};
  const walk = (directory) => {
    for (const entry of fs.readdirSync(path.join(root, directory), {
      withFileTypes: true,
    })) {
      const file = `${directory}/${entry.name}`;
      if (entry.isDirectory()) walk(file);
      else if (entry.isFile())
        actual[file] = digest(fs.readFileSync(path.join(root, file)));
      else throw new Error("Unexpected entry in tested build");
    }
  };
  walk("dist/server");
  walk("dist/client");
  const entries = (value) =>
    JSON.stringify(
      Object.entries(value).sort(([a], [b]) => a.localeCompare(b)),
    );
  if (entries(actual) !== entries(record.buildHashes))
    throw new Error("Downloaded build differs from the CI manifest");
  return { commit: sha, files: Object.keys(actual).length };
}
