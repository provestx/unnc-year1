import assert from "node:assert/strict";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  PINNED_SOURCE,
  REVIEW_FILES,
  verifyPreflight,
} from "../../scripts/stage5-release-preflight-readonly.mjs";

const app = fileURLToPath(new URL("../..", import.meta.url));
const repo = new URL("../../../..", import.meta.url);
const manifestUrl = new URL(
  "../../docs/evidence/stage5-release-preflight-20261013.json",
  import.meta.url,
);
const manifest = JSON.parse(fs.readFileSync(manifestUrl, "utf8"));
const hashes = () =>
  REVIEW_FILES.map((relative) =>
    createHash("sha256")
      .update(fs.readFileSync(new URL(relative, repo)))
      .digest("hex"),
  );

test("CLI verifies pinned metadata while retaining blockers and making no review-file changes", () => {
  const before = hashes();
  const child = spawnSync(
    process.execPath,
    [
      "scripts/stage5-release-preflight-readonly.mjs",
      "--source",
      PINNED_SOURCE,
    ],
    { cwd: app, encoding: "utf8", timeout: 15000 },
  );
  assert.equal(child.error, undefined);
  assert.equal(child.signal, null);
  assert.equal(child.status, 75);
  assert.equal(child.stderr, "");
  const result = JSON.parse(child.stdout);
  assert.equal(result.metadataVerified, true);
  assert.equal(result.sourceFilesVerified, 40);
  assert.equal(result.releaseReady, false);
  assert.equal(result.productionExecution, false);
  assert.equal(result.remoteSnapshotRefreshed, false);
  assert.equal(result.runtimeTestsExecuted, false);
  assert.equal(result.blockers.length, 6);
  assert.deepEqual(hashes(), before);
});

test("unknown SHA cannot substitute another review", () => {
  assert.throws(
    () => verifyPreflight(manifest, "0".repeat(40)),
    /exact pinned source SHA/,
  );
});

test("execution flags have no CLI path", () => {
  const child = spawnSync(
    process.execPath,
    ["scripts/stage5-release-preflight-readonly.mjs", "--execute"],
    { cwd: app, encoding: "utf8", timeout: 5000 },
  );
  assert.equal(child.error, undefined);
  assert.equal(child.signal, null);
  assert.equal(child.status, 2);
  assert.equal(child.stdout, "");
  assert.match(child.stderr, /Usage:/);
});

test("review snapshot cannot promote itself to a production release", () => {
  const changed = structuredClone(manifest);
  changed.releaseReady = true;
  assert.throws(() => verifyPreflight(changed, PINNED_SOURCE), /boundary/);
});

test("omitting a known blocker fails closed", () => {
  const changed = structuredClone(manifest);
  changed.blockers.pop();
  assert.throws(
    () => verifyPreflight(changed, PINNED_SOURCE),
    /release blockers/,
  );
});

test("fabricated source digest cannot replace pinned Git bytes", () => {
  const changed = structuredClone(manifest);
  changed.sources[0].sha256 = "0".repeat(64);
  assert.throws(() => verifyPreflight(changed, PINNED_SOURCE), /source drift/);
});

test("non-allowlisted credential paths are rejected before source reads", () => {
  const changed = structuredClone(manifest);
  changed.sources[0].path = "90-System/workbench/.env";
  assert.throws(() => verifyPreflight(changed, PINNED_SOURCE), /file coverage/);
});

test("missing source coverage fails closed", () => {
  const changed = structuredClone(manifest);
  changed.sources.pop();
  assert.throws(() => verifyPreflight(changed, PINNED_SOURCE), /file coverage/);
});
