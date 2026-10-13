import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
const app = "/workspace/ai-cost-audit/90-System/workbench";
const out = "/tmp/stage7-ai-cost-restored-formal";
fs.mkdirSync(out, { recursive: true });
const hash = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const git = (args) => {
  const child = spawnSync("git", args, { cwd: app, encoding: "utf8" });
  if (child.status !== 0) throw Error(child.stderr);
  return child.stdout.trim();
};
const sourcePaths = ["cloud/intake/budget.ts", "cloud/intake/deepseek.ts", "cloud/intake/ledger.ts", "cloud/model-pricing.ts", "cloud/model-egress.ts", "cloud/grader.ts", "cloud/followups.ts", "cloud/learning/model.ts", "cloud/learning/budget-bridge.ts", "cloud/materials/question-evidence.ts", "lib/intake/validation.ts", "lib/learning/validation.ts", "harness/ai-acceptance/captures.mjs", "harness/ai-acceptance/checks.mjs", "harness/ai-acceptance/load-production.mjs", "harness/ai-acceptance/suite-data.mjs", "tests/stage7-ai-cost-seams.mjs", "tests/stage7-capture-binding.mjs", "tests/stage7-learning-usage-observation.mjs", "package-lock.json"];
const snapshot = () => Object.fromEntries(sourcePaths.map((name) => [name, hash(fs.readFileSync(path.join(app, name)))]));
const head = git(["rev-parse", "HEAD"]);
const cleanBefore = git(["status", "--porcelain"]) === "";
const before = snapshot();
const jobs = [
  ["seams", ["--test", "--test-reporter=tap", "--test-concurrency=1", "tests/stage7-ai-cost-seams.mjs"]],
  ["capture-regression", ["--test", "--test-reporter=tap", "--test-concurrency=1", "tests/stage7-capture-binding.mjs"]],
  ["learning-http", ["--test", "--test-reporter=tap", "--test-concurrency=1", "tests/stage7-learning-usage-observation.mjs"]],
  ["lint", ["node_modules/eslint/bin/eslint.js", "harness/ai-acceptance/captures.mjs", "tests/stage7-ai-cost-seams.mjs", "tests/stage7-capture-binding.mjs", "tests/stage7-learning-usage-observation.mjs"]],
  ["format", ["node_modules/prettier/bin/prettier.cjs", "--check", "tests/stage7-ai-cost-seams.mjs", "tests/stage7-capture-binding.mjs", "tests/stage7-learning-usage-observation.mjs"]],
];
const checks = [];
for (const [name, args] of jobs) {
  const child = spawnSync(process.execPath, args, { cwd: app, encoding: "utf8", timeout: 60000, maxBuffer: 4_000_000 });
  const stdout = child.stdout ?? "";
  const stderr = child.stderr ?? "";
  fs.writeFileSync(path.join(out, name + ".stdout.log"), stdout);
  fs.writeFileSync(path.join(out, name + ".stderr.log"), stderr);
  const count = (field) => Number(stdout.match(new RegExp("^# " + field + " (\\d+)$", "m"))?.[1] ?? NaN);
  checks.push({ name, command: [process.execPath, ...args], status: child.status, signal: child.signal, spawnError: child.error ? { code: child.error.code, message: child.error.message } : null, counts: ["seams", "capture-regression", "learning-http"].includes(name) ? Object.fromEntries(["tests", "pass", "fail", "skipped", "cancelled"].map((field) => [field, count(field)])) : null, stdoutSha256: hash(stdout), stderrSha256: hash(stderr) });
}
const require = createRequire(path.join(app, "package.json"));
const lock = JSON.parse(fs.readFileSync(path.join(app, "package-lock.json")));
const dependencies = ["zod", "miniflare", "wrangler", "esbuild", "eslint", "pdfjs-dist", "@noble/hashes", "prettier"].map((name) => {
  const file = path.join(app, "node_modules", name, "package.json");
  if (!fs.existsSync(file)) return { name, available: false, expected: lock.packages["node_modules/" + name]?.version };
  const p = JSON.parse(fs.readFileSync(file));
  return { name, available: true, version: p.version, expected: lock.packages["node_modules/" + name]?.version, metadataSha256: hash(fs.readFileSync(file)) };
});
const wranglerRequire = createRequire(require.resolve("wrangler/package.json"));
const esbuildPath = wranglerRequire.resolve("esbuild");
const esbuild = wranglerRequire("esbuild");
const after = snapshot();
const report = { schemaVersion: "unnc-stage7-ai-cost-formal-v1", executionHead: head, sourceCandidate: "4670e1d72f2a7ee6c6452e1d889c8d2b6c472b05", applicationRevision: "8fbc417a2677023458b413c7c09378c437a155d5", cleanBefore, cleanAfter: git(["status", "--porcelain"]) === "", sourceHashesBefore: before, sourceHashesAfter: after, sourcesStable: JSON.stringify(before) === JSON.stringify(after), node: { version: process.version, executableSha256: hash(fs.readFileSync(process.execPath)) }, dependencyMode: "isolated node_modules overlay; existing dependencies reused; lock-integrity-verified noble2.4.0 and prettier3.9.10 under /tmp; no npm ci or package scripts", dependencies, fixtureBundler: { version: esbuild.version, modulePath: esbuildPath, moduleSha256: hash(fs.readFileSync(esbuildPath)) }, checks, scope: { syntheticOnly: true, paidModelRequests: 0, productionObserved: false, productionWrites: 0, deployments: 0, officialPriceRequery: false, modelAcceptance: "not_run", fullHarness138Rerun: false, pricing11Rerun: false, fullApplicationHttpAccepted: false, scopedLearningHttpAccepted: true, identityPermissionAuditExpanded: false }, interpretation: ["Two seam tests are scoped to actual disposable D1 mixed-resource budget guard and synthetic legacy-grader observation. The latter confirms missing safety rejection; it is not safe-schema acceptance.", "Six regression tests verify the harness-only OCR byte/text fix; successful verdicts remain coordinator_capture_unverified and dispatchVerified false.", "Two actual disposable D1 learning HTTP checks verify response loss, shared pool holds, missing-usage successful content with durable unknown reservation, and same-operation replay without resend. This behavior is conservative accounting, not an established defect. Formatting checks the three new/updated test files; captures retains preexisting harness style excluded from the repository formatting glob."] };
fs.writeFileSync(path.join(out, "formal-result.json"), JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify({ executionHead: head, cleanBefore, cleanAfter: report.cleanAfter, sourcesStable: report.sourcesStable, checks: checks.map(({ name, status, signal, counts }) => ({ name, status, signal, counts })), missingDependencies: dependencies.filter((d) => !d.available).map((d) => d.name) }, null, 2));
