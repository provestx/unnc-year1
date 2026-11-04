import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
const { load } = createRequire(import.meta.url)("js-yaml");
const workflow = (name) =>
  load(
    fs.readFileSync(
      new URL(`../../../.github/workflows/${name}.yml`, import.meta.url),
      "utf8",
    ),
  );

test("PR build receives the checked-out head even when the runner event SHA is a merge", () => {
  const feature = workflow("workbench-regression").jobs.feature_checks;
  const build = feature.steps.find(
    (step) =>
      step.name === "Build exact candidate once when selected tests require it",
  );
  assert.equal(build.env?.GITHUB_SHA, undefined);
  const head = "a".repeat(40);
  const result = spawnSync(
    "bash",
    ["-ec", 'npm() { printf "%s" "$GITHUB_SHA"; }; ' + build.run],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        RELATED_HEAD_SHA: head,
        GITHUB_SHA: "f".repeat(40),
      },
    },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, head);
});

test("ordinary code release inherits model configuration without historical source-record refresh", () => {
  const w = workflow("publish-site");
  assert.equal(
    w.on.workflow_dispatch.inputs.combined_openai_records,
    undefined,
  );
  assert.equal(
    w.jobs.publish.steps.some((step) => step.id === "combined_source_records"),
    false,
  );
  const records = w.jobs.publish.steps.find(
    (step) => step.run === "node scripts/release-openai-records.mjs",
  );
  assert.ok(records.if.includes("inputs.release_kind == 'openai-email-once'"));
  assert.ok(!records.if.includes("combined_source_records"));
  const moduleUrl = new URL(
    "../scripts/release-candidate-config.mjs",
    import.meta.url,
  ).href;
  const result = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import {releaseVariables} from ${JSON.stringify(moduleUrl)}; console.log(JSON.stringify(releaseVariables));`,
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        RELEASE_VALIDATION_SCOPE: "targeted-main",
        RELEASE_OPENAI_REFRESH_ONCE: "true",
      },
    },
  );
  assert.equal(result.status, 0, result.stderr);
  const variables = JSON.parse(result.stdout);
  for (const name of [
    "MODEL_PROVIDER",
    "OPENAI_MODEL_REVIEW_ID",
    "OPENAI_REVIEW_SOURCE_REVISION",
  ])
    assert.equal(Object.hasOwn(variables, name), false);
});

test("single dispatch waits for validation; only production owns non-preempting recovery mutex", () => {
  const w = workflow("publish-site");
  const recovery = workflow("emergency-rollback");
  assert.equal(w.concurrency, undefined);
  assert.equal(w.jobs.publish.needs, "validate_build");
  assert.deepEqual(w.jobs.publish.concurrency, recovery.concurrency);
  assert.equal(w.jobs.publish.concurrency["cancel-in-progress"], false);
  assert.equal(w.jobs.validate_build.concurrency["cancel-in-progress"], true);
  assert.notEqual(
    w.jobs.validate_build.concurrency.group,
    w.jobs.publish.concurrency.group,
  );
  assert.doesNotMatch(
    JSON.stringify(w.jobs.validate_build),
    /secrets\.|lease\.mjs|release-backup\.mjs/,
  );
  const inputs = w.on.workflow_dispatch.inputs;
  // Historical fixed-scope and account operations remain explicitly listed;
  // they are not silently enabled by a wildcard or an unvalidated release mode.
  assert.deepEqual(inputs.release_kind.options, [
    "code",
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
    "personal-preflight",
    "email-migration",
    "learning-index-0021-once",
    "learning-tables-0022-once",
    "learning-ocr-0023-once",
    "trust-existing-email-once",
    "inspect-shared-email-once",
    "trust-saliii-email-once",
    "adjust-three-account-emails-once",
  ]);
  assert.equal(
    Object.keys(inputs).some((name) => name.startsWith("unvalidated")),
    false,
  );
});
test("both validation entries execute one implementation and publish consumes qualified artifact ID without rebuilding", () => {
  const w = workflow("publish-site");
  const diagnostic = workflow("release-targeted-validation");
  for (const job of [
    w.jobs.validate_build,
    diagnostic.jobs.targeted_validation,
  ]) {
    assert.doesNotMatch(JSON.stringify(job.env), /runner\./);
    assert.match(
      job.steps.find(
        (s) => s.run === "node scripts/release-validation.mjs validate",
      ).env.STUDY_ROOT,
      /runner\.temp/,
    );
    assert.ok(
      job.steps.some(
        (s) => s.run === "node scripts/release-validation.mjs check-source",
      ),
    );
    assert.ok(
      job.steps.some(
        (s) => s.run === "node scripts/release-validation.mjs validate",
      ),
    );
    const upload = job.steps.find(
      (s) => s.uses === "actions/upload-artifact@v4",
    );
    assert.equal(
      upload.if,
      job === w.jobs.validate_build
        ? "!inputs.reuse_prior_validation"
        : undefined,
    );
  }
  const publish = w.jobs.publish;
  const download = publish.steps.find(
    (s) => s.uses === "actions/download-artifact@v4",
  );
  assert.equal(
    download.with["artifact-ids"],
    "${{ steps.ci.outputs.artifact-id }}",
  );
  assert.equal(download.with["run-id"], "${{ steps.ci.outputs.run-id }}");
  const scripts = publish.steps.map((s) => s.run || "").join("\n");
  assert.doesNotMatch(scripts, /npm run build|workflow run|dispatch/);
  assert.ok(
    scripts.indexOf("--verify-build") < scripts.indexOf("lease.mjs acquire"),
  );
  assert.ok(
    scripts.indexOf("release-backup.mjs") <
      scripts.indexOf("node scripts/release-1-1.mjs\n"),
  );
  assert.equal(publish.env.RELEASE_VALIDATION_RUN_ID, "${{ github.run_id }}");
  assert.equal(
    publish.env.RELEASE_VALIDATION_RUN_ATTEMPT,
    "${{ github.run_attempt }}",
  );
  assert.equal(
    w.on.workflow_dispatch.inputs.reuse_prior_validation.default,
    false,
  );
  assert.ok(
    w.jobs.validate_build.steps.some(
      (step) =>
        step.if ===
          "inputs.reuse_prior_validation && inputs.release_kind != 'code'" &&
        step.run === "exit 1",
    ),
  );
  const verify = publish.steps.find((step) =>
    step.run?.includes("--verify-build"),
  );
  assert.equal(
    verify.env.RELEASE_VALIDATION_RUN_ID,
    "${{ steps.ci.outputs.run-id }}",
  );
  assert.equal(
    verify.env.RELEASE_VALIDATION_RUN_ATTEMPT,
    "${{ steps.ci.outputs.run-attempt }}",
  );
  const baselineCheck = publish.steps.find((step) =>
    step.run?.includes("--verify-live-baseline"),
  );
  assert.equal(baselineCheck.if, "inputs.reuse_prior_validation");
  assert.ok(
    scripts.indexOf("lease.mjs acquire") <
      scripts.indexOf("--verify-live-baseline"),
  );
  assert.ok(
    scripts.indexOf("--verify-live-baseline") <
      scripts.indexOf("release-backup.mjs"),
  );
});
