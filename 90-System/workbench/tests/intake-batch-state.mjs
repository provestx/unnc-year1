import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "intake-batch-state-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents:
      'export * from "./cloud/intake/batch-state.ts";export * from "./cloud/intake/text-batch-runner.ts";export * from "./cloud/intake/batch-merge.ts";export { ModelNotSentError } from "./lib/intake/errors.ts";',
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "state.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const {
  ModelNotSentError,
  createTextBatchState,
  verifyTextBatchState,
  resolveTextBatch,
  advanceTextBatch,
  resumeNotSentTextBatch,
  resumeSettledValidationTextBatch,
  runTextBatchStep,
  mergeValidatedBatchDrafts,
} = await import(pathToFileURL(path.join(temp, "state.mjs")));
const ids = [1, 2, 3, 4].map(
  (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
);
const pages = [
  { page: 1, unit: "page", text: "ab😀cd" },
  { page: 2, unit: "page", text: "" },
];
const batches = [
  [{ page: 1, unit: "page", start: 0, end: 4, text: "ab😀" }],
  [
    { page: 1, unit: "page", start: 4, end: 6, text: "cd" },
    { page: 2, unit: "page", start: 0, end: 0, text: "" },
  ],
];
const create = (overrides = {}) =>
  createTextBatchState({
    ownerId: ids[0],
    intakeId: ids[1],
    parentOperationId: ids[2],
    workingRevision: ids[3],
    originalSha256: "a".repeat(64),
    pages,
    batches,
    ...overrides,
  });

test("batch identities bind parent, original, plan and immutable source", async () => {
  const state = await create();
  assert.equal(await verifyTextBatchState(state, pages), true);
  assert.deepEqual(state, await create());
  assert.notEqual(state.batches[0].operationId, state.batches[1].operationId);
  assert.notEqual(
    state.batches[0].operationId,
    (await create({ ownerId: ids[1] })).batches[0].operationId,
  );
  assert.equal(
    await verifyTextBatchState(state, [
      { ...pages[0], text: "xx😀cd" },
      pages[1],
    ]),
    false,
  );
  const tampered = structuredClone(state);
  tampered.batches[0].slices[0].end--;
  assert.equal(await verifyTextBatchState(tampered, pages), false);
});

test("checkpoints preserve source and require sequential recovery", async () => {
  const initial = await create();
  await assert.rejects(
    advanceTextBatch(initial, pages, 1, {
      kind: "complete",
      outputHash: "a".repeat(64),
    }),
  );
  const unknown = (
    await advanceTextBatch(initial, pages, 0, { kind: "unknown" })
  ).state;
  assert.equal(initial.batches[0].state, "pending");
  await assert.rejects(
    advanceTextBatch(unknown, pages, 1, {
      kind: "complete",
      outputHash: "b".repeat(64),
    }),
  );
  const recovered = (
    await advanceTextBatch(unknown, pages, 0, {
      kind: "complete",
      outputHash: "a".repeat(64),
    })
  ).state;
  assert.equal(recovered.batches[0].state, "complete");
  assert.equal(
    (await resolveTextBatch(recovered, pages, 1, false)).operationId,
    recovered.batches[1].operationId,
  );
  await assert.rejects(
    advanceTextBatch(recovered, pages, 0, {
      kind: "complete",
      outputHash: "a".repeat(64),
    }),
  );
});

test("runner checkpoints each child and unknown only recovers a captured result", async () => {
  let current = await create();
  const calls = [];
  const checkpoint = async (previous, next) => {
    if (JSON.stringify(previous) !== JSON.stringify(current)) return false;
    current = next;
    return true;
  };
  const run = async (input) => {
    calls.push({
      index: input.index,
      operationId: input.operationId,
      capturedOnly: input.capturedOnly,
    });
    if (input.index === 0 && !input.capturedOnly)
      throw Error("response unknown");
    return { value: `result ${input.index}` };
  };
  await assert.rejects(
    runTextBatchStep({ state: current, pages, run, checkpoint }),
  );
  assert.equal(current.batches[0].state, "unknown");
  const first = await runTextBatchStep({
    state: current,
    pages,
    run,
    checkpoint,
  });
  assert.equal(first.complete, false);
  const second = await runTextBatchStep({
    state: current,
    pages,
    run,
    checkpoint,
  });
  assert.equal(second.complete, true);
  assert.deepEqual(
    calls.map((call) => [call.index, call.capturedOnly]),
    [
      [0, false],
      [0, true],
      [1, false],
    ],
  );
  assert.equal(calls[0].operationId, calls[1].operationId);
  assert.notEqual(calls[0].operationId, calls[2].operationId);
});

test("expired send window defers the next child and resumes without resending the first", async () => {
  let current = await create(),
    allowed = true;
  const calls = [];
  const checkpoint = async (_before, next) => {
    current = next;
    return true;
  };
  const run = async (batch) => {
    calls.push(batch.operationId);
    return { synthetic: batch.index };
  };
  const step = () =>
    runTextBatchStep({
      state: current,
      pages,
      beforeSend: async () => allowed,
      run,
      checkpoint,
    });
  await step();
  assert.equal(current.batches[0].state, "complete");
  allowed = false;
  const deferred = await step();
  assert.equal(deferred.deferred, true);
  assert.equal(current.batches[1].state, "pending");
  assert.equal(calls.length, 1);
  allowed = true;
  const resumed = await step();
  assert.equal(resumed.complete, true);
  assert.deepEqual(
    calls,
    current.batches.map((batch) => batch.operationId),
  );
  assert.equal(new Set(calls).size, 2);
});

test("an expired window allows capture-only recovery but cannot resend an unknown child", async () => {
  let current = await create();
  const calls = [];
  const checkpoint = async (_before, next) => {
    current = next;
    return true;
  };
  await assert.rejects(
    runTextBatchStep({
      state: current,
      pages,
      checkpoint,
      run: async (batch) => {
        calls.push([batch.operationId, batch.capturedOnly]);
        throw Error("lost response");
      },
    }),
  );
  assert.equal(current.batches[0].state, "unknown");
  await runTextBatchStep({
    state: current,
    pages,
    checkpoint,
    beforeSend: async () => false,
    run: async (batch) => {
      calls.push([batch.operationId, batch.capturedOnly]);
      return { captured: true };
    },
  });
  assert.equal(current.batches[0].state, "complete");
  const next = await runTextBatchStep({
    state: current,
    pages,
    checkpoint,
    beforeSend: async () => false,
    run: async () => {
      throw Error("new send must remain deferred");
    },
  });
  assert.equal(next.deferred, true);
  assert.deepEqual(
    calls.map((call) => call[1]),
    [false, true],
  );
  assert.equal(calls[0][0], calls[1][0]);
});

test("batch merge flags classification disagreement and reports whole-item limits", () => {
  const make = (index) => ({
    schemaVersion: "unnc-stage2-v1",
    classification: {
      courseId: index ? ids[1] : ids[0],
      academicYear: "2026-2027",
      term: "semester_1",
      officialWeek: null,
      materialType: "lecture",
      title: "Source",
      confidence: "high",
      evidence: [{ page: 1, unit: "page", excerpt: "source" }],
    },
    tasks: [],
    warnings: [],
    recallQuestions: Array.from({ length: 8 }, (_, n) => ({
      prompt: `Question ${index}-${n}`,
      sources: [{ page: 1, unit: "page", excerpt: "source" }],
    })),
  });
  const result = mergeValidatedBatchDrafts([make(0), make(1)]);
  assert.equal(result.classification.confidence, "low");
  assert.equal(result.recallQuestions.length, 8);
  assert.ok(
    result.recallQuestions.some((item) =>
      item.prompt.startsWith("Question 1-"),
    ),
  );
  assert.ok(result.warnings.some((item) => item.includes("分类结果不一致")));
  assert.ok(result.warnings.some((item) => item.includes("8 道练习")));
});

test("coverage cannot omit, reorder or split source, and unknown blocks later completion", async () => {
  await assert.rejects(create({ batches: [batches[1]] }), {
    code: "INVALID_INPUT",
  });
  await assert.rejects(
    create({
      batches: [[{ ...batches[0][0], end: 3, text: "ab\ud83d" }], batches[1]],
    }),
    { code: "INVALID_INPUT" },
  );
  const state = await create();
  state.batches[0].state = "unknown";
  await assert.rejects(resolveTextBatch(state, pages, 0, false));
  assert.equal(
    (await resolveTextBatch(state, pages, 0, true)).operationId,
    state.batches[0].operationId,
  );
  await assert.rejects(resolveTextBatch(state, pages, 1, true));
  state.batches[1].state = "complete";
  state.batches[1].outputHash = "b".repeat(64);
  assert.equal(await verifyTextBatchState(state, pages), false);
  state.batches[1].state = "pending";
  delete state.batches[1].outputHash;
  assert.equal(await verifyTextBatchState(state, pages), true);
});

test("a proved not-sent batch is not replaced in the same turn", async () => {
  let current = await create();
  const previous = current.batches[0].operationId;
  let calls = 0;
  let checkpoints = 0;
  await assert.rejects(
    runTextBatchStep({
      state: current,
      pages,
      checkpoint: async () => {
        checkpoints++;
        return true;
      },
      run: async (batch) => {
        calls++;
        assert.equal(batch.operationId, previous);
        throw new ModelNotSentError();
      },
    }),
    ModelNotSentError,
  );
  assert.equal(calls, 1);
  assert.equal(checkpoints, 0);
  assert.equal(current.batches[0].operationId, previous);
  assert.equal(current.batches[0].retry, undefined);
  assert.equal(current.batches[0].state, "pending");
  const resumed = await resumeNotSentTextBatch(current, pages, 0);
  assert.equal(resumed.batches[0].retry, 1);
  assert.notEqual(resumed.batches[0].operationId, previous);
  assert.equal(resumed.batches[1].operationId, current.batches[1].operationId);
  assert.equal(await verifyTextBatchState(resumed, pages), true);
  const again = await resumeNotSentTextBatch(resumed, pages, 0);
  assert.equal(again.batches[0].retry, 2);
  assert.notEqual(again.batches[0].operationId, resumed.batches[0].operationId);
  let capped = again;
  for (let retry = 2; retry < 100; retry++)
    capped = await resumeNotSentTextBatch(capped, pages, 0);
  assert.equal(capped.batches[0].retry, 100);
  await assert.rejects(resumeNotSentTextBatch(capped, pages, 0), {
    code: "INVALID_INPUT",
  });
});

test("a proved quota refusal never sends or automatically replaces the child", async () => {
  const state = await create();
  let calls = 0;
  let checkpoints = 0;
  await assert.rejects(
    runTextBatchStep({
      state,
      pages,
      checkpoint: async () => {
        checkpoints++;
        return true;
      },
      run: async () => {
        calls++;
        throw new ModelNotSentError("USAGE_LIMIT", 429, true);
      },
    }),
    (error) =>
      error instanceof ModelNotSentError && error.code === "USAGE_LIMIT",
  );
  assert.equal(calls, 1);
  assert.equal(checkpoints, 0);
  assert.equal(state.batches[0].state, "pending");
  assert.equal(state.batches[0].retry, undefined);
});

test("a settled-validation replacement is a new child and keeps later pending batches", async () => {
  const current = await create();
  current.batches[0].state = "unknown";
  const previous = current.batches[0].operationId;
  const later = current.batches[1].operationId;
  const next = await resumeSettledValidationTextBatch(current, pages, 0);
  assert.equal(next.batches[0].state, "pending");
  assert.equal(next.batches[0].chargedRetry, 1);
  assert.notEqual(next.batches[0].operationId, previous);
  assert.equal(next.batches[1].operationId, later);
  assert.equal(await verifyTextBatchState(next, pages), true);
  const again = await resumeSettledValidationTextBatch(next, pages, 0);
  assert.equal(again.batches[0].chargedRetry, 2);
  assert.notEqual(again.batches[0].operationId, next.batches[0].operationId);
  let capped = again;
  for (let retry = 2; retry < 10; retry++)
    capped = await resumeSettledValidationTextBatch(capped, pages, 0);
  assert.equal(capped.batches[0].chargedRetry, 10);
  await assert.rejects(resumeSettledValidationTextBatch(capped, pages, 0), {
    code: "INVALID_INPUT",
  });
});

test("a chargedRetry child can take a not_sent resume without minting another paid generation", async () => {
  let current = await create();
  current.batches[0].state = "unknown";
  current = await resumeSettledValidationTextBatch(current, pages, 0);
  const paid = current.batches[0].operationId;
  const chargedRetry = current.batches[0].chargedRetry;
  current = await resumeNotSentTextBatch(current, pages, 0);
  assert.equal(current.batches[0].chargedRetry, chargedRetry);
  assert.equal(current.batches[0].retry, 1);
  assert.notEqual(current.batches[0].operationId, paid);
  assert.equal(await verifyTextBatchState(current, pages), true);
});

test("capture-only preparation failure cannot replace an uncertain child", async () => {
  let current = await create();
  const previous = current.batches[0].operationId;
  let calls = 0;
  await assert.rejects(
    runTextBatchStep({
      state: current,
      pages,
      captureOnly: true,
      checkpoint: async (before, after) => {
        current = after;
        return true;
      },
      run: async ({ capturedOnly }) => {
        calls++;
        assert.equal(capturedOnly, true);
        throw new ModelNotSentError();
      },
    }),
    ModelNotSentError,
  );
  assert.equal(calls, 1);
  assert.equal(current.batches[0].operationId, previous);
  assert.equal(current.batches[0].state, "unknown");
  assert.equal(current.batches[0].retry, undefined);
});

test("continue capture stays per-batch so a later unknown does not rewrite an earlier pending child", async () => {
  const extraPages = [...pages, { page: 3, unit: "page", text: "z" }];
  const extraBatches = [
    ...batches,
    [{ page: 3, unit: "page", start: 0, end: 1, text: "z" }],
  ];
  let current = await create({ pages: extraPages, batches: extraBatches });
  current = (
    await advanceTextBatch(current, extraPages, 0, {
      kind: "complete",
      outputHash: "a".repeat(64),
    })
  ).state;
  current = (
    await advanceTextBatch(current, extraPages, 1, { kind: "unknown" })
  ).state;
  assert.equal(current.batches[2].state, "pending");
  const calls = [];
  const checkpoint = async (_previous, next) => {
    current = next;
    return true;
  };
  const run = async (input) => {
    calls.push({
      index: input.index,
      capturedOnly: input.capturedOnly,
    });
    return { value: `result ${input.index}` };
  };
  const first = await runTextBatchStep({
    state: current,
    pages: extraPages,
    captureOnly: false,
    run,
    checkpoint,
  });
  assert.equal(first.complete, false);
  assert.deepEqual(calls, [{ index: 1, capturedOnly: true }]);
  const second = await runTextBatchStep({
    state: current,
    pages: extraPages,
    captureOnly: false,
    run,
    checkpoint,
  });
  assert.equal(second.complete, true);
  assert.deepEqual(calls, [
    { index: 1, capturedOnly: true },
    { index: 2, capturedOnly: false },
  ]);
  assert.equal(current.batches[2].state, "complete");
});

test("continueAutomatic batch entry points keep captureFirst off", () => {
  const source = fs.readFileSync(
    path.join(app, "cloud/intake/service.ts"),
    "utf8",
  );
  const visual = source.slice(
    source.indexOf("async continueAutomaticVisualBatches"),
    source.indexOf("async continueAutomaticTextBatches"),
  );
  const text = source.slice(
    source.indexOf("async continueAutomaticTextBatches"),
    source.indexOf("async recoverAutomaticBatches"),
  );
  assert.match(visual, /processVisualBatches\([\s\S]*authority,\s*false,/);
  assert.match(text, /processTextBatches\([\s\S]*false,\s*false,\s*false,/);
  const recover = source.slice(
    source.indexOf("async recoverAutomaticBatches"),
    source.indexOf("async recoverAutomaticSingleFailure"),
  );
  assert.match(recover, /processVisualBatches\([\s\S]*authority,\s*true,/);
});

test("a failed retry checkpoint cannot dispatch a replacement child", async () => {
  const state = await create();
  let calls = 0;
  await assert.rejects(
    runTextBatchStep({
      state,
      pages,
      checkpoint: async () => false,
      run: async () => {
        calls++;
        throw new ModelNotSentError();
      },
    }),
    ModelNotSentError,
  );
  assert.equal(calls, 1);
  assert.equal(state.batches[0].retry, undefined);
});
