import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const root = process.env.UNNC_WORKER_PACKAGE_DIR;
const paidWorkerGzipLimit = 10 * 1024 * 1024;

function workerScripts(dir) {
  const found = [];
  for (const name of fs.readdirSync(dir, { recursive: true })) {
    const file = path.join(dir, name);
    if (!fs.statSync(file).isFile()) continue;
    if (!/\.(js|mjs)$/.test(file)) continue;
    found.push(file);
  }
  return found;
}

test("wrangler dry-run Worker package keeps Adobe CMap LICENSE within paid size", (t) => {
  if (!root) {
    t.skip("set UNNC_WORKER_PACKAGE_DIR to the wrangler --outdir bundle");
    return;
  }
  assert.equal(fs.existsSync(root), true);
  const scripts = workerScripts(root);
  assert.ok(scripts.length > 0);
  const workerMain = scripts.filter(
    (file) => !file.split(path.sep).includes("ssr"),
  );
  const withLicense = workerMain.filter((file) => {
    const text = fs.readFileSync(file, "utf8");
    return (
      text.includes("Adobe Systems Incorporated") &&
      text.includes("Redistributions in binary form must reproduce")
    );
  });
  assert.ok(
    withLicense.length > 0,
    "wrangler Worker modules dropped Adobe CMap LICENSE",
  );
  let largestGzip = 0;
  let largestRaw = 0;
  const parts = [];
  for (const file of scripts) {
    const bytes = fs.readFileSync(file);
    parts.push(bytes);
    const raw = bytes.length;
    const gzip = zlib.gzipSync(bytes).length;
    if (gzip > largestGzip) largestGzip = gzip;
    if (raw > largestRaw) largestRaw = raw;
  }
  const combinedRaw = parts.reduce((sum, bytes) => sum + bytes.length, 0);
  const combinedGzip = zlib.gzipSync(Buffer.concat(parts)).length;
  assert.ok(combinedGzip <= paidWorkerGzipLimit);
  fs.writeFileSync(
    path.join(root, "unnc-worker-package-report.json"),
    JSON.stringify(
      {
        scripts: scripts.length,
        workerMain: workerMain.length,
        licenseScripts: withLicense.map((file) => path.relative(root, file)),
        largestRaw,
        largestGzip,
        combinedRaw,
        combinedGzip,
        paidWorkerGzipLimit,
      },
      null,
      2,
    ),
  );
});
