import fs from "node:fs";
import path from "node:path";
import {createHash} from "node:crypto";
import {execFileSync, spawn} from "node:child_process";
import {createRequire} from "node:module";

const root = "/workspace/unnc-stage10-assets";
const app = path.join(root, "90-System/workbench");
const name = process.argv[2];
const commands = {
  tests: ["--test", "--test-reporter=tap", "--test-concurrency=1", "tests/stage10-legacy-assets-producer.mjs"],
  type: ["node_modules/typescript/bin/tsc", "--noEmit", "--incremental", "false"],
  lint: ["node_modules/eslint/bin/eslint.js", "cloud/production-legacy-assets-producer.ts", "tests/stage10-legacy-assets-producer.mjs"],
  format: ["node_modules/prettier/bin/prettier.cjs", "--check", "cloud/production-legacy-assets-producer.ts", "tests/stage10-legacy-assets-producer.mjs"],
};
if (!commands[name]) throw Error("Unknown bounded check");
const round = process.argv[3] ?? "initial";
if (!["initial", "final"].includes(round)) throw Error("Unknown proof round");
const prefix = "/tmp/stage10-legacy-assets-" + round + "-" + name;
const require = createRequire(path.join(app, "package.json"));
const wranglerRequire = createRequire(require.resolve("wrangler/package.json"));
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const file = (p) => ({path: p, realPath: fs.realpathSync(p), bytes: fs.statSync(p).size, sha256: digest(fs.readFileSync(p))});
const git = (...args) => execFileSync("git", args, {cwd: root, encoding: "utf8"}).trim();
const sourcePaths = ["cloud/production-legacy-assets-producer.ts", "cloud/production-backup-projection.ts", "tests/stage10-legacy-assets-producer.mjs", "cloud/production-backup.ts", "cloud/production-backup-adapters.ts", "tests/stage2-intake-storage-helper.mjs", "scripts/production-migration-ledger.mjs", "scripts/stage3-schema-plan.mjs", "cloud/intake/budget.ts", "cloud/learning/model-ledger.ts", "cloud/routine-fire.ts", "cloud/schema.sql", "cloud/migrations/0001-task-sync-and-practice-archives.sql", "cloud/migrations/0002-isolated-account-preview.sql", "cloud/migrations/0003-owner-task-content.sql", "cloud/migrations/0004-student-email.sql", "cloud/migrations/0005-password-reset.sql", "cloud/migrations/stage2-drafts/0006-stage2-identity-audit.sql", "cloud/migrations/stage2-drafts/0007-stage2-materials.sql", "cloud/migrations/stage2-drafts/0008-stage2-intake-sharing.sql", "cloud/migrations/stage3-drafts/0009-private-learning.sql", "cloud/migrations/stage3-drafts/0010-owner-material-lifecycle.sql", "cloud/migrations/stage3-drafts/0011-release-maintenance.sql", "lib/access/release-maintenance.ts", "lib/stage2-contracts.ts", "package.json", "package-lock.json", "tsconfig.json", "eslint.config.mjs", "../../AGENTS.md"];
function packageProof(r, pkg) {
  const p = r.resolve(pkg + "/package.json");
  const metadata = JSON.parse(fs.readFileSync(p, "utf8"));
  return {...file(p), version: metadata.version};
}
function snapshot() {
  const packages = ["zod", "miniflare", "wrangler", "typescript", "eslint", "prettier", "workerd"].map((p) => packageProof(require, p));
  packages.push(packageProof(wranglerRequire, "esbuild"));
  const esbuildPackage = wranglerRequire.resolve("esbuild/package.json");
  const esbuildRequire = createRequire(esbuildPackage);
  const nativeEsbuild = esbuildRequire.resolve("@esbuild/linux-x64/package.json");
  const workerdNative = require.resolve("@cloudflare/workerd-linux-64/package.json");
  return {
    recordedAtUtc: new Date().toISOString(), head: git("rev-parse", "HEAD"), tree: git("rev-parse", "HEAD^{tree}"), status: git("status", "--porcelain=v1"), node: process.version, nodeExecutable: file(process.execPath),
    sources: sourcePaths.map((p) => file(path.join(app, p))), packages,
    nativeAndModule: [file(path.join(path.dirname(nativeEsbuild), "bin/esbuild")), file(path.join(path.dirname(esbuildPackage), "lib/main.js")), file(path.join(path.dirname(workerdNative), "bin/workerd"))],
    installedLock: file(path.join(app, "node_modules/.package-lock.json")),
    environment: {CF_FETCH: "false", WRANGLER_SEND_METRICS: "false", WRANGLER_LOG: "false", NODE_TEST_CONTEXT: "removed before child", externalResources: "forbidden"},
  };
}
const before = snapshot();
fs.writeFileSync(prefix + "-before.json", JSON.stringify(before, null, 2) + "\n");
if (before.status !== "") throw Error("Formal check requires clean checkout");
const env = {...process.env, CF_FETCH: "false", WRANGLER_SEND_METRICS: "false", WRANGLER_LOG: "false"};
delete env.NODE_TEST_CONTEXT;
const stdout = fs.createWriteStream(prefix + "-stdout.log");
const stderr = fs.createWriteStream(prefix + "-stderr.log");
const combined = fs.createWriteStream(prefix + ".log");
const startedAtUtc = new Date().toISOString();
const start = performance.now();
const child = spawn(process.execPath, commands[name], {cwd: app, env, stdio: ["ignore", "pipe", "pipe"]});
child.stdout.on("data", (chunk) => {stdout.write(chunk); combined.write(chunk);});
child.stderr.on("data", (chunk) => {stderr.write(chunk); combined.write(chunk);});
let spawnError = null;
child.on("error", (e) => {spawnError = {name: e.name, code: e.code ?? null};});
const timer = setTimeout(() => child.kill("SIGTERM"), 240000);
const result = await new Promise((resolve) => child.on("close", (status, signal) => resolve({status, signal, spawnError})));
clearTimeout(timer);
await Promise.all([stdout, stderr, combined].map((s) => new Promise((resolve) => s.end(resolve))));
const finishedAtUtc = new Date().toISOString();
const after = snapshot();
fs.writeFileSync(prefix + "-after.json", JSON.stringify(after, null, 2) + "\n");
const output = fs.readFileSync(prefix + ".log", "utf8");
const counts = Object.fromEntries([...output.matchAll(/^# (tests|suites|pass|fail|cancelled|skipped|todo) (\d+)$/gm)].map((m) => [m[1], Number(m[2])]));
const stable = (a,b) => JSON.stringify(a) === JSON.stringify(b);
const proof = {name, command: [process.execPath, ...commands[name]], cwd: app, sourceRevision: before.head, startedAtUtc, finishedAtUtc, elapsedSeconds: (performance.now() - start) / 1000, child: result, counts, headAfter: after.head, cleanBefore: before.status === "", cleanAfter: after.status === "", sourcesUnchanged: stable(before.sources, after.sources), dependenciesUnchanged: stable(before.packages, after.packages) && stable(before.nativeAndModule, after.nativeAndModule) && stable(before.installedLock, after.installedLock), log: file(prefix + ".log"), before: file(prefix + "-before.json"), after: file(prefix + "-after.json")};
fs.writeFileSync(prefix + "-result.json", JSON.stringify(proof, null, 2) + "\n");
console.log(JSON.stringify(proof));
process.exitCode = result.status === 0 && result.signal === null && spawnError === null && proof.sourcesUnchanged && proof.dependenciesUnchanged && proof.cleanBefore && proof.cleanAfter && proof.sourceRevision === proof.headAfter ? 0 : 1;
