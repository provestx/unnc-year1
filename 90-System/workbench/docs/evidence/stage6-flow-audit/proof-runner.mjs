import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
const [cwd, output, name, ...args] = process.argv.slice(2);
fs.mkdirSync(output, { recursive: true });
const git = (...args) =>
  spawnSync("git", args, { cwd, encoding: "utf8" }).stdout.trim();
const sha = (file) =>
  crypto
    .createHash("sha256")
    .update(fs.readFileSync(path.join(cwd, file)))
    .digest("hex");
const sources = [
  "lib/intake/client.ts",
  "tests/stage6-flow-confirmation-rejection.mjs",
  "lib/stage2-contracts.ts",
  "cloud/intake/service.ts",
  "cloud/intake/repository.ts",
  "lib/intake/validation.ts",
  "package-lock.json",
  "node_modules/.package-lock.json",
];
const snapshot = () => ({
  head: git("rev-parse", "HEAD"),
  status: git("status", "--porcelain=v1"),
  sources: Object.fromEntries(
    sources
      .filter((f) => fs.existsSync(path.join(cwd, f)))
      .map((f) => [f, sha(f)]),
  ),
});
const before = snapshot();
const startedAt = new Date().toISOString();
const child = spawnSync(process.execPath, args, {
  cwd,
  encoding: "utf8",
  maxBuffer: 32 * 1024 * 1024,
  env: {
    ...process.env,
    CLOUDFLARE_CF_FETCH_ENABLED: "false",
    WRANGLER_SEND_METRICS: "false",
    WRANGLER_WRITE_LOGS: "false",
  },
});
const stdout = child.stdout ?? "",
  stderr = child.stderr ?? "";
fs.writeFileSync(path.join(output, name + ".stdout.log"), stdout);
fs.writeFileSync(path.join(output, name + ".stderr.log"), stderr);
const report = {
  name,
  startedAt,
  endedAt: new Date().toISOString(),
  command: [process.execPath, ...args],
  cwd,
  node: process.version,
  before,
  after: snapshot(),
  status: child.status,
  signal: child.signal,
  error: child.error ? String(child.error) : null,
  tap: Object.fromEntries(
    ["tests", "pass", "fail", "cancelled", "skipped"].map((k) => [
      k,
      Number(stdout.match(new RegExp("^# " + k + " ([0-9]+)$", "m"))?.[1] ?? 0),
    ]),
  ),
  note: "stdout and stderr captured separately; no interleaved order claimed",
};
fs.writeFileSync(
  path.join(output, name + ".json"),
  JSON.stringify(report, null, 2) + "\n",
);
console.log(
  JSON.stringify({
    name,
    status: report.status,
    signal: report.signal,
    tap: report.tap,
    head: before.head,
    cleanBefore: before.status === "",
    cleanAfter: report.after.status === "",
  }),
);
process.exitCode = child.status ?? 1;
