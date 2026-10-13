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
const { gradeItem, unchanged, bindSyntheticModelCompletion } = await import(
  pathToFileURL(path.join(temp, "grader.mjs"))
);
const syntheticEndpoint = "https://synthetic-model.invalid/chat/completions";
function syntheticEnv(overrides = {}) {
  const env = { GRADER_API_KEY: "synthetic-key", ...overrides };
  bindSyntheticModelCompletion(env, (body, signal) =>
    globalThis.fetch(syntheticEndpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer synthetic-only",
      },
      body: JSON.stringify(body),
      signal,
    }),
  );
  return env;
}
const actualFetch = globalThis.fetch;
after(() => {
  globalThis.fetch = actualFetch;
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
test("configured keys and cloned environments cannot enable model execution", async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    throw new Error("unexpected model request");
  };
  const bound = syntheticEnv();
  try {
    for (const env of [
      {
        GRADER_API_KEY: "synthetic-key",
        GRADER_BASE_URL: "https://untrusted-model.invalid",
        GRADER_MODEL: "deepseek-flash",
      },
      { ...bound },
    ]) {
      await assert.rejects(
        gradeItem(
          env,
          {
            id: "CALC-W03-RQ01",
            course: "CALC",
            week: "Week03",
            question: "synthetic question",
            answer: "synthetic answer",
            state: "answered",
          },
          undefined,
          "synthetic course",
          "synthetic revision",
          "2026-10-10",
        ),
        /MODEL_DISABLED/,
      );
    }
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = actualFetch;
  }
});
test("explicit synthetic execution retains safe usage and sends one fixed Flash request", async () => {
  let calls = 0;
  const result = {
    verdict: "正确",
    core_error: false,
    substantive: false,
    gaps: "",
    misconceptions: "",
    key_points: ["synthetic key"],
    knowledge_point: "synthetic",
    basis: "synthetic",
    uncertain: "",
    next_stem: "synthetic stem",
    next_questions: [],
  };
  globalThis.fetch = async (url, options) => {
    calls++;
    assert.equal(url, syntheticEndpoint);
    assert.equal(options.headers.Authorization, "Bearer synthetic-only");
    assert.ok(options.signal instanceof AbortSignal);
    const body = JSON.parse(options.body);
    assert.equal(body.model, "deepseek-flash");
    assert.deepEqual(body.thinking, { type: "disabled" });
    assert.deepEqual(body.response_format, { type: "json_object" });
    assert.equal(body.max_tokens, 8192);
    assert.equal(body.stream, false);
    assert.ok(!Object.hasOwn(body, "reasoning_effort"));
    return Response.json({
      ...measured,
      choices: [
        { finish_reason: "stop", message: { content: JSON.stringify(result) } },
      ],
    });
  };
  const item = {
    id: "CALC-W03-RQ01",
    course: "CALC",
    week: "Week03",
    question: "synthetic question",
    answer: "synthetic answer",
    state: "answered",
  };
  const review = await gradeItem(
    syntheticEnv({
      GRADER_BASE_URL: "https://untrusted-model.invalid",
      GRADER_MODEL: "untrusted-model",
      GRADER_REASONING: "high",
    }),
    item,
    undefined,
    "synthetic course",
    "synthetic revision",
    "2026-10-10",
  );
  assert.equal(calls, 1);
  assert.equal(review.verdict, "正确");
  assert.deepEqual(review.usage, metadata);
  assert.deepEqual(JSON.parse(JSON.stringify(review)).usage, metadata);
  assert.ok(!JSON.stringify(review.usage).includes("synthetic"));
  const skipped = unchanged({ ...item, state: "skipped" }, undefined);
  assert.equal(skipped.usage, undefined);
  assert.equal(calls, 1);
  globalThis.fetch = actualFetch;
});
test("compatible responses without usage still grade successfully with unknown observations", async () => {
  globalThis.fetch = async () =>
    Response.json({
      model: "deepseek-flash",
      choices: [
        {
          finish_reason: "stop",
          message: {
            content: JSON.stringify({
              verdict: "错误",
              core_error: true,
              substantive: true,
              gaps: "",
              misconceptions: "",
              key_points: ["synthetic"],
              knowledge_point: "synthetic",
              basis: "synthetic",
              uncertain: "",
              next_stem: "synthetic",
              next_questions: [],
            }),
          },
        },
      ],
    });
  const review = await gradeItem(
    syntheticEnv({
      GRADER_BASE_URL: "https://model.invalid",
    }),
    {
      id: "CALC-W03-RQ01",
      course: "CALC",
      week: "Week03",
      question: "synthetic",
      answer: "不会",
      state: "answered",
    },
    undefined,
    "synthetic",
    "synthetic",
    "2026-10-10",
  );
  assert.equal(review.verdict, "错误");
  assert.equal(review.usage.provider, "deepseek");
  assert.equal(review.usage.model, "deepseek-flash");
  assert.equal(review.usage.totalTokens, null);
  globalThis.fetch = actualFetch;
});
test("a partially correct answer with a core error always counts as a substantive error", async () => {
  const graded = async (flags) => {
    globalThis.fetch = async () =>
      Response.json({
        model: "deepseek-flash",
        choices: [
          {
            finish_reason: "stop",
            message: {
              content: JSON.stringify({
                verdict: "部分正确",
                gaps: "",
                misconceptions: "",
                key_points: ["synthetic"],
                knowledge_point: "synthetic",
                basis: "synthetic",
                uncertain: "",
                next_stem: "1. synthetic？2. synthetic？",
                next_questions: [],
                ...flags,
              }),
            },
          },
        ],
      });
    try {
      return await gradeItem(
        syntheticEnv(),
        {
          id: "CALC-W03-RQ01",
          course: "CALC",
          week: "Week03",
          question: "synthetic question",
          answer: "synthetic answer",
          state: "answered",
        },
        undefined,
        "synthetic course",
        "synthetic revision",
        "2026-10-10",
      );
    } finally {
      globalThis.fetch = actualFetch;
    }
  };
  // Model flags disagree: core error but "not substantive".
  const core = await graded({ core_error: true, substantive: false });
  assert.equal(core.coreError, true);
  assert.equal(core.mastery, "未掌握");
  assert.equal(core.substantive, true);
  // Ordinary gaps stay non-substantive and only drop to 模糊.
  const minor = await graded({ core_error: false, substantive: false });
  assert.equal(minor.mastery, "模糊");
  assert.equal(minor.substantive, false);
});
