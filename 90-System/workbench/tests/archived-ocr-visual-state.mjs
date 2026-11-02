import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "ocr-visual-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  entryPoints: [path.join(app, "cloud/learning/ocr-visual-state.ts")],
  outfile: path.join(temp, "state.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const { ocrImageRef, createOcrVisualPlan, verifyOcrVisualCheckpoint } =
  await import(pathToFileURL(path.join(temp, "state.mjs")));
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const revision = {
  ownerId: id(1),
  intakeId: id(2),
  operationId: id(3),
  revisionId: id(4),
  originalSha256: "a".repeat(64),
  sourceHash: "b".repeat(64),
  originalByteLength: 1000,
  pageCount: 3,
};
test("visual plan binds ordered image refs and original revision", async () => {
  const images = Array.from({ length: 3 }, (_, index) => {
    const image = {
      page: index + 1,
      sha256: String(index + 1).repeat(64),
      byteLength: 200,
      mediaType: "image/png",
    };
    return { ...image, privateRef: ocrImageRef(revision, image) };
  });
  const partial = {
    version: 1,
    pageCount: 3,
    originalByteLength: 1000,
    images: images.slice(0, 2),
    plan: null,
  };
  assert.equal(await verifyOcrVisualCheckpoint(revision, partial), true);
  await assert.rejects(createOcrVisualPlan(revision, partial));
  const ready = await createOcrVisualPlan(revision, { ...partial, images });
  assert.deepEqual(
    ready.plan.batches.map((batch) => batch.images.length),
    [2, 1],
  );
  assert.equal(await verifyOcrVisualCheckpoint(revision, ready), true);
  assert.equal(
    await verifyOcrVisualCheckpoint({ ...revision, revisionId: id(5) }, ready),
    false,
  );
  const tampered = structuredClone(ready);
  tampered.images[1].privateRef = tampered.images[0].privateRef;
  assert.equal(await verifyOcrVisualCheckpoint(revision, tampered), false);
  assert.equal(
    await verifyOcrVisualCheckpoint({ ...revision, pageCount: 2 }, ready),
    false,
  );
});
