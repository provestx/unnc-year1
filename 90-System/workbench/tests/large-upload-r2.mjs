import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Miniflare, NoOpLog } from "miniflare";
const app = path.resolve(import.meta.dirname, "..");
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

test("synthetic maximum-size staging works with the local R2 multipart runtime", async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "large-upload-r2-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  await build({
    entryPoints: [path.join(app, "cloud/intake/large-upload-storage.ts")],
    outfile: path.join(temp, "storage.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
  });
  const {
    R2LargeUploadStorage,
    LARGE_UPLOAD_MAX_BYTES,
    LARGE_UPLOAD_PART_BYTES,
  } = await import(pathToFileURL(path.join(temp, "storage.mjs")));
  const workerEntry = path.join(temp, "worker-entry.mjs"),
    workerFile = path.join(temp, "worker.mjs");
  fs.writeFileSync(
    workerEntry,
    `import { R2LargeUploadStorage } from ${JSON.stringify(path.join(app, "cloud/intake/large-upload-storage.ts"))}; export default { async fetch(request, env) { const session=await request.json(); const store=new R2LargeUploadStorage(env.ORIGINALS); const proof=await store.verify(session); if(!proof) return new Response("verification failed",{status:409}); return Response.json(await store.promote(session,proof)); } };`,
  );
  await build({
    entryPoints: [workerEntry],
    outfile: workerFile,
    bundle: true,
    platform: "browser",
    external: ["node:crypto"],
    format: "esm",
    target: "es2022",
  });
  const mf = new Miniflare({
    modules: true,
    script: fs.readFileSync(workerFile, "utf8"),
    compatibilityDate: "2026-05-15",
    compatibilityFlags: ["nodejs_compat"],
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    r2Buckets: ["ORIGINALS"],
    r2Persist: false,
    outboundService: () => {
      throw Error("external requests forbidden");
    },
  });
  t.after(() => mf.dispose());
  const bucket = await mf.getR2Bucket("ORIGINALS"),
    store = new R2LargeUploadStorage(bucket);
  const chunk = new Uint8Array(LARGE_UPLOAD_PART_BYTES).fill(17),
    total = LARGE_UPLOAD_MAX_BYTES;
  const whole = createHash("sha256");
  for (let offset = 0; offset < total; offset += chunk.length)
    whole.update(chunk.subarray(0, Math.min(chunk.length, total - offset)));
  const session = await store.begin({
    ownerId: randomUUID(),
    operationId: randomUUID(),
    attemptId: randomUUID(),
    byteLength: total,
    originalSha256: whole.digest("hex"),
  });
  const parts = [];
  for (let offset = 0; offset < total; offset += chunk.length) {
    const bytes = chunk.subarray(0, Math.min(chunk.length, total - offset));
    parts.push(
      await store.uploadPart(session, parts.length + 1, bytes, digest(bytes)),
    );
  }
  await store.complete(session, parts);
  const proof = await store.verify(session);
  assert.ok(proof);
  assert.deepEqual(
    await store.readVerifiedRange(
      session,
      proof,
      LARGE_UPLOAD_PART_BYTES - 2,
      5,
    ),
    new Uint8Array(5).fill(17),
  );
  const promote = async () => {
    const response = await mf.dispatchFetch("http://localhost/", {
      method: "POST",
      body: JSON.stringify(session),
    });
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  const original = await promote();
  const firstHead = await bucket.head(original.privateStorageKey);
  assert.equal(firstHead.size, total);
  assert.deepEqual(await promote(), original);
  assert.equal(
    (await bucket.head(original.privateStorageKey)).version,
    firstHead.version,
  );
  const tiny = Uint8Array.of(1, 2, 3);
  const second = await store.begin({
    ownerId: randomUUID(),
    operationId: randomUUID(),
    attemptId: randomUUID(),
    byteLength: tiny.length,
    originalSha256: digest(tiny),
  });
  await store.complete(second, [
    await store.uploadPart(second, 1, tiny, digest(tiny)),
  ]);
  const startResponse = await mf.dispatchFetch("http://localhost/", {
    method: "POST",
    body: JSON.stringify(second),
  });
  assert.equal(startResponse.status, 200);
  const tinyOriginal = await startResponse.json();
  const changed = Uint8Array.of(7, 7, 7);
  await bucket.put(tinyOriginal.privateStorageKey, changed);
  const conflict = await mf.dispatchFetch("http://localhost/", {
    method: "POST",
    body: JSON.stringify(second),
  });
  assert.notEqual(conflict.status, 200);
  assert.deepEqual(
    new Uint8Array(
      await (await bucket.get(tinyOriginal.privateStorageKey)).arrayBuffer(),
    ),
    changed,
  );
});

test("private mirrored parts are immutable and verified before recovery", async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "large-part-mirror-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  await build({
    entryPoints: [path.join(app, "cloud/intake/large-upload-storage.ts")],
    outfile: path.join(temp, "storage.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
  });
  const { R2LargeUploadStorage } = await import(
    pathToFileURL(path.join(temp, "storage.mjs"))
  );
  const mf = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('synthetic')}}",
    compatibilityDate: "2026-05-15",
    compatibilityFlags: ["nodejs_compat"],
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    r2Buckets: ["ORIGINALS"],
    r2Persist: false,
    outboundService: () => {
      throw Error("external requests forbidden");
    },
  });
  t.after(() => mf.dispose());
  const bucket = await mf.getR2Bucket("ORIGINALS"),
    store = new R2LargeUploadStorage(bucket),
    bytes = Uint8Array.of(1, 2, 3),
    sha = digest(bytes);
  const session = await store.begin({
    ownerId: randomUUID(),
    operationId: randomUUID(),
    attemptId: randomUUID(),
    byteLength: bytes.length,
    originalSha256: sha,
  });
  const key = `upload-parts/${session.ownerId}/${session.operationId}/${session.attemptId}/1`;
  await store.mirrorPart(session, 1, bytes, sha);
  const first = await bucket.head(key);
  assert.equal(first.size, bytes.length);
  assert.equal(first.httpMetadata.cacheControl, "private, no-store");
  assert.deepEqual(first.customMetadata, {});
  await store.mirrorPart(session, 1, bytes, sha);
  assert.equal((await bucket.head(key)).version, first.version);
  assert.deepEqual(await store.readMirroredPart(session, 1, sha), bytes);
  const different = Uint8Array.of(4, 5, 6);
  await assert.rejects(
    store.mirrorPart(session, 1, different, digest(different)),
    { code: "SOURCE_UNAVAILABLE" },
  );
  assert.deepEqual(
    new Uint8Array(await (await bucket.get(key)).arrayBuffer()),
    bytes,
  );
  await assert.rejects(
    store.readMirroredPart({ ...session, ownerId: randomUUID() }, 1, sha),
    { code: "SOURCE_UNAVAILABLE" },
  );
  await assert.rejects(store.mirrorPart(session, 2, bytes, sha), {
    code: "INVALID_INPUT",
  });
  await bucket.put(key, different);
  await assert.rejects(store.readMirroredPart(session, 1, sha), {
    code: "SOURCE_UNAVAILABLE",
  });
  let calls = 0;
  const uncertainSession = { ...session, attemptId: randomUUID() };
  const uncertain = new R2LargeUploadStorage({
    async put(...args) {
      calls++;
      await bucket.put(...args);
      throw Error("synthetic lost response");
    },
    get: (...args) => bucket.get(...args),
  });
  await assert.rejects(
    uncertain.mirrorPart(uncertainSession, 1, bytes, sha),
    /lost response/,
  );
  assert.equal(calls, 1);
  assert.deepEqual(
    await uncertain.readMirroredPart(uncertainSession, 1, sha),
    bytes,
  );
  assert.equal(calls, 1, "readback must not repeat an uncertain write");
});

test("deleteStaging removes the upload-staging object without touching promoted originals", async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "large-upload-staging-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  await build({
    entryPoints: [path.join(app, "cloud/intake/large-upload-storage.ts")],
    outfile: path.join(temp, "storage.mjs"),
    bundle: true,
    format: "esm",
    platform: "node",
  });
  const { R2LargeUploadStorage } = await import(
    pathToFileURL(path.join(temp, "storage.mjs")).href
  );
  const deleted = [];
  const objects = new Map();
  const bucket = {
    async put(key, value) {
      objects.set(key, value);
      return { size: value.byteLength ?? 0 };
    },
    async get(key) {
      return objects.get(key) ?? null;
    },
    async delete(key) {
      deleted.push(key);
      objects.delete(key);
    },
  };
  const session = {
    ownerId: randomUUID(),
    operationId: randomUUID(),
    attemptId: randomUUID(),
    uploadId: "upload-1",
    byteLength: 16,
    originalSha256: "a".repeat(64),
  };
  const stagingKey = `upload-staging/${session.ownerId}/${session.operationId}/${session.attemptId}`;
  const originalKey = `original/large/${session.ownerId}/${randomUUID()}`;
  await bucket.put(stagingKey, new Uint8Array(16));
  await bucket.put(originalKey, new Uint8Array(16));
  const store = new R2LargeUploadStorage(bucket);
  await store.deleteStaging(session);
  assert.deepEqual(deleted, [stagingKey]);
  assert.equal(objects.has(stagingKey), false);
  assert.equal(objects.has(originalKey), true);
});
