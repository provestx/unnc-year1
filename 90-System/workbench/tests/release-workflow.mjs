import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
const { load } = createRequire(import.meta.url)("js-yaml");
const workflow = (name) =>
  load(
    fs.readFileSync(
      new URL(`../../../.github/workflows/${name}.yml`, import.meta.url),
      "utf8",
    ),
  );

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
      job.steps.find((s) => s.name === "Validate and seal original build").env
        .STUDY_ROOT,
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
    assert.equal(upload.if, undefined);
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
});
