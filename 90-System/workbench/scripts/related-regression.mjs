// Feature changes run related Node suites; integration/main retain full runners.
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const sha = /^[a-f0-9]{40}$/;
const suite = /^tests\/(?:[^/]+|preflight\/[^/]+)\.mjs$/;
const code = /\.(?:[cm]?[jt]sx?|json|sql|css|yml)$/;
const domains = [
  // Route allowlists are imported by every account/server fixture. Exercise
  // the route contract, native account guard and retained static consumers;
  // global fixture assembly is not evidence of an affected feature domain.
  [
    /^lib\/app-routes\.mjs$/,
    [
      "grading-report",
      "native-account-policy-1-1",
      "upload-retained-code-version",
      "remote-code-release-operator",
    ],
  ],
  // The durable scheduler imports the production handler graph. Its direct
  // alarm, runner and runtime checks cover this seam without selecting every
  // server fixture that happens to assemble the global handler.
  [
    /^cloud\/routine-fire\.ts$/,
    [
      "automatic-upload-wakeup",
      "automatic-upload-runner",
      "runtime-configuration-1-1",
    ],
  ],
  // The shared handler imports navigation helpers. Keep this seam bounded to
  // their direct Node consumers instead of selecting almost every server suite.
  [
    /^lib\/workbench-state\.mjs$/,
    [
      "workbench-state",
      "audit-navigation",
      "multiuser-history",
      "stage7-calendar-timezone",
      "native-course-snapshot-display",
      "legacy-task-confirmation-boundary",
    ],
  ],
  [
    /^(?:cloud\/intake|lib\/intake)\//,
    [
      "stage2-intake-lifecycle",
      "stage2-intake-client",
      "private-question-regeneration",
    ],
  ],
  [
    /^(?:cloud\/learning|lib\/learning)\//,
    ["stage3-learning-service", "private-original-learning"],
  ],
  [
    /^(?:cloud\/materials|lib\/materials)\//,
    [
      "stage2-materials-courses",
      "first-batch-courses",
      "private-course-source-scope",
    ],
  ],
  [
    /^(?:cloud\/access|lib\/access)\/|^cloud\/accounts\.ts$/,
    ["native-account-policy-1-1", "stage2-access-identity-d1"],
  ],
  [
    /^cloud\/accounts\.ts$/,
    ["multiuser-accounts", "login-form-challenge", "ordinary-site-maintenance"],
  ],
  // Reset pages and reset persistence enter the shared handler graph. Select
  // every reset suite and its identity/audit seams rather than treating all
  // unrelated server fixtures that assemble that handler as reset consumers.
  [
    /^cloud\/(?:password-reset(?:\.mjs|-pages\.ts|\.d\.mts)|access\/password-reset-authority\.ts)$/,
    [
      "password-reset",
      "password-reset-core",
      "password-reset-worker",
      "password-reset-cli",
      "password-reset-migration",
      "stage2-access-reset",
      "stage2-access-reset-worker",
      "native-account-policy-1-1",
      "stage2-access-identity-d1",
    ],
  ],
  [
    /^cloud\/(?:production-|model-|worker\.ts|handler\.ts|stage2-)/,
    ["runtime-configuration-1-1", "stage2-router"],
  ],
  [/^lib\/stage2-contracts\.ts$/, ["stage2-contracts", "stage2-router"]],
  [
    /^cloud\/(?:schema\.sql|migrations\/)/,
    ["stage2-schema", "stage8-production-migrations"],
  ],
  [
    /^package(?:-lock)?\.json$/,
    ["regression-selectors", "runtime-configuration-1-1"],
  ],
];

export function selectRelatedRegression({ cwd = process.cwd(), base, head }) {
  if (!sha.test(base ?? "") || !sha.test(head ?? ""))
    throw new Error(
      "RELATED_BASE_SHA and RELATED_HEAD_SHA must be full commit SHAs",
    );
  cwd = fs.realpathSync(cwd);
  const git = (...args) =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      timeout: 10000,
      maxBuffer: 4 * 1024 * 1024,
    });
  const root = git("rev-parse", "--show-toplevel").trim();
  for (const ref of [base, head]) git("cat-file", "-e", `${ref}^{commit}`);
  const actualCheckout = git("rev-parse", "HEAD").trim();
  if (actualCheckout !== head)
    throw new Error("Related head differs from actual checkout HEAD");
  const prefix = path.relative(root, cwd).split(path.sep).join("/");
  const relative = (file) =>
    path.relative(cwd, path.join(root, file)).split(path.sep).join("/");
  const changedPaths = git("diff", "--name-only", "-z", `${base}...${head}`)
    .split("\0")
    .filter(Boolean)
    .sort();
  const tracked = git("ls-files", "-z").split("\0").filter(Boolean);
  // git ls-files runs at cwd and returns app-relative tracked paths.
  const files = new Set([...tracked, ...changedPaths.map(relative)]);
  const tests = tracked
    .filter(
      (file) => suite.test(file) && fs.lstatSync(path.join(cwd, file)).isFile(),
    )
    .sort();
  const selected = new Map();
  const unavailableDomainSuites = new Set();
  const add = (file, reason) => {
    if (!tests.includes(file))
      throw new Error("Related suite missing or outside whitelist: " + file);
    selected.set(file, [...(selected.get(file) ?? []), reason]);
  };
  const mandatory = (name, reason) => add(`tests/${name}.mjs`, reason);
  const graph = new Map();
  for (const file of tracked.filter((file) => code.test(file))) {
    const full = path.join(cwd, file);
    if (!fs.existsSync(full) || !fs.lstatSync(full).isFile()) continue;
    const references = new Set();
    const text = fs.readFileSync(full, "utf8");
    const literal =
      /["'`](\.{1,2}\/[^"'`\s]+|@\/[^"'`\s]+|(?:cloud|lib|app|hooks|components|scripts|tests)\/[^"'`\s]+)["'`]/g;
    for (const [, ref] of text.matchAll(literal)) {
      const value = ref.replace(/^@\//, "./");
      for (const candidate of [
        path.join(path.dirname(file), value),
        path.normalize(value),
      ])
        for (const ext of ["", ".ts", ".tsx", ".mjs", ".js", "/index.ts"])
          if (files.has(candidate + ext)) references.add(candidate + ext);
    }
    graph.set(file, references);
  }
  const docsOnly =
    changedPaths.length > 0 &&
    changedPaths.every((file) => /\.(?:md|txt)$/.test(file));
  for (const changed of changedPaths) {
    if (docsOnly) continue;
    const file = relative(changed);
    const mapped = domains.filter(([pattern]) => pattern.test(file));
    const mappedSuites = mapped
      .flatMap(([, names]) => names)
      .filter((name) => {
        const available = tests.includes(`tests/${name}.mjs`);
        if (!available) unavailableDomainSuites.add(name);
        return available;
      });
    if (suite.test(file) && tests.includes(file))
      add(file, `changed-test:${changed}`);
    // Bounded domain seams avoid the near-global handler imports in fixtures.
    for (const test of mappedSuites.length ? [] : tests) {
      const seen = new Set(),
        pending = [test];
      while (pending.length) {
        const next = pending.pop();
        if (seen.has(next)) continue;
        seen.add(next);
        if (next === file) {
          add(test, `dependency:${changed}`);
          break;
        }
        pending.push(...(graph.get(next) ?? []));
      }
    }
    for (const name of mappedSuites) mandatory(name, `domain:${changed}`);
    if (file.startsWith("scripts/") || changed.startsWith(".github/workflows/"))
      for (const name of ["regression-selectors", "related-regression"])
        mandatory(name, `runner-policy:${changed}`);
  }
  if (docsOnly) mandatory("audit-docs", "documentation-only");
  const selectedFiles = [...selected.keys()].sort();
  if (selectedFiles.length > 100)
    throw new Error(
      "Related suite budget exceeds 100; use integration validation",
    );
  return {
    base,
    head,
    actualCheckout,
    appPrefix: prefix,
    changedPaths,
    selectedFiles,
    unavailableDomainSuites: [...unavailableDomainSuites].sort(),
    reasons: Object.fromEntries([...selected].sort()),
    reason: selectedFiles.length ? "related-node-tests" : "type-format-only",
    fullNode: false,
    browser: "not-run; full integration/main browser validation required",
  };
}

export function runRelatedRegression({
  cwd = process.cwd(),
  env = process.env,
  execute = spawnSync,
  now = Date.now,
} = {}) {
  const report = selectRelatedRegression({
    cwd,
    base: env.RELATED_BASE_SHA,
    head: env.RELATED_HEAD_SHA,
  });
  console.log("RELATED_REGRESSION_SELECTION " + JSON.stringify(report));
  let status = 0;
  report.commands = [];
  report.completedFiles = [];
  report.signal = null;
  report.spawnError = null;
  if (report.selectedFiles.length) {
    const childEnv = { ...env };
    delete childEnv.NODE_TEST_CONTEXT;
    // Native D1/HTTP boundary suites can legitimately span several minutes.
    // Keep every selected file, bounded children and a bounded overall run;
    // never describe an interrupted or unattempted tail as passing.
    const deadline = now() + 510000;
    for (let offset = 0; offset < report.selectedFiles.length; offset += 20) {
      const remaining = deadline - now();
      if (remaining <= 0) {
        status = 1;
        report.spawnError = "ETIMEDOUT";
        break;
      }
      const files = report.selectedFiles.slice(offset, offset + 20);
      const timeout = Math.min(300000, remaining);
      const result = execute(
        process.execPath,
        ["--test", "--test-concurrency=2", ...files],
        { cwd, env: childEnv, stdio: "inherit", timeout },
      );
      status =
        result.error || result.signal || result.status === null
          ? 1
          : result.status;
      report.signal = result.signal ?? null;
      report.spawnError = result.error?.code ?? null;
      report.commands.push({
        files,
        timeoutMs: timeout,
        exitCode: status,
        signal: report.signal,
        spawnError: report.spawnError,
      });
      if (status !== 0) break;
      report.completedFiles.push(...files);
    }
  }
  report.uncompletedFiles = report.selectedFiles.filter(
    (file) => !report.completedFiles.includes(file),
  );
  if (report.uncompletedFiles.length) status = 1;
  report.exitCode = status;
  console.log("RELATED_REGRESSION_RESULT " + JSON.stringify(report));
  if (env.REGRESSION_EVIDENCE_DIR) {
    const directory = path.resolve(cwd, env.REGRESSION_EVIDENCE_DIR);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(
      path.join(directory, "related-regression.json"),
      JSON.stringify(report, null, 2) + "\n",
    );
  }
  return status;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  try {
    if (process.argv.length !== 2)
      throw new Error("Use RELATED_BASE_SHA and RELATED_HEAD_SHA");
    process.exitCode = runRelatedRegression();
  } catch (error) {
    console.error("RELATED_REGRESSION_FAILED " + error.message);
    process.exitCode = 1;
  }
}
