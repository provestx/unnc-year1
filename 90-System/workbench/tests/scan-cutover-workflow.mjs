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
