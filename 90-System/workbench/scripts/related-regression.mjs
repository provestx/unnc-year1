// Feature changes run related Node suites; integration/main retain full runners.
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { childOutcome, selectNodeRegression } from "./node-regression.mjs";
import { productionOrigin } from "./release-backup.mjs";
import { selectBrowserRegression } from "./browser-regression.mjs";

const sha = /^[a-f0-9]{40}$/;
const suite = /^tests\/(?:[^/]+|preflight\/[^/]+)\.mjs$/;
const code = /\.(?:[cm]?[jt]sx?|json|sql|css|yml)$/;
const domains = [
  [
    /^scripts\/range-runtime-owner-identity\.mjs$/,
    ["range-runtime-owner-identity"],
  ],
  [
    /^(?:scripts\/(?:prepare-range-browser-probe|range-browser-acceptance|run-isolated-range-acceptance|range-local-integration-evidence)\.mjs|tests\/fixtures\/browser-run-probe\/range-worker\.ts)$/,
    [
      "range-browser-probe",
      "range-browser-acceptance",
      "isolated-range-acceptance",
      "range-local-integration-evidence",
    ],
  ],
  [
    /^scripts\/(?:range-closed-handoff|large-upload-0024-workflow)\.mjs$/,
    ["range-closed-handoff", "large-migration-workflow"],
  ],
  [
    /^scripts\/(?:release-range-browser-binding|release-retained-upload|deploy-quick|range-activation-preflight|range-activation-readiness|serialize-range-activation|range-acceptance-source|run-large-activation-release)\.mjs$/,
    [
      "release-range-browser-binding",
      "range-activation-readiness",
      "large-activation-release",
      "large-activation-preflight",
      "range-acceptance-source",
      "serialize-range-activation",
      "release-upload-isolation",
      "release-1-1",
      "deploy-quick",
    ],
  ],
  [
    /^(?:cloud\/(?:production-backup-(?:execution|bindings)|routine-fire|worker)\.ts|cloud\/intake\/large-upload-writer-guard\.ts)$/,
    [
      "phase13-native-backup-guard",
      "automatic-upload-wakeup",
      "large-upload-runtime",
      "production-runtime",
    ],
  ],
  [
    /^(?:build\/range-pdf-assets-plugin\.mjs|cloud\/(?:production-range-entry|range-pdf-assets\.d)\.ts)$/,
    [
      "range-pdf-build-assets",
      "production-range-entry",
      "production-runtime",
      "fixed-learning-erasure",
    ],
  ],
  [
    /^(?:lib\/intake\/(?:optional-recall|validation)\.ts)$/,
    ["stage2-intake-ai", "e2e-70cd-128p-organize-coverage"],
  ],
  [
    /^(?:lib\/intake\/parsing\.ts|tests\/fixtures\/pdf-page-kinds\.mjs)$/,
    ["stage2-intake-parsing", "e2e-thinkpython-mixed-vacuum"],
  ],
  [
    /^(?:cloud\/intake\/(?:service|automatic-processing|repository)\.ts|cloud\/stage2-router\.ts)$/,
    [
      "visual-reclassify",
      "e2e-thinkpython-mixed-vacuum",
      "thinkpython-unneeded-text-batches",
      "large-intake-unsafe-output",
    ],
  ],
  [
    /^(?:cloud\/(?:stage2-runtime|intake\/automatic-wakeup)\.ts|lib\/intake\/client\.ts)$/,
    [
      "automatic-upload-wakeup",
      "e2e-thinkpython-upload-wake",
      "visual-reclassify",
      "foreground-intake-client",
      "foreground-intake-runtime",
      "release-smoke-maintenance",
    ],
  ],
  [
    /^(?:hooks\/use-background-intake-uploads\.tsx|app\/intake\/ProcessingQueue\.tsx|lib\/intake\/queue-presentation\.ts)$/,
    ["background-intake-uploads", "queue-presentation"],
  ],
  [
    /^(?:build\/pdfjs-cmaps-plugin\.mjs|lib\/intake\/pdfjs-cmaps\.ts)$/,
    [
      "pdfjs-cmaps-plugin",
      "pdfjs-cmaps-worker-package",
      "e2e-32f3-cid-pdf-cmaps",
      "stage2-intake-parsing",
    ],
  ],
  [
    /^cloud\/production-(?:range-infrastructure|large-upload|assembly|model-ports)\.ts$/,
    [
      "production-large-upload",
      "large-range-end-to-end",
      "runtime-configuration-1-1",
      "large-upload-runtime",
    ],
  ],
  [
    /^(?:cloud\/intake\/(?:large-range-|verified-large-range-source|large-upload-storage)|tests\/fixtures\/large-range-api)/,
    [
      "large-range-browser",
      "large-range-image",
      "large-range-office",
      "large-range-pdf",
      "large-range-preparation",
      "large-range-r2-integration",
    ],
  ],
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
    requiresBuild: selectedFiles.includes("tests/processing-shell-http.mjs"),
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
  report.prerequisites = [];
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
    if (report.requiresBuild) {
      const args = ["scripts/run-framework.mjs", "build"];
      const timeout = Math.min(300000, deadline - now());
      const result =
        timeout > 0
          ? execute(process.execPath, args, {
              cwd,
              // This job checks out the explicit PR head, while GITHUB_SHA
              // names the event's merge preview. selectRelatedRegression has
              // already required requested head === actual checkout; retain
              // the original event below and keep the build's HEAD guard exact.
              env: {
                ...childEnv,
                CLOUDFLARE_DEPLOY: "1",
                GITHUB_SHA: report.head,
              },
              stdio: "inherit",
              timeout,
            })
          : { status: null, error: { code: "ETIMEDOUT" } };
      status =
        result.error || result.signal || result.status === null
          ? 1
          : result.status;
      report.signal = result.signal ?? null;
      report.spawnError = result.error?.code ?? null;
      report.prerequisites.push({
        kind: "cloud-build",
        eventSha: env.GITHUB_SHA ?? null,
        expectedCheckout: report.head,
        args,
        timeoutMs: Math.max(0, timeout),
        exitCode: status,
        signal: report.signal,
        spawnError: report.spawnError,
      });
    }
    for (
      let offset = 0;
      status === 0 && offset < report.selectedFiles.length;
      offset += 20
    ) {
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
// The original release contract is retained while affected coverage is added.
// PDF checks the actual built Worker/source path; focus checks the real browser
// activation contract. Neither can be replaced by type checking.
export const releaseBaseNodeFiles = Object.freeze(
  [
    "phase15-production-bootstrap",
    "ordinary-site-maintenance",
    "release-smoke-maintenance",
    "release-promotion",
    "release-1-1",
    "release-upload-validation",
    "release-upload-isolation",
    "release-safe-diagnostics",
    "regression-selectors",
    "stage2-intake-parsing",
    "stage2-worker-parsing",
    "stage8-production-assembly",
    "native-account-policy-1-1",
  ].map((name) => `tests/${name}.mjs`),
);
export const releaseBaseBrowserFiles = Object.freeze([
  "tests/browser/production-smoke-pdf.mjs",
  "tests/browser/frontend-focus-usability.mjs",
]);

export async function resolveReleaseBaseline({ fetcher = fetch } = {}) {
  try {
    const response = await fetcher(
      `${productionOrigin}/api/public/app-version`,
      {
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(15000),
        headers: { accept: "application/json" },
      },
    );
    if (!response.ok)
      return { base: null, reason: `live-version-http-${response.status}` };
    const version = await response.json();
    if (
      !sha.test(version?.commit ?? "") ||
      response.headers.get("X-Workbench-Commit") !== version.commit ||
      response.headers.get("X-Workbench-Version") !== version.version ||
      !/^\d+\.\d+(?:\.\d+)?$/.test(version.version ?? "")
    )
      return {
        base: null,
        reason: "live-version-metadata-disagrees-or-invalid",
      };
    return { base: version.commit, reason: "verified-public-live-version" };
  } catch {
    return { base: null, reason: "live-version-unreadable" };
  }
}

const browserDomains = [
  [
    /^(?:app\/(?:globals\.css|paper-workbench\.css|page\.tsx|account\/today-calendar\.css)|components\/ui\/sidebar\.tsx)$/i,
    ["calendar-layout-stability"],
  ],
  [
    /^(?:app\/(?:page\.tsx|today-workspace\.css|account\/(?:AccountToday|ContinueLearning)\.tsx)|cloud\/learning\/(?:repository|service)\.ts|lib\/learning\/(?:client|continuation|domain)\.ts)$/i,
    ["today-first-paint", "learning-continuation"],
  ],
  [
    /(?:LearningCalendar|TodayCalendar|today-calendar|calendar-provenance)/i,
    ["today-calendar", "calendar-independent-reads"],
  ],
  [
    /(?:use-retained-state|device-result-cache|HistoryWarmup|CourseMonitor|course-catalog-read|learning|practice)/i,
    [
      "course-cold-warm",
      "history-cold-warm",
      "monitor-cold-warm",
      "history-background-identity",
    ],
  ],
  [
    /account|access|auth|session|password|login|registration/,
    [
      "multiuser-accounts",
      "session-revalidation",
      "background-provider-scope",
      "password-reset",
      "registration-transient",
      "login-challenge-recovery",
      "privacy",
      "admin-target-controls",
      "admin-body-directory",
    ],
  ],
  [
    /^(?:hooks\/use-background-intake-uploads\.tsx|app\/intake\/ProcessingQueue\.tsx)$/,
    ["queue-visual-continue"],
  ],
  [
    /intake|material|course|upload|pdf/,
    [
      "production-smoke-pdf",
      "pdf-passive-upload",
      "large-upload-selection",
      "background-provider-scope",
      "stage2-intake-ui",
      "stage2-joint-preview",
      "stage2-review-recovery",
      "stage7-material-integration",
      "native-course-navigation-ui",
      "course-history",
      "course-monitor-ui",
      "review-monitor-flow",
    ],
  ],
  [
    /practice|question|recall|learning/,
    [
      "workbench",
      "practice-refresh",
      "practice-prompt-once",
      "practice-delete",
      "question-regeneration-ui",
      "saved-practice-dialog-layout",
      "recall-completion",
      "recall-question-navigation",
      "learning-history-summary",
    ],
  ],
  [
    /task|archive/,
    [
      "tasks-and-archives",
      "site-tasks",
      "task-details",
      "stage2-access-tasks-ui",
      "stage2-access-assignment-ui",
    ],
  ],
  [
    /navigation|workbench-state/,
    [
      "navigation",
      "navigation-guard",
      "native-course-navigation-ui",
      "stage6-focus-scope",
      "frontend-focus-usability",
    ],
  ],
  [/maintenance/, ["site-maintenance-page", "stage6-maintenance"]],
];

export function selectCandidateRegression({
  cwd = process.cwd(),
  base,
  head,
  kind = "release",
  baselineReason = "provided-baseline",
} = {}) {
  if (!["release", "pr"].includes(kind))
    throw new Error("Invalid candidate selection kind");
  const git = (...args) =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      timeout: 10000,
      maxBuffer: 8 * 1024 * 1024,
    });
  const actualCheckout = git("rev-parse", "HEAD").trim();
  if (!sha.test(head ?? "") || actualCheckout !== head)
    throw new Error("Candidate head differs from actual checkout HEAD");
  const root = git("rev-parse", "--show-toplevel").trim();
  const relative = (file) =>
    path.relative(cwd, path.join(root, file)).split(path.sep).join("/");
  const allNode = selectNodeRegression(cwd),
    allBrowser = selectBrowserRegression(cwd);
  const selected = new Map(),
    browsers = new Map();
  const add = (map, file, reason, whitelist) => {
    if (!whitelist.includes(file))
      throw new Error("Missing candidate regression suite: " + file);
    map.set(file, [...(map.get(file) || []), reason]);
  };
  if (kind === "release") {
    for (const file of releaseBaseNodeFiles)
      add(selected, file, "release-base-contract", allNode);
    for (const file of releaseBaseBrowserFiles)
      add(
        browsers,
        file,
        "release-base-built-worker-and-focus-contract",
        allBrowser,
      );
  }
  let changedPaths = [],
    fallbackReason = null,
    related = null;
  try {
    if (!sha.test(base ?? ""))
      throw Error("baseline-unavailable:" + baselineReason);
    git("cat-file", "-e", base + "^{commit}");
    if (kind === "release") git("merge-base", "--is-ancestor", base, head);
    changedPaths = git(
      "diff",
      "--name-only",
      "--no-renames",
      "-z",
      kind === "release" ? `${base}..${head}` : `${base}...${head}`,
    )
      .split("\0")
      .filter(Boolean)
      .sort();
    related = selectRelatedRegression({ cwd, base, head });
    for (const file of related.selectedFiles)
      for (const reason of related.reasons[file])
        add(selected, file, reason, allNode);
    for (const changed of changedPaths) {
      const file = relative(changed);
      if (/\.(?:md|txt)$/.test(changed)) continue;
      const broad =
        /^(?:build\/|db\/|cloud\/(?:schema\.sql|migrations\/|schema-plan)|tests\/(?:fixtures|browser)\/(?:test-schema|native-fixture)|package(?:-lock)?\.json$|(?:vite|tsconfig|eslint|postcss|next|wrangler).*\.(?:[cm]?[jt]s|json)$)/.test(
          file,
        ) ||
        /^(?:cloud|lib)\/.*(?:budget|cost|billing|authority|authorization)/.test(
          file,
        ) ||
        /^cloud\/(?:handler|worker)\.ts$|^cloud\/(?:production-|model-)|^(?:cloud|lib)\/(?:access\/|accounts\.|password-reset)/.test(
          file,
        ) ||
        file.startsWith("scripts/") ||
        changed.startsWith(".github/workflows/");
      if (broad) {
        fallbackReason ||= "shared-or-critical-infrastructure:" + changed;
        continue;
      }
      if (file.startsWith("tests/browser/")) {
        if (allBrowser.includes(file))
          add(browsers, file, "changed-browser:" + changed, allBrowser);
        else fallbackReason ||= "unclassified-browser-fixture:" + changed;
        continue;
      }
      const mapped = browserDomains.filter(([pattern]) => pattern.test(file));
      const ui =
        /^(?:app|components|hooks)\//.test(file) || /\.css$/.test(file);
      if (mapped.length) {
        for (const [, names] of mapped)
          for (const name of names)
            add(
              browsers,
              `tests/browser/${name}.mjs`,
              "domain:" + changed,
              allBrowser,
            );
      } else if (ui) {
        for (const browser of allBrowser)
          add(browsers, browser, "shared-ui:" + changed, allBrowser);
      }
      const directNode = Object.values(related.reasons).some((reasons) =>
        reasons.some((reason) => reason.endsWith(":" + changed)),
      );
      if (!ui && !mapped.length && !directNode && !suite.test(file))
        fallbackReason ||= "unclassified-change:" + changed;
    }
  } catch (error) {
    fallbackReason =
      "baseline-or-selection-unreliable:" +
      String(error.message).split("\n")[0];
  }
  if (fallbackReason) {
    for (const file of allNode)
      add(selected, file, "wide-fallback:" + fallbackReason, allNode);
    for (const file of allBrowser)
      add(browsers, file, "wide-fallback:" + fallbackReason, allBrowser);
  }
  const nodeFiles = [...selected.keys()].sort(),
    browserFiles = [...browsers.keys()].sort();
  return {
    kind,
    base: sha.test(base ?? "") ? base : null,
    head,
    actualCheckout,
    baselineReason,
    changedPaths,
    nodeFiles,
    browserFiles,
    reasons: Object.fromEntries(selected),
    browserReasons: Object.fromEntries(browsers),
    fullRegression: Boolean(fallbackReason),
    reason:
      fallbackReason ||
      (changedPaths.length
        ? "base-contract-plus-affected-delta"
        : "verified-empty-delta"),
    requiresBuild: browserFiles.length > 0 || related?.requiresBuild || false,
    unavailableDomainSuites: related?.unavailableDomainSuites || [],
  };
}

export function saveCandidateSelection(
  selection,
  cwd = process.cwd(),
  env = process.env,
) {
  const directory = path.resolve(
    cwd,
    env.REGRESSION_EVIDENCE_DIR || "outputs/related",
  );
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(
    path.join(directory, "candidate-selection.json"),
    JSON.stringify(selection, null, 2) + "\n",
  );
  if (env.GITHUB_OUTPUT)
    fs.appendFileSync(
      env.GITHUB_OUTPUT,
      `requires-build=${selection.requiresBuild}\nbrowser-required=${selection.browserFiles.length > 0}\n`,
    );
  console.log("CANDIDATE_REGRESSION_SELECTION " + JSON.stringify(selection));
}

export function runCandidateRegression({
  selection,
  kind,
  cwd = process.cwd(),
  env = process.env,
  spawn = spawnSync,
} = {}) {
  if (!["node", "browser"].includes(kind))
    throw Error("Invalid candidate regression phase");
  saveCandidateSelection(selection, cwd, env);
  const files = kind === "node" ? selection.nodeFiles : selection.browserFiles;
  if (
    kind === "browser" &&
    (env.BROWSER_CHECK_MATCH || env.WORKBENCH_COURSE_CASE)
  )
    throw Error("Unexpected browser case filter in candidate validation");
  const childEnv = { ...env, GITHUB_SHA: selection.head };
  delete childEnv.NODE_TEST_CONTEXT;
  const report = {
    selection,
    commands: [],
    completedFiles: [],
    uncompletedFiles: [...files],
    exitCode: null,
  };
  const directory = path.resolve(
    cwd,
    env.REGRESSION_EVIDENCE_DIR || "outputs/related",
  );
  const save = () =>
    fs.writeFileSync(
      path.join(directory, `candidate-${kind}.json`),
      JSON.stringify(report, null, 2) + "\n",
    );
  save();
  for (
    let offset = 0;
    offset < files.length;
    offset += kind === "node" ? 10 : 1
  ) {
    const group = files.slice(offset, offset + (kind === "node" ? 10 : 1));
    const args =
      kind === "node" ? ["--test", "--test-concurrency=2", ...group] : group;
    const outcome = childOutcome(
      spawn(process.execPath, args, {
        cwd,
        env: childEnv,
        stdio: "inherit",
        timeout: kind === "node" ? 300000 : 180000,
      }),
    );
    report.commands.push({ executable: process.execPath, args, ...outcome });
    if (outcome.exitCode === 0) report.completedFiles.push(...group);
    report.uncompletedFiles = files.filter(
      (file) => !report.completedFiles.includes(file),
    );
    report.exitCode = outcome.exitCode;
    save();
    if (outcome.exitCode !== 0) return outcome.exitCode;
  }
  report.exitCode = 0;
  save();
  return 0;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  try {
    const mode = process.argv[2];
    if (
      ["--candidate-node", "--candidate-browser", "--candidate-plan"].includes(
        mode,
      )
    ) {
      const env = process.env;
      const selection = selectCandidateRegression({
        base: env.RELATED_BASE_SHA,
        head: env.RELATED_HEAD_SHA,
        kind: "pr",
      });
      if (mode === "--candidate-plan")
        saveCandidateSelection(selection, process.cwd(), env);
      else
        process.exitCode = runCandidateRegression({
          selection,
          kind: mode.slice("--candidate-".length),
        });
    } else {
      if (process.argv.length !== 2)
        throw new Error("Use RELATED_BASE_SHA and RELATED_HEAD_SHA");
      process.exitCode = runRelatedRegression();
    }
  } catch (error) {
    console.error("RELATED_REGRESSION_FAILED " + error.message);
    process.exitCode = 1;
  }
}
