import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "luna-offline-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents:
      'export * from "./cloud/openai-luna-offline.ts"; export * from "./cloud/model-request-proof.ts"; export * from "./cloud/production-openai.ts";',
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "module.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const api = await import(pathToFileURL(path.join(temp, "module.mjs")));
const body = () => ({
  model: "gpt-6-luna",
  choices: [
    {
      index: 0,
      finish_reason: "stop",
      message: { role: "assistant", refusal: null, content: '{"items":[]}' },
    },
  ],
  usage: {
    prompt_tokens: 100,
    completion_tokens: 20,
    total_tokens: 120,
    prompt_tokens_details: { cached_tokens: 30, cache_write_tokens: 40 },
    completion_tokens_details: { reasoning_tokens: 5 },
  },
});

test("OpenAI transport fails closed without configured secret and only calls injected fetch", async () => {
  const request = JSON.stringify(
    api.prepareLunaTextRequest({
      system: "fixture",
      user: JSON.stringify({
        source: "fixture",
        originalSha256: "a".repeat(64),
        upstreamOcrCaptureSha256: null,
      }),
      maxOutputTokens: 40,
      effort: "none",
    }),
  );
  let sends = 0,
    before = 0;
  const fetch = async (url, init) => {
    sends++;
    assert.equal(url, "https://api.openai.com/v1/chat/completions");
    assert.equal(init.redirect, "manual");
    return Response.json(body());
  };
  const missing = api.createProductionOpenAITransport({}, { fetch });
  await assert.rejects(() =>
    missing(request, new AbortController().signal, () => before++),
  );
  assert.equal(sends, 0);
  assert.equal(before, 0);
  const transport = api.createProductionOpenAITransport(
    { OPENAI_API_KEY: "SYNTHETIC_ONLY" },
    { fetch },
  );
  const result = await transport(
    request,
    new AbortController().signal,
    () => before++,
  );
  assert.equal(result.status, 200);
  assert.equal(sends, 1);
  assert.equal(before, 1);
});

test("offline request has explicit model, bounded output and no persistence", () => {
  const req = api.prepareLunaTextRequest({
    system: "synthetic",
    user: "synthetic",
    maxOutputTokens: 40,
    effort: "none",
  });
  assert.equal(req.model, "gpt-6-luna");
  assert.equal(req.store, false);
  assert.equal(req.max_completion_tokens, 40);
  assert.equal("thinking" in req, false);
  assert.throws(() =>
    api.prepareLunaTextRequest({
      system: "x",
      user: "y",
      maxOutputTokens: 8193,
      effort: "low",
    }),
  );
});
test("refusal, truncation, ambiguous JSON and wrong model fail closed", () => {
  assert.deepEqual(api.parseLunaResponse(body()), { items: [] });
  for (const mutate of [
    (x) => {
      x.choices[0].message.refusal = "no";
    },
    (x) => {
      x.choices[0].finish_reason = "length";
    },
    (x) => {
      x.choices[0].message.content = '{"a":1,"a":2}';
    },
    (x) => {
      x.model = "other";
    },
  ]) {
    const x = body();
    mutate(x);
    assert.throws(() => api.parseLunaResponse(x));
  }
});
test("intake visual envelope uses the existing bounded UTF-8 budget", () => {
  const medium = body();
  medium.choices[0].message.content = JSON.stringify({
    visualPages: [{ page: 1, text: "字".repeat(18000) }],
  });
  assert.throws(() => api.lunaResponseContent(medium));
  assert.equal(
    api.lunaResponseContent(medium, true),
    medium.choices[0].message.content,
  );
  const oversized = body();
  oversized.choices[0].message.content = JSON.stringify({
    text: "字".repeat(43000),
  });
  assert.throws(() => api.lunaResponseContent(oversized, true));
  medium.choices[0].finish_reason = "length";
  assert.throws(() => api.lunaResponseContent(medium, true));
});
test("usage preserves unknown and validates separate cache write accounting", () => {
  assert.equal(api.lunaUsage(body()).cacheWriteTokens, 40);
  const missing = body();
  delete missing.usage;
  assert.equal(api.lunaUsage(missing), null);
  const invalid = body();
  invalid.usage.prompt_tokens_details.cache_write_tokens = 80;
  assert.equal(api.lunaUsage(invalid), null);
  const absent = body();
  delete absent.usage.prompt_tokens_details;
  assert.equal(api.lunaUsage(absent).cacheReadTokens, null);
});

test("synthetic quote uses conservative cache-write and long-context rates", () => {
  const quote = api.quoteLunaSynthetic({
    inputUpperTokens: 1_000_000,
    outputUpperTokens: 1000,
    syntheticCnyMicrosPerUsd: 7_000_000,
  });
  assert.equal(quote.syntheticOnly, true);
  assert.equal(quote.costMicros, 3_505_250);
  assert.throws(() =>
    api.quoteLunaSynthetic({
      inputUpperTokens: 1,
      outputUpperTokens: 1,
      syntheticCnyMicrosPerUsd: 0,
    }),
  );
});

test("synthetic request proof binds provider, model and price revision", async () => {
  const now = Date.parse("2026-11-01T12:00:00Z");
  const facts = {
    evidenceRef: "synthetic",
    modelVersion: "synthetic",
    priceVersion: "synthetic-v1",
    checkedAt: "2026-11-01T00:00:00Z",
    expiresAt: "2026-11-02T00:00:00Z",
    purposes: ["intake_draft"],
    bound: {
      kind: "hosted_complete_input",
      inputTokens: 1000,
      completeAcceptedBillableInput: true,
      evidenceSha256: "a".repeat(64),
    },
    settlement: {
      currency: "CNY",
      peakUncachedInputMicrosPerMillion: 2500000,
      peakOutputMicrosPerMillion: 5000000,
      outputIncludesReasoning: true,
      roundingQuantumMicros: 1,
      minimumChargeMicros: 0,
      fixedRequestChargeMicros: 0,
      noOtherChargesInSupportedScope: true,
      evidenceSha256: "b".repeat(64),
    },
    maxOutputTokens: 64,
  };
  const templates = [
    { id: "intake-v1", purpose: "intake_draft", text: "synthetic" },
  ];
  const accountId = crypto.randomUUID();
  const input = {
    actor: {
      kind: "account",
      accountId,
      dataOwner: accountId,
      username: "SyntheticUser",
      role: "user",
      capabilities: ["own:uploads:write"],
      grantRevision: "fixture",
    },
    operationId: crypto.randomUUID(),
    attemptId: crypto.randomUUID(),
    resource: { kind: "intake", id: crypto.randomUUID() },
    purpose: "intake_draft",
    source: { kind: "text", text: "synthetic", originalSha256: "a".repeat(64) },
    templateId: "intake-v1",
    maxOutputTokens: 32,
  };
  const prep = async (evidence) =>
    api.prepareModelRequest(
      api.createSyntheticModelProofAuthority(evidence, templates),
      input,
      now,
    );
  const a = await prep({ ...facts, provider: "openai" });
  const b = await prep({
    ...facts,
    provider: "openai",
    priceVersion: "synthetic-v2",
  });
  const c = await prep(facts);
  assert.notEqual(a.requestHash, b.requestHash);
  assert.notEqual(a.requestHash, c.requestHash);
  const wire = JSON.parse(api.requirePreparedModelRequest(a).body);
  assert.equal(wire.model, "gpt-6-luna");
  assert.equal(wire.max_completion_tokens, 32);
  assert.equal(api.quoteModelRequest(a, now).inputUpperTokens, 1000);
});
test("OpenAI rejection retains only allowlisted diagnostics without resending", async () => {
  const request = JSON.stringify(
    api.prepareLunaTextRequest({
      system: "fixture",
      user: JSON.stringify({
        source: "fixture",
        originalSha256: "a".repeat(64),
        upstreamOcrCaptureSha256: null,
      }),
      maxOutputTokens: 40,
      effort: "none",
    }),
  );
  let sends = 0;
  const secret = "private-fixture-must-not-escape";
  const transport = api.createProductionOpenAITransport(
    { OPENAI_API_KEY: "synthetic-key" },
    {
      fetch: async () => {
        sends++;
        return new Response(
          JSON.stringify({
            error: { code: "model_not_found", message: secret },
          }),
          { status: 403, headers: { "x-request-id": "req_1234567890abcdef" } },
        );
      },
    },
  );
  let observed;
  try {
    await transport(request, new AbortController().signal, () => {});
  } catch (error) {
    observed = error;
  }
  assert.equal(observed.status, 403);
  assert.equal(observed.providerCategory, "model_not_found");
  assert.equal(observed.providerRequestId, "req_1234567890abcdef");
  assert.doesNotMatch(
    JSON.stringify(observed),
    /private-fixture|synthetic-key/,
  );
  assert.equal(sends, 1);
  const untrusted = api.createProductionOpenAITransport(
    { OPENAI_API_KEY: "synthetic-key" },
    {
      fetch: async () =>
        new Response(
          JSON.stringify({ error: { code: secret, message: secret } }),
          { status: 403, headers: { "x-request-id": secret } },
        ),
    },
  );
  await assert.rejects(
    () => untrusted(request, new AbortController().signal, () => {}),
    (error) =>
      error.status === 403 &&
      error.providerCategory === "other" &&
      error.providerRequestId === undefined,
  );
  const oversized = api.createProductionOpenAITransport(
    { OPENAI_API_KEY: "synthetic-key" },
    { fetch: async () => new Response("x".repeat(8193), { status: 403 }) },
  );
  await assert.rejects(
    () => oversized(request, new AbortController().signal, () => {}),
    (error) => error.status === 403 && error.providerCategory === "other",
  );
});
