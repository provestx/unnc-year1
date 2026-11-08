// Real disposable Git histories and child Node processes; no production calls.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  selectRelatedRegression,
  runRelatedRegression,
  selectCandidateRegression,
  resolveReleaseBaseline,
  runCandidateRegression,
  releaseBaseNodeFiles,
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

test("range parser changes select the range integration suites", (t) => {
  const f = fixture(t);
  for (const name of [
    "large-range-browser",
    "large-range-image",
    "large-range-office",
    "large-range-pdf",
    "large-range-preparation",
    "large-range-r2-integration",
  ])
    f.write(`tests/${name}.mjs`, "// Synthetic suite.\n");
  f.write("cloud/intake/large-range-image.ts", "export const value = 1;\n");
  const base = f.commit();
  f.write("cloud/intake/large-range-image.ts", "export const value = 2;\n");
  const head = f.commit();
  const selected = selectRelatedRegression({ cwd: f.cwd, base, head });
  for (const name of [
    "large-range-browser",
    "large-range-image",
    "large-range-office",
    "large-range-pdf",
    "large-range-preparation",
    "large-range-r2-integration",
  ])
    assert.ok(selected.selectedFiles.includes(`tests/${name}.mjs`));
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
  assert.match(
    step,
    /node scripts\/related-regression\.mjs --candidate-node \| tee/,
  );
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

function candidateFixture(t) {
  const f = fixture(t);
  for (const file of releaseBaseNodeFiles)
    f.write(file, "// synthetic contract suite\n");
  for (const name of browserRegressionNames)
    f.write(`tests/browser/${name}.mjs`, "// synthetic browser suite\n");
  f.write("tests/fixtures/test-schema.mjs", "// schema fixture\n");
  f.write("cloud/materials/course.ts", "export const value=1;\n");
  f.write("cloud/learning/session.ts", "export const value=1;\n");
  const base = f.commit();
  return { ...f, base };
}

test("calendar changes select both focused today browser paths", (t) => {
  const f = candidateFixture(t);
  f.write("app/account/LearningCalendar.tsx", "export const value=1;\n");
  const head = f.commit();
  const result = selectCandidateRegression({ cwd: f.cwd, base: f.base, head });
  for (const name of ["today-calendar", "calendar-independent-reads"])
    assert.ok(result.browserFiles.includes(`tests/browser/${name}.mjs`));
  assert.equal(result.fullRegression, false);
});

test("layout and sidebar changes select the focused layout stability test", (t) => {
  const f = candidateFixture(t);
  let base = f.base;
  for (const name of [
    "app/globals.css",
    "app/paper-workbench.css",
    "app/account/today-calendar.css",
    "app/page.tsx",
    "components/ui/sidebar.tsx",
  ]) {
    f.write(name, "/* synthetic layout */\n");
    const head = f.commit();
    const result = selectCandidateRegression({ cwd: f.cwd, base, head });
    assert.ok(
      result.browserFiles.includes(
        "tests/browser/calendar-layout-stability.mjs",
      ),
      name,
    );
    assert.equal(result.fullRegression, false);
    base = head;
  }
});

test("today continuation changes select first paint and resume paths", (t) => {
  const f = candidateFixture(t);
  f.write("app/account/ContinueLearning.tsx", "export const value=1;\n");
  const head = f.commit();
  const result = selectCandidateRegression({ cwd: f.cwd, base: f.base, head });
  for (const name of ["today-first-paint", "learning-continuation"])
    assert.ok(result.browserFiles.includes(`tests/browser/${name}.mjs`));
  assert.equal(result.fullRegression, false);
  f.write("cloud/learning/repository.ts", "export const value=1;\n");
  const serviceHead = f.commit();
  const service = selectCandidateRegression({
    cwd: f.cwd,
    base: head,
    head: serviceHead,
  });
  for (const name of ["today-first-paint", "learning-continuation"])
    assert.ok(service.browserFiles.includes(`tests/browser/${name}.mjs`));
});

test("release selects the whole live-to-candidate cumulative delta across multiple merged features", (t) => {
  const f = candidateFixture(t);
  f.write("cloud/learning/session.ts", "export const value=2;\n");
  f.commit();
  f.write("cloud/materials/course.ts", "export const value=2;\n");
  const head = f.commit();
  const result = selectCandidateRegression({ cwd: f.cwd, base: f.base, head });
  assert.equal(result.fullRegression, false);
  assert.ok(result.browserFiles.includes("tests/browser/practice-refresh.mjs"));
  assert.ok(result.browserFiles.includes("tests/browser/course-history.mjs"));
  for (const file of releaseBaseNodeFiles)
    assert.ok(result.nodeFiles.includes(file));
  assert.deepEqual(result.changedPaths, [
    "90-System/workbench/cloud/learning/session.ts",
    "90-System/workbench/cloud/materials/course.ts",
  ]);
  assert.equal(result.base, f.base);
  assert.equal(result.head, head);
});

test("unknown baseline, missing commit, divergent live history and unknown files select wider coverage with reasons", (t) => {
  const f = candidateFixture(t);
  f.write("mystery.config", "unclassified change\n");
  const head = f.commit();
  for (const base of [null, "f".repeat(40), f.base]) {
    const result = selectCandidateRegression({
      cwd: f.cwd,
      base,
      head,
      baselineReason: "live unavailable",
    });
    assert.equal(result.fullRegression, true);
    assert.equal(result.browserFiles.length, browserRegressionNames.length);
    assert.ok(result.nodeFiles.includes("tests/unrelated.mjs"));
    assert.match(result.reason, /baseline|unclassified/);
  }
  f.git("checkout", "-q", "-b", "divergent", f.base);
  f.write("lib/other.mjs", "export const marker=1;\n");
  const unrelated = f.commit();
  f.git("checkout", "-q", head);
  const result = selectCandidateRegression({
    cwd: f.cwd,
    base: unrelated,
    head,
  });
  assert.equal(result.fullRegression, true);
  assert.match(result.reason, /baseline-or-selection-unreliable/);
  assert.throws(
    () => selectCandidateRegression({ cwd: f.cwd, base: f.base, head: f.base }),
    /actual checkout/,
  );
});

test("docs, ordinary UI, schema and release infrastructure have explicit coverage independent of branch name", (t) => {
  const f = candidateFixture(t);
  for (const [file, expected] of [
    ["docs/change.md", "documentation"],
    ["app/practice/page.tsx", "practice"],
    ["tests/fixtures/test-schema.mjs", "wide"],
    ["cloud/accounts.ts", "wide"],
    ["cloud/model-deepseek.ts", "wide"],
    ["../../.github/workflows/check.yml", "wide"],
  ]) {
    const base = f.git("rev-parse", "HEAD");
    f.write(file, "// change " + file + "\n");
    const head = f.commit();
    const result = selectCandidateRegression({
      cwd: f.cwd,
      base,
      head,
      kind: "pr",
    });
    if (expected === "documentation") {
      assert.deepEqual(result.nodeFiles, ["tests/audit-docs.mjs"]);
      assert.deepEqual(result.browserFiles, []);
    } else if (expected === "practice") {
      assert.ok(
        result.browserFiles.includes("tests/browser/practice-refresh.mjs"),
      );
      assert.ok(
        result.browserReasons["tests/browser/practice-refresh.mjs"].some(
          (reason) => reason.includes(file),
        ),
      );
    } else {
      assert.equal(result.fullRegression, true);
      assert.equal(result.browserFiles.length, browserRegressionNames.length);
    }
  }
});

test("PDF intake changes select the large upload browser path", (t) => {
  const f = candidateFixture(t),
    base = f.git("rev-parse", "HEAD");
  f.write("lib/intake/pdf-upload.ts", "export const synthetic = 1;\n");
  const head = f.commit();
  const result = selectCandidateRegression({
    cwd: f.cwd,
    base,
    head,
    kind: "pr",
  });
  assert.ok(
    result.browserFiles.includes("tests/browser/large-upload-selection.mjs"),
  );
  assert.ok(
    result.browserFiles.includes("tests/browser/background-provider-scope.mjs"),
  );
  assert.ok(
    result.browserFiles.includes("tests/browser/pdf-passive-upload.mjs"),
  );
});

test("account changes select upload identity isolation", (t) => {
  const f = candidateFixture(t),
    base = f.git("rev-parse", "HEAD");
  f.write("app/account/ContinueLearning.tsx", "export const synthetic = 2;\n");
  const head = f.commit();
  const result = selectCandidateRegression({
    cwd: f.cwd,
    base,
    head,
    kind: "pr",
  });
  assert.ok(
    result.browserFiles.includes("tests/browser/background-provider-scope.mjs"),
  );
});

test("live baseline requires agreeing public version body and headers, otherwise explains fallback", async () => {
  const commit = "a".repeat(40);
  const response = (body, headers = {}, status = 200) =>
    new Response(JSON.stringify(body), { status, headers });
  const valid = { commit, version: "1.1" };
  const headers = {
    "X-Workbench-Commit": commit,
    "X-Workbench-Version": "1.1",
  };
  assert.deepEqual(
    await resolveReleaseBaseline({
      fetcher: async () => response(valid, headers),
    }),
    { base: commit, reason: "verified-public-live-version" },
  );
  for (const fetcher of [
    async () => response(valid),
    async () => response({ ...valid, commit: "bad" }, headers),
    async () => response(valid, headers, 503),
    async () => {
      throw Error("network failure");
    },
  ]) {
    const result = await resolveReleaseBaseline({ fetcher });
    assert.equal(result.base, null);
    assert.match(result.reason, /live-version/);
  }
});

test("candidate execution records exact commands and fails without confirming an unexecuted tail", (t) => {
  const f = candidateFixture(t);
  const selection = {
    head: f.base,
    nodeFiles: ["tests/unrelated.mjs", "tests/audit-docs.mjs"],
    browserFiles: ["tests/browser/workbench.mjs", "tests/browser/privacy.mjs"],
  };
  const env = {
    REGRESSION_EVIDENCE_DIR: "outputs/candidate",
    NODE_TEST_CONTEXT: "child-v8",
  };
  const status = runCandidateRegression({
    selection,
    kind: "browser",
    cwd: f.cwd,
    env,
    spawn(executable, args, options) {
      assert.equal(executable, process.execPath);
      assert.equal(options.env.NODE_TEST_CONTEXT, undefined);
      assert.equal(options.env.GITHUB_SHA, f.base);
      assert.deepEqual(args, ["tests/browser/workbench.mjs"]);
      return { status: null, signal: "SIGTERM" };
    },
  });
  assert.equal(status, 1);
  const report = JSON.parse(
    fs.readFileSync(
      path.join(f.cwd, "outputs/candidate/candidate-browser.json"),
    ),
  );
  assert.equal(report.commands.length, 1);
  assert.deepEqual(report.commands[0].args, ["tests/browser/workbench.mjs"]);
  assert.deepEqual(report.uncompletedFiles, selection.browserFiles);
  assert.deepEqual(report.completedFiles, []);
});

test("candidate Node batches retain every file and do not confirm a failed tail", (t) => {
  const f = candidateFixture(t);
  const nodeFiles = Array.from(
    { length: 11 },
    (_, index) => `tests/synthetic-${index}.mjs`,
  );
  const selection = { head: f.base, nodeFiles, browserFiles: [] };
  const groups = [];
  const status = runCandidateRegression({
    selection,
    kind: "node",
    cwd: f.cwd,
    env: { REGRESSION_EVIDENCE_DIR: "outputs/candidate-node" },
    spawn(_executable, args, options) {
      assert.deepEqual(args.slice(0, 2), ["--test", "--test-concurrency=2"]);
      assert.equal(options.timeout, 300000);
      groups.push(args.slice(2));
      return { status: groups.length === 1 ? 0 : 1 };
    },
  });
  assert.equal(status, 1);
  assert.deepEqual(groups, [nodeFiles.slice(0, 10), nodeFiles.slice(10)]);
  const report = JSON.parse(
    fs.readFileSync(
      path.join(f.cwd, "outputs/candidate-node/candidate-node.json"),
    ),
  );
  assert.deepEqual(report.completedFiles, nodeFiles.slice(0, 10));
  assert.deepEqual(report.uncompletedFiles, nodeFiles.slice(10));
});
