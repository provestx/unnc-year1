import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const app = path.resolve(import.meta.dirname, "..");
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "large-upload-state-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const entry = path.join(temp, "entry.mjs");
fs.writeFileSync(
  entry,
  `export * from ${JSON.stringify(path.join(app, "cloud/intake/large-upload-state.ts"))}; export { R2LargeUploadStorage } from ${JSON.stringify(path.join(app, "cloud/intake/large-upload-storage.ts"))};`,
);
await build({
  entryPoints: [entry],
  outfile: path.join(temp, "state.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const state = await import(pathToFileURL(path.join(temp, "state.mjs")));
const hash = "a".repeat(64),
  wrong = "b".repeat(64);
const metadata = () => ({
  filename: "synthetic.pdf",
  courseId: randomUUID(),
  generateExercises: false,
  reviewBeforeArchive: true,
  createdAt: new Date().toISOString(),
});
const create = () =>
  state.createLargeUploadState({
    ownerId: randomUUID(),
    operationId: randomUUID(),
    requestHash: hash,
    originalSha256: hash,
    byteLength: 3,
    ...metadata(),
  });

test("multipart state requires a persisted claim and matching part before completion", async () => {
  const bytes = Uint8Array.of(1, 2, 3),
    digest = createHash("sha256").update(bytes).digest("hex");
  let value = state.createLargeUploadState({
    ownerId: randomUUID(),
    operationId: randomUUID(),
    requestHash: hash,
    originalSha256: digest,
    byteLength: 3,
    ...metadata(),
  });
  assert.throws(() => state.claimLargeUploadCompletion(value));
  value = state.recordMultipartStarted(value, "upload-id");
  assert.throws(() => state.claimLargeUploadCompletion(value));
  value = state.claimLargeUploadPart(value, {
    partNumber: 1,
    byteLength: 3,
    sha256: hash,
  });
  assert.throws(() =>
    state.claimLargeUploadPart(value, {
      partNumber: 1,
      byteLength: 3,
      sha256: hash,
    }),
  );
  assert.throws(() =>
    state.recordLargeUploadPart(value, {
      partNumber: 1,
      byteLength: 3,
      sha256: wrong,
      etag: "etag",
    }),
  );
  value = state.recordLargeUploadPart(value, {
    partNumber: 1,
    byteLength: 3,
    sha256: hash,
    etag: "etag",
  });
  value = state.claimLargeUploadCompletion(value);
  assert.throws(() => state.recordLargeUploadVerification(value, {}));
  value = state.recordLargeUploadCompletion(value);
  value.queueReservedAt = new Date().toISOString();
  assert.equal(
    state.recordLargeUploadVerificationFailure(value).queueReservedAt,
    undefined,
  );
  assert.equal(
    state.recordLargeUploadVerificationFailure(value).state,
    "failed",
  );
  assert.throws(() => state.recordLargeUploadVerification(value, {}));
  const bucket = {
    async get() {
      return {
        size: 3,
        version: "synthetic-version",
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(bytes);
            controller.close();
          },
        }),
      };
    },
  };
  const proof = await new state.R2LargeUploadStorage(bucket).verify({
    ownerId: value.ownerId,
    operationId: value.operationId,
    attemptId: value.attemptId,
    uploadId: value.uploadId,
    byteLength: value.byteLength,
    originalSha256: value.originalSha256,
  });
  assert.ok(proof);
  assert.throws(() =>
    state.recordLargeUploadVerification(
      { ...value, attemptId: randomUUID() },
      proof,
    ),
  );
  const verified = state.recordLargeUploadVerification(value, proof);
  assert.equal(verified.state, "complete");
  assert.equal(verified.queueReservedAt, value.queueReservedAt);
  const receipt = state.recordLargeUploadPublication(verified, randomUUID());
  assert.equal(receipt.queueReservedAt, undefined);
  assert.equal(receipt.createdAt, value.createdAt);
});

test("an uncertain part resumes on the same attempt; a full restart still opens a new one", () => {
  let value = create();
  value = state.recordMultipartStarted(value, "upload-id");
  value = state.claimLargeUploadPart(value, {
    partNumber: 1,
    byteLength: 3,
    sha256: hash,
  });
  const unknown = state.markLargeUploadUnknown(value);
  assert.deepEqual(unknown.pending, {
    partNumber: 1,
    byteLength: 3,
    sha256: hash,
  });
  assert.throws(() =>
    state.recordLargeUploadPart(unknown, {
      partNumber: 1,
      byteLength: 3,
      sha256: hash,
      etag: "etag",
    }),
  );
  const resumed = state.resumeUncertainLargeUploadPart(unknown);
  assert.equal(resumed.state, "writing");
  assert.equal(resumed.attemptId, unknown.attemptId);
  assert.equal(resumed.uploadId, unknown.uploadId);
  assert.deepEqual(resumed.pending, unknown.pending);
  assert.equal(
    state.recordLargeUploadPart(resumed, {
      partNumber: 1,
      byteLength: 3,
      sha256: hash,
      etag: "etag",
    }).state,
    "uploading",
  );
  const restarted = state.restartLargeUpload(unknown);
  assert.equal(restarted.operationId, unknown.operationId);
  assert.equal(restarted.ownerId, unknown.ownerId);
  assert.equal(restarted.originalSha256, unknown.originalSha256);
  assert.notEqual(restarted.attemptId, unknown.attemptId);
  assert.equal(restarted.uploadId, null);
  assert.equal(restarted.pending, null);
  assert.deepEqual(restarted.parts, []);
});
