// Actual disposable local R2 bindings only; no cloud provisioning or outbound IO.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Miniflare, NoOpLog } from "miniflare";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-stage7-r2-binding-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  entryPoints: [path.join(app, "cloud/intake/adapters.ts")],
  outfile: path.join(temp, "adapters.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const { R2PrivateStorage } = await import(
  pathToFileURL(path.join(temp, "adapters.mjs"))
);
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function bindings(t) {
  const namespace = crypto.randomUUID();
  let outboundCalls = 0;
  const mf = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('isolated R2')}}",
    compatibilityDate: "2026-05-15",
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    r2Buckets: {
      ORIGINALS: "stage7-synthetic-originals-" + namespace,
      CLEAN: "stage7-synthetic-clean-" + namespace,
    },
    r2Persist: false,
    outboundService: () => {
      outboundCalls++;
      throw new Error("External calls forbidden");
    },
  });
  t.after(() => mf.dispose());
  const originalsBucket = await mf.getR2Bucket("ORIGINALS");
  const cleanBucket = await mf.getR2Bucket("CLEAN");
  return {
    mf,
    namespace,
    originalsBucket,
    cleanBucket,
    originals: new R2PrivateStorage(originalsBucket),
    clean: new R2PrivateStorage(cleanBucket),
    get outboundCalls() {
      return outboundCalls;
    },
  };
}

test("actual local R2 stores exact private bytes in isolated original/clean bindings and deletes only synthetic objects", async (t) => {
  const f = await bindings(t);
  const originalRef = `original/synthetic/${f.namespace}/source`;
  const cleanRef = `clean/synthetic/${f.namespace}/source`;
  const originalBytes = new Uint8Array([0, 255, 17, 128, 1, 2, 3]);
  const cleanBytes = new TextEncoder().encode("SYNTHETIC_CLEAN_ONLY_净副本");
  const expectedOriginal = originalBytes.slice();
  const expectedClean = cleanBytes.slice();
  assert.equal((await f.originalsBucket.list()).objects.length, 0);
  assert.equal((await f.cleanBucket.list()).objects.length, 0);

  await f.originals.put(originalRef, originalBytes);
  await f.clean.put(cleanRef, cleanBytes);
  originalBytes.fill(99);
  cleanBytes.fill(99);
  assert.deepEqual(await f.originals.get(originalRef), expectedOriginal);
  assert.deepEqual(await f.clean.get(cleanRef), expectedClean);
  assert.equal(await f.originals.get(cleanRef), null);
  assert.equal(await f.clean.get(originalRef), null);
  assert.equal(await f.originalsBucket.get(cleanRef), null);
  assert.equal(await f.cleanBucket.get(originalRef), null);

  for (const [bucket, storage, ref, expected] of [
    [f.originalsBucket, f.originals, originalRef, expectedOriginal],
    [f.cleanBucket, f.clean, cleanRef, expectedClean],
  ]) {
    const object = await bucket.get(ref);
    assert.ok(object);
    assert.equal(object.size, expected.byteLength);
    assert.equal(object.httpMetadata.contentType, "application/octet-stream");
    assert.equal(object.httpMetadata.cacheControl, "private, no-store");
    const rawBytes = new Uint8Array(await object.arrayBuffer());
    assert.deepEqual(rawBytes, expected);
    assert.equal(hash(rawBytes), hash(expected));
    const read = await storage.get(ref);
    assert.equal(hash(read), hash(expected));
    read.fill(77);
    assert.deepEqual(await storage.get(ref), expected);
    assert.deepEqual(
      (await bucket.list()).objects.map((entry) => entry.key),
      [ref],
    );
  }

  await f.originals.remove(originalRef);
  assert.equal(await f.originals.get(originalRef), null);
  assert.equal(await f.originalsBucket.get(originalRef), null);
  assert.deepEqual(await f.clean.get(cleanRef), expectedClean);
  await f.clean.remove(cleanRef);
  assert.equal(await f.clean.get(cleanRef), null);
  assert.equal((await f.originalsBucket.list()).objects.length, 0);
  assert.equal((await f.cleanBucket.list()).objects.length, 0);
  assert.equal(f.outboundCalls, 0);
});

test("a missing local R2 binding rejects acquisition and adapter IO without writing another bucket", async (t) => {
  const f = await bindings(t);
  await assert.rejects(f.mf.getR2Bucket("MISSING"), {
    name: "TypeError",
    message: '"MISSING" unbound in entrypoint worker',
  });
  const missing = new R2PrivateStorage(undefined);
  const ref = `original/synthetic/${f.namespace}/missing-binding`;
  await assert.rejects(missing.put(ref, new Uint8Array([1])), TypeError);
  await assert.rejects(missing.get(ref), TypeError);
  await assert.rejects(missing.remove(ref), TypeError);
  assert.equal((await f.originalsBucket.list()).objects.length, 0);
  assert.equal((await f.cleanBucket.list()).objects.length, 0);
  assert.equal(f.outboundCalls, 0);
});
