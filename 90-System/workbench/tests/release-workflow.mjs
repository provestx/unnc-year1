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

test("publish offers one code mode and invokes the quick deployment", () => {
  const w = workflow("publish-site");
  assert.deepEqual(w.on.workflow_dispatch.inputs.release_kind.options, [
    "code",
  ]);
  assert.ok(
    w.jobs.publish.steps.some((step) => step.run === "npm run deploy:quick"),
  );
  assert.equal(w.jobs.publish.if, "github.ref == 'refs/heads/main'");
});
