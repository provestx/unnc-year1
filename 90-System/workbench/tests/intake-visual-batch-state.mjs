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
const { build } = createRequire(require.resolve("wrangler/package.json"))("esbuild");
await build({ entryPoints: [path.join(app, "cloud/intake/visual-batch-state.ts")], outfile: path.join(temp, "plan.mjs"), bundle: true, platform: "node", format: "esm" });
const { createVisualBatchState, verifyVisualBatchState, resolveVisualBatch, advanceVisualBatch, retryNotSentVisualBatch } = await import(pathToFileURL(path.join(temp, "plan.mjs")));
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const images = Array.from({ length: 10 }, (_, i) => ({ page: i + 1, sha256: (i % 2 ? "a" : "b").repeat(64), byteLength: 100, mediaType: "image/png" }));
const input = () => ({ ownerId: id(1), intakeId: id(2), parentOperationId: id(3), workingRevision: id(4), originalSha256: "c".repeat(64), sourceHash: "d".repeat(64), originalByteLength: 1000, images });
test("visual plan binds owner, original, source, image sequence and bounded batches", async () => {
  const plan = await createVisualBatchState(input());
  assert.deepEqual(plan.batches.map((batch) => batch.images.map((image) => image.page)), [[1,2],[3,4],[5,6],[7,8],[9,10]]);
  assert.equal(await verifyVisualBatchState(plan, 1000), true);
  assert.notEqual((await createVisualBatchState({ ...input(), ownerId: id(5) })).batches[0].operationId, plan.batches[0].operationId);
  const altered = structuredClone(plan); altered.batches[1].images[0].sha256 = "e".repeat(64);
  assert.equal(await verifyVisualBatchState(altered, 1000), false);
  const regrouped = structuredClone(plan); regrouped.batches[1].images.unshift(regrouped.batches[0].images.pop());
  assert.equal(await verifyVisualBatchState(regrouped, 1000), false);
  await assert.rejects(createVisualBatchState({ ...input(), images: images.slice(1) }));
  await assert.rejects(createVisualBatchState({ ...input(), originalByteLength: 20 * 1024 * 1024 - 1 }));
});

test("prompt format is bound to visual child IDs without changing legacy recovery", async () => {
  const legacy = await createVisualBatchState(input());
  assert.equal(legacy.promptFormat, undefined);
  assert.equal(legacy.batches[0].operationId, "e26702ba-5c1e-4ec2-8f77-79802c5129cf");
  const flat = await createVisualBatchState({ ...input(), promptFormat: "flat-v2" });
  assert.equal(flat.promptFormat, "flat-v2");
  assert.notEqual(flat.batches[0].operationId, legacy.batches[0].operationId);
  assert.equal(await verifyVisualBatchState(flat, 1000), true);
  assert.equal(await verifyVisualBatchState({ ...flat, promptFormat: undefined }, 1000), false);
  assert.equal(await verifyVisualBatchState({ ...legacy, promptFormat: "flat-v2" }, 1000), false);
  assert.equal(await verifyVisualBatchState({ ...legacy, promptFormat: "bad" }, 1000), false);
  await assert.rejects(createVisualBatchState({ ...input(), promptFormat: null }));
  for (const plan of [legacy, flat]) {
    const unknown = await advanceVisualBatch(plan, 1000, 0, { kind: "unknown" });
    await assert.rejects(resolveVisualBatch(unknown, 1000, 0, false));
    assert.equal((await resolveVisualBatch(unknown, 1000, 0, true)).operationId, plan.batches[0].operationId);
    const done = await advanceVisualBatch(unknown, 1000, 0, { kind: "complete", outputHash: "a".repeat(64) });
    assert.equal(done.promptFormat, plan.promptFormat);
    const notSent = await advanceVisualBatch(done, 1000, 1, { kind: "not_sent" });
    const retry = await retryNotSentVisualBatch(notSent, 1000, 1);
    assert.equal(retry.promptFormat, plan.promptFormat);
  }
});


test("unknown visual batches are fenced and captures advance in page order", async () => {
  const initial = await createVisualBatchState(input());
  await assert.rejects(resolveVisualBatch(initial, 1000, 1, false));
  const unknown = await advanceVisualBatch(initial, 1000, 0, { kind: "unknown" });
  await assert.rejects(resolveVisualBatch(unknown, 1000, 0, false));
  assert.equal((await resolveVisualBatch(unknown, 1000, 0, true)).operationId, initial.batches[0].operationId);
  const complete = await advanceVisualBatch(unknown, 1000, 0, { kind: "complete", outputHash: "a".repeat(64) });
  assert.deepEqual((await resolveVisualBatch(complete, 1000, 1, false)).images.map((image) => image.page), [3, 4]);
});


test("only a proven unsent visual child can be replaced without changing completed siblings", async () => {
  let state = await createVisualBatchState(input());
  state = await advanceVisualBatch(state, 1000, 0, { kind: "complete", outputHash: "a".repeat(64) });
  const completed = structuredClone(state.batches[0]);
  const previous = state.batches[1].operationId;
  const unknown = await advanceVisualBatch(state, 1000, 1, { kind: "unknown" });
  await assert.rejects(retryNotSentVisualBatch(unknown, 1000, 1));
  const notSent = await advanceVisualBatch(state, 1000, 1, { kind: "not_sent" });
  const retried = await retryNotSentVisualBatch(notSent, 1000, 1);
  assert.deepEqual(retried.batches[0], completed);
  assert.notEqual(retried.batches[1].operationId, previous);
  assert.equal(retried.batches[1].state, "pending");
  assert.equal(await verifyVisualBatchState(retried, 1000), true);
});
