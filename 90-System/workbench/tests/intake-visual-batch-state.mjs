import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-visual-plan-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  entryPoints: [path.join(app, "cloud/intake/visual-batch-state.ts")],
  outfile: path.join(temp, "plan.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const {
  createVisualBatchState,
  completedVisualBatches,
  verifyVisualBatchState,
  resolveVisualBatch,
  advanceVisualBatch,
  retryNotSentVisualBatch,
} = await import(pathToFileURL(path.join(temp, "plan.mjs")));
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const images = Array.from({ length: 10 }, (_, i) => ({
  page: i + 1,
  sha256: (i % 2 ? "a" : "b").repeat(64),
  byteLength: 100,
  mediaType: "image/png",
}));
const input = () => ({
  ownerId: id(1),
  intakeId: id(2),
  parentOperationId: id(3),
  workingRevision: id(4),
  originalSha256: "c".repeat(64),
  sourceHash: "d".repeat(64),
  originalByteLength: 1000,
  images,
});
test("100 MB original keeps visual batches inside the existing 100 MiB boundary", async () => {
  const available = 100 * 1024 * 1024 - 100_000_000;
  const page = { ...images[0], byteLength: available };
  const plan = await createVisualBatchState({
    ...input(),
    originalByteLength: 100_000_000,
    images: [page],
  });
  assert.equal(await verifyVisualBatchState(plan, 100_000_000), true);
  await assert.rejects(
    createVisualBatchState({
      ...input(),
      originalByteLength: 100_000_000,
      images: [{ ...page, byteLength: available + 1 }],
    }),
  );
});
test("visual plan binds owner, original, source, image sequence and bounded batches", async () => {
  const plan = await createVisualBatchState(input());
  assert.deepEqual(
    plan.batches.map((batch) => batch.images.map((image) => image.page)),
    [
      [1, 2],
      [3, 4],
      [5, 6],
      [7, 8],
      [9, 10],
    ],
  );
  assert.equal(await verifyVisualBatchState(plan, 1000), true);
  assert.notEqual(
    (await createVisualBatchState({ ...input(), ownerId: id(5) })).batches[0]
      .operationId,
    plan.batches[0].operationId,
  );
  const altered = structuredClone(plan);
  altered.batches[1].images[0].sha256 = "e".repeat(64);
  assert.equal(await verifyVisualBatchState(altered, 1000), false);
  const regrouped = structuredClone(plan);
  regrouped.batches[1].images.unshift(regrouped.batches[0].images.pop());
  assert.equal(await verifyVisualBatchState(regrouped, 1000), false);
  await assert.rejects(
    createVisualBatchState({ ...input(), images: images.slice(1) }),
  );
  const nearLimit = 20 * 1024 * 1024 - 1;
  const stored = await createVisualBatchState({
    ...input(),
    originalByteLength: nearLimit,
  });
  assert.equal(await verifyVisualBatchState(stored, nearLimit), true);
  await assert.rejects(
    createVisualBatchState({
      ...input(),
      originalByteLength: nearLimit,
      images: [
        { ...images[0], byteLength: 8 * 1024 * 1024 },
        { ...images[1], byteLength: 1 },
      ],
    }),
  );
});

test("unknown visual batches are fenced and captures advance in page order", async () => {
  const initial = await createVisualBatchState(input());
  await assert.rejects(resolveVisualBatch(initial, 1000, 1, false));
  const unknown = await advanceVisualBatch(initial, 1000, 0, {
    kind: "unknown",
  });
  await assert.rejects(resolveVisualBatch(unknown, 1000, 0, false));
  assert.equal(
    (await resolveVisualBatch(unknown, 1000, 0, true)).operationId,
    initial.batches[0].operationId,
  );
  const complete = await advanceVisualBatch(unknown, 1000, 0, {
    kind: "complete",
    outputHash: "a".repeat(64),
  });
  assert.deepEqual(
    (await resolveVisualBatch(complete, 1000, 1, false)).images.map(
      (image) => image.page,
    ),
    [3, 4],
  );
});

test("a pending visual sibling is not capture-only when continue captureFirst is off", async () => {
  let state = await createVisualBatchState(input());
  state = await advanceVisualBatch(state, 1000, 0, { kind: "unknown" });
  assert.equal(state.batches[1].state, "pending");
  const captureFirst = false;
  const first = state.batches.find((batch) => batch.state !== "complete");
  const firstCapture =
    first.state === "unknown" || (captureFirst && first.state === "pending");
  const laterCapture =
    state.batches[1].state === "unknown" ||
    (captureFirst && state.batches[1].state === "pending");
  assert.equal(firstCapture, true);
  assert.equal(laterCapture, false);
  await assert.rejects(resolveVisualBatch(state, 1000, 1, laterCapture), {
    code: "INVALID_INPUT",
  });
  assert.equal(
    (await resolveVisualBatch(state, 1000, 0, firstCapture)).operationId,
    first.operationId,
  );
});

test("only a proven unsent visual child can be replaced without changing completed siblings", async () => {
  let state = await createVisualBatchState(input());
  state = await advanceVisualBatch(state, 1000, 0, {
    kind: "complete",
    outputHash: "a".repeat(64),
  });
  const completed = structuredClone(state.batches[0]);
  const previous = state.batches[1].operationId;
  const unknown = await advanceVisualBatch(state, 1000, 1, { kind: "unknown" });
  await assert.rejects(retryNotSentVisualBatch(unknown, 1000, 1));
  const notSent = await advanceVisualBatch(state, 1000, 1, {
    kind: "not_sent",
  });
  const retried = await retryNotSentVisualBatch(notSent, 1000, 1);
  assert.deepEqual(retried.batches[0], completed);
  assert.notEqual(retried.batches[1].operationId, previous);
  assert.equal(retried.batches[1].state, "pending");
  assert.equal(await verifyVisualBatchState(retried, 1000), true);
});

test("104-page assembly requires a complete, bound snapshot and isolates later edits", async () => {
  const plan = await createVisualBatchState({
    ...input(),
    images: Array.from({ length: 104 }, (_, i) => ({
      ...images[0],
      page: i + 1,
    })),
  });
  for (const batch of plan.batches) {
    batch.state = "complete";
    batch.outputHash = "a".repeat(64);
  }
  for (const state of ["pending", "not_sent", "unknown"]) {
    const partial = structuredClone(plan);
    partial.batches.at(-1).state = state;
    delete partial.batches.at(-1).outputHash;
    await assert.rejects(completedVisualBatches(partial, 1000));
  }
  await assert.rejects(completedVisualBatches(plan, 999));
  const reading = completedVisualBatches(plan, 1000);
  plan.batches[24].images[0].page = 999;
  const snapshot = await reading;
  assert.equal(snapshot.length, 52);
  assert.equal(snapshot[24].images[0].page, 49);
  await assert.rejects(completedVisualBatches(plan, 1000));
});

test("compact OCR binds four pages to the plan and preserves a short final batch", async () => {
  const plan = await createVisualBatchState({ ...input(), ocrPagesPerBatch: 4 });
  assert.deepEqual(plan.batches.map(b => b.images.map(i => i.page)), [[1,2,3,4],[5,6,7,8],[9,10]]);
  assert.equal(await verifyVisualBatchState(plan, 1000), true);
  assert.equal(await verifyVisualBatchState({ ...plan, ocrPagesPerBatch: undefined }, 1000), false);
  await assert.rejects(createVisualBatchState({ ...input(), ocrPagesPerBatch: 8 }));
});
