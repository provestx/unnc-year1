// Uses synthetic model responses only. No credentials or real provider requests.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import {
  reportedModelUsage,
  promptCacheCounters,
  summarizeModelUsage,
  aggregateModelUsage,
} from "../lib/model-usage.mjs";

const app = path.resolve(import.meta.dirname, ".."),
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-usage-tests-"));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  entryPoints: [path.join(app, "cloud/grader.ts")],
  outfile: path.join(temp, "grader.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const { bindSyntheticModelCompletion } = await import(
  pathToFileURL(path.join(temp, "grader.mjs"))
);
await build({
  entryPoints: [path.join(app, "cloud/learning/model.ts")],
  outfile: path.join(temp, "learning-model.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const learningModel = await import(
  pathToFileURL(path.join(temp, "learning-model.mjs"))
);
await build({
  entryPoints: [path.join(app, "lib/learning/validation.ts")],
  outfile: path.join(temp, "learning-validation.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const { strictGradeValidator } = await import(
  pathToFileURL(path.join(temp, "learning-validation.mjs"))
);
after(() => {
  fs.rmSync(temp, { recursive: true, force: true });
});

const measured = {
  model: "deepseek-flash",
  usage: {
    prompt_tokens: 120,
    completion_tokens: 20,
    total_tokens: 140,
    prompt_cache_hit_tokens: 80,
    prompt_cache_miss_tokens: 40,
    completion_tokens_details: { reasoning_tokens: 5 },
  },
};
const metadata = reportedModelUsage(measured);
test("provider-reported DeepSeek counts are retained without response content", () => {
  assert.deepEqual(metadata, {
    provider: "deepseek",
    model: "deepseek-flash",
    promptTokens: 120,
    completionTokens: 20,
    totalTokens: 140,
    cacheHitTokens: 80,
    cacheMissTokens: 40,
    reasoningTokens: 5,
  });
  const unsafe = {
    ...measured,
    id: "private-id",
    secret: "private-secret",
    messages: ["private-answer"],
  };
  assert.deepEqual(reportedModelUsage(unsafe), metadata);
  assert.equal(
    reportedModelUsage(measured, "https://api.deepseek.com.attacker.invalid")
      .provider,
    "custom",
  );
});
test("missing, malformed and negative counts stay unknown; reported zero is meaningful", () => {
  for (const value of [
    undefined,
    null,
    -1,
    NaN,
    Infinity,
    1.1,
    "120",
    true,
    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    const result = reportedModelUsage({
      usage: { prompt_tokens: value, total_tokens: value },
    });
    assert.equal(result.promptTokens, null);
    assert.equal(result.totalTokens, null);
  }
  assert.equal(
    reportedModelUsage({ usage: { prompt_tokens: 0 } }).promptTokens,
    0,
  );
  assert.equal(
    reportedModelUsage({ model: "private\nanswer", usage: {} }).model,
    null,
  );
  assert.equal(
    reportedModelUsage({ usage: { prompt_tokens: 120, completion_tokens: 20 } })
      .totalTokens,
    null,
    "never derive unreported usage",
  );
});
test("OpenAI-compatible cached-token detail is accepted without guessing cache misses", () => {
  const usage = reportedModelUsage(
    {
      usage: {
        prompt_tokens: 90,
        prompt_tokens_details: { cached_tokens: 50 },
      },
    },
    "https://model.invalid",
  );
  assert.equal(usage.provider, "custom");
  assert.equal(usage.cacheHitTokens, 50);
  assert.equal(usage.cacheMissTokens, null);
});
test("partial observations retain unknown totals and complete fields remain summable", () => {
  const summary = summarizeModelUsage([
    metadata,
    { ...metadata, totalTokens: null, cacheHitTokens: null },
  ]);
  assert.equal(summary.calls, 2);
  assert.equal(summary.reportedCalls, 1);
  assert.equal(summary.promptTokens, 240);
  assert.equal(summary.totalTokens, null);
  assert.equal(summary.cacheHitTokens, null);
  assert.equal(summarizeModelUsage([]).totalTokens, null);
  assert.equal(
    summarizeModelUsage([
      { ...metadata, totalTokens: Number.MAX_SAFE_INTEGER },
      metadata,
    ]).totalTokens,
    null,
    "overflow is unknown",
  );
});
test("guided feedback counts each attempt once and old graded items are not counted as zero", () => {
  const summary = aggregateModelUsage([
    {
      guidedPractice: true,
      verdict: "正确",
      subItems: [{ drillAttempts: [{ usage: metadata }, { usage: metadata }] }],
    },
  ]);
  assert.equal(summary.calls, 2);
  assert.equal(summary.totalTokens, 280);
  assert.equal(summary.cacheHitTokens, 160);
  const partial = aggregateModelUsage([
    { verdict: "正确", usage: metadata },
    { verdict: "错误" },
  ]);
  assert.equal(partial.calls, 2);
  assert.equal(partial.reportedCalls, 1);
  assert.equal(partial.totalTokens, null);
  assert.equal(aggregateModelUsage([{ verdict: null }]).calls, 0);
  assert.equal(
    aggregateModelUsage([{ verdict: "正确", usage: metadata }]).totalTokens,
    140,
  );
});
// The revision-note gradeItem path was retired. Exercise the current learning
// executor with synthetic ports while retaining the original fail-closed,
// single-send, usage and core/minor distinction assertions.
async function currentLearningHarness({
  usage = { inputTokens: 120, outputTokens: 20 },
  verdict = "correct",
  errorKind = "none",
} = {}) {
  const id = (n) => `${String(n).padStart(8, "0")}-1111-4111-8111-111111111111`;
  const source = { page: 1, excerptHash: "a".repeat(64), unit: "page" };
  const request = {
    actor: {
      kind: "account",
      accountId: id(1),
      dataOwner: id(1),
      username: "Synthetic_User",
      role: "user",
      capabilities: [],
      grantRevision: "synthetic-grant",
    },
    sessionId: id(2),
    operationId: id(3),
    attemptId: id(4),
    requestHash: "",
    source: {
      selection: {
        materialVersionId: id(5),
        setId: id(6),
        setRevision: "set-1",
        questionIds: ["Q1"],
      },
      questions: [
        { questionId: "Q1", prompt: "Synthetic question?", sources: [source] },
      ],
      fingerprint: "b".repeat(64),
    },
    answers: [
      {
        answerId: id(7),
        questionId: "Q1",
        text: "Synthetic answer",
        savedAt: "2026-10-12T20:00:00Z",
        grade: null,
      },
    ],
  };
  request.requestHash = await learningModel.learningModelHash(request);
  const output = {
    schemaVersion: "unnc-private-grade-v1",
    items: [
      {
        answerId: id(7),
        questionId: "Q1",
        verdict,
        errorKind,
        feedback: "Synthetic feedback.",
        nextPrompt: "Apply the synthetic concept.",
        sources: [source],
      },
    ],
  };
  const calls = { sends: [], settlements: [] };
  const options = {
    mode: "synthetic",
    stage: "acceptance",
    maxContextCharacters: 8000,
    maxOutputTokens: 512,
    budget: {
      async reserve() {
        return { reservationId: "synthetic-reservation" };
      },
      async authorizeSend() {},
      async settle(_id, result) {
        calls.settlements.push(result);
      },
    },
    egress: { async authorize() {} },
    transport: {
      async send(value) {
        calls.sends.push(value);
        return usage === null ? { output } : { output, usage };
      },
    },
    validator: strictGradeValidator,
  };
  return {
    request,
    output,
    calls,
    options,
    run: () =>
      learningModel
        .createLearningModel(options)
        .grade(request, undefined, async () => {}),
  };
}

test("configured keys and cloned environments cannot enable current model execution", async () => {
  let sends = 0;
  const bound = { GRADER_API_KEY: "synthetic-key" };
  bindSyntheticModelCompletion(bound, async () => {
    sends++;
    throw Error("unexpected send");
  });
  for (const env of [
    bound,
    { ...bound },
    {
      GRADER_API_KEY: "synthetic-key",
      GRADER_BASE_URL: "https://untrusted-model.invalid",
    },
  ]) {
    assert.throws(
      () => learningModel.createLearningModel(env),
      (error) => error.code === "MODEL_DISABLED",
    );
  }
  assert.equal(learningModel.createLearningModel().enabled, false);
  await assert.rejects(
    learningModel
      .createLearningModel()
      .grade((await currentLearningHarness()).request),
    (error) => error.code === "MODEL_DISABLED",
  );
  assert.equal(sends, 0);
});

test("current synthetic execution sends once and settles only reported usage", async () => {
  const h = await currentLearningHarness();
  assert.deepEqual(await h.run(), h.output);
  assert.equal(h.calls.sends.length, 1);
  assert.deepEqual(h.calls.sends[0], learningModel.modelPayload(h.request));
  assert.deepEqual(h.calls.settlements, [
    { state: "reported", usage: { inputTokens: 120, outputTokens: 20 } },
  ]);
  assert.ok(!JSON.stringify(h.calls.settlements).includes("Synthetic answer"));
});

test("current valid feedback without usage stays unknown and sends only once", async () => {
  const h = await currentLearningHarness({ usage: null });
  assert.deepEqual(await h.run(), h.output);
  assert.equal(h.calls.sends.length, 1);
  assert.deepEqual(h.calls.settlements, [{ state: "unknown" }]);
});

test("current partial feedback preserves the difference between core and minor errors", async () => {
  for (const errorKind of ["core", "minor"]) {
    const h = await currentLearningHarness({ verdict: "partial", errorKind });
    const result = await h.run();
    assert.equal(result.items[0].verdict, "partial");
    assert.equal(result.items[0].errorKind, errorKind);
    assert.equal(h.calls.sends.length, 1);
  }
});

test("current validation marks an inconsistent correct/core result invalid", async () => {
  const h = await currentLearningHarness({
    verdict: "correct",
    errorKind: "core",
  });
  const result = await h.run();
  assert.equal(result.items.length, 0);
  assert.equal(result.failures.length, 1);
  assert.equal(result.failures[0].reason, "invalid");
  assert.equal(h.calls.sends.length, 1);
  assert.deepEqual(h.calls.settlements, [
    { state: "reported", usage: { inputTokens: 120, outputTokens: 20 } },
  ]);
});
test("cache observations whitelist counters only, including real zero and unknown", () => {
  for (const [usage, hit, miss] of [
    [{ prompt_cache_hit_tokens: 80, prompt_cache_miss_tokens: 40 }, 80, 40],
    [{ prompt_tokens_details: { cached_tokens: 0 } }, 0, null],
    [{ prompt_tokens_details: { cached_tokens: 121 } }, null, null],
    [
      { prompt_cache_hit_tokens: 100, prompt_cache_miss_tokens: 21 },
      null,
      null,
    ],
    [{}, null, null],
  ]) {
    const parsed = reportedModelUsage({
      model: "private",
      usage: { prompt_tokens: 120, ...usage },
    });
    assert.deepEqual(
      promptCacheCounters({
        ...parsed,
        requestId: "private",
        content: "private",
      }),
      { promptTokens: 120, cacheHitTokens: hit, cacheMissTokens: miss },
    );
  }
});
