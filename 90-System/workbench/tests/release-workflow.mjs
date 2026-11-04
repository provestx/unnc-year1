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
  assert.deepEqual(inputs.release_kind.options, ["code", "personal-preflight"]);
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
