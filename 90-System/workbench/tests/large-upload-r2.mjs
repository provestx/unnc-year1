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
const { build } = createRequire(require.resolve("wrangler/package.json"))("esbuild");
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

test("synthetic 100 MB staging works with the local R2 multipart runtime", async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "large-upload-r2-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  await build({ entryPoints: [path.join(app, "cloud/intake/large-upload-storage.ts")], outfile: path.join(temp, "storage.mjs"), bundle: true, platform: "node", format: "esm" });
  const { R2LargeUploadStorage, LARGE_UPLOAD_MAX_BYTES, LARGE_UPLOAD_PART_BYTES } = await import(pathToFileURL(path.join(temp, "storage.mjs")));
  const mf = new Miniflare({ modules: true, script: "export default {fetch(){return new Response('synthetic')}}", compatibilityDate: "2026-05-15", host: "127.0.0.1", port: 0, inspectorPort: 0, cf: false, log: new NoOpLog(), r2Buckets: ["ORIGINALS"], r2Persist: false, outboundService: () => { throw Error("external requests forbidden"); } });
  t.after(() => mf.dispose());
  const store = new R2LargeUploadStorage(await mf.getR2Bucket("ORIGINALS"));
  const chunk = new Uint8Array(LARGE_UPLOAD_PART_BYTES).fill(17), total = LARGE_UPLOAD_MAX_BYTES;
  const whole = createHash("sha256");
  for (let offset = 0; offset < total; offset += chunk.length) whole.update(chunk.subarray(0, Math.min(chunk.length, total - offset)));
  const session = await store.begin({ ownerId: randomUUID(), operationId: randomUUID(), attemptId: randomUUID(), byteLength: total, originalSha256: whole.digest("hex") });
  const parts = [];
  for (let offset = 0; offset < total; offset += chunk.length) {
    const bytes = chunk.subarray(0, Math.min(chunk.length, total - offset));
    parts.push(await store.uploadPart(session, parts.length + 1, bytes, digest(bytes)));
  }
  await store.complete(session, parts);
  const proof = await store.verify(session);
  assert.ok(proof);
  assert.deepEqual(await store.readVerifiedRange(session, proof, LARGE_UPLOAD_PART_BYTES - 2, 5), new Uint8Array(5).fill(17));
});
