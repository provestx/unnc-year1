import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const app = path.resolve(import.meta.dirname, ".."), require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))("esbuild");

test("encrypted large-original backup restores bounded chunks and refuses tampering", async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "large-backup-")); t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const entry = path.join(temp, "entry.mjs");
  fs.writeFileSync(entry, ["cloud/production-backup-large.ts", "cloud/production-backup-adapters.ts", "cloud/intake/large-upload-storage.ts"].map((file) => `export * from ${JSON.stringify(path.join(app, file))};`).join("\n"));
  await build({ entryPoints: [entry], outfile: path.join(temp, "bundle.mjs"), bundle: true, platform: "node", format: "esm" });
  const { captureLargeOriginal, verifyLargeOriginalBackup, verifyLargeOriginalRestored, restoreLargeOriginal, createWebCryptoBackupSealer, R2LargeUploadStorage } = await import(pathToFileURL(path.join(temp, "bundle.mjs")));
  const bytes = new Uint8Array(2 * 1024 * 1024 + 37); for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
  const hash = createHash("sha256").update(bytes).digest("hex");
  const original = { ownerId: randomUUID(), originalId: randomUUID(), byteLength: bytes.length, serverSha256: hash };
  const key = `original/${original.ownerId}/${original.originalId}`, objects = new Map([[key, bytes]]);
  const metadata = { http: { contentType: "application/pdf", cacheControl: "private, no-store" }, custom: { kind: "synthetic" } };
  function bucket(map, initial = new Map()) { const metadata = new Map(initial); return {
    async get(name, options) {
      const value = map.get(name); if (!value) return null;
      const body = options?.range ? value.subarray(options.range.offset, options.range.offset + options.range.length) : value;
      return { size: value.length, version: createHash("sha256").update(value).digest("hex"), ...metadata.get(name), body: new ReadableStream({ start(c) { c.enqueue(body); c.close(); } }) };
    },
    async put(name, stream, options) {
      if (map.has(name)) return null;
      const value = new Uint8Array(await new Response(stream).arrayBuffer());
      assert.equal(createHash("sha256").update(value).digest("hex"), options.sha256);
      map.set(name, value); metadata.set(name, { httpMetadata: options.httpMetadata, customMetadata: options.customMetadata }); return { size: value.length };
    },
  }; }
  const records = new Map(), repository = { async read(ref) { return records.get(ref) ?? null; }, async put(ref, record) { if (records.has(ref)) throw Error("unexpected overwrite"); records.set(ref, structuredClone(record)); } };
  const cryptoKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const sealer = createWebCryptoBackupSealer({ key: cryptoKey, limits: { maxPlaintextBytes: 2 * 1024 * 1024, maxCiphertextBytes: 2 * 1024 * 1024 + 1024, maxAadBytes: 4096 } });
  const context = { scope: "closed-synthetic-epoch", ref: "synthetic/backup-1", repository, crypto: sealer, gate: { run: (fn) => fn() } };
  const source = new R2LargeUploadStorage(bucket(objects, new Map([[key, { httpMetadata: metadata.http, customMetadata: metadata.custom }]])));
  await captureLargeOriginal(context, source, original, metadata);
  assert.equal(records.size, 4);
  await captureLargeOriginal(context, source, original, metadata);
  await verifyLargeOriginalBackup(context, original);
  const saved = records.get("synthetic/backup-1/chunk-1"); records.delete("synthetic/backup-1/chunk-1");
  await assert.rejects(verifyLargeOriginalBackup(context, original));
  const altered = structuredClone(saved); altered.ciphertext[altered.ciphertext.length - 1] ^= 1;
  records.set("synthetic/backup-1/chunk-1", altered);
  await assert.rejects(verifyLargeOriginalBackup(context, original));
  records.set("synthetic/backup-1/chunk-1", saved);
  await assert.rejects(verifyLargeOriginalBackup({ ...context, scope: "other-epoch" }, original));
  const destination = new Map(), target = bucket(destination), old = globalThis.FixedLengthStream;
  globalThis.FixedLengthStream = class extends TransformStream { constructor() { super(); } };
  try {
    await restoreLargeOriginal(context, target, original);
    assert.deepEqual(destination.get(key), bytes);
    await verifyLargeOriginalRestored(context, target, original);
    await assert.rejects(restoreLargeOriginal(context, target, original));
    destination.set(key, Uint8Array.of(1, 2, 3));
    await assert.rejects(verifyLargeOriginalRestored(context, target, original));
  } finally { globalThis.FixedLengthStream = old; }
});
