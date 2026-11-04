// Exercise the actual runner CLIs with disposable pass/fail sentinels only.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import {
  selectNodeRegression,
  runNodeRegression,
  regressionProvenance,
} from "../scripts/node-regression.mjs";
import {
  browserRegressionNames,
  selectBrowserRegression,
  runBrowserRegression,
} from "../scripts/browser-regression.mjs";

const app = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const nodeRunner = path.join(app, "scripts/node-regression.mjs");
const browserRunner = path.join(app, "scripts/browser-regression.mjs");
const readWorkflow = (name) =>
  fs.readFileSync(path.join(repo, ".github/workflows", name), "utf8");
function fixture(t) {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "unnc-regression-selector-"),
  );
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const write = (file, content) => {
    fs.mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
    fs.writeFileSync(path.join(directory, file), content);
  };
  write("tests/root-pass.mjs", 'console.log("SYNTHETIC_ROOT_SELECTED");\n');
  write(
    "tests/preflight/placeholder.mjs",
    'console.log("SYNTHETIC_PREFLIGHT_SELECTED");\n',
  );
  const fakePlaywright = path.join(directory, "fake-playwright.mjs");
  fs.writeFileSync(
    fakePlaywright,
    'export const chromium = {executablePath:()=>"SYNTHETIC_NOT_EXECUTED"};\n',
  );
  const env = {
    ...process.env,
    PLAYWRIGHT_MODULE: pathToFileURL(fakePlaywright).href,
  };
  // Explicitly reproduce a CLI launched from a test child; its own children
  // still must execute, rather than inheriting Node's recursive-test marker.
  env.NODE_TEST_CONTEXT = "child-v8";
  delete env.REGRESSION_EVIDENCE_DIR;
  delete env.CHROMIUM_EXECUTABLE;
  return { directory, write, env };
}
function child(runner, f) {
  const result = spawnSync(process.execPath, [runner], {
    cwd: f.directory,
    env: f.env,
    encoding: "utf8",
    timeout: 15000,
  });
  assert.equal(result.error, undefined, result.stderr);
  assert.equal(result.signal, null);
  return result;
}

test("Node selection includes existing root tests and both nested preflight files", () => {
  const selected = selectNodeRegression(app);
  assert.ok(selected.includes("tests/regression-selectors.mjs"));
  assert.ok(
    selected.includes("tests/preflight/stage5-release-preflight-readonly.mjs"),
  );
  assert.ok(selected.includes("tests/preflight/stage6-production-package.mjs"));
  assert.equal(
    selected.some(
      (file) => file.includes("/fixtures/") || file.includes("/browser/"),
    ),
    false,
  );
  assert.deepEqual(selected, [...selected].sort());
});
test("actual Node CLI executes the previously omitted production-package failure sentinel and fails", (t) => {
  const f = fixture(t);
  f.write(
    "tests/preflight/stage6-production-package.mjs",
    'console.error("SYNTHETIC_PREFLIGHT_FAILURE_SELECTED");process.exit(17);\n',
  );
  const result = child(nodeRunner, f);
  assert.equal(result.status, 1);
  assert.match(
    result.stdout,
    /tests\/preflight\/stage6-production-package\.mjs/,
  );
  assert.match(
    result.stdout + result.stderr,
    /SYNTHETIC_PREFLIGHT_FAILURE_SELECTED/,
  );
  assert.match(result.stdout, /SYNTHETIC_ROOT_SELECTED/);
});
test("browser selection preserves supported files and includes integrated recovery flows", () => {
  const selected = selectBrowserRegression(app);
  assert.equal(selected.length, 45);
  assert.ok(selected.includes("tests/browser/course-monitor-ui.mjs"));
  assert.ok(selected.includes("tests/browser/review-monitor-flow.mjs"));
  assert.ok(selected.includes("tests/browser/recall-completion.mjs"));
  assert.ok(selected.includes("tests/browser/recall-question-navigation.mjs"));
  assert.ok(selected.includes("tests/browser/retired-mastery-ui.mjs"));
  assert.ok(selected.includes("tests/browser/learning-history-summary.mjs"));
  assert.ok(selected.includes("tests/browser/login-challenge-recovery.mjs"));
  assert.ok(selected.includes("tests/browser/admin-target-controls.mjs"));
  assert.ok(selected.includes("tests/browser/admin-body-directory.mjs"));
  assert.ok(selected.includes("tests/browser/site-maintenance-page.mjs"));
  assert.equal(new Set(selected).size, selected.length);
  assert.ok(selected.includes("tests/browser/stage6-maintenance.mjs"));
  assert.ok(selected.includes("tests/browser/registration-transient.mjs"));
  assert.ok(selected.includes("tests/browser/frontend-focus-usability.mjs"));
  assert.ok(selected.includes("tests/browser/production-smoke-pdf.mjs"));
  assert.ok(selected.includes("tests/browser/pdf-passive-upload.mjs"));
  assert.ok(
    selected.includes("tests/browser/saved-practice-dialog-layout.mjs"),
  );
  assert.ok(selected.includes("tests/browser/stage6-focus-scope.mjs"));
  assert.ok(selected.includes("tests/browser/stage7-draft-leave.mjs"));
  assert.ok(selected.includes("tests/browser/stage6-workspace-recovery.mjs"));
  assert.ok(
    selected.includes("tests/browser/stage6-material-lifecycle-recovery.mjs"),
  );
  assert.ok(selected.includes("tests/browser/stage6-private-recovery.mjs"));
  assert.ok(selected.includes("tests/browser/stage7-material-integration.mjs"));
  const priorRunner = execFileSync(
    "git",
    [
      "show",
      "8d4cb19f038254fff129b43909476d5133a2319e:90-System/workbench/scripts/browser-regression.mjs",
    ],
    { cwd: repo, encoding: "utf8" },
  );
  const priorNames = [...priorRunner.matchAll(/^  "([a-z0-9-]+)",$/gm)].map(
    (match) => match[1],
  );
  assert.equal(priorNames.length, 22);
  // These two scenarios targeted interfaces retired by 582bf165; do not
  // remove any of the remaining original regression coverage.
  const retired = new Set([
    "practice-read-timeout",
    "practice-close-confirmation",
  ]);
  const supportedPriorNames = priorNames.filter((name) => !retired.has(name));
  assert.deepEqual(
    browserRegressionNames.slice(0, supportedPriorNames.length),
    supportedPriorNames,
  );
});
test("regression provenance rejects an event SHA that differs from actual checkout", () => {
  assert.throws(
    () => regressionProvenance(app, { GITHUB_SHA: "0".repeat(40) }),
    /differs from actual regression checkout HEAD/,
  );
});
for (const name of ["stage6-maintenance", "stage6-focus-scope"]) {
  test(`actual browser CLI executes ${name} failure sentinel and propagates its exit`, (t) => {
    const f = fixture(t);
    for (const testName of browserRegressionNames)
      f.write(
        `tests/browser/${testName}.mjs`,
        `console.log(${JSON.stringify("SYNTHETIC_SELECTED_" + testName)});\n`,
      );
    f.write(
      `tests/browser/${name}.mjs`,
      `console.error(${JSON.stringify("SYNTHETIC_FAILURE_SELECTED_" + name)});process.exit(23);\n`,
    );
    const result = child(browserRunner, f);
    assert.equal(result.status, 23);
    assert.match(result.stdout, new RegExp(`tests/browser/${name}\\.mjs`));
    assert.match(
      result.stdout + result.stderr,
      new RegExp(`SYNTHETIC_FAILURE_SELECTED_${name}`),
    );
  });
}
test("missing browser seam cannot disappear silently", (t) => {
  const f = fixture(t);
  for (const name of browserRegressionNames.filter(
    (name) => name !== "stage6-maintenance",
  ))
    f.write(`tests/browser/${name}.mjs`, "");
  const result = child(browserRunner, f);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /stage6-maintenance/);
});
test("both runners turn a child signal or spawn error into failure", async (t) => {
  const f = fixture(t);
  for (const name of browserRegressionNames)
    f.write(`tests/browser/${name}.mjs`, "");
  for (const result of [
    { status: null, signal: "SIGTERM" },
    {
      status: null,
      error: Object.assign(new Error("SYNTHETIC_SPAWN_FAILURE"), {
        code: "ETIMEDOUT",
      }),
    },
  ]) {
    assert.equal(
      runNodeRegression({ cwd: f.directory, env: f.env, spawn: () => result }),
      1,
    );
    assert.equal(
      await runBrowserRegression({
        cwd: f.directory,
        env: f.env,
        spawn: () => result,
      }),
      1,
    );
  }
});
test("PR jobs use the same explicit candidate head and run formatting exactly once without branch exceptions", () => {
  const { load } = createRequire(import.meta.url)("js-yaml");
  const regression = load(readWorkflow("workbench-regression.yml"));
  const formatting = load(readWorkflow("workbench-format.yml"));
  const feature = regression.jobs.feature_checks;
  assert.equal(feature.if, "github.event_name == 'pull_request'");
  for (const job of [feature, formatting.jobs.format]) {
    const checkout = job.steps.find((step) =>
      step.uses?.startsWith("actions/checkout@"),
    );
    assert.equal(
      checkout.with.ref,
      "${{ github.event.pull_request.head.sha || github.sha }}",
    );
  }
  assert.doesNotMatch(
    readWorkflow("workbench-regression.yml"),
    /head_ref|retirement_scope|--retirement-|codex\/1\.1-/,
  );
  assert.doesNotMatch(
    readWorkflow("workbench-format.yml"),
    /head_ref|startsWith/,
  );
  const prSteps = [...feature.steps, ...formatting.jobs.format.steps];
  assert.equal(
    prSteps.filter((step) =>
      step.run?.includes("node scripts/changed-static-check.mjs format"),
    ).length,
    1,
  );
  const formatStep = formatting.jobs.format.steps.find((step) =>
    step.run?.includes("node scripts/changed-static-check.mjs format"),
  );
  assert.equal(
    formatStep.env.RELATED_BASE_SHA,
    "${{ github.event.pull_request.base.sha }}",
  );
  assert.equal(
    formatStep.env.RELATED_HEAD_SHA,
    "${{ github.event.pull_request.head.sha }}",
  );
  assert.ok(
    feature.steps.some(
      (step) => step.run === "node scripts/changed-static-check.mjs lint",
    ),
  );
  assert.equal(
    feature.env.RELATED_BASE_SHA,
    "${{ github.event.pull_request.base.sha }}",
  );
  assert.equal(
    feature.env.RELATED_HEAD_SHA,
    "${{ github.event.pull_request.head.sha }}",
  );
  assert.ok(
    feature.steps.some(
      (step) =>
        step.run === "node scripts/related-regression.mjs --candidate-plan",
    ),
  );
  const build = feature.steps.findIndex(
    (step) =>
      step.name === "Build exact candidate once when selected tests require it",
  );
  assert.ok(build >= 0);
  const node = feature.steps.findIndex((step) =>
    step.run?.includes("--candidate-node"),
  );
  const browser = feature.steps.findIndex((step) =>
    step.run?.includes("--candidate-browser"),
  );
  assert.ok(build < node && node < browser);
  assert.equal(
    feature.steps[build].if,
    "steps.selection.outputs.requires-build == 'true'",
  );
  assert.equal(
    feature.steps[browser].if,
    "steps.selection.outputs.browser-required == 'true'",
  );
});

test("manual full regression remains branch independent with original build sealed before browser fixture", () => {
  const { load } = createRequire(import.meta.url)("js-yaml");
  const workflow = load(readWorkflow("workbench-regression.yml"));
  for (const name of ["node_regression", "browser_regression"]) {
    assert.equal(
      workflow.jobs[name].if,
      "github.event_name == 'workflow_dispatch'",
    );
    assert.equal(workflow.jobs[name]["timeout-minutes"], 30);
  }
  assert.deepEqual(workflow.jobs.regression.needs, [
    "node_regression",
    "browser_regression",
  ]);
  assert.equal(
    workflow.jobs.regression.if,
    "always() && github.event_name == 'workflow_dispatch'",
  );
  const browser = workflow.jobs.browser_regression.steps;
  const seal = browser.findIndex(
    (step) => step.run === "tar -czf outputs/workbench-build.tar.gz dist",
  );
  const fixture = browser.findIndex((step) =>
    step.run?.includes("prepare-retained-test-build"),
  );
  assert.ok(seal >= 0 && seal < fixture);
  assert.doesNotMatch(
    readWorkflow("workbench-regression.yml"),
    /secrets\.|CLOUDFLARE_API_TOKEN|publish-cloud|lease\.mjs|versions deploy/,
  );
  assert.equal(
    workflow.jobs.promotion_provenance.if,
    "github.event_name == 'push' && github.ref == 'refs/heads/main'",
  );
  const promotion = workflow.jobs.promotion_provenance.steps;
  assert.ok(
    promotion.some(
      (step) =>
        step.run ===
        "node scripts/release-ci-status.mjs --merged-source-provenance",
    ),
  );
  assert.ok(
    promotion.every(
      (step) =>
        !/npm ci|node-regression|browser-regression/.test(step.run || ""),
    ),
  );
});

test("diagnostic and ordinary release jobs execute one common source validation implementation", () => {
  const { load } = createRequire(import.meta.url)("js-yaml");
  const diagnostic = load(readWorkflow("release-targeted-validation.yml"));
  const publishing = load(readWorkflow("publish-site.yml"));
  assert.equal(diagnostic.on.push, undefined);
  assert.equal(
    diagnostic.jobs.targeted_validation.if,
    "github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'",
  );
  for (const job of [
    diagnostic.jobs.targeted_validation,
    publishing.jobs.validate_build,
  ]) {
    assert.ok(
      job.steps.some(
        (step) =>
          step.run === "node scripts/release-validation.mjs check-source",
      ),
    );
    assert.ok(
      job.steps.some(
        (step) => step.run === "node scripts/release-validation.mjs validate",
      ),
    );
    const before = job.steps.findIndex((step) =>
      step.run?.endsWith(" check-source"),
    );
    const validate = job.steps.findIndex((step) =>
      step.run?.endsWith(" validate"),
    );
    assert.ok(before < validate);
  }
  assert.doesNotMatch(
    readWorkflow("release-targeted-validation.yml"),
    /secrets\.|CLOUDFLARE_API_TOKEN|publish-cloud|lease\.mjs|versions deploy|continue-on-error/,
  );
});

test("source validation rejects stale SHA and non-main event before any output or installation", async (t) => {
  const { checkReleaseSource } =
    await import("../scripts/release-validation.mjs");
  const f = fixture(t);
  execFileSync("git", ["init", "-q"], { cwd: f.directory });
  f.write("package-lock.json", "{}\n");
  execFileSync("git", ["add", "."], { cwd: f.directory });
  execFileSync(
    "git",
    [
      "-c",
      "user.name=synthetic",
      "-c",
      "user.email=synthetic@example.invalid",
      "commit",
      "-qm",
      "fixture",
    ],
    { cwd: f.directory },
  );
  const head = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: f.directory,
    encoding: "utf8",
  }).trim();
  const env = {
    EXPECTED_SOURCE_SHA: head,
    GITHUB_SHA: head,
    GITHUB_ACTIONS: "true",
    GITHUB_REF: "refs/heads/main",
    GITHUB_EVENT_NAME: "workflow_dispatch",
  };
  assert.equal(checkReleaseSource({ cwd: f.directory, env }), head);
  for (const override of [
    { EXPECTED_SOURCE_SHA: "0".repeat(40) },
    { GITHUB_SHA: "0".repeat(40) },
    { GITHUB_REF: "refs/heads/ordinary-feature" },
    { GITHUB_EVENT_NAME: "push" },
  ])
    assert.throws(
      () =>
        checkReleaseSource({ cwd: f.directory, env: { ...env, ...override } }),
      /differs|exact main dispatch/,
    );
  assert.equal(fs.existsSync(path.join(f.directory, "outputs")), false);
});
