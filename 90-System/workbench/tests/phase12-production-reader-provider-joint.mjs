// Actual production reader API + actual producer/new provider ports; synthetic local storage only.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { productionReaderJointFixture } from "./phase12-production-reader-provider-joint-helper.mjs";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(
  path.join(os.tmpdir(), "unnc-production-reader-joint-"),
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
      'export * from "./cloud/production-legacy-assets-reader.ts";',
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

test(
  "actual UUID-version production reader and pinned upload inventory feed the full producer/provider capture",
  { timeout: 45000 },
  async (t) => {
    const f = await productionReaderJointFixture(t, api);
    assert.match(
      f.scope.source.version,
      /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/,
    );
    assert.notEqual(f.sourceArchive.byteSha256, f.scope.source.version);
    const entries = [];
    let cursor;
    do {
      const page = await f.sourceBucket.list({
        prefix: "original/",
        limit: 1,
        ...(cursor ? { cursor } : {}),
      });
      for (const object of page.objects) {
        const actual = await f.sourceBucket.get(object.key);
        assert.ok(actual);
        const bytes = new Uint8Array(await actual.arrayBuffer());
        entries.push({
          key: object.key,
          bytes: bytes.byteLength,
          sha256: f.hash(bytes),
        });
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    entries.sort((a, b) => a.key.localeCompare(b.key));
    assert.deepEqual(entries, f.sourceArchive.entries);
    const inventory = {
      format: "unnc-upload-inventory-sha256-v1",
      sourceResourceId: f.scope.source.resourceId,
      versionId: f.scope.source.version,
      namespacePrefix: "original/",
      entries,
    };
    const archiveBytes = f.encode(inventory),
      archiveSha = f.hash(archiveBytes),
      archiveRef = `inventories/${f.scope.source.version}.json`;
    await f.sourceBucket.put(archiveRef, archiveBytes, {
      httpMetadata: {
        contentType: "application/json",
        cacheControl: "private, no-store",
      },
    });
    let archiveReads = 0,
      fetches = 0,
      versionReads = 0;
    const fetcher = {
      async fetch(request) {
        fetches++;
        const url = new URL(request.url);
        assert.equal(url.origin, "https://legacy-assets.invalid");
        assert.equal(request.method, "GET");
        assert.equal(request.redirect, "error");
        assert.equal(request.headers.get("Accept-Encoding"), "identity");
        const key = url.pathname
          .slice(1)
          .split("/")
          .map(decodeURIComponent)
          .join("/");
        assert.ok(entries.some((entry) => entry.key === key));
        const object = await f.sourceBucket.get(key);
        assert.ok(object);
        const bytes = new Uint8Array(await object.arrayBuffer());
        return new Response(bytes, {
          status: 200,
          headers: {
            "Content-Length": String(bytes.byteLength),
            "Content-Type": "application/octet-stream",
          },
        });
      },
    };
    const reader = api.createProductionLegacyAssetsReader({
      identity: {
        resourceId: f.scope.source.resourceId,
        handle: fetcher,
        namespace: f.scope.source.namespace,
      },
      versionId: f.scope.source.version,
      namespacePrefix: "original/",
      versionedAssets: {
        fetcher,
        async version() {
          versionReads++;
          return f.scope.source.version;
        },
      },
      inventory: {
        async readArchive(ref, signal) {
          archiveReads++;
          assert.equal(ref, archiveRef);
          assert.equal(signal.aborted, false);
          const object = await f.sourceBucket.get(ref);
          return object ? new Uint8Array(await object.arrayBuffer()) : null;
        },
      },
      archiveRef,
      expectedArchiveSha256: archiveSha,
      limits: {
        maxArchiveBytes: 8192,
        maxObjects: 8,
        maxObjectBytes: 2048,
        maxTotalBytes: 4096,
        timeoutMs: 3000,
        maxOperationMs: 10000,
      },
    });
    assert.equal(await reader.version(), f.scope.source.version);
    assert.deepEqual(await reader.list(), entries);
    const ports = f.createPorts();
    const producer = api.createProductionLegacyAssetsProducer({
      ...ports,
      source: reader,
      sourceVersion: f.scope.source.version,
      targetVersion: f.scope.target.version,
      epoch: async () => f.epoch,
      artifactRef: f.scope.artifactRef,
      limits: f.limits,
      additionalResources: [],
    });
    const result = await producer.withSession(f.request, (port) =>
      port.capture(f.request.snapshotSha256),
    );
    assert.equal(result.manifest.revision, f.scope.source.version);
    assert.deepEqual(result.manifest.entries, entries);
    assert.equal(result.manifest.sourceResourceId, reader.identity.resourceId);
    assert.equal(result.manifest.targetResourceId, f.scope.target.resourceId);
    const journal = await ports.persistence.read(f.request.operationId),
      owner = await ports.persistence.readArtifactOwner(f.scope.artifactRef),
      artifact = await ports.repository.read(f.scope.artifactRef);
    assert.equal(f.decode(journal).phase, "complete");
    assert.equal(f.decode(owner).phase, "complete");
    assert.deepEqual(f.decode(journal).artifact, artifact.metadata);
    assert.equal(
      f.hash(artifact.ciphertext),
      artifact.metadata.ciphertextSha256,
    );
    for (const entry of f.sourceArchive.objects) {
      const object = await f.targetBucket.get("assets/" + entry.key);
      assert.ok(object);
      assert.deepEqual(new Uint8Array(await object.arrayBuffer()), entry.bytes);
    }
    assert.ok(fetches > 0);
    assert.ok(archiveReads > 0);
    assert.ok(versionReads > fetches);
    assert.equal(f.counters.seal, 1);
    assert.equal(f.counters.artifactPuts, 1);
    assert.equal(f.counters.targetPuts, entries.length);
    assert.equal(f.counters.ownerPuts, 2);
    assert.equal(f.counters.journalPuts, 3);
    assert.equal(
      f.sql
        .prepare("SELECT COUNT(*) AS n FROM mutations WHERE status='pending'")
        .get().n,
      0,
    );
    assert.equal(f.sql.prepare("SELECT COUNT(*) AS n FROM lease").get().n, 0);
  },
);
