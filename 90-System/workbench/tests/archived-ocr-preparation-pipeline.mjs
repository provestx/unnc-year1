import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "ocr-pipeline-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
await createRequire(require.resolve("wrangler/package.json"))("esbuild").build({
  stdin: {
    contents:
      'export {stageArchivedPdfPages} from "./lib/materials/archived-ocr-preparation.ts"',
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "pipeline.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const { stageArchivedPdfPages } = await import(
  pathToFileURL(path.join(temp, "pipeline.mjs"))
);
const state = (stagedPages, pageCount = 16) => ({
  revisionId: "revision",
  stagedPages,
  pageCount,
});
const images = (first, count = 1) =>
  Array.from(
    { length: count },
    (_, i) => new File(["synthetic"], `page-${first + i}.png`),
  );
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

test("prepares the next batch during uploads while preserving exact page order", async () => {
  const firstStage = deferred(),
    release = deferred(),
    preparedNext = deferred();
  const sent = [],
    prepared = [],
    progress = [];
  const running = stageArchivedPdfPages({
    initial: state(0),
    signal: new AbortController().signal,
    prepare: async (first) => {
      prepared.push(first);
      if (first === 2) preparedNext.resolve();
      return images(first);
    },
    stage: async (_revision, page, image) => {
      sent.push([page, image.name]);
      if (page === 1) {
        firstStage.resolve();
        await release.promise;
      }
      return state(page);
    },
    progress: (value) => progress.push(value.stagedPages),
  });
  await firstStage.promise;
  await preparedNext.promise;
  assert.deepEqual(sent, [[1, "page-1.png"]]);
  release.resolve();
  assert.equal((await running).stagedPages, 16);
  assert.deepEqual(
    prepared,
    Array.from({ length: 16 }, (_, i) => i + 1),
  );
  assert.deepEqual(
    sent,
    Array.from({ length: 16 }, (_, i) => [i + 1, `page-${i + 1}.png`]),
  );
  assert.deepEqual(
    progress,
    Array.from({ length: 16 }, (_, i) => i + 1),
  );
});

test("failed upload cancels speculative preparation and never stages later pages", async () => {
  const failure = new Error("synthetic stage failure"),
    sent = [];
  let nextSignal;
  await assert.rejects(
    stageArchivedPdfPages({
      initial: state(0),
      signal: new AbortController().signal,
      prepare: (first, signal) =>
        first === 1
          ? Promise.resolve(images(1))
          : new Promise((_resolve, reject) => {
              nextSignal = signal;
              signal.addEventListener(
                "abort",
                () => reject(new Error("cancelled")),
                { once: true },
              );
            }),
      stage: async (_revision, page) => {
        sent.push(page);
        if (page === 1) throw failure;
        return state(page);
      },
      progress: () => {},
    }),
    (error) => error === failure,
  );
  assert.deepEqual(sent, [1]);
  assert.equal(nextSignal.aborted, true);
});

test("preparation failure stops subsequent uploads after the in-flight page returns", async () => {
  const firstInFlight = deferred(),
    release = deferred(),
    nextStarted = deferred();
  const failure = new Error("synthetic next batch failure"),
    sent = [],
    progress = [];
  const running = stageArchivedPdfPages({
    initial: state(0),
    signal: new AbortController().signal,
    prepare: async (first) => {
      if (first === 1) return images(1);
      nextStarted.resolve();
      throw failure;
    },
    stage: async (_revision, page) => {
      sent.push(page);
      firstInFlight.resolve();
      await release.promise;
      return state(page);
    },
    progress: (value) => progress.push(value.stagedPages),
  });
  await firstInFlight.promise;
  await nextStarted.promise;
  // Let the rejection handler record failure before the in-flight response.
  await Promise.resolve();
  release.resolve();
  await assert.rejects(running, (error) => error === failure);
  assert.deepEqual(sent, [1]);
  assert.deepEqual(progress, [1]);
});

test("an incomplete prefetched range stops subsequent uploads", async () => {
  const started = deferred(),
    release = deferred(),
    prepared = deferred();
  const sent = [];
  const running = stageArchivedPdfPages({
    initial: state(0),
    signal: new AbortController().signal,
    prepare: async (first) => {
      if (first === 1) return images(1);
      prepared.resolve();
      return images(2, 0);
    },
    stage: async (_revision, page) => {
      sent.push(page);
      started.resolve();
      await release.promise;
      return state(page);
    },
    progress: () => {},
  });
  await started.promise;
  await prepared.promise;
  await new Promise((resolve) => setImmediate(resolve));
  release.resolve();
  await assert.rejects(running, { code: "INVALID_RESPONSE" });
  assert.deepEqual(sent, [1]);
});

test("resumes from the server checkpoint and rejects incomplete prepared ranges", async () => {
  const prepared = [],
    sent = [];
  const result = await stageArchivedPdfPages({
    initial: state(8, 10),
    signal: new AbortController().signal,
    prepare: async (first) => {
      prepared.push(first);
      return images(first);
    },
    stage: async (_revision, page) => {
      sent.push(page);
      return state(page, 10);
    },
    progress: () => {},
  });
  assert.equal(result.stagedPages, 10);
  assert.deepEqual(prepared, [9, 10]);
  assert.deepEqual(sent, [9, 10]);
  await assert.rejects(
    stageArchivedPdfPages({
      initial: state(8, 10),
      signal: new AbortController().signal,
      prepare: async () => images(9, 2),
      stage: async () => {
        throw new Error("must not stage");
      },
      progress: () => {},
    }),
    { code: "INVALID_RESPONSE" },
  );
});

test("cancelled parent stops new page uploads and cancels preparation", async () => {
  const parent = new AbortController(),
    sent = [];
  let nextSignal;
  await assert.rejects(
    stageArchivedPdfPages({
      initial: state(0),
      signal: parent.signal,
      prepare: (first, signal) =>
        first === 1
          ? Promise.resolve(images(1))
          : new Promise((_resolve, reject) => {
              nextSignal = signal;
              signal.addEventListener(
                "abort",
                () => reject(new Error("cancelled")),
                { once: true },
              );
            }),
      stage: async (_revision, page) => {
        sent.push(page);
        parent.abort();
        return state(page);
      },
      progress: () => {},
    }),
  );
  assert.deepEqual(sent, [1]);
  assert.equal(nextSignal.aborted, true);
});
