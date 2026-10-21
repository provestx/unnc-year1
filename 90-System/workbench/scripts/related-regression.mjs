// Feature changes run related Node suites; integration/main retain full runners.
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { childOutcome, regressionEvidence } from "./node-regression.mjs";
import { selectBrowserRegression } from "./browser-regression.mjs";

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

// This candidate may reuse its already tested product tree only while every
// subsequent change is a reviewed test, CI execution change or named document.
// Unknown changes select the existing full jobs. The follow-up below accepts
// only two exact reviewed footer blobs, never unrestricted product paths.
export const retirementEvidenceBase =
  "eca81746276d856421c4053fc51d08f0301f2326";
const retirementNodeGroups = [
  {
    files: [
      "tests/access-read-cancellation.mjs",
      "tests/phase15-production-deepseek-native.mjs",
      "tests/stage6-intake-atomic.mjs",
    ],
    minimumTests: 30,
  },
  {
    files: [
      "tests/phase15-production-deepseek.mjs",
      "tests/stage2-joint-runtime.mjs",
    ],
    pattern: "learning_session: valid response usage|actual shared readers",
    minimumTests: 2,
  },
  {
    files: [
      "tests/release-smoke-maintenance.mjs",
      "tests/stage8-production-assembly.mjs",
    ],
    pattern: "smoke upload advances|unconsented upload waits",
    minimumTests: 3,
  },
  {
    files: ["tests/stage6-intake-atomic.mjs"],
    pattern:
      "twenty-pending|full capacity|two distinct resumes|resume and upload|identical resumes",
    env: { STAGE6_INTAKE_D1: "true" },
    minimumTests: 6,
  },
  {
    files: [
      "tests/native-account-policy-1-1.mjs",
      "tests/ordinary-site-maintenance.mjs",
      "tests/learning-history-summaries.mjs",
      "tests/mastery-retirement.mjs",
      "tests/notion-retirement.mjs",
    ],
    minimumTests: 5,
  },
  {
    files: [
      "tests/audit-docs.mjs",
      "tests/related-regression.mjs",
      "tests/regression-selectors.mjs",
    ],
    minimumTests: 3,
  },
];
const retirementBrowserFiles = [
  "tests/browser/workbench.mjs",
  "tests/browser/multiuser-accounts.mjs",
  "tests/browser/tasks-and-archives.mjs",
];
const retirementAllowedChanges = new Set([
  ...retirementNodeGroups
    .slice(0, 3)
    .flatMap(({ files }) => files)
    .map((file) => "90-System/workbench/" + file),
  ...retirementBrowserFiles.map((file) => "90-System/workbench/" + file),
  "90-System/workbench/scripts/related-regression.mjs",
  "90-System/workbench/tests/related-regression.mjs",
  "90-System/workbench/tests/regression-selectors.mjs",
  "90-System/workbench/docs/ci-lessons.md",
  ".github/workflows/workbench-regression.yml",
  "AGENTS.md",
  "90-System/Versions/AGENTS/2026-10-21-3.md",
]);
// Reuse the successful Node/account evidence from run 39583019379. Its only
// browser failure was the capabilities fixture; the new product delta is the
// reviewed 11-line footer removal. Pin both sides so another page/CSS edit must
// fall back to full coverage rather than inheriting this exception.
export const retirementFollowupEvidenceBase =
  "5aa19af0a08c4b54279157abd492f04707337215";
const retirementFooterBlobs = {
  "90-System/workbench/app/page.tsx": [
    "1edd341c241ef56a8e73c38f19263d18fc85323d",
    "c7d2e0217e7108abfdd3c5d7f9a3ff71c443feaf",
  ],
  "90-System/workbench/app/globals.css": [
    "34d661de3eade9e6c7e53cda0010d1f60ef235f0",
    "9da9a513955985023a547366318a4d6969cf32f1",
  ],
};
const retirementFollowupChanges = new Set([
  "90-System/workbench/tests/browser/tasks-and-archives.mjs",
  "90-System/workbench/docs/ci-lessons.md",
  "90-System/workbench/scripts/related-regression.mjs",
  "90-System/workbench/tests/related-regression.mjs",
  ".github/workflows/workbench-regression.yml",
]);
export function selectRetirementRegression({
  cwd = process.cwd(),
  baseline = retirementEvidenceBase,
  followupBaseline = retirementFollowupEvidenceBase,
  env = process.env,
} = {}) {
  if (!sha.test(baseline)) throw new Error("Invalid retirement evidence base");
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8", timeout: 10000 });
  git("cat-file", "-e", baseline + "^{commit}");
  const actualCheckout = git("rev-parse", "HEAD").trim();
  if (env.GITHUB_SHA && env.GITHUB_SHA !== actualCheckout)
    throw new Error("Retirement event SHA differs from actual checkout");
  git("diff", "--quiet", "HEAD");
  const root = git("rev-parse", "--show-toplevel").trim();
  const changedPaths = execFileSync(
    "git",
    [
      "diff",
      "--no-renames",
      "--name-only",
      "-z",
      baseline,
      actualCheckout,
      "--",
      ".",
    ],
    { cwd: root, encoding: "utf8" },
  )
    .split("\0")
    .filter(Boolean)
    .sort();
  const ancestor = spawnSync(
    "git",
    ["merge-base", "--is-ancestor", baseline, actualCheckout],
    { cwd, encoding: "utf8" },
  );
  if (ancestor.error || ancestor.signal || ![0, 1].includes(ancestor.status))
    throw new Error("Cannot establish evidence ancestry");
  const unknownPaths = changedPaths.filter(
    (file) => !retirementAllowedChanges.has(file),
  );
  let followup = false;
  let followupPaths = [];
  if (sha.test(followupBaseline)) {
    const available = spawnSync(
      "git",
      ["merge-base", "--is-ancestor", followupBaseline, actualCheckout],
      { cwd: root, encoding: "utf8" },
    );
    if (!available.error && !available.signal && available.status === 0) {
      followupPaths = git(
        "diff",
        "--no-renames",
        "--name-only",
        "-z",
        followupBaseline,
        actualCheckout,
      )
        .split("\0")
        .filter(Boolean)
        .sort();
      followup = followupPaths.every((file) => {
        if (retirementFollowupChanges.has(file)) return true;
        const blobs = retirementFooterBlobs[file];
        if (!blobs) return false;
        try {
          return (
            git("rev-parse", followupBaseline + ":" + file).trim() ===
              blobs[0] &&
            git("rev-parse", actualCheckout + ":" + file).trim() === blobs[1]
          );
        } catch {
          return false;
        }
      });
    }
  }
  const focused =
    ancestor.status === 0 && (unknownPaths.length === 0 || followup);
  const selection = {
    scope: focused ? "targeted" : "full",
    fullRegression: !focused,
    actualCheckout,
    productEvidenceBase: baseline,
    changedPaths,
    unknownPaths: focused && followup ? [] : unknownPaths,
    ...(followup
      ? {
          followupEvidenceBase: followupBaseline,
          followupChangedPaths: followupPaths,
          reusedEvidenceRun: "39583019379",
        }
      : {}),
    reason: focused
      ? followup
        ? "exact reviewed footer deletion and capabilities fixture; reuse prior Node/account evidence"
        : "reviewed test/CI/docs delta; product tree and dependencies unchanged"
      : "unknown delta or different ancestry requires both original full jobs",
    nodeGroups: focused
      ? structuredClone(
          followup ? [retirementNodeGroups[5]] : retirementNodeGroups,
        )
      : [],
    browserFiles: focused
      ? followup
        ? retirementBrowserFiles.filter(
            (file) => !file.endsWith("multiuser-accounts.mjs"),
          )
        : [...retirementBrowserFiles]
      : selectBrowserRegression(cwd),
  };
  for (const file of [
    ...selection.nodeGroups.flatMap((group) => group.files),
    ...selection.browserFiles,
  ])
    if (!fs.statSync(path.join(cwd, file)).isFile())
      throw new Error("Missing selected retirement suite: " + file);
  return selection;
}
export async function runRetirementRegression({
  kind,
  cwd = process.cwd(),
  env = process.env,
  spawn = spawnSync,
  select = selectRetirementRegression,
} = {}) {
  if (!["node", "browser"].includes(kind))
    throw new Error("Invalid retirement check kind");
  const selection = select({ cwd, env });
  if (selection.scope !== "targeted")
    throw new Error("Full jobs required; cannot execute a focused plan");
  const childEnv = { ...env };
  delete childEnv.NODE_TEST_CONTEXT;
  delete childEnv.STAGE6_INTAKE_D1;
  if (kind === "browser") {
    if (childEnv.BROWSER_CHECK_MATCH || childEnv.WORKBENCH_COURSE_CASE)
      throw new Error("Unexpected browser case filter in candidate validation");
    const { chromium } = await import(
      childEnv.PLAYWRIGHT_MODULE || "playwright"
    );
    childEnv.CHROMIUM_EXECUTABLE ||= chromium.executablePath();
  }
  const groups =
    kind === "node"
      ? selection.nodeGroups
      : selection.browserFiles.map((file) => ({
          files: [file],
          minimumChecks:
            {
              "tests/browser/workbench.mjs": 21,
              "tests/browser/multiuser-accounts.mjs": 20,
              "tests/browser/tasks-and-archives.mjs": 12,
            }[file] || 1,
        }));
  const evidence = regressionEvidence(
    "retirement-" + kind,
    [...new Set(groups.flatMap((group) => group.files))],
    { cwd, env: childEnv, includeBuild: kind === "browser" },
  );
  evidence.report.selection = selection;
  evidence.report.unexecutedGroups = groups;
  let exitCode = 0;
  for (const [index, group] of groups.entries()) {
    const args =
      kind === "node"
        ? [
            "--test",
            "--test-reporter=tap",
            ...(group.pattern ? ["--test-name-pattern=" + group.pattern] : []),
            ...group.files,
          ]
        : group.files;
    const result = spawn(process.execPath, args, {
      cwd,
      env: { ...childEnv, ...group.env },
      encoding: "utf8",
      stdio: "pipe",
      maxBuffer: 32 * 1024 * 1024,
      timeout: kind === "node" ? 300000 : 180000,
    });
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    const outcome = childOutcome(result);
    const counts = Object.fromEntries(
      ["tests", "pass", "fail", "cancelled", "skipped"].map((key) => [
        key,
        Number(
          [
            ...String(result.stdout || "").matchAll(
              new RegExp("^# " + key + " (\\d+)$", "gm"),
            ),
          ].at(-1)?.[1] ?? NaN,
        ),
      ]),
    );
    // Node can report an empty filtered file as one passing file-level test.
    // Such wrappers are not evidence that a selected business case executed.
    const emptyFiles = [
      ...String(result.stdout || "").matchAll(/^# Subtest: (.+)$/gm),
    ]
      .map((match) => match[1])
      .filter((name) => group.files.includes(name));
    const observedChecks = [...String(result.stdout || "").matchAll(/^PASS /gm)]
      .length;
    const complete =
      kind === "browser"
        ? observedChecks >= group.minimumChecks
        : emptyFiles.length === 0 &&
          counts.tests >= group.minimumTests &&
          counts.pass === counts.tests &&
          counts.fail === 0 &&
          counts.cancelled === 0 &&
          counts.skipped === 0;
    const command = {
      args,
      env: group.env || {},
      ...outcome,
      ...(kind === "node"
        ? { counts, emptyFiles, minimumTests: group.minimumTests }
        : { observedChecks, minimumChecks: group.minimumChecks }),
      complete,
    };
    evidence.report.commands.push(command);
    evidence.report.unexecutedGroups = groups.slice(index + 1);
    console.log(
      "RETIREMENT_" + kind.toUpperCase() + "_RESULT " + JSON.stringify(command),
    );
    evidence.save();
    if (outcome.exitCode !== 0 || !complete) {
      exitCode = outcome.exitCode || 1;
      break;
    }
  }
  return evidence.finish(exitCode);
}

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
// This opt-in diagnosis never selects other suites or changes the source fixture.
export function archiveDiagnosticPlan({
  cwd = process.cwd(),
  env = process.env,
} = {}) {
  const baseline = "e6b91edc4b624686df9a42a38342468e4f829731";
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const checkout = git("rev-parse", "HEAD");
  git("diff", "--quiet", "HEAD");
  git("merge-base", "--is-ancestor", baseline, checkout);
  const changedPaths = git(
    "diff",
    "--no-renames",
    "--name-only",
    baseline,
    checkout,
  )
    .split("\n")
    .filter(Boolean)
    .sort();
  const allowed = [
    ".github/workflows/workbench-regression.yml",
    "90-System/workbench/scripts/related-regression.mjs",
  ];
  if (
    changedPaths.length !== 2 ||
    changedPaths.some((file) => !allowed.includes(file))
  )
    throw Error(
      "Diagnostic must differ only in its execution/trace configuration",
    );
  if (
    env.GITHUB_ACTIONS === "true" &&
    (env.GITHUB_SHA !== checkout ||
      env.GITHUB_REPOSITORY !== "provestx/unnc-year1" ||
      env.GITHUB_EVENT_NAME !== "push" ||
      env.GITHUB_REF !== "refs/heads/codex/archive-route-diagnostic-20261021" ||
      env.GITHUB_RUN_ATTEMPT !== "1")
  )
    throw Error("Unexpected diagnostic event or repeat attempt");
  const file = "tests/browser/tasks-and-archives.mjs";
  return {
    scope: "single-file-diagnostic",
    fullRegression: false,
    baseline,
    actualCheckout: checkout,
    tree: git("rev-parse", "HEAD^{tree}"),
    changedPaths,
    file,
    testBlob: git("rev-parse", "HEAD:90-System/workbench/" + file),
    productAndFixtureDelta: [],
    inMemoryChange:
      "check start/pass/fail tracing only; assertions and routes unchanged",
  };
}
export async function archiveDiagnosticEnvironment() {
  const plan = archiveDiagnosticPlan();
  if (process.version !== "v24.22.0")
    throw Error("Diagnosis requires CI Node v24.22.0");
  const { chromium } = await import("playwright");
  const executable = chromium.executablePath();
  const browser = execFileSync(executable, ["--version"], {
    encoding: "utf8",
  }).trim();
  const playwright = JSON.parse(
    fs.readFileSync("node_modules/playwright/package.json", "utf8"),
  ).version;
  if (playwright !== "1.64.0" || !/\b156\.0\.8078\.4\b/.test(browser))
    throw Error(
      "Diagnosis requires unchanged Playwright 1.64.0 and Chromium 156.0.8078.4",
    );
  const record = {
    ...plan,
    node: process.version,
    playwright,
    browser,
    executable,
  };
  fs.mkdirSync("outputs/archive-diagnostic", { recursive: true });
  fs.writeFileSync(
    "outputs/archive-diagnostic/environment.json",
    JSON.stringify(record, null, 2) + "\n",
  );
  console.log("ARCHIVE_DIAGNOSTIC_ENVIRONMENT " + JSON.stringify(record));
  return record;
}
// Serialized into an ephemeral --import preload. Only whitelisted metadata is
// recorded: no headers, cookies, query identifiers, request/response bodies.
export async function installArchiveDiagnosticTrace({
  output,
  target,
  playwright,
}) {
  const fs = await import("node:fs"),
    path = await import("node:path"),
    dc = await import("node:diagnostics_channel"),
    cp = await import("node:child_process"),
    traceModule = await import("node:module");
  let sequence = 0,
    current = "startup",
    requestId = 0,
    socketId = 0,
    workerId = 0;
  const requests = new WeakMap(),
    sockets = new WeakMap(),
    workers = [];
  const trace = (event, data = {}) =>
    fs.appendFileSync(
      output,
      JSON.stringify({
        sequence: ++sequence,
        at: new Date().toISOString(),
        case: current,
        event,
        ...data,
      }) + "\n",
    );
  const errorInfo = (error) => ({
    name: error?.name,
    code: error?.code,
    category: /ECONNRESET|socket hang up/.test(String(error?.message))
      ? "ECONNRESET"
      : /abort/i.test(String(error?.message))
        ? "aborted"
        : "exception",
    stack: String(error?.stack || "")
      .split("\n")
      .filter((s) => /^\s+at /.test(s))
      .slice(0, 5)
      .map((s) => s.replace(/https?:\/\/\S+/g, "<url>")),
  });
  globalThis.__unncArchiveDiagnosticMark = (stage, name) => {
    if (stage === "start") current = name;
    trace("case." + stage, { name });
  };
  traceModule.registerHooks({
    load(url, context, nextLoad) {
      const result = nextLoad(url, context);
      if (url !== target) return result;
      const source = String(result.source),
        needle = "  await fn();\n  results.push(name);";
      if (source.split(needle).length !== 2)
        throw Error("Diagnostic check wrapper not uniquely located");
      trace("instrumentation.check-wrapper");
      return {
        ...result,
        source: source.replace(
          needle,
          '  globalThis.__unncArchiveDiagnosticMark("start",name);\n  try {await fn();} catch(error) {globalThis.__unncArchiveDiagnosticMark("fail",name); throw error;}\n  globalThis.__unncArchiveDiagnosticMark("pass",name);\n  results.push(name);',
        ),
      };
    },
  });
  const flush = (worker) => {
    try {
      const text = fs.readFileSync(worker.log, "utf8"),
        last = text.lastIndexOf("\n");
      if (last < worker.offset) return;
      for (const line of text.slice(worker.offset, last + 1).split("\n")) {
        const m = line.match(/ISOLATED_REQUEST_(ENTER|HEADERS|ERROR) (\{.*\})/);
        if (!m) continue;
        const x = JSON.parse(m[2]);
        trace("app." + m[1].toLowerCase(), {
          workerId: worker.id,
          appAt: x.at,
          method: x.method,
          path: x.path,
          status: x.status,
          ...(x.error ? { category: "application-exception" } : {}),
        });
      }
      worker.offset = last + 1;
    } catch {
      /* A successfully closed fixture removes its temporary directory. */
    }
  };
  const spawn = cp.default.spawn;
  cp.default.spawn = function (command, args, options) {
    const child = spawn.call(this, command, args, options);
    if (
      /\/(?:native-)?worker-runtime\.mjs$/.test(args?.[0] || "") &&
      path.basename(path.dirname(args[1])).startsWith("unnc-browser-")
    ) {
      const worker = {
        id: ++workerId,
        pid: child.pid,
        log: path.join(path.dirname(args[1]), "worker.log"),
        offset: 0,
      };
      workers.push(worker);
      trace("worker.spawn", { workerId: worker.id, pid: child.pid });
      fs.watchFile(worker.log, { interval: 25, persistent: false }, () =>
        flush(worker),
      );
      child.on("exit", (code, signal) => {
        flush(worker);
        fs.unwatchFile(worker.log);
        trace("worker.exit", {
          workerId: worker.id,
          pid: child.pid,
          code,
          signal,
        });
      });
    }
    return child;
  };
  traceModule.syncBuiltinESMExports();
  const describe = (request) => {
    let id = requests.get(request);
    if (!id) {
      id = ++requestId;
      requests.set(request, id);
    }
    const u = new URL(request.url());
    return {
      requestId: id,
      method: request.method(),
      path: u.pathname,
      readAt: u.searchParams.get("readAt") || undefined,
      navigation: request.isNavigationRequest(),
    };
  };
  const observed = (request) =>
    request.isNavigationRequest() ||
    new URL(request.url()).pathname.startsWith("/api/local/history/");
  const { chromium } = await import(playwright),
    launch = chromium.launch.bind(chromium);
  chromium.launch = async (...args) => {
    const browser = await launch(...args);
    trace("browser.version", { version: browser.version() });
    browser.on("disconnected", () => trace("browser.disconnected"));
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async (...args) => {
      const context = await newContext(...args);
      context.on("close", () => trace("context.close"));
      const newPage = context.newPage.bind(context);
      context.newPage = async (...args) => {
        const page = await newPage(...args);
        page.on("request", (r) => {
          if (observed(r)) trace("browser.request", describe(r));
        });
        page.on("requestfinished", (r) => {
          if (observed(r)) trace("browser.finished", describe(r));
        });
        page.on("requestfailed", (r) => {
          if (observed(r))
            trace("browser.failed", {
              ...describe(r),
              failure: r.failure()?.errorText,
            });
        });
        page.on("close", () => trace("page.close"));
        page.on("crash", () => trace("page.crash"));
        const add = page.route.bind(page),
          remove = page.unroute.bind(page),
          handlers = new WeakMap();
        page.route = async (pattern, handler, ...args) => {
          if (!String(pattern).includes("/history/"))
            return add(pattern, handler, ...args);
          const wrapped = async (route, request) => {
            const data = describe(request);
            trace("route.enter", data);
            const proxy = new Proxy(route, {
              get(target, key) {
                const value = Reflect.get(target, key);
                if (typeof value !== "function") return value;
                if (!["fetch", "fulfill", "abort", "continue"].includes(key))
                  return value.bind(target);
                return async (...args) => {
                  trace("route." + key + ".start", data);
                  try {
                    const value2 = await value.apply(target, args);
                    trace("route." + key + ".done", {
                      ...data,
                      ...(key === "fetch" ? { status: value2.status() } : {}),
                    });
                    return value2;
                  } catch (error) {
                    trace("route." + key + ".error", {
                      ...data,
                      ...errorInfo(error),
                    });
                    throw error;
                  }
                };
              },
            });
            try {
              return await handler(proxy, request);
            } catch (error) {
              trace("route.handler.error", { ...data, ...errorInfo(error) });
              throw error;
            }
          };
          handlers.set(handler, wrapped);
          trace("route.install", { pattern: String(pattern) });
          return add(pattern, wrapped, ...args);
        };
        page.unroute = async (pattern, handler) => {
          trace("route.remove.start", { pattern: String(pattern) });
          const value = await remove(
            pattern,
            handler ? handlers.get(handler) || handler : undefined,
          );
          trace("route.remove.done", { pattern: String(pattern) });
          return value;
        };
        return page;
      };
      return context;
    };
    return browser;
  };
  let httpId = 0;
  dc.channel("http.client.request.start").subscribe(({ request }) => {
    let u;
    try {
      u = new URL(request.path, "http://local");
    } catch {
      return;
    }
    if (!u.pathname.startsWith("/api/local/history/")) return;
    const id = ++httpId;
    trace("http.start", {
      httpId: id,
      path: u.pathname,
      reusedSocket: request.reusedSocket,
    });
    const attach = (socket) => {
      let sid = sockets.get(socket);
      if (!sid) {
        sid = ++socketId;
        sockets.set(socket, sid);
        socket.on("close", (hadError) =>
          trace("http.socket.close", { socketId: sid, hadError }),
        );
        socket.on("error", (error) =>
          trace("http.socket.error", { socketId: sid, ...errorInfo(error) }),
        );
      }
      trace("http.socket.assigned", {
        httpId: id,
        socketId: sid,
        reusedSocket: request.reusedSocket,
        destroyed: socket.destroyed,
        readyState: socket.readyState,
      });
    };
    if (request.socket) attach(request.socket);
    else request.once("socket", attach);
    request.on("response", (response) =>
      trace("http.response", { httpId: id, status: response.statusCode }),
    );
    request.on("error", (error) =>
      trace("http.error", {
        httpId: id,
        reusedSocket: request.reusedSocket,
        ...errorInfo(error),
      }),
    );
    request.on("close", () => trace("http.close", { httpId: id }));
  });
  process.on("uncaughtExceptionMonitor", (error, origin) =>
    trace("process.uncaught", { origin, ...errorInfo(error) }),
  );
  process.on("exit", (code) => {
    for (const worker of workers) flush(worker);
    trace("process.exit", {
      code,
      workers: workers.map((w) => {
        let alive = true;
        try {
          process.kill(w.pid, 0);
        } catch {
          alive = false;
        }
        return { workerId: w.id, pid: w.pid, alive };
      }),
    });
  });
  trace("process.start", { node: process.version });
}
export async function runArchiveDiagnostic() {
  const runtime = await archiveDiagnosticEnvironment(),
    output = path.resolve("outputs/archive-diagnostic"),
    traceFile = path.join(output, "requests.jsonl"),
    preload = path.join(output, "trace-preload.mjs"),
    file = runtime.file;
  const prior = JSON.parse(
    fs.readFileSync(path.join(output, "before-build.json"), "utf8"),
  );
  if (
    prior.actualCheckout !== runtime.actualCheckout ||
    prior.node !== runtime.node ||
    prior.browser !== runtime.browser
  )
    throw Error("Diagnostic build environment changed");
  fs.writeFileSync(traceFile, "");
  fs.writeFileSync(
    preload,
    `await (${installArchiveDiagnosticTrace.toString()})(${JSON.stringify({ output: traceFile, target: pathToFileURL(path.resolve(file)).href, playwright: pathToFileURL(path.resolve("node_modules/playwright/index.mjs")).href })});\n`,
  );
  const env = { ...process.env, CHROMIUM_EXECUTABLE: runtime.executable };
  delete env.NODE_TEST_CONTEXT;
  if (env.BROWSER_CHECK_MATCH || env.WORKBENCH_COURSE_CASE)
    throw Error("Case filtering is forbidden in the single-file diagnosis");
  const evidence = regressionEvidence("archive-diagnostic", [file], {
    cwd: process.cwd(),
    env,
    includeBuild: true,
  });
  Object.assign(evidence.report, {
    runtime,
    fullRegression: false,
    baseline: runtime.baseline,
    fixtureChanged: false,
  });
  const args = ["--import", preload, file],
    result = spawnSync(process.execPath, args, {
      env,
      encoding: "utf8",
      stdio: "pipe",
      timeout: 180000,
      maxBuffer: 32 * 1024 * 1024,
    });
  const outcome = childOutcome(result),
    passes = String(result.stdout || "")
      .split("\n")
      .filter((line) => line.startsWith("PASS "));
  for (const line of passes) console.log(line);
  // The default Playwright error includes cookies. Keep categories/call sites,
  // while the untouched child's exit/signal and trace preserve the failure.
  const safeErrorLines = String(result.stderr || "")
    .split("\n")
    .filter((line) =>
      /^(?:route\.fetch:|\w*Error:|\s+at .*\.mjs:\d+)/.test(line),
    )
    .map((line) =>
      /^\s+at /.test(line)
        ? line.replace(/https?:\/\/\S+/g, "<url>")
        : /ECONNRESET|socket hang up/.test(line)
          ? "child transport exception: ECONNRESET"
          : "child exception: see categorized trace",
    );
  for (const line of safeErrorLines) console.error(line);
  const events = fs
    .readFileSync(traceFile, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  for (const worker of events.filter((x) => x.event === "worker.spawn")) {
    try {
      const command = fs.readFileSync(`/proc/${worker.pid}/cmdline`, "utf8");
      if (
        !/\/(?:native-)?worker-runtime\.mjs\0/.test(command) ||
        !command.includes("/unnc-browser-")
      )
        continue;
      fs.appendFileSync(
        traceFile,
        JSON.stringify({
          at: new Date().toISOString(),
          event: "parent.cleanup-live-fixture",
          pid: worker.pid,
        }) + "\n",
      );
      process.kill(-worker.pid, "SIGTERM");
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ESRCH") throw error;
    }
  }
  const complete = outcome.exitCode === 0 && passes.length === 12;
  evidence.report.commands.push({
    args,
    ...outcome,
    observedChecks: passes.length,
    expectedChecks: 12,
    complete,
  });
  evidence.report.safeErrors = safeErrorLines;
  evidence.report.exceptionEvents = events.filter((x) =>
    [
      "route.fetch.error",
      "http.error",
      "process.uncaught",
      "app.error",
      "worker.exit",
    ].includes(x.event),
  );
  console.log(
    "ARCHIVE_DIAGNOSTIC_RESULT " +
      JSON.stringify({
        file,
        ...outcome,
        observedChecks: passes.length,
        expectedChecks: 12,
        complete,
      }),
  );
  return evidence.finish(complete ? 0 : outcome.exitCode || 1);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  try {
    const mode = process.argv[2];
    if (process.argv.length === 3 && mode === "--archive-diagnostic-plan") {
      console.log(
        "ARCHIVE_DIAGNOSTIC_PLAN " + JSON.stringify(archiveDiagnosticPlan()),
      );
    } else if (
      process.argv.length === 3 &&
      mode === "--archive-diagnostic-environment"
    ) {
      await archiveDiagnosticEnvironment();
    } else if (process.argv.length === 3 && mode === "--archive-diagnostic") {
      process.exitCode = await runArchiveDiagnostic();
    } else if (process.argv.length === 3 && mode === "--retirement-scope") {
      const selection = selectRetirementRegression();
      console.log("RETIREMENT_SELECTION " + JSON.stringify(selection));
      if (process.env.REGRESSION_EVIDENCE_DIR) {
        fs.mkdirSync(process.env.REGRESSION_EVIDENCE_DIR, { recursive: true });
        fs.writeFileSync(
          path.join(
            process.env.REGRESSION_EVIDENCE_DIR,
            "retirement-selection.json",
          ),
          JSON.stringify(selection, null, 2) + "\n",
        );
      }
      if (process.env.GITHUB_OUTPUT)
        fs.appendFileSync(
          process.env.GITHUB_OUTPUT,
          "mode=" + selection.scope + "\n",
        );
    } else if (
      process.argv.length === 3 &&
      ["--retirement-node", "--retirement-browser"].includes(mode)
    ) {
      process.exitCode = await runRetirementRegression({
        kind: mode.slice("--retirement-".length),
      });
    } else {
      if (process.argv.length !== 2)
        throw new Error(
          "Use RELATED_BASE_SHA and RELATED_HEAD_SHA, or a named retirement phase",
        );
      process.exitCode = runRelatedRegression();
    }
  } catch (error) {
    console.error("RELATED_REGRESSION_FAILED " + error.message);
    process.exitCode = 1;
  }
}
