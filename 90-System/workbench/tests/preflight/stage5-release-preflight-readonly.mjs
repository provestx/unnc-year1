import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import {
  PINNED_SOURCE,
  REVIEW_FILES,
} from "../../scripts/stage5-release-preflight-readonly.mjs";

const app = fileURLToPath(new URL("../..", import.meta.url));
const repo = new URL("../../../..", import.meta.url);
const manifestUrl = new URL(
  "../../docs/evidence/stage5-release-preflight-20261013.json",
  import.meta.url,
);
const manifest = JSON.parse(fs.readFileSync(manifestUrl, "utf8"));
const hashes = (root = repo) =>
  REVIEW_FILES.map((relative) =>
    createHash("sha256")
      .update(fs.readFileSync(new URL(relative, root)))
      .digest("hex"),
  );

// Only the 40 reviewed public source files, the unchanged reader and its
// historical metadata are copied. The gitdir pointer permits read-only git
// show; no index/worktree operation, credential or production reader is used.
async function pinnedFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-pinned-preflight-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const gitdir = execFileSync("git", ["rev-parse", "--absolute-git-dir"], {
    cwd: fileURLToPath(repo),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 5000,
  }).trim();
  fs.writeFileSync(path.join(root, ".git"), "gitdir: " + gitdir + "\n");
  for (const relative of REVIEW_FILES) {
    const bytes = execFileSync(
      "git",
      ["show", PINNED_SOURCE + ":" + relative],
      {
        cwd: fileURLToPath(repo),
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 5000,
        maxBuffer: 4 * 1024 * 1024,
      },
    );
    const target = path.join(root, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes);
  }
  const fixtureApp = path.join(root, "90-System/workbench");
  const reader = path.join(
    fixtureApp,
    "scripts/stage5-release-preflight-readonly.mjs",
  );
  fs.copyFileSync(
    path.join(app, "scripts/stage5-release-preflight-readonly.mjs"),
    reader,
  );
  const fixtureManifest = path.join(
    fixtureApp,
    "docs/evidence/stage5-release-preflight-20261013.json",
  );
  fs.mkdirSync(path.dirname(fixtureManifest), { recursive: true });
  fs.copyFileSync(manifestUrl, fixtureManifest);
  const loadedReader = await import(pathToFileURL(reader).href);
  return {
    app: fixtureApp,
    repo: pathToFileURL(root + path.sep),
    verifyPreflight: loadedReader.verifyPreflight,
  };
}

test("CLI verifies pinned metadata while retaining blockers and making no review-file changes", async (t) => {
  const fixture = await pinnedFixture(t);
  const before = hashes();
  const pinnedBefore = hashes(fixture.repo);
  const child = spawnSync(
    process.execPath,
    [
      "scripts/stage5-release-preflight-readonly.mjs",
      "--source",
      PINNED_SOURCE,
    ],
    { cwd: fixture.app, encoding: "utf8", timeout: 15000 },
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
  assert.deepEqual(hashes(fixture.repo), pinnedBefore);
  assert.deepEqual(hashes(), before);
});

test("current CLI rejects development source drift without changing review files", () => {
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
  assert.equal(child.status, 2);
  assert.equal(child.stdout, "");
  assert.match(child.stderr, /Review source drift/);
  assert.deepEqual(hashes(), before);
});

test("unknown SHA cannot substitute another review", async (t) => {
  const { verifyPreflight } = await pinnedFixture(t);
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

test("review snapshot cannot promote itself to a production release", async (t) => {
  const { verifyPreflight } = await pinnedFixture(t);
  const changed = structuredClone(manifest);
  changed.releaseReady = true;
  assert.throws(() => verifyPreflight(changed, PINNED_SOURCE), /boundary/);
});

test("omitting a known blocker fails closed", async (t) => {
  const { verifyPreflight } = await pinnedFixture(t);
  const changed = structuredClone(manifest);
  changed.blockers.pop();
  assert.throws(
    () => verifyPreflight(changed, PINNED_SOURCE),
    /release blockers/,
  );
});

test("fabricated source digest cannot replace pinned Git bytes", async (t) => {
  const { verifyPreflight } = await pinnedFixture(t);
  const changed = structuredClone(manifest);
  changed.sources[0].sha256 = "0".repeat(64);
  assert.throws(() => verifyPreflight(changed, PINNED_SOURCE), /source drift/);
});

test("non-allowlisted credential paths are rejected before source reads", async (t) => {
  const { verifyPreflight } = await pinnedFixture(t);
  const changed = structuredClone(manifest);
  changed.sources[0].path = "90-System/workbench/.env";
  assert.throws(() => verifyPreflight(changed, PINNED_SOURCE), /file coverage/);
});

test("missing source coverage fails closed", async (t) => {
  const { verifyPreflight } = await pinnedFixture(t);
  const changed = structuredClone(manifest);
  changed.sources.pop();
  assert.throws(() => verifyPreflight(changed, PINNED_SOURCE), /file coverage/);
});
