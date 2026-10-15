// New producer/provider joint acceptance only; never imports registered old tests.
// Disposable localhost R2 and SQLite service state are synthetic, not production supply.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { jointFixture } from "./phase12-legacy-provider-joint-helper.mjs";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(
  path.join(os.tmpdir(), "unnc-phase12-joint-build-"),
);
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents: [
      'export * from "./cloud/production-backup.ts";',
      'export * from "./cloud/production-legacy-assets-producer.ts";',
      'export * from "./cloud/production-legacy-assets-providers.ts";',
    ].join("\n"),
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "joint.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const api = await import(pathToFileURL(path.join(temp, "joint.mjs")));
const capture = (f, instance) =>
  instance.producer.withSession(f.request, (port) =>
    port.capture(f.request.snapshotSha256),
  );
const code = (expected) => (error) => {
  assert.equal(error.code, expected);
  return true;
};

async function actualTargets(f) {
  const entries = [];
  let cursor;
  do {
    const page = await f.targetBucket.list({
      prefix: "assets/",
      limit: 1,
      ...(cursor ? { cursor } : {}),
    });
    for (const object of page.objects) {
      const stored = await f.targetBucket.get(object.key);
      assert.ok(stored);
      const bytes = new Uint8Array(await stored.arrayBuffer());
      assert.equal(bytes.byteLength, object.size);
      entries.push({
        key: object.key,
        sha256: f.hash(bytes),
        bytes: bytes.byteLength,
      });
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return entries.sort((a, b) => a.key.localeCompare(b.key));
}
async function assertActualArchive(f, result) {
  assert.equal(result.artifactRef, f.scope.artifactRef);
  assert.equal(result.manifest.revision, f.sourceArchive.version);
  assert.equal(result.manifest.sourceResourceId, f.scope.source.resourceId);
  assert.equal(result.manifest.targetResourceId, f.scope.target.resourceId);
  assert.deepEqual(result.manifest.entries, f.sourceArchive.entries);
  for (const entry of f.sourceArchive.objects) {
    const source = await f.sourceBucket.get(entry.key);
    const target = await f.targetBucket.get("assets/" + entry.key);
    assert.ok(source);
    assert.ok(target);
    const sourceBytes = new Uint8Array(await source.arrayBuffer());
    const targetBytes = new Uint8Array(await target.arrayBuffer());
    assert.deepEqual(sourceBytes, entry.bytes);
    assert.deepEqual(targetBytes, entry.bytes);
    assert.equal(f.hash(sourceBytes), f.hash(targetBytes));
  }
  assert.deepEqual(
    await actualTargets(f),
    f.sourceArchive.entries
      .map((e) => ({ ...e, key: "assets/" + e.key }))
      .sort((a, b) => a.key.localeCompare(b.key)),
  );
}
async function persistentRecords(f, instance) {
  const journal = await instance.ports.persistence.read(f.request.operationId);
  const owner = await instance.ports.persistence.readArtifactOwner(
    f.scope.artifactRef,
  );
  const artifact = await instance.ports.repository.read(f.scope.artifactRef);
  assert.ok(journal);
  assert.ok(owner);
  assert.ok(artifact);
  assert.equal(f.decode(journal).phase, "complete");
  assert.equal(f.decode(owner).phase, "complete");
  assert.equal(f.decode(owner).operationId, f.request.operationId);
  assert.equal(f.decode(owner).scopeHash, f.scopeHash);
  assert.deepEqual(f.decode(journal).artifact, artifact.metadata);
  assert.equal(f.hash(artifact.ciphertext), artifact.metadata.ciphertextSha256);
  const rawJournal = await f.sourceBucket.get(f.physicalOperation());
  const rawOwner = await f.sourceBucket.get(f.physicalOwner());
  const rawArtifact = await f.sourceBucket.get(f.scope.artifactRef);
  assert.ok(rawJournal);
  assert.ok(rawOwner);
  assert.ok(rawArtifact);
  assert.deepEqual(new Uint8Array(await rawJournal.arrayBuffer()), journal);
  assert.deepEqual(new Uint8Array(await rawOwner.arrayBuffer()), owner);
  assert.deepEqual(
    new Uint8Array(await rawArtifact.arrayBuffer()),
    artifact.ciphertext,
  );
  return { journal, owner, artifact };
}
function mutationCounts(f) {
  return {
    seal: f.counters.seal,
    artifactPuts: f.counters.artifactPuts,
    targetPuts: f.counters.targetPuts,
    journalPuts: f.counters.journalPuts,
    ownerPuts: f.counters.ownerPuts,
    commits: f.counters.commits,
  };
}

test(
  "actual producer captures through new R2/key/native ports and cold-reopens persisted bytes without a write",
  { timeout: 30000 },
  async (t) => {
    const f = await jointFixture(t, api);
    const first = f.createProducer();
    const result = await capture(f, first);
    await assertActualArchive(f, result);
    const persisted = await persistentRecords(f, first);
    assert.equal(f.counters.seal, 1);
    assert.equal(f.counters.artifactPuts, 1);
    assert.equal(f.counters.targetPuts, f.sourceArchive.objects.length);
    const writes = mutationCounts(f),
      opens = f.counters.open;
    const reopened = f.createProducer();
    assert.notEqual(reopened.producer, first.producer);
    assert.notEqual(reopened.ports.persistence, first.ports.persistence);
    assert.notEqual(reopened.ports.repository, first.ports.repository);
    assert.notEqual(reopened.ports.crypto, first.ports.crypto);
    assert.notEqual(reopened.ports.consistency, first.ports.consistency);
    assert.notEqual(reopened.ports.source, first.ports.source);
    assert.notEqual(reopened.ports.target, first.ports.target);
    assert.deepEqual(await capture(f, reopened), result);
    assert.deepEqual(await persistentRecords(f, reopened), persisted);
    assert.deepEqual(mutationCounts(f), writes);
    assert.ok(
      f.counters.open > opens,
      "cold reopen must decrypt the actually persisted artifact",
    );
    await assertActualArchive(f, result);
    assert.equal(f.sql.prepare("SELECT COUNT(*) AS n FROM lease").get().n, 0);
    assert.equal(
      f.sql
        .prepare("SELECT COUNT(*) AS n FROM mutations WHERE status='pending'")
        .get().n,
      0,
    );
  },
);

test(
  "producer resolves lost final native receipt from durable readback and cold reopen never repeats it",
  { timeout: 30000 },
  async (t) => {
    const f = await jointFixture(t, api);
    f.flags.lostFinalReceipt = true;
    const first = f.createProducer();
    const result = await capture(f, first);
    await assertActualArchive(f, result);
    const persisted = await persistentRecords(f, first);
    assert.equal(f.counters.lostFinalReceipts, 1);
    assert.ok(f.counters.receiptReads >= 1);
    assert.ok(f.counters.reconciles >= 1);
    const writes = mutationCounts(f);
    const reopened = f.createProducer();
    assert.deepEqual(await capture(f, reopened), result);
    assert.deepEqual(await persistentRecords(f, reopened), persisted);
    assert.deepEqual(mutationCounts(f), writes);
    assert.equal(f.counters.artifactPuts, 1);
    assert.equal(f.counters.targetPuts, f.sourceArchive.objects.length);
    assert.equal(f.counters.ownerPuts, 2);
  },
);

test(
  "new producer refuses corrupt completed target without resealing, rewriting owner or repairing storage",
  { timeout: 30000 },
  async (t) => {
    const f = await jointFixture(t, api);
    const first = f.createProducer();
    await capture(f, first);
    const persisted = await persistentRecords(f, first);
    const entry = f.sourceArchive.objects[0],
      bad = new Uint8Array([99, 0, 3]);
    await f.targetBucket.put("assets/" + entry.key, bad, {
      httpMetadata: { cacheControl: "private, no-store" },
    });
    const writes = mutationCounts(f);
    const reopened = f.createProducer();
    await assert.rejects(capture(f, reopened), code("TARGET_NOT_EMPTY"));
    assert.deepEqual(mutationCounts(f), writes);
    assert.deepEqual(await persistentRecords(f, reopened), persisted);
    const target = await f.targetBucket.get("assets/" + entry.key);
    assert.deepEqual(new Uint8Array(await target.arrayBuffer()), bad);
    assert.equal(
      f.sql
        .prepare("SELECT COUNT(*) AS n FROM mutations WHERE status='pending'")
        .get().n,
      0,
    );
  },
);
