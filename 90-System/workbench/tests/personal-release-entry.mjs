import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { createReviewedPersonalReleaseProvider } from "../scripts/personal-release-provider.mjs";
import { createRetainedPersonalPublication } from "../scripts/personal-release-publication.mjs";
import { runReviewedPersonalRelease } from "../scripts/personal-release-orchestration.mjs";
import { publishPersonalMaterialsRelease } from "../scripts/release-1-1.mjs";
const hash = (v) => createHash("sha256").update(v).digest("hex");
test("formal personal entry retains the existing dispatch-on-main guard before resource access", async () => {
  const previous = process.env.GITHUB_EVENT_NAME;
  process.env.GITHUB_EVENT_NAME = "push";
  try {
    await assert.rejects(
      publishPersonalMaterialsRelease(),
      /user-dispatched workflow on main/,
    );
  } finally {
    if (previous === undefined) delete process.env.GITHUB_EVENT_NAME;
    else process.env.GITHUB_EVENT_NAME = previous;
  }
});
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "personal-entry-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const dir of [
    "dist/server",
    "dist/client",
    "outputs/release-build/regression",
  ])
    fs.mkdirSync(path.join(root, dir), { recursive: true });
  const files = {
    "dist/server/index.js": "SYNTHETIC_SERVER",
    "dist/client/index.html": "SYNTHETIC_CLIENT",
    "dist/server/wrangler.json": JSON.stringify({
      main: "index.js",
      assets: { directory: "../client" },
    }),
    "package-lock.json": "{}",
    "outputs/release-build/workbench-build.tar.gz": "SYNTHETIC_TESTED_ARCHIVE",
  };
  for (const [name, bytes] of Object.entries(files))
    fs.writeFileSync(path.join(root, name), bytes);
  const binding = {
    sourceRevision: "a".repeat(40),
    sourceTree: "b".repeat(40),
    artifactSha256: hash(files["outputs/release-build/workbench-build.tar.gz"]),
    runId: "123-1",
    resourceIds: {
      database: "synthetic:source",
      restoreDatabase: "synthetic:target",
    },
  };
  fs.writeFileSync(
    path.join(root, "outputs/release-build/regression/build.json"),
    JSON.stringify({
      actualCheckout: binding.sourceRevision,
      githubSha: binding.sourceRevision,
      gitTree: binding.sourceTree,
      packageLockSha256: hash("{}"),
      buildHashes: Object.fromEntries(
        Object.entries(files)
          .filter(([n]) => n.startsWith("dist/"))
          .map(([n, b]) => [n, hash(b)]),
      ),
    }),
  );
  const calls = [],
    runtime = {
      assertResources: async () => calls.push("resources"),
      verifySource: async () => ({
        sha: binding.sourceRevision,
        tree: binding.sourceTree,
        validationScope: "targeted-main",
        runId: 1,
        artifactId: 2,
        artifactSha256: binding.artifactSha256,
        buildEvidenceSha256: hash(
          fs.readFileSync(
            path.join(root, "outputs/release-build/regression/build.json"),
          ),
        ),
      }),
      backupOperationId: crypto.randomUUID(),
      backup: {
        captureAndRestore: async () => {
          calls.push("capture");
          throw Error("not available in quick test");
        },
        verify: async () => {},
      },
      readMaintenance: async () => ({ enabled: false }),
      freeze: async () => {
        calls.push("freeze");
        throw Error("not available");
      },
      assertFrozen: async () => {},
      prepareMigration: async () => {},
      deploy: async () => {},
      verifyPublished: async () => {},
      restoreMaintenance: async () => {},
      retainFailure: async () => ({ closed: false }),
    };
  return { root, binding, runtime, calls };
}
test("formal provider reuses exact tested build and archive, requires validated CI and explicit resources", async (t) => {
  const f = fixture(t),
    p = createReviewedPersonalReleaseProvider(f);
  assert.deepEqual(await p.verifyCandidate(f.binding), {
    sourceRevision: f.binding.sourceRevision,
    sourceTree: f.binding.sourceTree,
    artifactSha256: f.binding.artifactSha256,
  });
  fs.writeFileSync(path.join(f.root, "dist/server/index.js"), "CHANGED");
  await assert.rejects(p.verifyCandidate(f.binding));
  assert.throws(() => createReviewedPersonalReleaseProvider({}));
  assert.deepEqual(f.calls, ["resources", "resources"]);
});
test("wrong archive or unvalidated source stops before maintenance and protected capture", async (t) => {
  const f = fixture(t);
  f.runtime.verifySource = async () => ({
    sha: f.binding.sourceRevision,
    tree: f.binding.sourceTree,
    validationScope: "unvalidated",
    runId: 1,
    artifactId: 2,
  });
  const p = createReviewedPersonalReleaseProvider(f);
  await assert.rejects(
    runReviewedPersonalRelease({ ...f.binding, provider: p }),
  );
  assert.equal(f.calls.includes("freeze"), false);
  assert.equal(f.calls.includes("capture"), false);
  const badCI = fixture(t);
  badCI.runtime.verifySource = async () => ({
    sha: badCI.binding.sourceRevision,
    tree: badCI.binding.sourceTree,
    validationScope: "full",
    runId: 1,
    artifactId: 2,
    artifactSha256: "0".repeat(64),
    buildEvidenceSha256: "0".repeat(64),
  });
  await assert.rejects(
    createReviewedPersonalReleaseProvider(badCI).verifyCandidate(badCI.binding),
  );
  const g = fixture(t);
  fs.writeFileSync(
    path.join(g.root, "outputs/release-build/workbench-build.tar.gz"),
    "CHANGED",
  );
  await assert.rejects(
    createReviewedPersonalReleaseProvider(g).verifyCandidate(g.binding),
  );
});
test("retained publication confirms a lost selection ACK by GET and never repeats upload/select", async (t) => {
  const f = fixture(t);
  let active = "old",
    uploads = 0,
    selects = 0,
    smokes = 0;
  const binding = {
      ...f.binding,
    },
    freeze = { closedEpoch: { revision: "closed" } };
  const p = createRetainedPersonalPublication({
    assertFrozen: async () => {},
    assertSource: createReviewedPersonalReleaseProvider(f).verifyCandidate,
    root: f.root,
    readActive: async () => ({ id: active }),
    upload: async ({ configPath }) => {
      uploads++;
      assert.notEqual(
        path.dirname(path.dirname(path.dirname(configPath))),
        f.root,
      );
      fs.writeFileSync(configPath, "SERIALIZER_CHANGED_ITS_COPY");
      return "candidate";
    },
    select: async () => {
      selects++;
      active = "candidate";
      throw Error("lost ACK");
    },
    readPublic: async () => ({ commit: binding.sourceRevision }),
    readOnlySmoke: async () => smokes++,
  });
  const deployment = await p.deploy({
    binding,
    freeze,
    receipt: { migrationId: "0013", closedRevision: "closed" },
  });
  assert.equal(uploads, 1);
  assert.equal(selects, 1);
  assert.equal(
    (await p.verifyPublished({ binding, freeze, deployment })).readOnly,
    true,
  );
  assert.equal(smokes, 1);
});
test("unknown traffic selection or missing migration receipt never reopens or repeats", async (t) => {
  const f = fixture(t);
  let uploads = 0,
    selects = 0;
  const p = createRetainedPersonalPublication({
    assertFrozen: async () => {},
    assertSource: async () => {},
    root: f.root,
    readActive: async () => ({ id: "old" }),
    upload: async () => {
      uploads++;
      return "candidate";
    },
    select: async () => {
      selects++;
      throw Error("unknown");
    },
  });
  await assert.rejects(p.deploy({ binding: {}, freeze: {}, receipt: {} }));
  assert.equal(uploads, 0);
  await assert.rejects(
    p.deploy({
      binding: f.binding,
      freeze: { closedEpoch: { revision: "x" } },
      receipt: { migrationId: "0013", closedRevision: "x" },
    }),
  );
  assert.equal(uploads, 1);
  assert.equal(selects, 1);
});
