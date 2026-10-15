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
test("publish-site preserves isolated regression and manual authorization across reviewed stage and select", () => {
  // 用户已批准本轮两阶段发布接线；验证其实际契约，同时保留原回归与隔离步骤。
  // 这项测试不触发工作流、取得租约或授权任何真实发布。
  const workflow = readWorkflow("publish-site.yml");
  const baseline = execFileSync(
    "git",
    [
      "show",
      "8d4cb19f038254fff129b43909476d5133a2319e:.github/workflows/publish-site.yml",
    ],
    { cwd: repo, encoding: "utf8" },
  );
  const triggers = workflow.slice(
    workflow.indexOf("on:\n"),
    workflow.indexOf("\n# 同一时间"),
  );
  assert.deepEqual(
    [...triggers.matchAll(/^  ([a-z_]+):/gm)].map((match) => match[1]),
    ["workflow_dispatch"],
  );
  const inputs = new Map(
    [
      ...triggers.matchAll(/^      ([a-z0-9_]+):\n((?:        [^\n]*\n?)+)/gm),
    ].map((match) => [match[1], match[2]]),
  );
  assert.deepEqual(
    [...inputs.keys()],
    [
      "release_phase",
      "expected_version",
      "staged_version_id",
      "baseline_sha256",
      "review_commit",
      "review_sha256",
      "approve_1_0_bindings",
    ],
  );
  assert.match(inputs.get("release_phase"), /type: choice/);
  assert.match(inputs.get("release_phase"), /options: \[stage, select\]/);
  assert.match(inputs.get("release_phase"), /default: stage/);
  assert.match(inputs.get("release_phase"), /required: true/);
  assert.match(inputs.get("expected_version"), /type: string/);
  assert.match(inputs.get("expected_version"), /default: "1\.0"/);
  assert.match(inputs.get("expected_version"), /required: true/);
  for (const name of [
    "staged_version_id",
    "baseline_sha256",
    "review_commit",
    "review_sha256",
  ]) {
    assert.match(inputs.get(name), /type: string/);
    assert.match(inputs.get(name), /required: false/);
    assert.doesNotMatch(inputs.get(name), /default:/);
  }
  assert.match(inputs.get("approve_1_0_bindings"), /type: boolean/);
  assert.match(inputs.get("approve_1_0_bindings"), /default: false/);
  assert.match(inputs.get("approve_1_0_bindings"), /required: false/);
  assert.match(
    workflow,
    /concurrency:\n  group: publish-site\n  cancel-in-progress: false/,
  );
  assert.equal(
    workflow.slice(
      workflow.indexOf("permissions:\n"),
      workflow.indexOf("\njobs:"),
    ),
    "permissions:\n  contents: read\n  actions: read\n",
  );
  assert.match(
    workflow,
    /jobs:\n  publish:\n    runs-on: ubuntu-latest\n    timeout-minutes: 60\n    defaults:\n      run:\n        working-directory: 90-System\/workbench/,
  );

  // Keep the old docs/token/install/Node/tsc/browser/isolation/logging gates
  // byte-exact except for the already approved selector and quote formatting.
  const verificationSteps = (text, end) =>
    text
      .slice(
        text.indexOf("      - uses: actions/checkout@v4"),
        text.indexOf(end),
      )
      .trimEnd();
  assert.equal(
    verificationSteps(workflow, "      - name: 核对精确最新 main"),
    verificationSteps(baseline, "      - name: 取得 D1 共享写入租约")
      .replace("node --test tests/*.mjs", "node scripts/node-regression.mjs")
      .replace("CLOUDFLARE_DEPLOY: '1'", 'CLOUDFLARE_DEPLOY: "1"')
      .replace(
        "WRANGLER_SEND_METRICS: 'false'",
        'WRANGLER_SEND_METRICS: "false"',
      )
      .replace("WRANGLER_WRITE_LOGS: 'false'", 'WRANGLER_WRITE_LOGS: "false"'),
  );
  const steps = workflow.split(/^      - /m).slice(1);
  const step = (name) => {
    const matches = steps.filter((part) =>
      part.startsWith("name: " + name + "\n"),
    );
    assert.equal(matches.length, 1, "one exact workflow step: " + name);
    return matches[0];
  };
  const main = step("核对精确最新 main");
  assert.match(main, /if: steps\.token\.outputs\.ready == 'true'/);
  assert.match(main, /git fetch origin main/);
  assert.match(
    main,
    /if \[ "\$\(git rev-parse origin\/main\)" != "\$GITHUB_SHA" \]; then[\s\S]*exit 75/,
  );

  const stage = step("Stage 保留 ASSETS 的未部署代码版本");
  const select = step("Select 独立审批的精确版本并验证保留状态");
  for (const [phase, part] of [
    ["stage", stage],
    ["select", select],
  ]) {
    assert.match(
      part,
      new RegExp(
        "if: steps\\.token\\.outputs\\.ready == 'true' && inputs\\.release_phase == '" +
          phase +
          "'",
      ),
    );
    assert.match(
      part,
      /CLOUDFLARE_API_TOKEN: \$\{\{ secrets\.CLOUDFLARE_API_TOKEN \}\}/,
    );
    assert.match(
      part,
      /CLOUDFLARE_ACCOUNT_ID: b47e61f0f5f8d4c78c85f941a07ffa50/,
    );
    assert.match(part, /TZ: Asia\/Shanghai/);
    assert.match(
      part,
      /UNNC_APPROVE_1_0_BINDINGS: \$\{\{ inputs\.approve_1_0_bindings && 'true' \|\| 'false' \}\}/,
    );
    assert.match(
      part,
      /EXPECTED_VERSION: \$\{\{ inputs\.expected_version \}\}/,
    );
  }
  const command = (part) => part.match(/^        run: (.+)$/m)?.[1];
  const base =
    "node scripts/publish-cloud.mjs --code-only --retain-production-assets --yes";
  assert.equal(
    command(stage),
    base +
      ' --release-phase=stage --expected-commit="$GITHUB_SHA" --expected-version="$EXPECTED_VERSION"',
  );
  const selectCommand =
    base +
    ' --release-phase=select --deploy-retained-version --expected-commit="$GITHUB_SHA" --expected-version="$EXPECTED_VERSION" --staged-version-id="$STAGED_VERSION_ID" --baseline-sha256="$BASELINE_SHA256" --review-commit="$REVIEW_COMMIT" --review-sha256="$REVIEW_SHA256"';
  assert.equal(command(select), selectCommand);
  const prepare = step("读取固定 Git 根的独立 select 审批");
  assert.match(prepare, /id: review/);
  assert.match(
    prepare,
    /if: steps\.token\.outputs\.ready == 'true' && inputs\.release_phase == 'select'/,
  );
  assert.equal(
    command(prepare),
    selectCommand.replace(
      "scripts/publish-cloud.mjs",
      "scripts/reviewed-publish-execution.mjs prepare-select",
    ),
  );
  for (const part of [prepare, select])
    for (const [name, input] of [
      ["STAGED_VERSION_ID", "staged_version_id"],
      ["BASELINE_SHA256", "baseline_sha256"],
      ["REVIEW_COMMIT", "review_commit"],
      ["REVIEW_SHA256", "review_sha256"],
    ])
      assert.ok(part.includes(name + ": ${{ inputs." + input + " }}"));
  const download = step("取得审批锁定的真实 stage 材料");
  assert.match(
    download,
    /if: steps\.token\.outputs\.ready == 'true' && inputs\.release_phase == 'select'/,
  );
  assert.match(download, /uses: actions\/download-artifact@v4/);
  assert.match(download, /repository: provestx\/unnc-year1/);
  assert.match(
    download,
    /run-id: \$\{\{ steps\.review\.outputs\.stage_run_id \}\}/,
  );
  assert.match(
    download,
    /name: \$\{\{ steps\.review\.outputs\.artifact_name \}\}/,
  );
  assert.match(download, /path: \$\{\{ runner\.temp \}\}\/unnc-reviewed-stage/);
  const upload = step("保存待独立审查的真实 Stage 材料");
  assert.match(
    upload,
    /if: success\(\) && steps\.token\.outputs\.ready == 'true' && inputs\.release_phase == 'stage'/,
  );
  assert.match(upload, /name: reviewed-release-stage-\$\{\{ github\.sha \}\}/);
  assert.match(upload, /path: \$\{\{ runner\.temp \}\}\/unnc-reviewed-stage/);
  assert.match(
    upload,
    /include-hidden-files: true\n          if-no-files-found: error/,
  );
  // The reviewed composition owns acquire/finally-release after loading its
  // exact approval-derived owner; the old arbitrary outer owner must not run.
  assert.doesNotMatch(
    workflow,
    /UNNC_LEASE_OWNER:|lease\.mjs (?:acquire|release)/,
  );
  assert.deepEqual(
    [
      ...new Set(
        [...workflow.matchAll(/secrets\.([A-Z0-9_]+)/g)].map(
          (match) => match[1],
        ),
      ),
    ],
    ["CLOUDFLARE_API_TOKEN"],
  );
  const names = [
    "核对精确最新 main",
    "读取固定 Git 根的独立 select 审批",
    "取得审批锁定的真实 stage 材料",
    "Stage 保留 ASSETS 的未部署代码版本",
    "保存待独立审查的真实 Stage 材料",
    "Select 独立审批的精确版本并验证保留状态",
  ];
  const headers = (parts) => parts.map((part) => part.split("\n", 1)[0]);
  assert.deepEqual(headers(steps), [
    ...headers(
      verificationSteps(baseline, "      - name: 取得 D1 共享写入租约")
        .split(/^      - /m)
        .slice(1),
    ),
    ...names.map((name) => "name: " + name),
  ]);
  const order = names.map((name) => workflow.indexOf("      - name: " + name));
  assert.deepEqual(
    order,
    [...order].sort((a, b) => a - b),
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
