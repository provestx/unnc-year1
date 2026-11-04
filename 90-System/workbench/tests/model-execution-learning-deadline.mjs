// Actual executor and budget guard, with local controlled I/O and no provider.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const app = path.resolve(import.meta.dirname, "..");
const temporary = fs.mkdtempSync(
  path.join(os.tmpdir(), "unnc-learning-deadline-"),
);
after(() => fs.rmSync(temporary, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const outfile = path.join(temporary, "executor.mjs");
await build({
  stdin: {
    resolveDir: app,
    loader: "ts",
    contents: `export * from "./cloud/model-request-proof.ts";
      export {createSyntheticModelExecutor} from "./cloud/model-execution.ts";
      export {FiniteBudgetGuard,APPROVED_PLATFORM_AI_LIMITS} from "./cloud/intake/budget.ts";
      export {SYNTHETIC_CAPTURE} from "./lib/learning/synthetic-capture-scope.ts";
      export {strictGradeValidator} from "./lib/learning/validation.ts";
      export {LearningError} from "./lib/learning/domain.ts";
      export {ProviderHttpError} from "./lib/intake/errors.ts";
      export {bindGradeSources} from "./cloud/learning/source-binding.ts";
      export {gradeOutputTokens} from "./cloud/learning/grading-plan.ts";
      export * from "./cloud/learning/timing.ts";`,
  },
  outfile,
  bundle: true,
  platform: "node",
  format: "esm",
});
const api = await import(pathToFileURL(outfile));
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
const aborted = (signal) =>
  signal.aborted
    ? Promise.resolve()
    : new Promise((resolve) =>
        signal.addEventListener("abort", resolve, { once: true }),
      );

async function fixture(
  t,
  {
    revalidate,
    begin,
    beforeSend,
    read,
    reserve,
    transport,
    validateOutput,
    purpose = "private_learning_grade",
    settlement,
    finish,
    timeoutMs = 150,
    preflightMs = 1000,
    captureTarget = false,
  } = {},
) {
  const logs = [];
  t.mock.method(console, "error", (line) => logs.push(JSON.parse(line)));
  const created = captureTarget
    ? api.SYNTHETIC_CAPTURE.expiresAt - 1000
    : Date.now();
  let clock = captureTarget ? created : undefined;
  const now = () => clock ?? Date.now();
  const saved = new Map();
  const store = {
    async read(key) {
      await read?.(key);
      return saved.get(key) ?? null;
    },
    async compareAndSwap(key, previous, next) {
      if ((saved.get(key) ?? null) !== previous) return false;
      saved.set(key, next);
      return true;
    },
  };
  const accountId = captureTarget
    ? api.SYNTHETIC_CAPTURE.ownerId
    : crypto.randomUUID();
  const raw = {
    actor: {
      kind: "account",
      accountId,
      dataOwner: accountId,
      username: "SyntheticUser",
      role: "user",
      capabilities: [
        purpose === "intake_draft" ? "own:uploads:write" : "own:learning:grade",
      ],
      grantRevision: "synthetic-1",
    },
    purpose,
    operationId: crypto.randomUUID(),
    attemptId: crypto.randomUUID(),
    resource: {
      kind: purpose === "intake_draft" ? "intake" : "learning_session",
      id: crypto.randomUUID(),
    },
    templateId: "learning",
    maxOutputTokens: 64,
    source: {
      kind: "text",
      text: "Synthetic source only.",
      originalSha256: "c".repeat(64),
    },
  };
  if (captureTarget) {
    const scope = api.SYNTHETIC_CAPTURE;
    raw.resource.id = scope.sessionId;
    raw.operationId = scope.operationIds[0];
    raw.maxOutputTokens = 8192;
    raw.source.text = JSON.stringify({
      domain: "unnc-learning-model-v1",
      sessionId: raw.resource.id,
      operationId: raw.operationId,
      source: {
        fingerprint: scope.sourceFingerprint,
        selection: {
          materialVersionId: scope.materialId,
          questionIds: [scope.questionId],
        },
        questions: [
          {
            questionId: scope.questionId,
            prompt: scope.prompt,
            sourceText: [
              { text: scope.sourceText, excerptHash: scope.excerptHash },
            ],
          },
        ],
      },
      answers: [
        {
          answerId: crypto.randomUUID(),
          questionId: scope.questionId,
          text: scope.answer,
        },
      ],
    });
  }
  const expiresAt = new Date(created + 600000).toISOString();
  const authority = api.createSyntheticModelProofAuthority(
    {
      evidenceRef: "synthetic-only",
      modelVersion: "SYNTHETIC",
      priceVersion: "SYNTHETIC",
      checkedAt: new Date(created - 60000).toISOString(),
      expiresAt,
      purposes: [raw.purpose],
      bound: {
        kind: "hosted_complete_input",
        inputTokens: 1000,
        completeAcceptedBillableInput: true,
        evidenceSha256: "a".repeat(64),
      },
      settlement: {
        currency: "CNY",
        peakUncachedInputMicrosPerMillion: 2000000,
        peakOutputMicrosPerMillion: 8000000,
        outputIncludesReasoning: true,
        roundingQuantumMicros: 1,
        minimumChargeMicros: 0,
        fixedRequestChargeMicros: 0,
        noOtherChargesInSupportedScope: true,
        evidenceSha256: "b".repeat(64),
      },
      maxOutputTokens: captureTarget ? 8192 : 64,
    },
    [{ id: "learning", purpose: raw.purpose, text: "SYNTHETIC: return JSON." }],
  );
  const prepared = await api.prepareModelRequest(authority, raw, now());
  const quote = api.quoteModelRequest(prepared, now());
  const permit = api.issueModelExecutionPermit(
    quote,
    new Date(created + 120000).toISOString(),
    now(),
  );
  const limits = { ...api.APPROVED_PLATFORM_AI_LIMITS };
  delete limits.timeZone;
  const guard = new api.FiniteBudgetGuard({
    store,
    now: () => new Date(now()),
    policy: {
      ...limits,
      model: "deepseek-flash",
      intakeIds: purpose === "intake_draft" ? [raw.resource.id] : [],
      ...(purpose === "intake_draft" ? {} : { resourceScopes: [raw.resource] }),
      expiresAt,
      maxCalls: 10,
      perCallCostMicros: 1000000,
      maxInputBytes: 256000,
      maxOutputTokens: captureTarget ? 8192 : 64,
    },
  });
  const approve = guard.approveResourceRequest.bind(guard);
  guard.approveResourceRequest = async (input) => {
    const approval = await approve(input);
    await reserve?.();
    return approval;
  };
  let identities = 0,
    sends = 0,
    begins = 0,
    finished;
  const executor = api.createSyntheticModelExecutor({
    store,
    guard,
    now,
    timeoutMs,
    learningPreflightTimeoutMs: preflightMs,
    ...Object.fromEntries(
      ["learningLedger", "intakeLedger"].map((name) => [
        name,
        {
          async begin() {
            begins++;
            await begin?.();
          },
          async beforeSend(_start, signal) {
            await beforeSend?.(signal);
          },
          async finish(result) {
            finished = result;
            await finish?.();
          },
        },
      ]),
    ),
    async revalidate(_request, _actor, signal) {
      await revalidate?.(++identities, signal);
    },
    validateOutput: validateOutput ?? (async (value) => value),
    verifySettlement: settlement ?? (async () => null),
    async transport(...args) {
      sends++;
      if (transport) return transport(...args);
      throw Error("Synthetic transport must never run");
    },
  });
  return {
    execute: (signal) => executor.execute(prepared, quote, permit, { signal }),
    recover: () =>
      executor.execute(prepared, quote, permit, { recoveryOnly: true }),
    expirePermit() {
      clock = created + 120001;
    },
    get sends() {
      return sends;
    },
    get begins() {
      return begins;
    },
    get finished() {
      return finished;
    },
    get record() {
      return JSON.parse(
        saved.get(`execution.${accountId}.${raw.operationId}`) ?? "null",
      );
    },
    replaceRecord(record) {
      saved.set(
        `execution.${accountId}.${raw.operationId}`,
        JSON.stringify(record),
      );
    },
    get reservation() {
      return JSON.parse(saved.get("platform-ai-budget") ?? "null")
        ?.reservations[0];
    },
    logs,
    get diagnosticCapture() {
      return (
        JSON.parse(
          saved.get(`execution.${accountId}.${raw.operationId}`) ?? "null",
        )?.syntheticCapture ?? null
      );
    },
    seedHistoricalCapture(capture) {
      const key = `execution.${accountId}.${raw.operationId}`;
      const record = JSON.parse(saved.get(key));
      saved.set(key, JSON.stringify({ ...record, syntheticCapture: capture }));
    },
  };
}

const gradingContext = {
  answers: [
    {
      answerId: "11111111-1111-4111-8111-111111111111",
      questionId: "Q1",
      text: "no",
    },
  ],
  source: {
    questions: [
      {
        questionId: "Q1",
        prompt: "Explain the synthetic concept.",
        sources: [{ page: 1, excerptHash: "a".repeat(64) }],
      },
    ],
  },
};
const gradingOutput = () => ({
  schemaVersion: "unnc-private-grade-v1",
  items: [
    {
      answerId: gradingContext.answers[0].answerId,
      questionId: "Q1",
      verdict: "incorrect",
      errorKind: "core",
      feedback:
        "The answer does not explain the concept; give its defining condition.",
      nextPrompt: "What is the defining condition?",
      sources: gradingContext.source.questions[0].sources,
    },
  ],
});

test("output budget is bounded by question count and preserves older queued jobs", () => {
  assert.equal(api.gradeOutputTokens(1, 8192), 6144);
  assert.equal(api.gradeOutputTokens(2, 8192), 8192);
  assert.equal(api.gradeOutputTokens(4, 8192), 8192);
  assert.equal(api.gradeOutputTokens(20, 8192), 8192);
  assert.equal(api.gradeOutputTokens(1, 2048), 2048);
  for (const bad of [0, 21, -1, 1.5])
    assert.throws(() => api.gradeOutputTokens(bad, 8192));
});

test("guided source binding accepts valid feedback and still rejects actual format defects", async () => {
  const request = { ...gradingContext, guided: { questionId: "Q1" } };
  const output = gradingOutput();
  delete output.items[0].sources;
  output.items[0].keyPoints = ["Synthetic key point."];
  const bound = api.bindGradeSources(output, request);
  assert.equal(Object.hasOwn(bound, "formatUnmatched"), false);
  const result = await api.strictGradeValidator.validate(bound, request);
  assert.deepEqual(
    result.items[0].sources,
    gradingContext.source.questions[0].sources,
  );
  const malformed = { ...output, unexpected: "unexpected" };
  await assert.rejects(
    api.strictGradeValidator.validate(
      api.bindGradeSources(malformed, request),
      request,
    ),
    (error) => error.code === "UNSAFE_OUTPUT",
  );
});

test("server source binding fills only the matching question without trusting conflicts or claimed provenance", async () => {
  const omitted = gradingOutput();
  delete omitted.items[0].sources;
  const serverBound = await api.strictGradeValidator.validate(
    api.bindGradeSources(omitted, gradingContext),
    gradingContext,
  );
  assert.equal(serverBound.items.length, 1);
  assert.equal(Object.hasOwn(serverBound.items[0], "sourceOrigin"), false);
  assert.deepEqual(
    serverBound.items[0].sources,
    gradingContext.source.questions[0].sources,
  );
  assert.equal(Object.hasOwn(omitted.items[0], "sources"), false);
  const supplied = await api.strictGradeValidator.validate(
    api.bindGradeSources(gradingOutput(), gradingContext),
    gradingContext,
  );
  assert.equal(Object.hasOwn(supplied.items[0], "sourceOrigin"), false);
  // Ordinary feedback always displays the authorized server source; model
  // claims are not accepted as provenance, even when feedback remains usable.
  for (const mutate of [
    (o) => {
      o.items[0].sources = [{ page: 2, excerptHash: "b".repeat(64) }];
    },
    (o) => {
      o.items[0].sourceOrigin = "server_bound";
    },
  ]) {
    const output = gradingOutput();
    mutate(output);
    const checked = await api.strictGradeValidator.validate(
      api.bindGradeSources(output, gradingContext),
      gradingContext,
    );
    assert.deepEqual(
      checked.items[0].sources,
      gradingContext.source.questions[0].sources,
    );
    assert.equal(Object.hasOwn(checked.items[0], "sourceOrigin"), false);
  }
  for (const mutate of [
    (o) => {
      o.items[0].answerId = "22222222-2222-4222-8222-222222222222";
    },
    (o) => {
      o.items[0].questionId = "OTHER";
    },
    (o) => {
      o.items.push(structuredClone(o.items[0]));
    },
  ]) {
    const output = gradingOutput();
    mutate(output);
    const checked = await api.strictGradeValidator.validate(
      api.bindGradeSources(output, gradingContext),
      gradingContext,
    );
    assert.equal(checked.items.length, 0);
    assert.equal(checked.failures.length, 1);
  }
});
const jsonResponse = (content) =>
  Response.json({
    model: "deepseek-flash",
    choices: [
      { finish_reason: "stop", message: { role: "assistant", content } },
    ],
    usage: { prompt_tokens: 1000, completion_tokens: 2, total_tokens: 1002 },
  });
const syntheticSettlement = async () => ({
  currency: "CNY",
  chargedCostMicros: 2016,
  settlementRef: "synthetic-settlement",
});

test("closed synthetic capture never logs new content and historical records remain intact", async (t) => {
  const logged = [];
  t.mock.method(console, "log", (line) => logged.push(line));
  const invalid = '{"synthetic":1';
  const f = await fixture(t, {
    captureTarget: true,
    timeoutMs: 5000,
    settlement: syntheticSettlement,
    transport: async (_body, _signal, beforeSend) => {
      beforeSend();
      return jsonResponse(invalid);
    },
  });
  const first = await f.execute();
  assert.deepEqual(first.output.items, []);
  assert.equal(f.diagnosticCapture, null);
  assert.deepEqual(logged, []);
  const historical = { version: 1, content: "SYNTHETIC_HISTORICAL_CAPTURE" };
  f.seedHistoricalCapture(historical);
  assert.deepEqual((await f.execute()).output.items, []);
  assert.equal(f.sends, 1);
  assert.deepEqual(f.diagnosticCapture, historical);
  assert.deepEqual(logged, []);
});

test("executor does not capture successful synthetic responses", async (t) => {
  const logged = [];
  t.mock.method(console, "log", (line) => logged.push(line));
  const f = await fixture(t, {
    captureTarget: true,
    timeoutMs: 5000,
    settlement: syntheticSettlement,
    transport: async (_body, _signal, beforeSend) => {
      beforeSend();
      return jsonResponse('{"synthetic":true}');
    },
  });
  assert.deepEqual((await f.execute()).output, { synthetic: true });
  assert.equal(f.diagnosticCapture, null);
  assert.deepEqual(logged, []);
});

for (const [name, wrap] of [
  ["plain", (raw) => raw],
  ["fenced", (raw) => "```json\n" + raw + "\n```"],
  ["BOM and fenced", (raw) => "\uFEFF \n```JSON\r\n" + raw + "\r\n```\n"],
])
  test(`executor validates and replays ${name} grading content without a second send or charge`, async (t) => {
    let settlements = 0,
      finishes = 0;
    const expected = gradingOutput(),
      content = wrap(JSON.stringify(expected));
    const f = await fixture(t, {
      timeoutMs: 5000,
      settlement: async () => {
        settlements++;
        return syntheticSettlement();
      },
      finish: async () => {
        finishes++;
      },
      validateOutput: (output) =>
        api.strictGradeValidator.validate(output, gradingContext),
      transport: async (_body, _signal, beforeSend) => {
        beforeSend();
        return jsonResponse(content);
      },
    });
    const first = await f.execute();
    assert.deepEqual(first.output, expected);
    assert.equal(
      JSON.parse(first.capture.rawResponse).choices[0].message.content,
      content,
    );
    assert.equal(f.finished.billing, "reported");
    assert.equal(f.reservation.state, "consumed");
    assert.deepEqual((await f.execute()).output, expected);
    assert.equal(f.sends, 1);
    // Quote verification runs twice; the durable ledger finishes only once.
    assert.equal(settlements, 2);
    assert.equal(finishes, 1);
  });

for (const content of [
  '```json\n{"items":',
  '```json\n{"items":[],"items":[1]}\n```',
])
  test("malformed grading content stays settled without a verdict or automatic retry", async (t) => {
    const f = await fixture(t, {
      timeoutMs: 5000,
      settlement: syntheticSettlement,
      transport: async (_body, _signal, beforeSend) => {
        beforeSend();
        return jsonResponse(content);
      },
    });
    const first = await f.execute();
    assert.deepEqual(first.output.items, []);
    assert.equal(f.finished.billing, "reported");
    assert.equal(f.reservation.state, "consumed");
    assert.deepEqual((await f.execute()).output.items, []);
    assert.equal(f.sends, 1);
  });

test("validated provider request id is retained when settled feedback fails validation", async (t) => {
  const f = await fixture(t, {
    timeoutMs: 5000,
    settlement: syntheticSettlement,
    validateOutput: async () => {
      throw new api.LearningError("UNSAFE_OUTPUT", 422);
    },
    transport: async (_body, _signal, beforeSend) => {
      beforeSend();
      const response = jsonResponse(JSON.stringify(gradingOutput()));
      response.headers.set("x-request-id", "synthetic-request-123");
      return response;
    },
  });
  await assert.rejects(f.execute(), { code: "UNSAFE_OUTPUT" });
  assert.equal(f.finished.billing, "reported");
  assert.equal(f.finished.providerRequestId, "synthetic-request-123");
  assert.equal(f.record.receipt, undefined);
  assert.equal(
    f.record.returnedLearningCapture.providerRequestId,
    "synthetic-request-123",
  );
  assert.equal(
    f.record.returnedLearningCapture.requestHash,
    f.record.requestHash,
  );
  assert.equal(f.record.returnedLearningCapture.attemptId, f.record.attemptId);
  assert.ok(f.record.returnedLearningCapture.rawResponse.includes("choices"));
  await assert.rejects(f.execute(), { code: "UNAVAILABLE" });
  assert.equal(f.sends, 1);
});

test("a persisted returned response can be validated and settled without a second send", async (t) => {
  let release, reached;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  const seen = new Promise((resolve) => {
    reached = resolve;
  });
  let validations = 0,
    finishes = 0;
  const f = await fixture(t, {
    timeoutMs: 5000,
    settlement: syntheticSettlement,
    finish: async () => {
      finishes++;
    },
    validateOutput: async (value) => {
      if (++validations === 1) {
        reached();
        await held;
      }
      return value;
    },
    transport: async (_body, _signal, beforeSend) => {
      beforeSend();
      return jsonResponse(JSON.stringify(gradingOutput()));
    },
  });
  const first = f.execute().catch((error) => error);
  await seen;
  assert.equal(f.record.state, "returned");
  const recovered = await f.recover();
  assert.deepEqual(recovered.output, gradingOutput());
  assert.equal(f.finished.billing, "reported");
  assert.equal(f.sends, 1);
  release();
  await first;
  assert.equal(f.sends, 1);
  assert.equal(finishes, 1);
});

test("recovery without a captured response never dispatches a model request", async (t) => {
  const f = await fixture(t, { settlement: syntheticSettlement });
  await assert.rejects(f.recover(), { code: "UNAVAILABLE" });
  assert.equal(f.sends, 0);
  assert.equal(f.record, null);
});

test("a previously reported validation failure reuses its exact ledger result when recovery succeeds", async (t) => {
  let validations = 0;
  const finishes = [];
  const f = await fixture(t, {
    timeoutMs: 5000,
    settlement: syntheticSettlement,
    finish: async () => {
      finishes.push(structuredClone(f.finished));
    },
    validateOutput: async (value) => {
      if (++validations === 1)
        throw new api.LearningError("UNSAFE_OUTPUT", 422);
      return value;
    },
    transport: async (_body, _signal, beforeSend) => {
      beforeSend();
      return jsonResponse(JSON.stringify(gradingOutput()));
    },
  });
  await assert.rejects(f.execute(), { code: "UNSAFE_OUTPUT" });
  assert.equal(f.record.state, "unknown");
  assert.equal(f.record.result.billing, "reported");
  const original = f.record,
    altered = structuredClone(original);
  altered.result.usage.promptTokens++;
  f.replaceRecord(altered);
  await assert.rejects(f.recover(), { code: "UNAVAILABLE" });
  assert.equal(finishes.length, 1);
  f.replaceRecord(original);
  const recovered = await f.recover();
  assert.deepEqual(recovered.output, gradingOutput());
  assert.equal(f.sends, 1);
  assert.equal(finishes.length, 2);
  assert.deepEqual(finishes[0], finishes[1]);
});

test("recovery rejects a changed captured response before settlement or another send", async (t) => {
  let release,
    reached,
    settlements = 0;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  const seen = new Promise((resolve) => {
    reached = resolve;
  });
  const f = await fixture(t, {
    timeoutMs: 5000,
    settlement: async () => {
      settlements++;
      return syntheticSettlement();
    },
    validateOutput: async (value) => {
      reached();
      await held;
      return value;
    },
    transport: async (_body, _signal, beforeSend) => {
      beforeSend();
      return jsonResponse(JSON.stringify(gradingOutput()));
    },
  });
  const first = f.execute().catch((error) => error);
  await seen;
  const record = f.record;
  record.returnedLearningCapture.rawResponse += " ";
  f.replaceRecord(record);
  await assert.rejects(f.recover(), { code: "UNAVAILABLE" });
  assert.equal(settlements, 1);
  assert.equal(f.sends, 1);
  release();
  await first;
});

test("captured receipt and usage are bound before any recovery ledger finish", async (t) => {
  let failFinish = true,
    finishAttempts = 0;
  const f = await fixture(t, {
    timeoutMs: 5000,
    settlement: syntheticSettlement,
    finish: async () => {
      finishAttempts++;
      if (failFinish) throw Error("synthetic ledger failure");
    },
    transport: async (_body, _signal, beforeSend) => {
      beforeSend();
      return jsonResponse(JSON.stringify(gradingOutput()));
    },
  });
  await assert.rejects(f.execute());
  const original = f.record;
  assert.equal(original.state, "captured");
  failFinish = false;
  for (const mutate of [
    (entry) => {
      entry.receipt.capture.rawResponse += " ";
    },
    (entry) => {
      entry.receipt.output.schemaVersion = "altered";
    },
    (entry) => {
      entry.result.usage.promptTokens--;
      entry.result.usage.totalTokens--;
    },
    (entry) => {
      entry.receipt.capture.chargedCostMicros++;
    },
  ]) {
    const altered = structuredClone(original);
    mutate(altered);
    f.replaceRecord(altered);
    await assert.rejects(f.recover());
    assert.equal(finishAttempts, 1);
  }
  f.replaceRecord(original);
  await f.recover();
  assert.equal(finishAttempts, 2);
  assert.equal(f.sends, 1);
});

test("intake accepts one complete JSON fence without repeating a request", async (t) => {
  let checked = 0;
  const f = await fixture(t, {
    purpose: "intake_draft",
    timeoutMs: 5000,
    settlement: syntheticSettlement,
    validateOutput: async (value) => {
      checked++;
      return value;
    },
    transport: async (_body, _signal, beforeSend) => {
      beforeSend();
      return jsonResponse('```json\n{"synthetic":true}\n```');
    },
  });
  assert.deepEqual((await f.execute()).output, { synthetic: true });
  assert.ok(checked > 0);
  assert.equal(f.finished.billing, "reported");
  assert.deepEqual((await f.execute()).output, { synthetic: true });
  assert.equal(f.sends, 1);
});

test("JSON wrapper tolerance cannot rebind another answer or turn malformed feedback into a grade", async (t) => {
  const output = gradingOutput();
  output.items[0].answerId = "22222222-2222-4222-8222-222222222222";
  const f = await fixture(t, {
    timeoutMs: 5000,
    settlement: syntheticSettlement,
    validateOutput: (value) =>
      api.strictGradeValidator.validate(value, gradingContext),
    transport: async (_body, _signal, beforeSend) => {
      beforeSend();
      return jsonResponse("```json\n" + JSON.stringify(output) + "\n```");
    },
  });
  const result = await f.execute();
  assert.equal(result.output.items.length, 0);
  assert.deepEqual(result.output.failures, [
    {
      answerId: gradingContext.answers[0].answerId,
      questionId: "Q1",
      reason: "mismatch",
    },
  ]);
  assert.equal(gradingContext.answers[0].text, "no");
  await f.execute();
  assert.equal(f.sends, 1);
});

for (const scenario of [
  "valid",
  "missing_source",
  "wrong_source",
  "wrong_answer",
]) {
  test(`repaired synthetic response retains strict identity and source checks: ${scenario}`, async (t) => {
    const output = gradingOutput();
    output.items[0].report = {
      missingPoints: [],
      allPoints: ["Synthetic point."],
      review: {
        options: [
          {
            afterDays: 2,
            localTime: "10:00",
            durationMinutes: 5,
            reason: "Review the definition.",
          },
          {
            afterDays: 5,
            localTime: "10:00",
            durationMinutes: 5,
            reason: "Check recall later.",
          },
        ],
      },
    };
    if (scenario === "missing_source") delete output.items[0].sources;
    if (scenario === "wrong_source")
      output.items[0].sources = [{ page: 2, excerptHash: "b".repeat(64) }];
    if (scenario === "wrong_answer")
      output.items[0].answerId = "22222222-2222-4222-8222-222222222222";
    const valid = JSON.stringify(output);
    const damaged = valid.replace(/\}\}\}\]\}$/u, "}}]}");
    assert.notEqual(damaged, valid);
    const f = await fixture(t, {
      timeoutMs: 5000,
      settlement: syntheticSettlement,
      validateOutput: (value) =>
        api.strictGradeValidator.validate(value, gradingContext),
      transport: async (_body, _signal, beforeSend) => {
        beforeSend();
        return jsonResponse(damaged);
      },
    });
    const result = await f.execute();
    assert.equal(result.output.items.length, scenario === "valid" ? 1 : 0);
    if (scenario !== "valid") assert.equal(result.output.failures.length, 1);
    await f.execute();
    assert.equal(f.sends, 1);
  });
}

for (const identity of [1, 2, 3])
  test(`learning deadline stops later I/O at identity check ${identity}`, async (t) => {
    const entered = deferred(),
      release = deferred();
    let phaseSignal,
      laterReads = 0;
    const f = await fixture(t, {
      preflightMs: 100,
      async revalidate(count, signal) {
        if (count !== identity) return;
        phaseSignal = signal;
        entered.resolve();
        await release.promise;
        if (signal.aborted) return;
        laterReads++;
      },
    });
    // Native AbortSignal.timeout is unref'ed in Node; this keeps the test alive.
    const keepAlive = setTimeout(() => {}, 5000);
    t.after(() => clearTimeout(keepAlive));
    const result = assert.rejects(f.execute(), { code: "UNAVAILABLE" });
    await entered.promise;
    await aborted(phaseSignal);
    release.resolve();
    await result;
    assert.equal(laterReads, 0);
    assert.equal(f.sends, 0);
    if (identity === 1) {
      assert.equal(f.record, null);
      assert.equal(f.reservation, undefined);
    } else {
      assert.equal(f.record.failurePhase, "preflight_timeout");
      assert.equal(f.record.state, "unknown");
      assert.equal(f.finished.billing, "unknown");
      assert.equal(f.reservation.state, "unknown");
      assert.equal(f.reservation.reservedCostMicros, 1000000);
      await assert.rejects(f.execute(), { code: "UNAVAILABLE" });
      assert.equal(f.sends, 0);
    }
  });

for (const boundary of ["reserve", "begin"])
  test(`late ${boundary} acknowledgment is recorded unknown without sending`, async (t) => {
    const entered = deferred(),
      release = deferred(),
      caller = new AbortController();
    const f = await fixture(t, {
      [boundary]: async () => {
        entered.resolve();
        await release.promise;
      },
    });
    let returned = false;
    const result = assert
      .rejects(f.execute(caller.signal), { code: "UNAVAILABLE" })
      .then(() => {
        returned = true;
      });
    await entered.promise;
    caller.abort();
    await Promise.resolve();
    assert.equal(returned, false);
    release.resolve();
    await result;
    assert.equal(f.begins, 1);
    assert.equal(f.record.state, "unknown");
    assert.equal(f.finished.billing, "unknown");
    assert.equal(f.reservation.state, "unknown");
    assert.equal(f.reservation.reservedCostMicros, 1000000);
    assert.equal(f.sends, 0);
  });

test("permit expiry is persisted separately from a preflight timeout", async (t) => {
  let f;
  f = await fixture(t, {
    async revalidate(count) {
      if (count === 3) f.expirePermit();
    },
  });
  await assert.rejects(f.execute(), { code: "UNAVAILABLE" });
  assert.equal(f.record.failurePhase, "permit_expiry");
  assert.equal(f.record.state, "unknown");
  assert.equal(f.finished.billing, "unknown");
  assert.equal(f.reservation.state, "unknown");
  assert.equal(f.sends, 0);
  assert.ok(
    f.logs.some(
      (entry) =>
        entry.phase === "permit_expiry" && entry.code === "MODEL_DISABLED",
    ),
  );
});

for (const boundary of ["ledger", "budget-read"])
  test(`cancelled ${boundary} acknowledgment cannot start budget dispatch I/O`, async (t) => {
    const entered = deferred(),
      release = deferred(),
      caller = new AbortController();
    let gateRead = false,
      budgetReads = 0;
    const f = await fixture(t, {
      async beforeSend(signal) {
        assert.equal(signal.aborted, false);
        if (boundary === "budget-read") {
          gateRead = true;
          return;
        }
        entered.resolve();
        await release.promise;
      },
      async read(key) {
        if (key !== "platform-ai-budget") return;
        budgetReads++;
        if (!gateRead) return;
        gateRead = false;
        entered.resolve();
        await release.promise;
      },
    });
    const result = assert.rejects(f.execute(caller.signal), {
      code: "UNAVAILABLE",
    });
    await entered.promise;
    caller.abort();
    await result;
    const readsAtReturn = budgetReads;
    release.resolve();
    await new Promise(setImmediate);
    assert.equal(budgetReads, readsAtReturn);
    assert.equal(f.reservation.dispatchedAt, null);
    assert.equal(f.reservation.state, "unknown");
    assert.equal(f.reservation.reservedCostMicros, 1000000);
    assert.equal(f.sends, 0);
  });

test("executor timings separate provider headers/body/settlement/ledger without changing settled replay", async (t) => {
  let clock = 0;
  const observations = [];
  const f = await fixture(t, {
    timeoutMs: 5000,
    revalidate: async () => {
      clock += 2;
    },
    reserve: async () => {
      clock += 1;
    },
    begin: async () => {
      clock += 3;
    },
    beforeSend: async () => {
      clock += 5;
    },
    finish: async () => {
      clock += 17;
    },
    settlement: async () => {
      clock += 13;
      return {
        currency: "CNY",
        chargedCostMicros: 2016,
        settlementRef: "synthetic-settlement",
      };
    },
    transport: async (_body, _signal, beforeSend) => {
      beforeSend();
      clock += 11;
      const bytes = new TextEncoder().encode(
        JSON.stringify({
          model: "deepseek-flash",
          choices: [
            {
              finish_reason: "stop",
              message: {
                role: "assistant",
                content: '{"text":"PRIVATE_PROVIDER_OUTPUT_MARKER"}',
              },
            },
          ],
          usage: {
            prompt_tokens: 1000,
            completion_tokens: 2,
            total_tokens: 1002,
          },
        }),
      );
      return new Response(
        new ReadableStream({
          async pull(controller) {
            await new Promise(setImmediate);
            clock += 7;
            controller.enqueue(bytes);
            controller.close();
          },
        }),
      );
    },
  });
  const run = () =>
    api.withLearningTiming(
      "/api/local/v2/learning/grade",
      crypto.randomUUID(),
      async () => {
        await f.execute();
        return new Response("confirmed");
      },
      { now: () => clock, log: (entry) => observations.push(entry) },
    );
  assert.equal(await (await run()).text(), "confirmed");
  assert.equal(f.finished.billing, "reported");
  assert.equal(f.reservation.state, "consumed");
  for (const [metric, expected] of Object.entries({
    provider_headers: 11,
    provider_body: 7,
    settlement: 13,
    ledger: 17,
  }))
    assert.equal(observations[0].timingsMs[metric], expected, metric);
  assert.ok(observations[0].counts.model_auth >= 1);
  assert.ok(observations[0].counts.model_prepare >= 1);
  assert.ok(observations[0].counts.capture >= 1);
  assert.equal(observations[0].counts.model_budget, 1);
  assert.equal(await (await run()).text(), "confirmed");
  assert.equal(f.sends, 1);
  assert.equal(observations[1].counts.provider_headers, undefined);
  assert.equal(observations[1].counts.settlement, undefined);
  assert.ok(
    !JSON.stringify(observations).includes("PRIVATE_PROVIDER_OUTPUT_MARKER"),
  );
});

test("provider rejection persists request ID without changing uncertain billing", async (t) => {
  const f = await fixture(t, {
    purpose: "intake_draft",
    timeoutMs: 5000,
    transport: async (_body, _signal, beforeSend) => {
      beforeSend();
      throw new api.ProviderHttpError(
        403,
        "permission_denied",
        "req_1234567890abcdef",
      );
    },
  });
  await assert.rejects(f.execute(), { code: "UNAVAILABLE" });
  assert.equal(f.sends, 1);
  assert.equal(f.finished.billing, "unknown");
  assert.equal(f.finished.providerRequestId, "req_1234567890abcdef");
  assert.equal(f.record.result.providerRequestId, "req_1234567890abcdef");
  assert.equal(f.record.state, "unknown");
  const diagnostic = f.logs.find((entry) => entry.phase === "transport");
  assert.equal(diagnostic.providerCategory, "permission_denied");
  assert.equal(diagnostic.providerRequestId, "req_1234567890abcdef");
  await assert.rejects(f.execute(), { code: "UNAVAILABLE" });
  assert.equal(f.sends, 1);
});
