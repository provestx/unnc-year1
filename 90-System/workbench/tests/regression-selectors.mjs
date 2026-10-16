// Exercise the actual runner CLIs with disposable pass/fail sentinels only.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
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
const protectedReleaseHash =
  "6a7e9706e3e2f85ad834ecd9c588c71de68196f38ef847628feed5ef646fce80";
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
  assert.equal(selected.length, 29);
  assert.equal(new Set(selected).size, selected.length);
  assert.ok(selected.includes("tests/browser/stage6-maintenance.mjs"));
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
test("candidate regression push and dispatch can validate without changing old release authorization", () => {
  const workflow = readWorkflow("workbench-regression.yml");
  const [regression, protectedJobs] = workflow.split(
    "  # A single explicitly authorized release.",
  );
  assert.match(regression, /branches:.*codex\/stage2-contracts/);
  assert.match(regression, /workflow_dispatch:/);
  assert.match(
    regression,
    /if:.*github\.ref == 'refs\/heads\/codex\/stage2-contracts'/,
  );
  assert.match(regression, /fetch-depth: 0/);
  assert.match(regression, /permissions:\n  contents: read/);
  assert.doesNotMatch(
    regression,
    /secrets\.|CLOUDFLARE_API_TOKEN|publish-cloud|lease\.mjs/,
  );
  assert.match(regression, /node scripts\/node-regression\.mjs/);
  assert.match(regression, /REGRESSION_EVIDENCE_DIR: outputs\/regression/);
  assert.match(regression, /if: always\(\)[\s\S]*regression-provenance/);
  assert.ok(protectedJobs);
  const protectedBytes = Buffer.from(
    "  # A single explicitly authorized release." + protectedJobs,
  );
  assert.equal(
    createHash("sha256").update(protectedBytes).digest("hex"),
    protectedReleaseHash,
  );
  assert.match(
    protectedJobs,
    /github\.event_name == 'push' &&\s+github\.ref == 'refs\/heads\/codex\/joint-task-release-v0513'/,
  );
  assert.doesNotMatch(protectedJobs, /codex\/stage2-contracts/);
});
test("publish-site preserves the single approved input, source lease owner and complete regression", () => {
  // Keep the original workflow byte-for-byte except the reviewed opt-in,
  // full checkout, Node selector, source-derived lease owner and time for checks.
  const baseline = execFileSync(
    "git",
    [
      "show",
      "8d4cb19f038254fff129b43909476d5133a2319e:.github/workflows/publish-site.yml",
    ],
    { cwd: repo, encoding: "utf8" },
  );
  assert.equal(
    readWorkflow("publish-site.yml"),
    baseline
      .replace("timeout-minutes: 20", "timeout-minutes: 60")
      .replace(
        "      - uses: actions/checkout@v4\n",
        "      - uses: actions/checkout@v4\n" +
          "        with:\n" +
          "          fetch-depth: 0\n",
      )
      .replace(
        "UNNC_LEASE_OWNER: publish-${{ github.run_id }}-${{ github.run_attempt }}",
        "UNNC_LEASE_OWNER: publish-${{ github.sha }}",
      )
      .replace("node --test tests/*.mjs", "node scripts/node-regression.mjs")
      .replace(
        "  workflow_dispatch:\n",
        "  workflow_dispatch:\n" +
          "    inputs:\n" +
          "      approve_1_0_bindings:\n" +
          '        description: "允许已审查候选新增两个指定 R2 绑定及 1.0 变量；不替代迁移与发布审批"\n' +
          "        type: boolean\n" +
          "        default: false\n" +
          "        required: false\n",
      )
      .replace(
        "          CLOUDFLARE_DEPLOY: '1'\n" +
          "          WRANGLER_SEND_METRICS: 'false'\n" +
          "          WRANGLER_WRITE_LOGS: 'false'\n",
        '          CLOUDFLARE_DEPLOY: "1"\n' +
          '          WRANGLER_SEND_METRICS: "false"\n' +
          '          WRANGLER_WRITE_LOGS: "false"\n',
      )
      .replace(
        "          TZ: Asia/Shanghai\n",
        "          TZ: Asia/Shanghai\n" +
          "          UNNC_APPROVE_1_0_BINDINGS: ${{ inputs.approve_1_0_bindings && 'true' || 'false' }}\n",
      ),
  );
});
test("parallel candidate regression requires both jobs, retains file budgets and separates exact-source provenance artifacts", () => {
  const [candidate] = readWorkflow("workbench-regression.yml").split(
    "  # A single explicitly authorized release.",
  );
  assert.match(candidate, /  node_regression:\n/);
  assert.match(candidate, /  browser_regression:\n/);
  assert.match(
    candidate,
    /  regression:\n    needs: \[node_regression, browser_regression\]\n    if: always\(\)/,
  );
  assert.equal([...candidate.matchAll(/timeout-minutes: 30/g)].length, 2);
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
