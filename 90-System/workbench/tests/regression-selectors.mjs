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
test("browser selection preserves all previous files and includes integrated recovery flows", () => {
  const selected = selectBrowserRegression(app);
  assert.equal(selected.length, 46);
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
  assert.deepEqual(browserRegressionNames.slice(0, 22), priorNames);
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
test("1.1 CI keeps focused PR checks and complete manual integration builds without production writes", () => {
  const workflow = readWorkflow("workbench-regression.yml");
  assert.match(workflow, /push:\n    branches: \[main\]/);
  assert.match(workflow, /pull_request:/);
  assert.match(workflow, /cancel-in-progress: true/);
  assert.match(workflow, /feature_checks:/);
  assert.match(workflow, /node scripts\/related-regression\.mjs/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /fetch-depth: 0/);
  assert.match(workflow, /permissions:\n  contents: read/);
  assert.doesNotMatch(
    workflow,
    /secrets\.|CLOUDFLARE_API_TOKEN|publish-cloud|lease\.mjs|versions deploy/,
  );
  assert.match(workflow, /node scripts\/node-regression\.mjs/);
  assert.match(workflow, /REGRESSION_EVIDENCE_DIR: outputs\/regression/);
  assert.match(workflow, /workbench-build-\$\{\{ github\.sha \}\}/);
  const fullBrowser = workflow
    .split("  browser_regression:\n")[1]
    .split("  regression:\n")[0];
  assert.ok(
    fullBrowser.indexOf("tar -czf outputs/workbench-build.tar.gz dist") <
      fullBrowser.indexOf("node scripts/prepare-retained-test-build.mjs"),
  );
});
test("manual full candidate regression requires both jobs, retains file budgets and separates exact-source provenance artifacts", () => {
  const [candidate] = readWorkflow("workbench-regression.yml").split(
    "  # A single explicitly authorized release.",
  );
  assert.match(candidate, /  node_regression:\n/);
  assert.match(candidate, /  browser_regression:\n/);
  assert.match(
    candidate,
    /  regression:\n    needs: \[node_regression, browser_regression\]\n    if: always\(\)/,
  );
  for (const name of [
    "node_regression",
    "browser_regression",
    "retirement_checks",
  ])
    assert.match(
      candidate.split("  " + name + ":\n")[1].split("    defaults:")[0],
      /timeout-minutes: 30/,
    );
  assert.match(
    candidate,
    /NODE_RESULT: \$\{\{ needs\.node_regression\.result \}\}/,
  );
  assert.match(
    candidate,
    /BROWSER_RESULT: \$\{\{ needs\.browser_regression\.result \}\}/,
  );
  assert.match(candidate, /value!=='success'/);
  assert.match(candidate, /regression-provenance-node-\$\{\{ github\.sha \}\}/);
  assert.match(
    candidate,
    /regression-provenance-browser-\$\{\{ github\.sha \}\}/,
  );
  assert.match(candidate, /node scripts\/browser-regression\.mjs/);
});

test("main push verifies merged identity without a second product run or release qualification", () => {
  const workflow = readWorkflow("workbench-regression.yml");
  for (const name of ["node_regression", "browser_regression", "regression"]) {
    const block = workflow.split(`  ${name}:\n`)[1].split("    runs-on:")[0];
    assert.match(block, /github.event_name == 'workflow_dispatch'/);
    assert.match(block, /github.ref == 'refs\/heads\/codex\/1\.1-integration'/);
    assert.doesNotMatch(block, /refs\/heads\/main/);
  }
  const focused = workflow
    .split("  feature_checks:\n")[1]
    .split("    runs-on:")[0];
  assert.match(focused, /github.head_ref != 'codex\/1\.1-integration'/);
  const promotion = workflow.split("  promotion_provenance:\n")[1];
  assert.match(promotion, /github.ref == 'refs\/heads\/main'/);
  assert.match(
    promotion,
    /node scripts\/release-ci-status\.mjs --merged-source-provenance/,
  );
  assert.doesNotMatch(
    promotion,
    /--promotion-provenance|secrets\.|publish-cloud/,
  );
  const publishing = readWorkflow("publish-site.yml");
  assert.match(publishing, /run: node scripts\/release-ci-status\.mjs\n/);
  assert.doesNotMatch(publishing, /--merged-source-provenance/);
  assert.match(
    publishing,
    /name: workbench-build-\$\{\{ steps\.ci\.outputs\.source-sha \}\}/,
  );
  assert.doesNotMatch(promotion, /npm ci|node-regression|browser-regression/);
});

test("targeted validation supports exact-main manual builds, keeps its coverage and never runs production operations", () => {
  const workflow = readWorkflow("release-targeted-validation.yml");
  assert.match(workflow, /push:\n    branches: \["codex\/1\.1-integration"\]/);
  assert.match(
    workflow,
    /workflow_dispatch:\n    inputs:\n      expected_sha:/,
  );
  assert.doesNotMatch(workflow, /pull_request:/);
  assert.equal(
    [...workflow.split("jobs:\n")[1].matchAll(/^  [a-z_]+:\n/gm)].length,
    1,
  );
  assert.match(workflow, /jobs:\n  targeted_validation:\n/);
  assert.match(
    workflow,
    /if: \(github.event_name == 'push' && github.ref == 'refs\/heads\/codex\/1\.1-integration'\)/,
  );
  assert.match(workflow, /runs-on: ubuntu-24\.04/);
  assert.match(workflow, /permissions:\n  contents: read\n/);
  assert.doesNotMatch(
    workflow,
    /secrets\.|CLOUDFLARE_API_TOKEN|publish-cloud|lease\.mjs|versions deploy|continue-on-error|node scripts\/(?:node|browser)-regression\.mjs/,
  );
  assert.match(
    workflow,
    /RELEASE_VALIDATION_SCOPE:.*'targeted-main'.*'targeted-linux'/,
  );
  assert.match(workflow, /head!==process\.env\.EXPECTED_SOURCE_SHA/);
  assert.match(
    workflow,
    /github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main'/,
  );
  assert.match(workflow, /npm ci --workspaces=false/);
  for (const command of [
    "npm run test:release-docs",
    "npm run test:release-runtime",
    "npm exec tsc -- --noEmit",
    "npm run lint",
    "npm run format:check",
    "npm run build",
  ])
    assert.ok(workflow.includes(command), command);
  const selected = workflow
    .split("const files=[\n")[1]
    .split("          ];")[0]
    .match(/tests\/[^']+\.mjs/g);
  assert.deepEqual(selected, [
    "tests/phase15-production-bootstrap.mjs",
    "tests/ordinary-site-maintenance.mjs",
    "tests/release-smoke-maintenance.mjs",
    "tests/release-promotion.mjs",
    "tests/release-1-1.mjs",
    "tests/release-upload-validation.mjs",
    "tests/release-upload-isolation.mjs",
    "tests/release-safe-diagnostics.mjs",
    "tests/regression-selectors.mjs",
    "tests/stage2-intake-parsing.mjs",
    "tests/stage2-worker-parsing.mjs",
    "tests/stage8-production-assembly.mjs",
    "tests/native-account-policy-1-1.mjs",
  ]);
  for (const file of selected)
    assert.ok(fs.statSync(path.join(app, file)).isFile());
  assert.match(
    workflow,
    /const files=\['tests\/browser\/production-smoke-pdf\.mjs','tests\/browser\/frontend-focus-usability\.mjs'\];/,
  );
  assert.match(workflow, /const executable=chromium\.executablePath\(\);/);
  assert.match(workflow, /Complete Chromium executable is required/);
  assert.match(
    workflow,
    /process\.exitCode=evidence\.finish\(outcome\.exitCode\)/,
  );
  assert.match(workflow, /for\(const file of files\)/);
  assert.match(
    workflow,
    /if\(outcome\.exitCode!==0\)\{exitCode=outcome\.exitCode;break;\}/,
  );
  assert.match(workflow, /process\.exitCode=evidence\.finish\(exitCode\)/);
  assert.equal([...workflow.matchAll(/timeout:180000/g)].length, 2);
  assert.match(workflow, /TARGETED_NODE_RESULT/);
  assert.match(workflow, /TARGETED_BROWSER_RESULT/);
  const prepare = workflow.indexOf(
    "node scripts/prepare-retained-test-build.mjs",
  );
  assert.ok(workflow.indexOf("outputs/regression/build.json") < prepare);
  assert.ok(
    workflow.indexOf("tar -czf outputs/workbench-build.tar.gz dist") < prepare,
  );
  assert.ok(
    workflow.indexOf(
      "name: Save successful original build for manual release",
    ) >
      workflow.indexOf(
        "name: Actual built Worker PDF source and browser focus checks",
      ),
  );
  assert.match(workflow, /name: workbench-build-\$\{\{ github.sha \}\}/);
  assert.match(
    workflow,
    /name: Save actual targeted results, logs, provenance and focus reports\n        if: always\(\)/,
  );
  assert.match(workflow, /90-System\/workbench\/outputs\/frontend-focus\//);
});

test("retirement CI routes only a proven test delta to one build and preserves full fallback and promotion guards", () => {
  const workflow = readWorkflow("workbench-regression.yml");
  const section = workflow
    .split("  retirement_checks:\n")[1]
    .split("  node_regression:\n")[0];
  assert.match(section, /needs: retirement_scope/);
  assert.match(section, /outputs.mode == 'targeted'/);
  assert.equal([...section.matchAll(/run: npm run build/g)].length, 1);
  assert.equal([...section.matchAll(/npm ci --workspaces=false/g)].length, 1);
  for (const phase of ["scope", "node", "browser"])
    assert.ok(
      workflow.includes(
        "node scripts/related-regression.mjs --retirement-" + phase,
      ),
    );
  assert.doesNotMatch(
    section,
    /secrets\.|GH_TOKEN|workbench-build-\$|continue-on-error|pull_request_target|publish-cloud|versions deploy/,
  );
  for (const job of ["node_regression", "browser_regression"]) {
    const header = workflow
      .split("  " + job + ":\n")[1]
      .split("    runs-on:")[0];
    assert.match(header, /needs: retirement_scope/);
    assert.match(header, /if: always\(\)/);
    assert.match(header, /outputs.mode == 'full'/);
    assert.match(header, /github.event_name == 'workflow_dispatch'/);
  }
  const before = execFileSync(
    "git",
    [
      "show",
      "eca81746276d856421c4053fc51d08f0301f2326:.github/workflows/workbench-regression.yml",
    ],
    { cwd: repo, encoding: "utf8" },
  );
  assert.equal(
    workflow.split("  promotion_provenance:\n")[1],
    before
      .split("  promotion_provenance:\n")[1]
      .replace(
        "Verify merged main source and report its actual validation scope",
        "Verify merged main identity only; release qualification is separate",
      )
      .replace("--promotion-provenance", "--merged-source-provenance"),
  );
  assert.equal(
    workflow.split("permissions:\n")[1].split("\nconcurrency:")[0],
    before.split("permissions:\n")[1].split("\nconcurrency:")[0],
  );
  assert.match(
    section,
    /name: Save limited scope results and actual provenance\n        if: always\(\)/,
  );
});

test("actual workflow conditions route focused, unknown, manual, main and ordinary PR events separately", () => {
  const { load } = createRequire(import.meta.url)("js-yaml");
  const workflow = load(readWorkflow("workbench-regression.yml"));
  const evaluate = (job, github, mode) =>
    new Function(
      "github",
      "needs",
      "always",
      "return (" + workflow.jobs[job].if + ");",
    )(github, { retirement_scope: { outputs: { mode } } }, () => true);
  for (const [event_name, ref, head_ref, mode, expected] of [
    [
      "pull_request",
      "refs/pull/160/merge",
      "codex/retirement-history-integration-20261021",
      "targeted",
      [true, true, false, false, false],
    ],
    [
      "pull_request",
      "refs/pull/160/merge",
      "codex/retirement-history-integration-20261021",
      "full",
      [true, false, true, true, false],
    ],
    [
      "workflow_dispatch",
      "refs/heads/codex/1.1-integration",
      "",
      undefined,
      [false, false, true, true, false],
    ],
    [
      "push",
      "refs/heads/main",
      "",
      undefined,
      [false, false, false, false, true],
    ],
    [
      "pull_request",
      "refs/pull/161/merge",
      "codex/unrelated",
      undefined,
      [false, false, false, false, false],
    ],
  ]) {
    const github = { event_name, ref, head_ref };
    assert.deepEqual(
      [
        "retirement_scope",
        "retirement_checks",
        "node_regression",
        "browser_regression",
        "promotion_provenance",
      ].map((job) => evaluate(job, github, mode)),
      expected,
    );
    if (head_ref === "codex/unrelated")
      assert.equal(evaluate("feature_checks", github, mode), true);
  }
});
test("manual release validation accepts only main dispatch and rejects a stale expected SHA before installation", (t) => {
  const { load } = createRequire(import.meta.url)("js-yaml");
  const workflow = load(readWorkflow("release-targeted-validation.yml"));
  const condition = new Function(
    "github",
    "return (" + workflow.jobs.targeted_validation.if + ");",
  );
  for (const [event_name, ref, expected] of [
    ["workflow_dispatch", "refs/heads/main", true],
    ["workflow_dispatch", "refs/heads/other", false],
    ["push", "refs/heads/main", false],
    ["pull_request", "refs/heads/main", false],
    ["push", "refs/heads/codex/1.1-integration", true],
  ])
    assert.equal(condition({ event_name, ref }), expected);
  const step = workflow.jobs.targeted_validation.steps.find(
    (s) => s.name === "Record exact checkout and targeted validation scope",
  );
  const script = step.run.split("<<'NODE'\n")[1].split("\nNODE")[0];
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
  for (const expected of ["bad", "0".repeat(40), head]) {
    const result = spawnSync(process.execPath, ["--input-type=module"], {
      input: script,
      cwd: f.directory,
      env: {
        ...process.env,
        GITHUB_SHA: head,
        EXPECTED_SOURCE_SHA: expected,
        RELEASE_VALIDATION_SCOPE: "targeted-main",
      },
      encoding: "utf8",
    });
    assert.equal(result.status, expected === head ? 0 : 1, result.stderr);
    if (expected !== head) {
      assert.match(result.stderr, /Expected source SHA differs/);
      assert.equal(fs.existsSync(path.join(f.directory, "outputs")), false);
    }
  }
  const record = JSON.parse(
    fs.readFileSync(
      path.join(f.directory, "outputs/targeted/checkout.json"),
      "utf8",
    ),
  );
  assert.equal(record.actualCheckout, head);
  assert.equal(record.validationScope, "targeted-main");
  assert.equal(record.fullRegression, false);
});
