import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const app = path.resolve(import.meta.dirname, "..");
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "large-upload-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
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
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

function fakeBucket() {
  const sessions = new Map(),
    objects = new Map();
  let version = "synthetic-object-version";
  const resume = (key, id) => ({
    async uploadPart(partNumber, bytes) {
      const state = sessions.get(id);
      assert.equal(state.key, key);
      state.parts.set(partNumber, bytes);
      return { partNumber, etag: digest(bytes) };
    },
    async complete(parts) {
      const state = sessions.get(id);
      assert.equal(state.key, key);
      const data = parts.map(({ partNumber, etag }) => {
        const bytes = state.parts.get(partNumber);
        assert.equal(digest(bytes), etag);
        return bytes;
      });
      objects.set(key, data);
      sessions.delete(id);
      return { key };
    },
  });
  return {
    replaceVersion() {
      version = "replacement-version";
    },
    async createMultipartUpload(key) {
      const id = randomUUID();
      sessions.set(id, { key, parts: new Map() });
      return { uploadId: id };
    },
    resumeMultipartUpload: resume,
    async get(key, options) {
      const parts = objects.get(key);
      if (!parts) return null;
      const size = parts.reduce((n, part) => n + part.length, 0);
      let position = 0;
      const start = options?.range?.offset ?? 0,
        end = start + (options?.range?.length ?? size);
      const selected = parts.flatMap((part) => {
        const from = Math.max(start - position, 0),
          to = Math.min(end - position, part.length);
        position += part.length;
        return from < to ? [part.subarray(from, to)] : [];
      });
      let index = 0;
      return {
        size,
        version,
        body: new ReadableStream({
          pull(controller) {
            if (index === selected.length) controller.close();
            else controller.enqueue(selected[index++]);
          },
        }),
      };
    },
  };
}

test("100 MB staging uploads bounded parts and verifies the complete stream", async () => {
  const bucket = fakeBucket(),
    store = new R2LargeUploadStorage(bucket);
  const bytes = new Uint8Array(LARGE_UPLOAD_PART_BYTES).fill(0x63);
  const total = LARGE_UPLOAD_MAX_BYTES,
    hash = createHash("sha256");
  for (let offset = 0; offset < total; offset += bytes.length)
    hash.update(bytes.subarray(0, Math.min(bytes.length, total - offset)));
  const session = await store.begin({
    ownerId: randomUUID(),
    operationId: randomUUID(),
    attemptId: randomUUID(),
    byteLength: total,
    originalSha256: hash.digest("hex"),
  });
  const parts = [];
  for (let offset = 0; offset < total; offset += bytes.length) {
    const part = bytes.subarray(0, Math.min(bytes.length, total - offset));
    parts.push(
      await store.uploadPart(session, parts.length + 1, part, digest(part)),
    );
  }
  assert.equal(await store.verify(session), null);
  await assert.rejects(store.complete(session, parts.slice(1)));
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
    new Uint8Array(5).fill(0x63),
  );
  await assert.rejects(
    store.readVerifiedRange(session, proof, 0, 1024 * 1024 + 1),
  );
  bucket.replaceVersion();
  await assert.rejects(store.readVerifiedRange(session, proof, 0, 1));
  assert.equal(await store.verify({ ...session, ownerId: randomUUID() }), null);
  assert.equal(
    await store.verify({ ...session, attemptId: randomUUID() }),
    null,
  );
  assert.equal(
    await store.verify({ ...session, originalSha256: "a".repeat(64) }),
    null,
  );
});

test("invalid part lengths and mismatched hashes are rejected before R2 writes", async () => {
  const store = new R2LargeUploadStorage(fakeBucket());
  const bytes = new Uint8Array(3).fill(7);
  const session = await store.begin({
    ownerId: randomUUID(),
    operationId: randomUUID(),
    attemptId: randomUUID(),
    byteLength: bytes.length,
    originalSha256: digest(bytes),
  });
  await assert.rejects(
    store.uploadPart(
      session,
      1,
      bytes.subarray(0, 2),
      digest(bytes.subarray(0, 2)),
    ),
  );
  await assert.rejects(store.uploadPart(session, 1, bytes, "0".repeat(64)));
  const part = await store.uploadPart(session, 1, bytes, digest(bytes));
  await store.complete(session, [part]);
  assert.ok(await store.verify(session));
  await assert.rejects(
    store.begin({ ...session, byteLength: LARGE_UPLOAD_MAX_BYTES + 1 }),
  );
});

test("part hashing respects a bounded view without hashing surrounding bytes", async () => {
  const store = new R2LargeUploadStorage(fakeBucket());
  const bytes = Uint8Array.of(9, 7, 7, 7, 9).subarray(1, 4);
  const session = await store.begin({
    ownerId: randomUUID(),
    operationId: randomUUID(),
    attemptId: randomUUID(),
    byteLength: bytes.length,
    originalSha256: digest(bytes),
  });
  await assert.rejects(
    store.uploadPart(session, 1, bytes, digest(Uint8Array.of(9, 7, 7, 7, 9))),
  );
  const part = await store.uploadPart(session, 1, bytes, digest(bytes));
  await store.complete(session, [part]);
  assert.ok(await store.verify(session));
});

test("part bytes cannot change between asynchronous hashing and R2 dispatch", async () => {
  const store = new R2LargeUploadStorage(fakeBucket());
  const bytes = Uint8Array.of(1, 2, 3),
    expected = digest(bytes);
  const session = await store.begin({
    ownerId: randomUUID(),
    operationId: randomUUID(),
    attemptId: randomUUID(),
    byteLength: bytes.length,
    originalSha256: expected,
  });
  const pending = store.uploadPart(session, 1, bytes, expected);
  bytes.fill(9);
  const part = await pending;
  await store.complete(session, [part]);
  assert.ok(await store.verify(session));
});

test("a revoked write guard prevents beginning an R2 upload", async () => {
  let starts = 0;
  const bucket = {
    async createMultipartUpload() {
      starts++;
      throw Error("must not run");
    },
  };
  const store = new R2LargeUploadStorage(bucket, async () => {
    throw Error("authorization revoked");
  });
  await assert.rejects(
    store.begin({
      ownerId: randomUUID(),
      operationId: randomUUID(),
      attemptId: randomUUID(),
      byteLength: 3,
      originalSha256: "a".repeat(64),
    }),
  );
  assert.equal(starts, 0);
});

test("the writer gate spans multipart operations and rejects later dispatches after revocation", async () => {
  const backing = fakeBucket(),
    calls = [],
    bytes = Uint8Array.of(1, 2, 3);
  let active = false,
    revoked = false,
    release,
    entered;
  const suspended = new Promise((resolve) => {
    release = resolve;
  });
  const dispatched = new Promise((resolve) => {
    entered = resolve;
  });
  const bucket = {
    async createMultipartUpload(key, options) {
      assert.equal(active, true);
      calls.push("begin");
      return backing.createMultipartUpload(key, options);
    },
    resumeMultipartUpload(key, id) {
      const upload = backing.resumeMultipartUpload(key, id);
      return {
        async uploadPart(number, data) {
          assert.equal(active, true);
          calls.push("part");
          entered();
          await suspended;
          assert.equal(active, true);
          return upload.uploadPart(number, data);
        },
        async complete(parts) {
          assert.equal(active, true);
          calls.push("complete");
          return upload.complete(parts);
        },
      };
    },
    get: backing.get,
  };
  const gate = {
    async run(work) {
      if (revoked) throw Error("gate revoked");
      assert.equal(active, false);
      active = true;
      try {
        return await work();
      } finally {
        active = false;
      }
    },
  };
  const store = new R2LargeUploadStorage(bucket, undefined, gate);
  const session = await store.begin({
    ownerId: randomUUID(),
    operationId: randomUUID(),
    attemptId: randomUUID(),
    byteLength: bytes.length,
    originalSha256: digest(bytes),
  });
  const pending = store.uploadPart(session, 1, bytes, digest(bytes));
  await dispatched;
  assert.equal(active, true);
  release();
  const part = await pending;
  await store.complete(session, [part]);
  revoked = true;
  await assert.rejects(
    store.begin({ ...session, attemptId: randomUUID() }),
    /gate revoked/,
  );
  assert.deepEqual(calls, ["begin", "part", "complete"]);
});

test("isolated Worker verifies a 100 MB stream with native incremental SHA-256", async (t) => {
  const { Miniflare, NoOpLog } = await import("miniflare");
  const size = 100_000_000,
    chunk = Buffer.alloc(5 * 1024 * 1024, 99),
    expected = createHash("sha256");
  for (let offset = 0; offset < size; offset += chunk.length)
    expected.update(chunk.subarray(0, Math.min(chunk.length, size - offset)));
  const source = `import {R2LargeUploadStorage} from "./cloud/intake/large-upload-storage.ts";
    export default {async fetch(){
      const size=100000000, chunk=new Uint8Array(5*1024*1024).fill(99);
      const bucket={async get(){let left=size;return {size,version:"isolated",body:new ReadableStream({pull(c){if(!left){c.close();return}const n=Math.min(left,chunk.length);left-=n;c.enqueue(chunk.subarray(0,n));}})}}};
      const store=new R2LargeUploadStorage(bucket), session={ownerId:"11111111-1111-4111-8111-111111111111",operationId:"22222222-2222-4222-8222-222222222222",attemptId:"33333333-3333-4333-8333-333333333333",uploadId:"isolated",byteLength:size,originalSha256:${JSON.stringify(expected.digest("hex"))}};
      return Response.json({good:!!(await store.verify(session)),bad:!!(await store.verify({...session,originalSha256:"0".repeat(64)}))});
    }};`;
  const bundle = await build({
    stdin: { contents: source, resolveDir: app, loader: "ts" },
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    external: ["node:crypto"],
  });
  const worker = new Miniflare({
    modules: true,
    script: bundle.outputFiles[0].text,
    compatibilityDate: "2026-05-15",
    compatibilityFlags: ["nodejs_compat"],
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    outboundService: () => {
      throw Error("external calls forbidden");
    },
  });
  t.after(() => worker.dispose());
  const response = await worker.dispatchFetch("http://localhost/");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { good: true, bad: false });
});
