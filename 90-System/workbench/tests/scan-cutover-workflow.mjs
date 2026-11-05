import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
const { load } = createRequire(import.meta.url)("js-yaml");
test("large activation backs up and downloads the same-run artifact before the guarded cutover", () => {
  const workflow = load(
    fs.readFileSync(
      new URL("../../../.github/workflows/publish-site.yml", import.meta.url),
      "utf8",
    ),
  );
  const job = workflow.jobs["large-activate"],
    steps = job.steps;
  const index = (name) => steps.findIndex((step) => step.name === name);
  const ordered = [
    "Acquire shared study lease",
    "Capture D1 recovery backup",
    "Save private recovery artifact",
    "Read back same-run backup artifact",
    "Activate after coordinated checks",
    "Release own lease",
  ].map(index);
  assert.ok(ordered.every((n) => n >= 0));
  assert.deepEqual(
    [...ordered].sort((a, b) => a - b),
    ordered,
  );
  const upload = steps[ordered[2]],
    download = steps[ordered[3]],
    activate = steps[ordered[4]];
  assert.equal(upload.uses, "actions/upload-artifact@v4");
  assert.deepEqual(upload.with.path.trim().split("\n"), [
    "${{ runner.temp }}/large-activation-backup/database.sql",
    "${{ runner.temp }}/large-activation-backup/recovery.json",
  ]);
  assert.equal(download.uses, "actions/download-artifact@v4");
  assert.equal(download.with.name, upload.with.name);
  assert.equal(download.with["github-token"], undefined);
  assert.equal(activate.env.SCAN_CUTOVER_ENABLED, "true");
  assert.match(
    activate.env.RELEASE_BACKUP_ARTIFACT_ID,
    /steps\.backup\.outputs\.artifact-id/,
  );
  assert.equal(workflow.permissions.actions, undefined);
});

test("large provision backs up under the existing lease before official migration", () => {
  const workflow = load(
    fs.readFileSync(
      new URL("../../../.github/workflows/publish-site.yml", import.meta.url),
      "utf8",
    ),
  );
  const job = workflow.jobs["large-provision"],
    steps = job.steps,
    index = (name) => steps.findIndex((step) => step.name === name);
  const ordered = [
    "Acquire shared study lease",
    "Capture D1 recovery backup",
    "Save private recovery artifact",
    "Read back same-run backup artifact",
    "Provision closed parsers and verify private health",
    "Release own lease",
  ].map(index);
  assert.ok(ordered.every((n) => n >= 0));
  assert.deepEqual(
    [...ordered].sort((a, b) => a - b),
    ordered,
  );
  assert.equal(steps[ordered[2]].with.name, steps[ordered[3]].with.name);
  assert.deepEqual(steps[ordered[2]].with.path.trim().split("\n"), [
    "${{ runner.temp }}/large-provision-backup/database.sql",
    "${{ runner.temp }}/large-provision-backup/recovery.json",
  ]);
  assert.equal(steps[ordered[3]].with["github-token"], undefined);
  assert.equal(steps[ordered[4]].env.OFFICIAL_DO_MIGRATION_ENABLED, "true");
  assert.equal(workflow.permissions.actions, undefined);
});

test("unknown-upload recovery requires an explicit workflow input and full history checkout", () => {
  const workflow = load(
    fs.readFileSync(
      new URL("../../../.github/workflows/publish-site.yml", import.meta.url),
      "utf8",
    ),
  );
  const inputs = workflow.on.workflow_dispatch.inputs;
  assert.equal(inputs.recover_unknown_upload.type, "boolean");
  assert.equal(inputs.recover_unknown_upload.default, false);
  const job = workflow.jobs["large-provision"],
    checkout = job.steps.find((step) => step.uses === "actions/checkout@v4"),
    provision = job.steps.find(
      (step) =>
        step.name === "Provision closed parsers and verify private health",
    );
  assert.equal(checkout.with["fetch-depth"], 0);
  assert.match(
    provision.env.RECOVER_UNKNOWN_UPLOAD,
    /inputs\.recover_unknown_upload/,
  );
  assert.match(
    provision.env.FAILED_PROVISION_RUN_ID,
    /inputs\.failed_provision_run_id/,
  );
  assert.match(
    provision.env.EXPECTED_ACTIVE_VERSION,
    /inputs\.expected_active_version/,
  );
});

test("manual unknown-upload observation remains within the publish workflow", () => {
  const workflow = load(
    fs.readFileSync(
      new URL("../../../.github/workflows/publish-site.yml", import.meta.url),
      "utf8",
    ),
  );
  const job = workflow.jobs["large-observe"];
  assert.equal(
    job.if,
    "github.ref == 'refs/heads/main' && inputs.release_kind == 'large-observe'",
  );
  assert.ok(
    job.steps.some(
      (step) => step.run === "node scripts/run-large-upload-observation.mjs",
    ),
  );
  assert.equal(workflow.permissions.actions, undefined);
});
