// Real disposable Git histories and child Node processes; no production calls.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  selectRelatedRegression,
  runRelatedRegression,
  selectRetirementRegression,
  runRetirementRegression,
  retirementFollowupEvidenceBase,
} from "../scripts/related-regression.mjs";
import { browserRegressionNames } from "../scripts/browser-regression.mjs";
import { readBuildCommit } from "../build/version-plugin.mjs";

const runner = fileURLToPath(
  new URL("../scripts/related-regression.mjs", import.meta.url),
);
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-related-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cwd = path.join(root, "90-System/workbench");
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "Fixture",
    GIT_AUTHOR_EMAIL: "fixture@example.invalid",
    GIT_COMMITTER_NAME: "Fixture",
    GIT_COMMITTER_EMAIL: "fixture@example.invalid",
  };
  // Outer CI evidence must not create untracked files inside this synthetic Git history.
  delete env.REGRESSION_EVIDENCE_DIR;
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, env, encoding: "utf8" }).trim();
  const write = (name, value) => {
    const target = path.resolve(cwd, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, value);
  };
  write("lib/concept.mjs", "export const value = 1;\n");
  write(
    "tests/fixtures/source.mjs",
    'export {value} from "../../lib/concept.mjs";\n',
  );
  write(
    "tests/consumer.mjs",
    'import {value} from "./fixtures/source.mjs"; if(value<1)process.exit(9);\n',
  );
  write(
    "tests/preflight/literal.mjs",
    'const source = "./lib/concept.mjs"; console.log(source);\n',
  );
  for (const name of [
    "unrelated",
    "audit-docs",
    "regression-selectors",
    "related-regression",
  ])
    write(`tests/${name}.mjs`, "// Disposable independent suite.\n");
  write("tests/browser/never.mjs", 'throw Error("BROWSER_MUST_NOT_RUN");\n');
  git("init", "-q");
  const commit = () => {
    git("add", ".");
    git("commit", "-q", "-m", "fixture");
    return git("rev-parse", "HEAD");
  };
  const base = commit();
  const child = (head, extra = {}) =>
    spawnSync(process.execPath, [runner], {
      cwd,
      env: {
        ...env,
        NODE_TEST_CONTEXT: "child-v8",
        RELATED_BASE_SHA: base,
        RELATED_HEAD_SHA: head,
        ...extra,
      },
      encoding: "utf8",
      timeout: 15000,
    });
  return { root, cwd, write, git, commit, base, child };
}

test("changed source and fixtures select transitive Node consumers and literal preflight", (t) => {
  const f = fixture(t);
  f.write("lib/concept.mjs", "export const value = 2;\n");
  let head = f.commit();
  assert.throws(
    () => selectRelatedRegression({ cwd: f.cwd, base: f.base, head: f.base }),
    /actual checkout/,
  );
  const selected = selectRelatedRegression({ cwd: f.cwd, base: f.base, head });
  assert.deepEqual(selected.selectedFiles, [
    "tests/consumer.mjs",
    "tests/preflight/literal.mjs",
  ]);
  assert.equal(selected.fullNode, false);
  assert.match(selected.browser, /^not-run/);
  const base = head;
  f.write("tests/fixtures/source.mjs", "export const value = 3;\n");
  head = f.commit();
  assert.deepEqual(
    selectRelatedRegression({ cwd: f.cwd, base, head }).selectedFiles,
    ["tests/consumer.mjs"],
  );
});

test("erasure code and native identity/router seams retain the focused security regression", (t) => {
  const f = fixture(t);
  f.write(
    "tests/learning-erasure.mjs",
    "// Isolated erasure regression sentinel.\n",
  );
  const base = f.commit();
  for (const name of [
    "cloud/learning/erasure.ts",
    "cloud/learning/erasure-schema.ts",
    "cloud/access/identity.ts",
    "cloud/stage2-access-assembly.ts",
    "cloud/stage2-router.ts",
  ]) {
    f.write(name, "export const syntheticChange = true;\n");
    const head = f.commit();
    assert.ok(
      selectRelatedRegression({
        cwd: f.cwd,
        base,
        head,
      }).selectedFiles.includes("tests/learning-erasure.mjs"),
      name,
    );
  }
});

test("changed tests execute and propagate real failure despite inherited Node test context", (t) => {
  const f = fixture(t);
  f.write(
    "tests/failure.mjs",
    'console.error("RELATED_FAILURE_SENTINEL");process.exit(23);\n',
  );
  const head = f.commit(),
    result = f.child(head);
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.match(result.stdout + result.stderr, /RELATED_FAILURE_SENTINEL/);
  assert.doesNotMatch(result.stdout + result.stderr, /BROWSER_MUST_NOT_RUN/);
  const line = result.stdout
    .split("\n")
    .find((value) => value.startsWith("RELATED_REGRESSION_RESULT "));
  assert.deepEqual(
    JSON.parse(line.slice(line.indexOf(" ") + 1)).selectedFiles,
    ["tests/failure.mjs"],
  );
});

test("frontend/empty changes report type-format only; docs and workflow select minimal suites", (t) => {
  const f = fixture(t);
  assert.equal(
    selectRelatedRegression({ cwd: f.cwd, base: f.base, head: f.base }).reason,
    "type-format-only",
  );
  f.write(
    "app/page.tsx",
    "export default function Page(){return <h1>你好</h1>}\n",
  );
  let head = f.commit();
  assert.deepEqual(
    selectRelatedRegression({ cwd: f.cwd, base: f.base, head }).selectedFiles,
    [],
  );
  assert.equal(f.child(head).status, 0);
  let base = head;
  f.write("docs/change.md", "# Documentation\n");
  head = f.commit();
  assert.deepEqual(
    selectRelatedRegression({ cwd: f.cwd, base, head }).selectedFiles,
    ["tests/audit-docs.mjs"],
  );
  base = head;
  f.write("../../.github/workflows/check.yml", "name: fixture\n");
  head = f.commit();
  assert.deepEqual(
    selectRelatedRegression({ cwd: f.cwd, base, head }).selectedFiles,
    ["tests/regression-selectors.mjs", "tests/related-regression.mjs"],
  );
});

test("missing/malformed base and absent required suite fail instead of silently skipping", (t) => {
  const f = fixture(t);
  assert.notEqual(
    f.child(f.base, { RELATED_BASE_SHA: "f".repeat(40) }).status,
    0,
  );
  assert.notEqual(f.child(f.base, { RELATED_BASE_SHA: "--all" }).status, 0);
  f.write("scripts/tool.mjs", "// runner change\n");
  fs.unlinkSync(path.join(f.cwd, "tests/regression-selectors.mjs"));
  assert.throws(
    () =>
      selectRelatedRegression({ cwd: f.cwd, base: f.base, head: f.commit() }),
    /missing or outside whitelist/,
  );
});

// A dependency PR may precede the later private-source regression PR. Keep
// existing seam coverage without treating not-yet-added suites as executed.
test("an earlier dependency selects existing domain coverage and reports later suites absent", (t) => {
  const f = fixture(t);
  f.write(
    "tests/stage2-materials-courses.mjs",
    "// Existing contract coverage.\n",
  );
  const base = f.commit();
  f.write(
    "cloud/materials/course-creation.ts",
    "export const createCourse = true;\n",
  );
  const head = f.commit();
  const result = selectRelatedRegression({ cwd: f.cwd, base, head });
  assert.deepEqual(result.selectedFiles, [
    "tests/stage2-materials-courses.mjs",
  ]);
  assert(
    result.unavailableDomainSuites.includes("private-course-source-scope"),
  );
  assert.equal(result.fullNode, false);
});

test("shared navigation helpers keep direct consumers without fanning through the global handler", (t) => {
  const f = fixture(t);
  const names = [
    "workbench-state",
    "audit-navigation",
    "multiuser-history",
    "stage7-calendar-timezone",
    "native-course-snapshot-display",
    "legacy-task-confirmation-boundary",
  ];
  f.write("lib/workbench-state.mjs", "export const route = 1;\n");
  f.write("cloud/handler.ts", 'import "../lib/workbench-state.mjs";\n');
  for (const name of names)
    f.write(`tests/${name}.mjs`, 'import "../lib/workbench-state.mjs";\n');
  for (let i = 0; i < 101; i++)
    f.write(`tests/server-${i}.mjs`, 'import "../cloud/handler.ts";\n');
  const base = f.commit();
  f.write("lib/workbench-state.mjs", "export const route = 2;\n");
  const result = selectRelatedRegression({
    cwd: f.cwd,
    base,
    head: f.commit(),
  });
  assert.deepEqual(
    result.selectedFiles,
    names.map((name) => `tests/${name}.mjs`).sort(),
  );
  assert.equal(result.fullNode, false);
});

test("password reset persistence, pages and authority retain all reset/audit checks without unrelated handler fixtures", (t) => {
  const f = fixture(t);
  const names = [
    "password-reset",
    "password-reset-core",
    "password-reset-worker",
    "password-reset-cli",
    "password-reset-migration",
    "stage2-access-reset",
    "stage2-access-reset-worker",
    "native-account-policy-1-1",
    "stage2-access-identity-d1",
  ];
  const sources = [
    "cloud/password-reset.mjs",
    "cloud/password-reset-pages.ts",
    "cloud/access/password-reset-authority.ts",
  ];
  for (const source of sources) f.write(source, "export const marker = 1;\n");
  f.write(
    "cloud/handler.ts",
    sources.map((source) => `import '../${source}';`).join("\n"),
  );
  for (const name of names)
    f.write(`tests/${name}.mjs`, "// Required reset seam.\n");
  // These fixtures assemble the handler for other features, but are not reset
  // consumers. Full integration selection remains unchanged by this policy.
  for (let i = 0; i < 101; i++)
    f.write(`tests/server-${i}.mjs`, "import '../cloud/handler.ts';\n");
  let base = f.commit();
  for (const source of sources) {
    f.write(source, "export const marker = 2;\n");
    const head = f.commit();
    const selected = selectRelatedRegression({ cwd: f.cwd, base, head });
    assert.deepEqual(
      selected.selectedFiles,
      names.map((name) => `tests/${name}.mjs`).sort(),
    );
    base = head;
  }
  f.write(
    "tests/password-reset-worker.mjs",
    "console.error('RESET_WORKER_FAILURE_SENTINEL');process.exit(19);\n",
  );
  f.write("cloud/password-reset.mjs", "export const marker = 3;\n");
  const result = f.child(f.commit(), { RELATED_BASE_SHA: base });
  assert.equal(result.status, 1);
  assert.match(result.stdout + result.stderr, /RESET_WORKER_FAILURE_SENTINEL/);
  assert.doesNotMatch(result.stdout, /tests\/server-/);
});

test("CI bash pipeline preserves selector failure through tee", (t) => {
  const f = fixture(t);
  const workflow = fs.readFileSync(
    new URL(
      "../../../.github/workflows/workbench-regression.yml",
      import.meta.url,
    ),
    "utf8",
  );
  const step = workflow
    .split("      - name: Related Node tests only;")[1]
    .split("      - name:")[0];
  assert.match(step, /shell: bash/);
  assert.match(step, /node scripts\/related-regression\.mjs \| tee/);
  const result = spawnSync(
    "bash",
    [
      "--noprofile",
      "--norc",
      "-eo",
      "pipefail",
      "-c",
      '"$NODE_BINARY" "$RELATED_RUNNER" 2>&1 | tee "$SELECTION_LOG"',
    ],
    {
      cwd: f.cwd,
      env: {
        ...f.env,
        NODE_BINARY: process.execPath,
        RELATED_RUNNER: runner,
        SELECTION_LOG: path.join(f.root, "selection.log"),
        RELATED_BASE_SHA: "invalid",
        RELATED_HEAD_SHA: f.base,
      },
      encoding: "utf8",
      timeout: 15000,
    },
  );
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.match(
    fs.readFileSync(path.join(f.root, "selection.log"), "utf8"),
    /RELATED_REGRESSION_FAILED/,
  );
});

test("auth router changes retain CSRF, challenge, native identity and maintenance checks", (t) => {
  const f = fixture(t);
  const names = [
    "multiuser-accounts",
    "login-form-challenge",
    "ordinary-site-maintenance",
    "native-account-policy-1-1",
    "stage2-access-identity-d1",
  ];
  f.write("cloud/accounts.ts", "export const version = 1;\n");
  f.write("cloud/handler.ts", "import './accounts.ts';\n");
  for (const name of names)
    f.write(`tests/${name}.mjs`, "// Required authentication guard.\n");
  f.write("tests/unrelated-handler.mjs", "import '../cloud/handler.ts';\n");
  const base = f.commit();
  f.write("cloud/accounts.ts", "export const version = 2;\n");
  const head = f.commit();
  assert.deepEqual(
    selectRelatedRegression({ cwd: f.cwd, base, head }).selectedFiles,
    names.map((name) => `tests/${name}.mjs`).sort(),
  );
  f.write(
    "tests/multiuser-accounts.mjs",
    "console.error('AUTH_CSRF_FAILURE_SENTINEL');process.exit(17);\n",
  );
  const result = f.child(f.commit(), { RELATED_BASE_SHA: base });
  assert.equal(result.status, 1);
  assert.match(result.stdout + result.stderr, /AUTH_CSRF_FAILURE_SENTINEL/);
});

test("durable upload scheduler keeps direct alarm and runner coverage without global handler fan-out", (t) => {
  const f = fixture(t);
  const names = [
    "automatic-upload-wakeup",
    "automatic-upload-runner",
    "runtime-configuration-1-1",
  ];
  f.write("cloud/routine-fire.ts", "export const alarm = 1;\n");
  f.write("cloud/handler.ts", 'import "./routine-fire.ts";\n');
  for (const name of names)
    f.write(`tests/${name}.mjs`, 'import "../cloud/routine-fire.ts";\n');
  for (let index = 0; index < 101; index++)
    f.write(
      `tests/global-server-${index}.mjs`,
      'import "../cloud/handler.ts";\n',
    );
  const base = f.commit();
  f.write("cloud/routine-fire.ts", "export const alarm = 2;\n");
  const result = selectRelatedRegression({
    cwd: f.cwd,
    base,
    head: f.commit(),
  });
  assert.deepEqual(
    result.selectedFiles,
    names.map((name) => `tests/${name}.mjs`).sort(),
  );
  assert.equal(result.fullNode, false);
  assert.ok(
    result.selectedFiles.every((file) =>
      result.reasons[file].some((reason) =>
        reason.endsWith("cloud/routine-fire.ts"),
      ),
    ),
  );
});

test("unmapped dependencies still traverse their consumers and retain the 100-suite refusal", (t) => {
  const f = fixture(t);
  f.write("lib/unmapped.ts", "export const value = 1;\n");
  for (let index = 0; index < 101; index++)
    f.write(`tests/unmapped-${index}.mjs`, 'import "../lib/unmapped.ts";\n');
  const base = f.commit();
  f.write("lib/unmapped.ts", "export const value = 2;\n");
  assert.throws(
    () => selectRelatedRegression({ cwd: f.cwd, base, head: f.commit() }),
    /Related suite budget exceeds 100/,
  );
});

test("app route allowlists keep direct route/account/static contracts without global fixture fan-out", (t) => {
  const f = fixture(t);
  const names = [
    "grading-report",
    "native-account-policy-1-1",
    "upload-retained-code-version",
    "remote-code-release-operator",
  ];
  f.write("lib/app-routes.mjs", "export const routes = [];\n");
  f.write("cloud/accounts.ts", 'import "../lib/app-routes.mjs";\n');
  for (const name of names)
    f.write(`tests/${name}.mjs`, 'import "../lib/app-routes.mjs";\n');
  for (let i = 0; i < 146; i++)
    f.write(`tests/global-${i}.mjs`, 'import "../cloud/accounts.ts";\n');
  const base = f.commit();
  f.write(
    "lib/app-routes.mjs",
    "export const routes = ['/practice/reports'];\n",
  );
  const result = selectRelatedRegression({
    cwd: f.cwd,
    base,
    head: f.commit(),
  });
  assert.deepEqual(
    result.selectedFiles,
    names.map((name) => `tests/${name}.mjs`).sort(),
  );
  assert.equal(result.fullNode, false);
});

test("related suites run in bounded batches and confirm every selected file exactly once", (t) => {
  const f = fixture(t);
  for (let i = 0; i < 19; i++)
    f.write(
      `tests/batch-${String(i).padStart(2, "0")}.mjs`,
      'import "../lib/concept.mjs";\n',
    );
  for (const [own, peer] of [
    ["00", "01"],
    ["01", "00"],
  ])
    f.write(
      `tests/batch-${own}.mjs`,
      `import "../lib/concept.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
test("isolated files actually overlap", async () => {
  fs.writeFileSync(new URL("./started-${own}", import.meta.url), "ready");
  const peer = new URL("./started-${peer}", import.meta.url);
  const deadline = Date.now() + 5000;
  while (!fs.existsSync(peer) && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(fs.existsSync(peer), "second file must start before the first finishes");
});
`,
    );
  const base = f.commit();
  f.write("lib/concept.mjs", "export const value=3;\n");
  const head = f.commit();
  const result = f.child(head, { RELATED_BASE_SHA: base });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const line = result.stdout
    .split("\n")
    .find((line) => line.startsWith("RELATED_REGRESSION_RESULT "));
  const report = JSON.parse(line.slice(line.indexOf(" ") + 1));
  assert.deepEqual(
    report.commands.map((c) => c.files.length),
    [20, 1],
  );
  assert.deepEqual(report.completedFiles, report.selectedFiles);
  assert.deepEqual(report.uncompletedFiles, []);
  assert.ok(
    report.commands.every(
      (c) => c.timeoutMs > 0 && c.timeoutMs <= 300000 && c.exitCode === 0,
    ),
  );
});

test("batch failure or overall deadline cannot confirm the remaining selected tail", (t) => {
  const f = fixture(t);
  for (let i = 0; i < 39; i++)
    f.write(`tests/bounded-${i}.mjs`, 'import "../lib/concept.mjs";\n');
  const base = f.commit();
  f.write("lib/concept.mjs", "export const value=4;\n");
  const head = f.commit();
  const env = {
    RELATED_BASE_SHA: base,
    RELATED_HEAD_SHA: head,
    NODE_TEST_CONTEXT: "child-v8",
  };
  const lines = [];
  t.mock.method(console, "log", (line) => lines.push(line));
  let clock = 0,
    calls = 0;
  assert.equal(
    runRelatedRegression({
      cwd: f.cwd,
      env,
      now: () => clock,
      execute(_exe, args, options) {
        calls++;
        assert.equal(options.env.NODE_TEST_CONTEXT, undefined);
        assert.equal(args.length, 22);
        assert.equal(args[1], "--test-concurrency=2");
        if (calls === 1) {
          assert.equal(options.timeout, 300000);
          clock = 490000;
          return { status: 0 };
        }
        assert.equal(options.timeout, 20000);
        return { status: null, error: { code: "ETIMEDOUT" } };
      },
    }),
    1,
  );
  let report = JSON.parse(
    lines.at(-1).slice("RELATED_REGRESSION_RESULT ".length),
  );
  assert.equal(calls, 2);
  assert.equal(report.completedFiles.length, 20);
  assert.equal(report.uncompletedFiles.length, 21);
  assert.equal(report.spawnError, "ETIMEDOUT");
  clock = 0;
  calls = 0;
  assert.equal(
    runRelatedRegression({
      cwd: f.cwd,
      env,
      now: () => clock,
      execute() {
        calls++;
        clock = 510001;
        return { status: 0 };
      },
    }),
    1,
  );
  report = JSON.parse(lines.at(-1).slice("RELATED_REGRESSION_RESULT ".length));
  assert.equal(calls, 1);
  assert.equal(report.completedFiles.length, 20);
  assert.equal(report.uncompletedFiles.length, 21);
  assert.equal(report.spawnError, "ETIMEDOUT");
});

for (const buildFailure of [false, true]) {
  test(`compiled-Worker HTTP suite builds once before related tests; build failure=${buildFailure}`, (t) => {
    const f = fixture(t);
    f.write(
      "tests/processing-shell-http.mjs",
      'import "../lib/concept.mjs";\n',
    );
    const base = f.commit();
    f.write("lib/concept.mjs", "export const value=4;\n");
    const head = f.commit();
    const lines = [];
    t.mock.method(console, "log", (line) => lines.push(line));
    const calls = [];
    const status = runRelatedRegression({
      cwd: f.cwd,
      env: {
        RELATED_BASE_SHA: base,
        RELATED_HEAD_SHA: head,
        NODE_TEST_CONTEXT: "child-v8",
        GITHUB_SHA: "f".repeat(40),
      },
      execute(exe, args, options) {
        calls.push(args);
        assert.equal(exe, process.execPath);
        assert.equal(options.env.NODE_TEST_CONTEXT, undefined);
        if (calls.length === 1) {
          assert.deepEqual(args, ["scripts/run-framework.mjs", "build"]);
          assert.equal(options.env.CLOUDFLARE_DEPLOY, "1");
          assert.equal(
            readBuildCommit({
              required: true,
              cwd: f.cwd,
              githubSha: options.env.GITHUB_SHA,
            }),
            head,
          );
          assert.ok(options.timeout > 0 && options.timeout <= 300000);
          return { status: buildFailure ? 17 : 0 };
        }
        assert.equal(args[0], "--test");
        assert.ok(args.includes("tests/processing-shell-http.mjs"));
        return { status: 0 };
      },
    });
    const report = JSON.parse(
      lines.at(-1).slice("RELATED_REGRESSION_RESULT ".length),
    );
    assert.equal(status, buildFailure ? 1 : 0);
    assert.equal(calls.length, buildFailure ? 1 : 2);
    assert.equal(report.prerequisites.length, 1);
    assert.equal(report.prerequisites[0].eventSha, "f".repeat(40));
    assert.equal(report.prerequisites[0].expectedCheckout, head);
    assert.equal(report.prerequisites[0].exitCode, buildFailure ? 17 : 0);
    assert.deepEqual(
      report.completedFiles,
      buildFailure ? [] : report.selectedFiles,
    );
    assert.deepEqual(
      report.uncompletedFiles,
      buildFailure ? report.selectedFiles : [],
    );
  });
}

function retirementFixture(t) {
  const f = fixture(t);
  for (const file of [
    "access-read-cancellation",
    "phase15-production-deepseek-native",
    "stage6-intake-atomic",
    "phase15-production-deepseek",
    "stage2-joint-runtime",
    "release-smoke-maintenance",
    "stage8-production-assembly",
    "native-account-policy-1-1",
    "ordinary-site-maintenance",
    "learning-history-summaries",
    "mastery-retirement",
    "notion-retirement",
  ])
    f.write("tests/" + file + ".mjs", "// Synthetic selected suite.\n");
  for (const name of browserRegressionNames)
    f.write("tests/browser/" + name + ".mjs", "// Synthetic browser suite.\n");
  const baseline = f.commit();
  const select = () =>
    selectRetirementRegression({
      cwd: f.cwd,
      baseline,
      env: { GITHUB_SHA: f.git("rev-parse", "HEAD") },
    });
  return { ...f, baseline, select };
}
test("retirement maps the reviewed test delta to repaired cases, core guards and three complete browser files", (t) => {
  const f = retirementFixture(t);
  f.write("tests/access-read-cancellation.mjs", "// Reviewed gate repair.\n");
  f.write("../../AGENTS.md", "Reduce CI time.\n");
  f.write(
    "../../.github/workflows/workbench-regression.yml",
    "name: Synthetic execution scope\n",
  );
  f.commit();
  const plan = f.select();
  assert.equal(plan.scope, "targeted");
  assert.equal(plan.fullRegression, false);
  assert.deepEqual(plan.unknownPaths, []);
  assert.equal(plan.productEvidenceBase, f.baseline);
  assert.equal(plan.nodeGroups.length, 6);
  assert.equal(
    new Set(plan.nodeGroups.flatMap((group) => group.files)).size,
    15,
  );
  assert.deepEqual(
    plan.nodeGroups.map((group) => group.minimumTests),
    [30, 2, 3, 6, 5, 3],
  );
  assert.deepEqual(plan.nodeGroups[3].env, { STAGE6_INTAKE_D1: "true" });
  assert.deepEqual(plan.browserFiles, [
    "tests/browser/workbench.mjs",
    "tests/browser/multiuser-accounts.mjs",
    "tests/browser/tasks-and-archives.mjs",
  ]);
  assert.throws(
    () =>
      selectRetirementRegression({
        cwd: f.cwd,
        baseline: f.baseline,
        env: { GITHUB_SHA: "0".repeat(40) },
      }),
    /differs from actual checkout/,
  );
});
function reviewedFooterSource(file) {
  return execFileSync(
    "git",
    [
      "show",
      "e6b91edc4b624686df9a42a38342468e4f829731:90-System/workbench/" + file,
    ],
    {
      cwd: fileURLToPath(new URL("../../..", import.meta.url)),
      encoding: "utf8",
    },
  );
}
function footerFollowupFixture(t) {
  const f = retirementFixture(t);
  const repo = fileURLToPath(new URL("../../..", import.meta.url));
  const files = ["app/page.tsx", "app/globals.css"];
  for (const file of files) {
    f.write(
      file,
      execFileSync(
        "git",
        [
          "show",
          retirementFollowupEvidenceBase + ":90-System/workbench/" + file,
        ],
        { cwd: repo, encoding: "utf8" },
      ),
    );
  }
  const followupBaseline = f.commit();
  for (const file of files) {
    // Use the historical reviewed candidate, independent of later page edits.
    f.write(file, reviewedFooterSource(file));
  }
  f.write(
    "tests/browser/tasks-and-archives.mjs",
    "// Failure stays latched until explicit retry.\n",
  );
  f.commit();
  const select = () =>
    selectRetirementRegression({
      cwd: f.cwd,
      baseline: f.baseline,
      followupBaseline,
      env: { GITHUB_SHA: f.git("rev-parse", "HEAD") },
    });
  return { ...f, select };
}
test("exact reviewed footer deletion reruns workbench/archive UI and selectors while reusing prior Node/account results", (t) => {
  const f = footerFollowupFixture(t);
  const plan = f.select();
  assert.equal(plan.scope, "targeted");
  assert.equal(plan.fullRegression, false);
  assert.equal(plan.reusedEvidenceRun, "39583019379");
  assert.deepEqual(plan.unknownPaths, []);
  assert.deepEqual(plan.browserFiles, [
    "tests/browser/workbench.mjs",
    "tests/browser/tasks-and-archives.mjs",
  ]);
  assert.equal(plan.nodeGroups.length, 1);
  assert.deepEqual(plan.nodeGroups[0].files, [
    "tests/audit-docs.mjs",
    "tests/related-regression.mjs",
    "tests/regression-selectors.mjs",
  ]);
  assert.equal(plan.followupChangedPaths.length, 3);
});
test("any extra edit in the same page or CSS file rejects the footer exception", (t) => {
  const f = footerFollowupFixture(t);
  for (const file of ["app/page.tsx", "app/globals.css"]) {
    fs.appendFileSync(
      path.join(f.cwd, file),
      "\n/* unrelated product change */\n",
    );
    f.commit();
    assert.equal(f.select().scope, "full", file);
    assert.equal(f.select().nodeGroups.length, 0);
    f.write(file, reviewedFooterSource(file));
    f.commit();
    assert.equal(f.select().scope, "targeted");
  }
});
test("footer follow-up still rejects dependencies and hidden product renames", (t) => {
  const f = footerFollowupFixture(t);
  fs.mkdirSync(path.join(f.cwd, "docs"), { recursive: true });
  f.git(
    "mv",
    "90-System/workbench/lib/concept.mjs",
    "90-System/workbench/docs/ci-lessons.md",
  );
  f.commit();
  assert.equal(f.select().scope, "full");
  f.git(
    "mv",
    "90-System/workbench/docs/ci-lessons.md",
    "90-System/workbench/lib/concept.mjs",
  );
  f.commit();
  assert.equal(f.select().scope, "targeted");
  f.write("package-lock.json", '{"changed":true}\n');
  f.commit();
  assert.equal(f.select().scope, "full");
});
test("unknown product, dependency, shared fixture and release workflow changes require the original full jobs", (t) => {
  const f = retirementFixture(t);
  for (const file of [
    "cloud/access/identity.ts",
    "cloud/learning/service.ts",
    "package-lock.json",
    "tests/fixtures/shared.mjs",
    "tests/unmapped.mjs",
    "../../.github/workflows/publish-site.yml",
  ]) {
    f.write(file, "// Unknown change, not reusable evidence.\n");
    f.commit();
    const plan = f.select();
    assert.equal(plan.scope, "full", file);
    assert.equal(plan.fullRegression, true);
    assert.equal(plan.nodeGroups.length, 0);
    assert.deepEqual(
      plan.browserFiles,
      browserRegressionNames.map((name) => "tests/browser/" + name + ".mjs"),
    );
    assert.ok(
      plan.unknownPaths.some((name) =>
        name.endsWith(file.replace(/^\.\.\/\.\.\//, "")),
      ),
      file,
    );
  }
});
test("different ancestry selects full; missing selected tests fail rather than vanish", (t) => {
  const f = retirementFixture(t);
  fs.unlinkSync(path.join(f.cwd, "tests/access-read-cancellation.mjs"));
  f.commit();
  assert.throws(f.select, /ENOENT|Missing selected/);
  f.write("tests/access-read-cancellation.mjs", "// Restore fixture.\n");
  f.git("checkout", "--orphan", "unrelated");
  f.commit();
  assert.equal(f.select().scope, "full");
});
function executionSelection(groups, browserFiles = []) {
  return () => ({
    scope: "targeted",
    fullRegression: false,
    nodeGroups: groups,
    browserFiles,
  });
}
test("focused execution counts actual TAP cases and refuses a zero-match success", async (t) => {
  const f = fixture(t);
  f.write(
    "tests/sentinel.mjs",
    'import {test} from "node:test";test("observed-case",()=>{});\n',
  );
  const options = {
    kind: "node",
    cwd: f.cwd,
    env: { NODE_TEST_CONTEXT: "child-v8" },
    select: executionSelection([
      { files: ["tests/sentinel.mjs"], minimumTests: 1 },
    ]),
  };
  assert.equal(await runRetirementRegression(options), 0);
  options.select = executionSelection([
    {
      files: ["tests/sentinel.mjs"],
      pattern: "does-not-match",
      minimumTests: 1,
    },
  ]);
  assert.equal(await runRetirementRegression(options), 1);
});
test("focused failures, interrupted children and incomplete counts stop before later groups", async (t) => {
  const f = fixture(t);
  f.write("tests/fails.mjs", "process.exit(23);\n");
  f.write("tests/later.mjs", 'throw Error("LATER_GROUP_MUST_NOT_RUN");\n');
  let calls = 0;
  const select = executionSelection([
    { files: ["tests/fails.mjs"], minimumTests: 1 },
    { files: ["tests/later.mjs"], minimumTests: 1 },
  ]);
  const status = await runRetirementRegression({
    kind: "node",
    cwd: f.cwd,
    env: {},
    select,
    spawn(...args) {
      calls++;
      return spawnSync(...args);
    },
  });
  assert.equal(status, 1);
  assert.equal(calls, 1);
  assert.equal(
    await runRetirementRegression({
      kind: "node",
      cwd: f.cwd,
      env: {},
      select,
      spawn: () => ({ status: null, signal: "SIGTERM" }),
    }),
    1,
  );
  await assert.rejects(
    runRetirementRegression({
      kind: "node",
      cwd: f.cwd,
      env: {},
      select: () => ({ scope: "full" }),
    }),
    /Full jobs required/,
  );
});
test("focused browser execution requires observed checks and propagates a real failing file", async (t) => {
  const f = fixture(t);
  f.write(
    "fake-playwright.mjs",
    'export const chromium={executablePath:()=>"SYNTHETIC_NOT_EXECUTED"};\n',
  );
  f.write(
    "tests/browser/pass.mjs",
    'console.log("PASS observed-browser-case");\n',
  );
  f.write("tests/browser/fail.mjs", "process.exit(23);\n");
  const env = {
    PLAYWRIGHT_MODULE: pathToFileURL(path.join(f.cwd, "fake-playwright.mjs"))
      .href,
  };
  const select = executionSelection([], ["tests/browser/pass.mjs"]);
  assert.equal(
    await runRetirementRegression({ kind: "browser", cwd: f.cwd, env, select }),
    0,
  );
  assert.equal(
    await runRetirementRegression({
      kind: "browser",
      cwd: f.cwd,
      env,
      select: executionSelection([], ["tests/browser/fail.mjs"]),
    }),
    23,
  );
  f.write("tests/browser/pass.mjs", "// No checks executed.\n");
  assert.equal(
    await runRetirementRegression({ kind: "browser", cwd: f.cwd, env, select }),
    1,
  );
  await assert.rejects(
    runRetirementRegression({
      kind: "browser",
      cwd: f.cwd,
      env: { ...env, BROWSER_CHECK_MATCH: "hidden-filter" },
      select,
    }),
    /Unexpected browser case filter/,
  );
});

test("renaming product source into an allowed document path still requires full regression", (t) => {
  const f = retirementFixture(t);
  f.write(
    "cloud/access/synthetic-product.ts",
    "// A product module cannot disappear through a rename.\n",
  );
  const baseline = f.commit();
  fs.mkdirSync(path.join(f.root, "90-System/Versions/AGENTS"), {
    recursive: true,
  });
  f.git(
    "mv",
    "90-System/workbench/cloud/access/synthetic-product.ts",
    "90-System/Versions/AGENTS/2026-10-21-3.md",
  );
  f.commit();
  const plan = selectRetirementRegression({ cwd: f.cwd, baseline, env: {} });
  assert.equal(plan.scope, "full");
  assert.ok(
    plan.unknownPaths.includes(
      "90-System/workbench/cloud/access/synthetic-product.ts",
    ),
  );
});
