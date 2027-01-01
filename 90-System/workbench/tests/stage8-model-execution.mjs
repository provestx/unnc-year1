// Synthetic complete-bound/settlement facts only; actual disposable SQLite/D1.
// No production proof, provider transport, credentials or real material.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Miniflare, NoOpLog } from "miniflare";
import { sqliteDriver } from "./fixtures/stage2-runtime-fixture.mjs";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-stage8-model-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents:
      'export * from "./cloud/model-request-proof.ts";export * from "./cloud/model-execution.ts";export * from "./cloud/intake/budget.ts";export * from "./cloud/intake/ledger.ts";export * from "./cloud/intake/automatic-runner-lease.ts";export * from "./cloud/intake/durable-batch-slots.ts";export {ModelNotSentError, IntakeError} from "./lib/intake/errors.ts";export {INTAKE_RECALL_ONLY_TEMPLATE_ID} from "./cloud/intake/deepseek.ts";export {bindGradeSources} from "./cloud/learning/source-binding.ts";export {unparsedGradeDiagnostic} from "./lib/learning/raw-model-format.ts";',
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "api.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const api = await import(pathToFileURL(path.join(temp, "api.mjs")));
let externalFetchAttempts = 0;
const originalFetch = globalThis.fetch;
globalThis.fetch = () => {
  externalFetchAttempts++;
  throw new Error("OUTBOUND_DISABLED");
};
after(() => {
  globalThis.fetch = originalFetch;
  assert.equal(externalFetchAttempts, 0);
});

const epoch = Date.parse("2026-10-13T12:00:00Z");
const actor = () => {
  const accountId = crypto.randomUUID();
  return {
    kind: "account",
    accountId,
    dataOwner: accountId,
    username: "SyntheticUser",
    role: "user",
    capabilities: ["own:uploads:write", "own:learning:grade"],
    grantRevision: "synthetic-1",
  };
};
const evidence = () => ({
  evidenceRef: "synthetic-not-production",
  modelVersion: "SYNTHETIC-MODEL",
  priceVersion: "SYNTHETIC-PRICE",
  checkedAt: "2026-10-13T11:00:00Z",
  expiresAt: "2026-10-13T14:00:00Z",
  purposes: ["intake_draft", "private_learning_grade", "ocr"],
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
  maxOutputTokens: 64,
});
const templates = ["intake_draft", "private_learning_grade", "ocr"].map(
  (purpose) => ({
    id: purpose,
    purpose,
    text: "SYNTHETIC: return one JSON object from the supplied data.",
  }),
);
const authority = () =>
  api.createSyntheticModelProofAuthority(evidence(), templates);
const input = (overrides = {}) => ({
  actor: actor(),
  purpose: "intake_draft",
  operationId: crypto.randomUUID(),
  attemptId: crypto.randomUUID(),
  resource: { kind: "intake", id: crypto.randomUUID() },
  templateId: "intake_draft",
  maxOutputTokens: 64,
  source: {
    kind: "text",
    text: "Synthetic lecture; prepare chapter two.",
    originalSha256: "c".repeat(64),
  },
  ...overrides,
});
const response = (
  body = { text: "Synthetic verified output." },
  usage = { prompt_tokens: 1000, completion_tokens: 2, total_tokens: 1002 },
) =>
  new Response(
    JSON.stringify({
      model: "deepseek-flash",
      choices: [
        {
          finish_reason: "stop",
          message: { role: "assistant", content: JSON.stringify(body) },
        },
      ],
      ...(usage ? { usage } : {}),
    }),
    { headers: { "x-request-id": "synthetic-request" } },
  );
const rejected = (code) => (error) => {
  assert.equal(error.code, code);
  return true;
};

test("the complete encoded model request accepts its byte limit and rejects the next byte before quoting", async () => {
  const a = authority();
  const raw = input();
  const prepare = (text) =>
    api.prepareModelRequest(
      a,
      { ...raw, source: { ...raw.source, text } },
      epoch,
    );
  const base = await prepare("中");
  const overhead = base.inputBytes - Buffer.byteLength("中");
  const chinese = "中".repeat(50000);
  const filler = 256000 - overhead - Buffer.byteLength(chinese);
  assert.ok(filler > 0);
  const atLimit = await prepare(chinese + "x".repeat(filler));
  assert.equal(atLimit.inputBytes, 256000);
  assert.ok(api.quoteModelRequest(atLimit, epoch).costMicros > 0);
  await assert.rejects(
    prepare(chinese + "x".repeat(filler + 1)),
    rejected("INVALID_INPUT"),
  );
});

test("text batch envelope preview measures the exact encoded request", async () => {
  for (const provider of ["deepseek", "openai"]) {
    const a =
      provider === "deepseek"
        ? authority()
        : api.createSyntheticModelProofAuthority(
            { ...evidence(), provider },
            templates,
          );
    const raw = input({
      source: {
        kind: "text",
        text: '中"\\\n😀'.repeat(30),
        originalSha256: "c".repeat(64),
      },
    });
    const prepared = await api.prepareModelRequest(a, raw, epoch);
    const preview = api.previewTextModelBody(
      a,
      {
        templateId: raw.templateId,
        purpose: raw.purpose,
        maxOutputTokens: raw.maxOutputTokens,
        text: raw.source.text,
        originalSha256: raw.source.originalSha256,
      },
      epoch,
    );
    assert.equal(Buffer.byteLength(preview), prepared.inputBytes);
    assert.equal(
      createHash("sha256").update(preview).digest("hex"),
      prepared.bodySha256,
    );
    assert.equal(
      JSON.parse(preview).messages[1].content.includes(
        "upstreamOcrCaptureSha256",
      ),
      true,
    );
  }
});

async function fixture(t, runtime = "SQLite") {
  let db;
  if (runtime === "D1") {
    let egress = 0;
    const mf = new Miniflare({
      modules: true,
      script: "export default {fetch(){return new Response('synthetic')}}",
      compatibilityDate: "2026-05-15",
      host: "127.0.0.1",
      port: 0,
      inspectorPort: 0,
      cf: false,
      log: new NoOpLog(),
      d1Databases: { DB: "stage8-model-synthetic" },
      d1Persist: false,
      outboundService: () => {
        egress++;
        throw new Error("OUTBOUND_DISABLED");
      },
    });
    t.after(async () => {
      await mf.dispose();
      assert.equal(egress, 0);
    });
    db = await mf.getD1Database("DB");
  } else {
    const sql = new DatabaseSync(":memory:");
    t.after(() => sql.close());
    db = sqliteDriver(sql);
  }
  for (const ddl of [
    "CREATE TABLE workbench_snapshot(id TEXT PRIMARY KEY,payload TEXT NOT NULL)",
    "CREATE TABLE material_intakes(intake_id TEXT PRIMARY KEY,state TEXT NOT NULL,payload TEXT NOT NULL)",
    "CREATE TABLE material_model_calls(attempt_id TEXT PRIMARY KEY,intake_id TEXT NOT NULL,state TEXT NOT NULL,payload TEXT NOT NULL)",
    "CREATE TABLE synthetic_learning_calls(attempt_id TEXT PRIMARY KEY,payload TEXT NOT NULL)",
  ])
    await db.prepare(ddl).run();
  const store = new api.D1BudgetStateStore(db);
  const intakeLedger = new api.D1DraftAttemptLedger(db);
  const learningLedger = {
    async begin(start) {
      await db
        .prepare("INSERT INTO synthetic_learning_calls VALUES(?,?)")
        .bind(start.attemptId, JSON.stringify(start))
        .run();
    },
    async finish(result) {
      await db
        .prepare(
          "UPDATE synthetic_learning_calls SET payload=? WHERE attempt_id=?",
        )
        .bind(JSON.stringify(result), result.attemptId)
        .run();
    },
  };
  let clock = epoch,
    sends = 0;
  const requests = [];
  async function prepare(raw = input(), a = authority()) {
    if (raw.resource.kind === "intake")
      await db
        .prepare(
          "INSERT INTO material_intakes VALUES(?,'awaiting_confirmation',?)",
        )
        .bind(
          raw.resource.id,
          JSON.stringify({
            workDeadline: "2030-01-01T00:00:00Z",
            status: { modelJob: { operationId: raw.operationId } },
          }),
        )
        .run();
    const prepared = await api.prepareModelRequest(a, raw, clock),
      quote = api.quoteModelRequest(prepared, clock),
      permit = api.issueModelExecutionPermit(
        quote,
        new Date(clock + 60000).toISOString(),
        clock,
      );
    requests.push(raw);
    return { raw, prepared, quote, permit };
  }
  function guard(
    customStore = store,
    syntheticLunaPricing,
    policyOverrides = {},
  ) {
    const { timeZone, ...limits } = api.APPROVED_PLATFORM_AI_LIMITS;
    assert.equal(timeZone, "Asia/Shanghai");
    return new api.FiniteBudgetGuard({
      policy: {
        ...limits,
        model: "deepseek-flash",
        intakeIds: requests
          .filter((r) => r.resource.kind === "intake")
          .map((r) => r.resource.id),
        ...(requests.some((r) => r.resource.kind === "learning_session")
          ? {
              resourceScopes: requests
                .filter((r) => r.resource.kind === "learning_session")
                .map((r) => ({ kind: "learning_session", id: r.resource.id })),
            }
          : {}),
        expiresAt: "2026-10-13T14:00:00Z",
        maxCalls: 1000,
        perCallCostMicros: 1000000,
        maxInputBytes: 256000,
        maxOutputTokens: 64,
        ...policyOverrides,
      },
      store: customStore,
      syntheticLunaPricing,
      now: () => new Date(clock),
    });
  }
  function executor(overrides = {}, production = false) {
    const options = {
      store,
      guard: guard(),
      intakeLedger,
      learningLedger,
      now: () => clock,
      revalidate: async () => {},
      validateOutput: async (output) => {
        assert.deepEqual(Object.keys(output), ["text"]);
        assert.equal(typeof output.text, "string");
        return output;
      },
      transport: async (body) => {
        const wire = JSON.parse(body);
        assert.deepEqual(wire.response_format, { type: "json_object" });
        sends++;
        return response();
      },
      verifySettlement: async () => ({
        currency: "CNY",
        chargedCostMicros: 2016,
        settlementRef: "synthetic-settlement",
      }),
      ...overrides,
    };
    return (
      production ? api.createModelExecutor : api.createSyntheticModelExecutor
    )(options);
  }
  return {
    db,
    store,
    intakeLedger,
    learningLedger,
    prepare,
    guard,
    executor,
    sends: () => sends,
    clock: () => clock,
    setClock: (n) => {
      clock = n;
    },
    async pool() {
      return JSON.parse(await store.read("platform-ai-budget"));
    },
  };
}
const execute = (runner, r) => runner.execute(r.prepared, r.quote, r.permit);

test("fenced intake output is validated and replays without another send", async (t) => {
  const f = await fixture(t);
  const r = await f.prepare();
  let sends = 0;
  const runner = f.executor({
    transport: async () => {
      sends++;
      return new Response(
        JSON.stringify({
          model: "deepseek-flash",
          choices: [
            {
              finish_reason: "stop",
              message: {
                role: "assistant",
                content: '```json\n{"text":"\\alpha"}\n```',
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
    },
  });
  assert.equal((await execute(runner, r)).output.text, "\\alpha");
  assert.equal((await execute(runner, r)).output.text, "\\alpha");
  assert.equal(sends, 1);
});

test("intake capture permits validated output whose JSON escaping exceeds 48000 characters", async (t) => {
  const f = await fixture(t);
  const r = await f.prepare();
  const text = '"'.repeat(25000);
  const runner = f.executor({
    transport: async () => response({ text: "synthetic source reference" }),
    validateOutput: async () => ({ text }),
  });
  const receipt = await execute(runner, r);
  assert.equal(receipt.output.text, text);
  const replay = await execute(runner, r);
  assert.equal(replay.output.text, text);
});

test("offline Luna proof cannot enter the DeepSeek budget or transport", async (t) => {
  const f = await fixture(t);
  const a = api.createSyntheticModelProofAuthority(
    { ...evidence(), provider: "openai" },
    templates,
  );
  const r = await f.prepare(input(), a);
  await assert.rejects(
    () => execute(f.executor(), r),
    rejected("MODEL_DISABLED"),
  );
  assert.equal(f.sends(), 0);
  assert.equal(await f.store.read("platform-ai-budget"), null);
});

test("synthetic Luna budget binds provider and price version and settles usage", async (t) => {
  const f = await fixture(t);
  const a = api.createSyntheticModelProofAuthority(
    { ...evidence(), provider: "openai" },
    templates,
  );
  const r = await f.prepare(input(), a);
  const revision = "synthetic-price";
  const req = {
    attemptId: r.raw.attemptId,
    operationId: r.raw.operationId,
    intakeId: r.raw.resource.id,
    budgetStage: "standard",
    model: "gpt-6-luna",
    priceRevision: revision,
    inputBytes: r.prepared.inputBytes,
    maxOutputTokens: r.prepared.maxOutputTokens,
  };
  assert.equal(await f.guard().approveRequest(req), null);
  const guard = f.guard(f.store, {
    priceRevision: revision,
    syntheticCnyMicrosPerUsd: 7_000_000,
  });
  const approval = await guard.approveRequest(req);
  assert.ok(approval);
  const start = {
    attemptId: req.attemptId,
    operationId: req.operationId,
    intakeId: req.intakeId,
    provider: "openai",
    model: req.model,
    priceRevision: revision,
    startedAt: new Date(f.clock()).toISOString(),
    approvalId: approval.approvalId,
    reservedCostMicros: approval.reservedCostMicros,
  };
  const ledger = guard.wrapLedger({
    begin: async () => {},
    finish: async () => {},
  });
  await assert.rejects(() => ledger.begin({ ...start, provider: "deepseek" }));
  await ledger.begin(start);
  await ledger.beforeSend(start);
  await ledger.finish({
    ...start,
    finishedAt: start.startedAt,
    durationMs: 0,
    outcome: "succeeded",
    code: null,
    billing: "reported",
    providerRequestId: null,
    usage: {
      provider: "openai",
      model: req.model,
      promptTokens: 100,
      completionTokens: 20,
      totalTokens: 120,
      cacheHitTokens: null,
      cacheMissTokens: null,
      reasoningTokens: null,
    },
  });
  const pool = await f.pool();
  assert.equal(pool.reservations[0].state, "consumed");
  assert.equal(pool.reservations[0].priceRevision, revision);
  assert.equal(pool.reservations[0].chargedCostMicros, 455);
});

test("synthetic Luna intake executes through real proof, budget, ledger and receipt", async (t) => {
  const f = await fixture(t);
  const e = evidence();
  e.settlement.peakUncachedInputMicrosPerMillion = 5_000_000;
  e.settlement.peakOutputMicrosPerMillion = 6_000_000;
  const a = api.createSyntheticModelProofAuthority(
    { ...e, provider: "openai" },
    templates,
  );
  const r = await f.prepare(input(), a);
  const guard = f.guard(f.store, {
    priceRevision: e.priceVersion,
    syntheticCnyMicrosPerUsd: 7_000_000,
  });
  let sends = 0;
  const runner = f.executor({
    guard,
    transport: async (body) => {
      assert.equal(JSON.parse(body).model, "gpt-6-luna");
      sends++;
      return new Response(
        JSON.stringify({
          model: "gpt-6-luna",
          choices: [
            {
              index: 0,
              finish_reason: "stop",
              message: {
                role: "assistant",
                content: JSON.stringify({ text: "Synthetic verified output." }),
                refusal: null,
              },
            },
          ],
          usage: {
            prompt_tokens: 1000,
            completion_tokens: 2,
            total_tokens: 1002,
            prompt_tokens_details: {
              cached_tokens: 100,
              cache_write_tokens: 200,
            },
          },
        }),
      );
    },
    verifySettlement: async () => ({
      currency: "CNY",
      chargedCostMicros: 3511,
      settlementRef: "synthetic-luna",
    }),
  });
  const receipt = await execute(runner, r);
  assert.equal(receipt.output.text, "Synthetic verified output.");
  assert.equal(
    (await execute(runner, r)).capture.requestHash,
    receipt.capture.requestHash,
  );
  assert.equal(sends, 1);
  const row = await f.db
    .prepare("SELECT payload FROM material_model_calls WHERE attempt_id=?")
    .bind(r.raw.attemptId)
    .first();
  const saved = JSON.parse(row.payload);
  assert.equal(saved.provider, "openai");
  assert.equal(saved.priceRevision, e.priceVersion);
  assert.equal(saved.billing, "reported");
  assert.equal(saved.usage.cacheHitTokens, 100);
  assert.equal(saved.usage.cacheWriteTokens, 200);
  const other = await api.prepareModelRequest(authority(), r.raw, f.clock());
  const otherQuote = api.quoteModelRequest(other, f.clock());
  const otherPermit = api.issueModelExecutionPermit(
    otherQuote,
    new Date(f.clock() + 60_000).toISOString(),
    f.clock(),
  );
  await assert.rejects(
    () => runner.execute(other, otherQuote, otherPermit),
    rejected("IDEMPOTENCY_CONFLICT"),
  );
  assert.equal(sends, 1);
});

test("trusted operation selects thinking before hashing: only intake recognition disables it", async () => {
  const a = api.createSyntheticModelProofAuthority(evidence(), [
    ...templates,
    {
      id: api.INTAKE_RECALL_ONLY_TEMPLATE_ID,
      purpose: "intake_draft",
      text: "SYNTHETIC: return JSON recall questions.",
    },
  ]);
  for (const [purpose, templateId, thinking] of [
    ["intake_draft", "intake_draft", "disabled"],
    ["intake_draft", api.INTAKE_RECALL_ONLY_TEMPLATE_ID, "enabled"],
    ["private_learning_grade", "private_learning_grade", "enabled"],
  ]) {
    const prepared = await api.prepareModelRequest(
      a,
      input({
        purpose,
        templateId,
        resource: {
          kind:
            purpose === "private_learning_grade"
              ? "learning_session"
              : "intake",
          id: crypto.randomUUID(),
        },
      }),
      epoch,
    );
    const wire = JSON.parse(api.requirePreparedModelRequest(prepared).body);
    assert.deepEqual(wire.thinking, { type: thinking });
    assert.equal(
      Object.hasOwn(wire, "reasoning_effort"),
      thinking === "enabled",
    );
    if (thinking === "enabled") assert.equal(wire.reasoning_effort, "low");
    assert.deepEqual(wire.response_format, { type: "json_object" });
    assert.equal(wire.max_tokens, 64);
    assert.equal(wire.stream, false);
  }
});

test("missing independent review root, JSON clones and synthetic facts cannot enable production", async (t) => {
  assert.throws(
    () => api.createReviewedModelProofAuthority(),
    rejected("MODEL_DISABLED"),
  );
  assert.throws(
    () => api.createReviewedModelProofAuthority({ reviewedEvidenceRoot: true }),
    rejected("MODEL_DISABLED"),
  );
  const f = await fixture(t),
    r = await f.prepare();
  await assert.rejects(
    execute(f.executor({}, true), r),
    rejected("MODEL_DISABLED"),
  );
  await assert.rejects(
    f.executor().execute({ ...r.prepared }, r.quote, r.permit),
    rejected("MODEL_DISABLED"),
  );
  await assert.rejects(
    f
      .executor()
      .execute(r.prepared, { ...r.quote, realm: "reviewed" }, r.permit),
    rejected("MODEL_DISABLED"),
  );
  await assert.rejects(
    f.executor().execute(r.prepared, r.quote, {}),
    rejected("MODEL_DISABLED"),
  );
  const state = api.requirePreparedModelRequest(r.prepared);
  assert.throws(() => {
    state.authority.realm = "reviewed";
  }, TypeError);
  assert.throws(() => {
    state.body = "unbound altered body";
  }, TypeError);
  assert.throws(() => {
    state.resource.id = crypto.randomUUID();
  }, TypeError);
  assert.throws(() => {
    state.authority.evidence.bound.inputTokens = 1;
  }, TypeError);
  assert.equal(state.authority.templates, undefined);
  await assert.rejects(
    execute(f.executor({ transport: undefined }), r),
    rejected("MODEL_DISABLED"),
  );
  assert.equal(f.sends(), 0);
  assert.equal(await f.store.read("platform-ai-budget"), null);
});
test("full body/template/actor/source/purpose binding, unsupported fields and exact settlement rounding", async () => {
  const a = authority(),
    raw = input(),
    r = await api.prepareModelRequest(a, raw, epoch);
  for (const delta of [
    { source: { ...raw.source, text: "Changed text." } },
    { actor: { ...raw.actor, grantRevision: "changed" } },
    { maxOutputTokens: 63 },
  ])
    assert.notEqual(
      (await api.prepareModelRequest(a, { ...raw, ...delta }, epoch))
        .requestHash,
      r.requestHash,
    );
  for (const extra of [
    { files: ["private.pdf"] },
    { tools: [] },
    { history: [] },
  ])
    await assert.rejects(
      api.prepareModelRequest(a, { ...raw, ...extra }, epoch),
      rejected("INVALID_INPUT"),
    );
  await assert.rejects(
    api.prepareModelRequest(
      a,
      { ...raw, source: { ...raw.source, upstream: {} } },
      epoch,
    ),
    rejected("INVALID_INPUT"),
  );
  assert.throws(
    () =>
      api.createSyntheticModelProofAuthority(
        {
          ...evidence(),
          bound: { kind: "hosted_complete_input", inputTokens: 1024 },
        },
        templates,
      ),
    rejected("INVALID_INPUT"),
  );
  const e = evidence();
  Object.assign(e.settlement, {
    minimumChargeMicros: 3000,
    roundingQuantumMicros: 100,
    fixedRequestChargeMicros: 5,
  });
  const p = await api.prepareModelRequest(
    api.createSyntheticModelProofAuthority(e, templates),
    raw,
    epoch,
  );
  assert.equal(api.quoteModelRequest(p, epoch).costMicros, 3000);
  assert.throws(
    () => api.quoteModelRequest(p, Date.parse(e.expiresAt)),
    rejected("MODEL_DISABLED"),
  );
});
for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: final send-window refusal retains uncertain cost and never sends on replay`, async (t) => {
    const f = await fixture(t, runtime),
      r = await f.prepare();
    const runner = f.executor({
      beforeNewSend: async () => {
        throw new api.ModelNotSentError();
      },
    });
    await assert.rejects(execute(runner, r));
    assert.equal(f.sends(), 0);
    const key = `execution.${r.raw.actor.accountId}.${r.raw.operationId}`;
    const saved = JSON.parse(await f.store.read(key));
    assert.equal(saved.state, "unknown");
    assert.equal(saved.result.billing, "unknown");
    const pool = await f.pool();
    assert.equal(pool.reservations.length, 1);
    assert.equal(pool.reservations[0].state, "unknown");
    await assert.rejects(execute(f.executor(), r));
    assert.equal(f.sends(), 0);
  });
for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: actual guard/ledger, concurrent once-only dispatch and replay across executor restart`, async (t) => {
    const f = await fixture(t, runtime),
      r = await f.prepare();
    const results = await Promise.allSettled([
      execute(f.executor(), r),
      execute(f.executor(), r),
    ]);
    assert.equal(results.filter((v) => v.status === "fulfilled").length, 1);
    assert.equal(f.sends(), 1);
    const winner = results.find((v) => v.status === "fulfilled").value;
    assert.deepEqual(winner.capture.requestParameters, {
      model: "deepseek-flash",
      thinkingType: "disabled",
    });
    assert.deepEqual(await execute(f.executor(), r), winner);
    assert.equal(f.sends(), 1);
    const pool = await f.pool();
    assert.equal(pool.reservations.length, 1);
    assert.equal(pool.reservations[0].state, "consumed");
    assert.ok(pool.reservations[0].dispatchedAt);
    const changed = await api.prepareModelRequest(
      authority(),
      { ...r.raw, source: { ...r.raw.source, text: "different body" } },
      f.clock(),
    );
    await assert.rejects(
      f
        .executor()
        .execute(changed, api.quoteModelRequest(changed, f.clock()), r.permit),
      rejected("IDEMPOTENCY_CONFLICT"),
    );
    assert.equal(f.sends(), 1);
    const key = `execution.${r.raw.actor.accountId}.${r.raw.operationId}`;
    const stored = await f.store.read(key);
    const legacy = JSON.parse(stored);
    delete legacy.receipt.capture.requestParameters;
    assert.equal(
      await f.store.compareAndSwap(key, stored, JSON.stringify(legacy)),
      true,
    );
    const legacyWinner = structuredClone(winner);
    delete legacyWinner.capture.requestParameters;
    assert.deepEqual(await execute(f.executor(), r), legacyWinner);
    assert.equal(f.sends(), 1);
  });
test("actual dispatch CAS acknowledgment loss never sends, refunds or issues another attempt", async (t) => {
  const f = await fixture(t),
    r = await f.prepare();
  let lost = false;
  const store = {
    read: (k) => f.store.read(k),
    async compareAndSwap(k, before, after) {
      const ok = await f.store.compareAndSwap(k, before, after);
      if (
        k === "platform-ai-budget" &&
        JSON.parse(after).reservations.some((v) => v.dispatchedAt) &&
        !lost
      ) {
        lost = true;
        throw new Error("LOST_DISPATCH_ACK");
      }
      return ok;
    },
  };
  await assert.rejects(
    execute(f.executor({ guard: f.guard(store) }), r),
    rejected("UNAVAILABLE"),
  );
  await assert.rejects(execute(f.executor(), r), rejected("UNAVAILABLE"));
  assert.equal(f.sends(), 0);
  const pool = await f.pool();
  assert.ok(pool.reservations[0].dispatchedAt);
  assert.equal(pool.reservations[0].state, "unknown");
  assert.equal(pool.reservations[0].reservedCostMicros, 1000000);
});
test("lost settlement acknowledgment restores exact result without provider resend", async (t) => {
  const f = await fixture(t),
    r = await f.prepare();
  let lost = false;
  const store = {
    read: (k) => f.store.read(k),
    async compareAndSwap(k, before, after) {
      const ok = await f.store.compareAndSwap(k, before, after);
      if (
        k === "platform-ai-budget" &&
        JSON.parse(after).reservations.some((v) => v.state === "consumed") &&
        !lost
      ) {
        lost = true;
        throw new Error("LOST_SETTLE_ACK");
      }
      return ok;
    },
  };
  await assert.rejects(
    execute(f.executor({ guard: f.guard(store) }), r),
    rejected("UNAVAILABLE"),
  );
  const persisted = (
    await f.db.prepare("SELECT payload FROM material_model_calls").first()
  ).payload;
  const receipt = await execute(f.executor(), r);
  assert.equal(receipt.output.text, "Synthetic verified output.");
  assert.equal(
    (await f.db.prepare("SELECT payload FROM material_model_calls").first())
      .payload,
    persisted,
  );
  assert.equal(f.sends(), 1);
  assert.equal((await f.pool()).reservations.length, 1);
});

test("capture-only recovery never sends or reserves when missing and settles an existing capture once", async (t) => {
  const f = await fixture(t);
  const missing = await f.prepare();
  const recover = (runner, r) =>
    runner.execute(r.prepared, r.quote, r.permit, { capturedOnly: true });
  await assert.rejects(recover(f.executor(), missing), rejected("UNAVAILABLE"));
  assert.equal(f.sends(), 0);
  assert.equal((await f.pool())?.reservations?.length ?? 0, 0);
  const r = await f.prepare();
  let failed = false;
  const ledger = {
    begin: (start) => f.intakeLedger.begin(start),
    async finish(result) {
      if (!failed) {
        failed = true;
        throw Error("SYNTHETIC_LEDGER_FAILURE");
      }
      return f.intakeLedger.finish(result);
    },
  };
  await assert.rejects(
    execute(f.executor({ intakeLedger: ledger }), r),
    rejected("UNAVAILABLE"),
  );
  assert.equal(f.sends(), 1);
  await assert.rejects(
    recover(
      f.executor({
        revalidate: async () => {
          throw Error("SYNTHETIC_SOURCE_REVOKED");
        },
      }),
      r,
    ),
  );
  assert.equal(f.sends(), 1);
  const receipt = await recover(
    f.executor({
      beforeNewSend: async () => {
        throw Error("capture must not send");
      },
    }),
    r,
  );
  assert.equal(receipt.output.text, "Synthetic verified output.");
  assert.deepEqual(await recover(f.executor(), r), receipt);
  assert.equal(f.sends(), 1);
  assert.equal((await f.pool()).reservations.length, 1);
  const changed = await api.prepareModelRequest(
    authority(),
    {
      ...r.raw,
      source: { ...r.raw.source, text: "Different synthetic source" },
    },
    f.clock(),
  );
  const quote = api.quoteModelRequest(changed, f.clock());
  const permit = api.issueModelExecutionPermit(
    quote,
    new Date(f.clock() + 60000).toISOString(),
    f.clock(),
  );
  await assert.rejects(
    f.executor().execute(changed, quote, permit, { capturedOnly: true }),
    rejected("IDEMPOTENCY_CONFLICT"),
  );
  assert.equal(f.sends(), 1);
});

test("capture recovery validates raw output and usage before settlement and concurrent recovery settles once", async (t) => {
  const f = await fixture(t);
  const r = await f.prepare();
  let failFinish = true;
  const ledger = {
    begin: (start) => f.intakeLedger.begin(start),
    async finish(result) {
      if (failFinish) throw Error("SYNTHETIC_LEDGER_FAILURE");
      return f.intakeLedger.finish(result);
    },
  };
  await assert.rejects(
    execute(f.executor({ intakeLedger: ledger }), r),
    rejected("UNAVAILABLE"),
  );
  failFinish = false;
  const key = `execution.${r.raw.actor.accountId}.${r.raw.operationId}`;
  const original = await f.store.read(key);
  assert.equal(JSON.parse(original).state, "captured");
  const recover = () =>
    f
      .executor({ intakeLedger: ledger })
      .execute(r.prepared, r.quote, r.permit, { capturedOnly: true });
  for (const mutate of [
    (entry) => {
      entry.receipt.capture.rawResponse += " ";
    },
    (entry) => {
      entry.receipt.output.text = "tampered";
    },
    (entry) => {
      entry.result.usage.promptTokens--;
      entry.result.usage.totalTokens--;
    },
    (entry) => {
      entry.receipt.capture.chargedCostMicros++;
    },
  ]) {
    const entry = JSON.parse(original);
    mutate(entry);
    const tampered = JSON.stringify(entry);
    assert.equal(await f.store.compareAndSwap(key, original, tampered), true);
    await assert.rejects(recover());
    assert.equal(await f.store.read(key), tampered);
    const call = await f.db
      .prepare("SELECT state FROM material_model_calls WHERE attempt_id=?")
      .bind(r.raw.attemptId)
      .first();
    assert.equal(call.state, "pending");
    assert.equal((await f.pool()).reservations.length, 1);
    assert.equal(await f.store.compareAndSwap(key, tampered, original), true);
  }
  const outcomes = await Promise.allSettled([recover(), recover()]);
  assert.ok(outcomes.some((outcome) => outcome.status === "fulfilled"));
  assert.equal(JSON.parse(await f.store.read(key)).state, "complete");
  const call = await f.db
    .prepare("SELECT state FROM material_model_calls WHERE attempt_id=?")
    .bind(r.raw.attemptId)
    .first();
  assert.equal(call.state, "complete");
  assert.equal((await f.pool()).reservations.length, 1);
  assert.equal(f.sends(), 1);
});

test("batch ledger begins only the next child of its running parent", async (t) => {
  const f = await fixture(t, "D1");
  const r = await f.prepare();
  const first = crypto.randomUUID(),
    second = crypto.randomUUID();
  const revision = crypto.randomUUID();
  const payload = {
    workDeadline: "2030-01-01T00:00:00Z",
    status: {
      revision,
      attempt: 1,
      modelJob: {
        state: "running",
        operationId: r.raw.operationId,
        revision,
        attempt: 1,
      },
    },
    textBatches: {
      parentOperationId: r.raw.operationId,
      batches: [
        { operationId: first, state: "pending" },
        { operationId: second, state: "pending" },
      ],
    },
  };
  await f.db
    .prepare("UPDATE material_intakes SET payload=? WHERE intake_id=?")
    .bind(JSON.stringify(payload), r.raw.resource.id)
    .run();
  const selected = await f.db
    .prepare(
      "SELECT json_extract(payload,'$.textBatches.batches[' || CAST(? AS INTEGER) || '].operationId') AS operation FROM material_intakes WHERE intake_id=?",
    )
    .bind(0, r.raw.resource.id)
    .first();
  assert.equal(selected.operation, first);
  const start = {
    attemptId: crypto.randomUUID(),
    intakeId: r.raw.resource.id,
    provider: "deepseek",
    model: "deepseek-flash",
    startedAt: new Date(f.clock()).toISOString(),
    approvalId: "synthetic",
    reservedCostMicros: 1000,
    operationId: second,
  };
  await assert.rejects(f.intakeLedger.begin(start));
  await assert.rejects(
    f.intakeLedger.begin({ ...start, operationId: crypto.randomUUID() }),
  );
  await f.intakeLedger.begin({ ...start, operationId: first });
  const record = await f.db
    .prepare("SELECT state FROM material_model_calls WHERE attempt_id=?")
    .bind(start.attemptId)
    .first();
  assert.equal(record.state, "pending");
});

test("reserve/begin/capture/finish/complete failures preserve the fixed attempt without resend", async (t) => {
  for (const phase of ["reserve", "begin", "capture", "finish", "complete"]) {
    const f = await fixture(t),
      r = await f.prepare();
    let failed = false;
    const budgetStore = {
      read: (k) => f.store.read(k),
      async compareAndSwap(k, before, after) {
        const ok = await f.store.compareAndSwap(k, before, after);
        if (phase === "reserve" && k === "platform-ai-budget" && !failed) {
          failed = true;
          throw new Error("LOST_RESERVE_ACK");
        }
        return ok;
      },
    };
    const executionStore = {
      read: (k) => f.store.read(k),
      async compareAndSwap(k, before, after) {
        const next = JSON.parse(after);
        if (phase === "capture" && next.state === "captured" && !failed) {
          failed = true;
          return false;
        }
        const ok = await f.store.compareAndSwap(k, before, after);
        if (phase === "complete" && next.state === "complete" && !failed) {
          failed = true;
          throw new Error("LOST_COMPLETE_ACK");
        }
        return ok;
      },
    };
    const ledger = {
      async begin(start) {
        await f.intakeLedger.begin(start);
        if (phase === "begin" && !failed) {
          failed = true;
          throw new Error("LOST_BEGIN_ACK");
        }
      },
      async finish(result) {
        if (phase === "finish" && !failed) {
          failed = true;
          throw new Error("FINISH_FAILED");
        }
        await f.intakeLedger.finish(result);
      },
    };
    await assert.rejects(
      execute(
        f.executor({
          store: executionStore,
          guard: f.guard(budgetStore),
          intakeLedger: ledger,
        }),
        r,
      ),
    );
    if (["finish", "complete"].includes(phase))
      assert.equal(
        (await execute(f.executor(), r)).output.text,
        "Synthetic verified output.",
      );
    else
      await assert.rejects(execute(f.executor(), r), rejected("UNAVAILABLE"));
    assert.equal(
      f.sends(),
      ["capture", "finish", "complete"].includes(phase) ? 1 : 0,
    );
    assert.equal((await f.pool()).reservations.length, 1);
  }
});

test("corrupted stored output or excess billable input is never displayed", async (t) => {
  const f = await fixture(t),
    r = await f.prepare();
  await execute(f.executor(), r);
  const key = `execution.${r.raw.actor.accountId}.${r.raw.operationId}`;
  const raw = await f.store.read(key),
    record = JSON.parse(raw);
  record.receipt.output.text = "tampered persisted output";
  assert.equal(
    await f.store.compareAndSwap(key, raw, JSON.stringify(record)),
    true,
  );
  await assert.rejects(execute(f.executor(), r), rejected("UNAVAILABLE"));
  assert.equal(f.sends(), 1);
  const g = await fixture(t),
    excessive = await g.prepare();
  await assert.rejects(
    execute(
      g.executor({
        transport: async () =>
          response(undefined, {
            prompt_tokens: 1001,
            completion_tokens: 2,
            total_tokens: 1003,
          }),
      }),
      excessive,
    ),
    rejected("UNAVAILABLE"),
  );
  assert.equal((await g.pool()).reservations[0].state, "unknown");
  assert.equal(await g.store.read("deepseek.images-disabled"), null);
});
for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: OCR input above its quoted bound persists the image stop; new image requests cannot reserve or send, while text still executes`, async (t) => {
    const f = await fixture(t, runtime);
    const bytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
    const originalSha256 = Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
      (v) => v.toString(16).padStart(2, "0"),
    ).join("");
    const imageInput = () =>
      input({
        purpose: "ocr",
        templateId: "ocr",
        source: {
          kind: "image",
          mediaType: "image/png",
          bytes,
          originalSha256,
        },
      });
    const first = await f.prepare(imageInput());
    let imageSends = 0;
    await assert.rejects(
      execute(
        f.executor({
          transport: async (body) => {
            imageSends++;
            assert.ok(Array.isArray(JSON.parse(body).messages[1].content));
            return response(undefined, {
              prompt_tokens: first.quote.inputUpperTokens + 1,
              completion_tokens: 2,
              total_tokens: first.quote.inputUpperTokens + 3,
            });
          },
        }),
        first,
      ),
      rejected("UNAVAILABLE"),
    );
    assert.equal(imageSends, 1);
    const stopped = await f.store.read("deepseek.images-disabled");
    assert.deepEqual(JSON.parse(stopped), {
      requestHash: first.prepared.requestHash,
      promptTokens: first.quote.inputUpperTokens + 1,
      inputUpperTokens: first.quote.inputUpperTokens,
      observedAt: new Date(f.clock()).toISOString(),
    });
    const reserved = await f.pool();
    assert.equal(reserved.reservations.length, 1);
    assert.equal(reserved.reservations[0].state, "unknown");
    assert.equal(reserved.reservations[0].reservedCostMicros, 1000000);
    const next = await f.prepare(imageInput());
    assert.notEqual(next.prepared.requestHash, first.prepared.requestHash);
    await assert.rejects(
      execute(
        f.executor({
          transport: async () => {
            imageSends++;
            throw Error("DISABLED_IMAGE_MUST_NOT_SEND");
          },
        }),
        next,
      ),
      rejected("MODEL_DISABLED"),
    );
    assert.equal(imageSends, 1);
    assert.deepEqual(await f.pool(), reserved);
    assert.equal(
      await f.store.read(
        `execution.${next.raw.actor.accountId}.${next.raw.operationId}`,
      ),
      null,
    );
    const text = await f.prepare();
    const result = await execute(f.executor(), text);
    assert.equal(result.output.text, "Synthetic verified output.");
    assert.equal(f.sends(), 1);
    const pool = await f.pool();
    assert.equal(pool.reservations.length, 2);
    assert.equal(pool.reservations[1].state, "consumed");
    assert.equal(await f.store.read("deepseek.images-disabled"), stopped);
  });
test("late grant/source invalidation or permit expiry after dispatch keeps reserved money and zero transport", async (t) => {
  for (const condition of ["grant", "permit"]) {
    const f = await fixture(t),
      r = await f.prepare();
    let checks = 0;
    const revalidate = async () => {
      checks++;
      if (checks === 3) {
        if (condition === "grant") throw new Error("SOURCE_REVOKED");
        f.setClock(f.clock() + 60000);
      }
    };
    await assert.rejects(execute(f.executor({ revalidate }), r));
    assert.equal(f.sends(), 0);
    assert.ok((await f.pool()).reservations[0].dispatchedAt);
    assert.equal((await f.pool()).reservations[0].state, "unknown");
    assert.equal((await f.pool()).reservations[0].reservedCostMicros, 1000000);
    await assert.rejects(execute(f.executor(), r), rejected("UNAVAILABLE"));
  }
});
for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: lease expiry with live calls keeps real reservations and rejects over-budget work`, async (t) => {
    const f = await fixture(t, runtime);
    const first = await f.prepare(),
      second = await f.prepare(),
      third = await f.prepare();
    const policy = { maxTotalCostMicros: 2000000, maxDailyCostMicros: 2000000 };
    let started = 0,
      release,
      markFirst,
      markSecond;
    const gate = new Promise((resolve) => (release = resolve));
    const oldStarted = new Promise((resolve) => (markFirst = resolve));
    const newStarted = new Promise((resolve) => (markSecond = resolve));
    const transport = async (_body, _signal, markSent) => {
      markSent();
      const index = ++started;
      if (index === 1) markFirst();
      if (index === 2) markSecond();
      await gate;
      if (index === 1) throw Error("SYNTHETIC_LOST_RESPONSE");
      return response();
    };
    const executor = () =>
      f.executor({ guard: f.guard(undefined, undefined, policy), transport });
    const legacy = await api.acquireAutomaticRunner(f.db);
    assert.ok(legacy);
    const oldCall = execute(executor(), first);
    // Handle the expected lost response immediately, not as an unhandled rejection.
    const oldResult = oldCall.then(
      () => null,
      (error) => error,
    );
    let newCall;
    try {
      await oldStarted;
      const row = await f.db
        .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
        .bind("automatic-upload-runner:v1")
        .first();
      const expired = {
        ...JSON.parse(row.payload),
        until: new Date(Date.now() - 1000).toISOString(),
      };
      await f.db
        .prepare(
          "UPDATE workbench_snapshot SET payload=? WHERE id=? AND payload=?",
        )
        .bind(
          JSON.stringify(expired),
          "automatic-upload-runner:v1",
          row.payload,
        )
        .run();
      const next = await api.acquireAutomaticRunner(f.db);
      assert.ok(
        next,
        "legacy-compatible key is reacquired while old transport is pending",
      );
      newCall = execute(executor(), second);
      await newStarted;
      await assert.rejects(execute(executor(), third));
      assert.equal(
        started,
        2,
        "insufficient budget blocks the third transport",
      );
      const held = await f.pool();
      assert.equal(held.reservations.length, 2);
      assert.equal(
        held.reservations.reduce((sum, x) => sum + x.reservedCostMicros, 0),
        2000000,
      );
      await api.releaseAutomaticRunner(f.db, next);
    } finally {
      release();
    }
    assert.ok(await oldResult, "lost response stays uncertain");
    await newCall;
    const after = await f.pool();
    assert.equal(
      after.reservations.find((x) => x.attemptId === first.raw.attemptId).state,
      "unknown",
    );
    await assert.rejects(execute(executor(), first));
    assert.equal(started, 2, "uncertain operation was not resent");
  });

test("a stale final maintenance observation cannot prove that legacy transport is stopped", async (t) => {
  const f = await fixture(t),
    r = await f.prepare();
  let checks = 0,
    closed = false,
    sends = 0,
    observed,
    release;
  const entered = new Promise((resolve) => (observed = resolve));
  const paused = new Promise((resolve) => (release = resolve));
  const runner = f.executor({
    revalidate: async () => {
      checks++;
      if (checks === 3) {
        const wasOpen = !closed;
        observed();
        await paused;
        if (!wasOpen) throw Error("MAINTENANCE_CLOSED");
      }
    },
    transport: async () => {
      assert.equal(closed, true);
      sends++;
      return response();
    },
  });
  const running = execute(runner, r);
  try {
    await entered;
    closed = true;
  } finally {
    release();
  }
  await running;
  assert.equal(
    sends,
    1,
    "a previously observed open state can outlive closure",
  );
});
for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: durable scan batches retain uncertain work and free only verified outcomes`, async (t) => {
    const f = await fixture(t, runtime);
    const first = await f.prepare(),
      second = await f.prepare(),
      third = await f.prepare();
    const ident = (r) => ({
      ownerId: r.raw.actor.accountId,
      intakeId: r.raw.resource.id,
      operationId: r.raw.operationId,
      attemptId: r.raw.attemptId,
    });
    let releaseFirst,
      releaseSecond,
      markFirst,
      markSecond,
      sends = 0;
    const firstGate = new Promise((resolve) => (releaseFirst = resolve));
    const secondGate = new Promise((resolve) => (releaseSecond = resolve));
    const firstStarted = new Promise((resolve) => (markFirst = resolve));
    const secondStarted = new Promise((resolve) => (markSecond = resolve));
    const worker = (r, gate, started, lose = false) => {
      const executor = f.executor({
        transport: async (_body, _signal, markSent) => {
          markSent();
          sends++;
          started();
          await gate;
          if (lose) throw Error("SYNTHETIC_RESPONSE_LOST");
          return response();
        },
      });
      return api.withDurableScanBatchSlot(f.store, ident(r), false, () =>
        execute(executor, r),
      );
    };
    const a = worker(first, firstGate, markFirst);
    const b = worker(second, secondGate, markSecond, true);
    const bResult = b.then(
      () => null,
      (error) => error,
    );
    try {
      await Promise.all([firstStarted, secondStarted]);
      const rawSlots=await f.store.read(api.DURABLE_SCAN_BATCH_SLOTS_KEY);
      const full=JSON.parse(rawSlots);
      assert.equal(full.slots.length,24);
      full.slots=full.slots.map(slot=>slot??{
        ownerId:crypto.randomUUID(),intakeId:crypto.randomUUID(),operationId:crypto.randomUUID(),
        attemptId:crypto.randomUUID(),token:crypto.randomUUID(),state:"held"
      });
      assert.ok(await f.store.compareAndSwap(api.DURABLE_SCAN_BATCH_SLOTS_KEY,rawSlots,JSON.stringify(full)));
      await assert.rejects(
        api.withDurableScanBatchSlot(f.store, ident(third), false, () =>
          execute(f.executor(), third),
        ),
        api.ModelNotSentError,
      );
      assert.equal(
        sends,
        2,
        "next job never enters transport while all 24 slots are held",
      );
      releaseFirst();
      await a;
      const before = JSON.parse(
        await f.store.read(api.DURABLE_SCAN_BATCH_SLOTS_KEY),
      );
      assert.ok(
        before.slots.some(
          (slot) =>
            slot?.attemptId === first.raw.attemptId &&
            slot.state === "complete",
        ),
      );
      await api.withDurableScanBatchSlot(f.store, ident(third), false, () =>
        execute(f.executor(), third),
      );
      releaseSecond();
      assert.ok(await bResult);
      const state = JSON.parse(
        await f.store.read(api.DURABLE_SCAN_BATCH_SLOTS_KEY),
      );
      assert.equal(
        state.slots.find((slot) => slot?.attemptId === second.raw.attemptId)
          .state,
        "unknown",
      );
      const beforeRecovery = f.sends();
      await assert.rejects(
        api.withDurableScanBatchSlot(f.store, ident(second), true, () =>
          f.executor().execute(second.prepared, second.quote, second.permit, {
            capturedOnly: true,
          }),
        ),
      );
      assert.equal(
        f.sends(),
        beforeRecovery,
        "capture-only recovery cannot resend",
      );
    } finally {
      releaseFirst();
      releaseSecond();
      await Promise.allSettled([a, b]);
    }
  });

for (const runtime of ["SQLite", "D1"]) {
  test(`${runtime}: paid rejected scan releases only on ledger acknowledgement and never resends`, async (t) => {
    const f = await fixture(t, runtime),
      first = await f.prepare(),
      second = await f.prepare();
    const identity = (r) => ({
      ownerId: r.raw.actor.accountId,
      intakeId: r.raw.resource.id,
      operationId: r.raw.operationId,
      attemptId: r.raw.attemptId,
    });
    let sends = 0;
    const badLedger = {
      begin: f.intakeLedger.begin.bind(f.intakeLedger),
      finish: async () => {
        throw Error("SYNTHETIC_LOST_ACK");
      },
    };
    const failing = f.executor({
      intakeLedger: badLedger,
      transport: async (_body, _signal, markSent) => {
        markSent();
        sends++;
        return response();
      },
      validateOutput: async () => {
        throw new api.IntakeError("UNSAFE_OUTPUT", 422);
      },
    });
    const proof = (runner, r) => (error) =>
      api.consumeSettledIntakeFailure(error, runner, r.prepared);
    await assert.rejects(
      api.withDurableScanBatchSlot(
        f.store,
        identity(first),
        false,
        () => execute(failing, first),
        proof(failing, first),
      ),
    );
    let slots = JSON.parse(
      await f.store.read(api.DURABLE_SCAN_BATCH_SLOTS_KEY),
    ).slots;
    assert.equal(
      slots.find((s) => s?.attemptId === first.raw.attemptId).state,
      "unknown",
    );
    const other = f.executor();
    await api.withDurableScanBatchSlot(
      f.store,
      identity(second),
      false,
      () => execute(other, second),
      proof(other, second),
    );
    assert.notEqual(first.raw.actor.accountId, second.raw.actor.accountId);
    const recovery = f.executor();
    await assert.rejects(
      api.recoverSettledIntakeScanSlot(
        recovery,
        second.raw.actor,
        identity(first),
      ),
      rejected("FORBIDDEN"),
    );
    slots = JSON.parse(
      await f.store.read(api.DURABLE_SCAN_BATCH_SLOTS_KEY),
    ).slots;
    assert.equal(
      slots.find((s) => s?.attemptId === first.raw.attemptId).state,
      "unknown",
    );
    const recovered = await api.recoverSettledIntakeScanSlot(
      recovery,
      first.raw.actor,
      identity(first),
    );
    assert.equal(
      await f.store.read(api.DURABLE_SCAN_BATCH_SLOTS_KEY),
      recovered.transition.before,
      "preparing recovery must not release a slot before the job transaction",
    );
    assert.equal(
      JSON.parse(recovered.transition.after).slots.find(
        (s) => s?.attemptId === first.raw.attemptId,
      ).state,
      "failed",
    );
    await assert.rejects(
      api.withDurableScanBatchSlot(
        f.store,
        identity(first),
        true,
        () =>
          recovery.execute(first.prepared, first.quote, first.permit, {
            capturedOnly: true,
            recoveryOnly: true,
          }),
        proof(recovery, first),
      ),
      rejected("UNSAFE_OUTPUT"),
    );
    slots = JSON.parse(
      await f.store.read(api.DURABLE_SCAN_BATCH_SLOTS_KEY),
    ).slots;
    assert.equal(
      slots.find((s) => s?.attemptId === first.raw.attemptId).state,
      "failed",
    );
    await assert.rejects(
      api.withDurableScanBatchSlot(
        f.store,
        identity(first),
        false,
        () => execute(recovery, first),
        proof(recovery, first),
      ),
      rejected("UNSAFE_OUTPUT"),
    );
    assert.equal(sends, 1, "failed and recovered operation must never resend");
    const third = await f.prepare();
    const immediate = f.executor({
      validateOutput: async () => {
        throw new api.IntakeError("UNSAFE_OUTPUT", 422);
      },
    });
    await assert.rejects(
      api.withDurableScanBatchSlot(
        f.store,
        identity(third),
        false,
        () => execute(immediate, third),
        (error) => {
          assert.equal(
            api.consumeSettledIntakeFailure(error, immediate, second.prepared),
            false,
          );
          return api.consumeSettledIntakeFailure(
            error,
            immediate,
            third.prepared,
          );
        },
        true,
      ),
      rejected("UNSAFE_OUTPUT"),
    );
    slots = JSON.parse(
      await f.store.read(api.DURABLE_SCAN_BATCH_SLOTS_KEY),
    ).slots;
    assert.equal(
      slots.find((s) => s?.attemptId === third.raw.attemptId).state,
      "unknown",
    );
    const deferred = await api.recoverSettledIntakeScanSlot(
      immediate,
      third.raw.actor,
      identity(third),
    );
    assert.equal(
      JSON.parse(deferred.transition.after).slots.find(
        (s) => s?.attemptId === third.raw.attemptId,
      ).state,
      "failed",
    );
  });
  test(`${runtime}: conflicting scan identity cannot poison slots or start work`, async (t) => {
    const f = await fixture(t, runtime),
      first = await f.prepare();
    const identity = {
      ownerId: first.raw.actor.accountId,
      intakeId: first.raw.resource.id,
      operationId: first.raw.operationId,
      attemptId: first.raw.attemptId,
    };
    let release, entered;
    const pending = new Promise((resolve) => (release = resolve));
    const started = new Promise((resolve) => (entered = resolve));
    const runner = f.executor({
      transport: async (_body, _signal, markSent) => {
        markSent();
        entered();
        await pending;
        return response();
      },
    });
    const work = api.withDurableScanBatchSlot(f.store, identity, false, () =>
      execute(runner, first),
    );
    try {
      await started;
      for (const bad of [
        { ...identity, ownerId: crypto.randomUUID() },
        { ...identity, attemptId: crypto.randomUUID() },
      ])
        await assert.rejects(
          api.withDurableScanBatchSlot(f.store, bad, false, () => {
            throw Error("must not execute");
          }),
          rejected("IDEMPOTENCY_CONFLICT"),
        );
      api.durableScanBatchSlotsSchema.parse(
        JSON.parse(await f.store.read(api.DURABLE_SCAN_BATCH_SLOTS_KEY)),
      );
    } finally {
      release();
    }
    await work;
  });
  test(`${runtime}: timeout and interrupted recovery hold slot until validated late result`, async (t) => {
    const f = await fixture(t, runtime),
      first = await f.prepare(),
      other = await f.prepare();
    const ident = (r) => ({
      ownerId: r.raw.actor.accountId,
      intakeId: r.raw.resource.id,
      operationId: r.raw.operationId,
      attemptId: r.raw.attemptId,
    });
    let release, started;
    const pending = new Promise((resolve) => (release = resolve));
    const entered = new Promise((resolve) => (started = resolve));
    let sends = 0;
    const runner = f.executor({
      transport: async (_body, _signal, markSent) => {
        markSent();
        sends++;
        started();
        await pending;
        return response();
      },
    });
    const work = api.withDurableScanBatchSlot(
      f.store,
      ident(first),
      false,
      () => execute(runner, first),
    );
    try {
      await entered;
      await assert.rejects(
        Promise.race([
          work,
          new Promise((_, reject) =>
            setTimeout(() => reject(Error("SYNTHETIC_TIMEOUT")), 10),
          ),
        ]),
      );
      let state = JSON.parse(
        await f.store.read(api.DURABLE_SCAN_BATCH_SLOTS_KEY),
      );
      assert.equal(
        state.slots.find((slot) => slot?.attemptId === first.raw.attemptId)
          .state,
        "held",
      );
      await assert.rejects(
        api.withDurableScanBatchSlot(f.store, ident(first), true, () =>
          f.executor().execute(first.prepared, first.quote, first.permit, {
            capturedOnly: true,
          }),
        ),
      );
      state = JSON.parse(await f.store.read(api.DURABLE_SCAN_BATCH_SLOTS_KEY));
      assert.equal(
        state.slots.find((slot) => slot?.attemptId === first.raw.attemptId)
          .state,
        "unknown",
      );
      await api.withDurableScanBatchSlot(f.store, ident(other), false, () =>
        execute(f.executor(), other),
      );
    } finally {
      release();
    }
    await work;
    const state = JSON.parse(
      await f.store.read(api.DURABLE_SCAN_BATCH_SLOTS_KEY),
    );
    assert.equal(
      state.slots.find((slot) => slot?.attemptId === first.raw.attemptId).state,
      "complete",
    );
    assert.equal(sends, 1, "late success was the original send");
  });
  test(`${runtime}: transport failure without zero-send proof keeps its durable slot`, async (t) => {
    const f = await fixture(t, runtime),
      first = await f.prepare();
    const identity = {
      ownerId: first.raw.actor.accountId,
      intakeId: first.raw.resource.id,
      operationId: first.raw.operationId,
      attemptId: first.raw.attemptId,
    };
    const runner = f.executor({
      transport: async () => {
        throw new api.ModelNotSentError();
      },
    });
    await assert.rejects(
      api.withDurableScanBatchSlot(f.store, identity, false, () =>
        execute(runner, first),
      ),
      rejected("UNAVAILABLE"),
    );
    await assert.rejects(
      api.recoverSettledIntakeScanSlot(runner, first.raw.actor, identity),
      rejected("UNAVAILABLE"),
    );
    const state = JSON.parse(
      await f.store.read(api.DURABLE_SCAN_BATCH_SLOTS_KEY),
    );
    assert.equal(
      state.slots.find((slot) => slot?.attemptId === first.raw.attemptId).state,
      "unknown",
    );
  });
}

test("a completed audit row with unknown billing is not a trusted completion receipt", async (t) => {
  const f = await fixture(t),
    r = await f.prepare();
  let sends = 0;
  const runner = f.executor({
    transport: async (_body, _signal, markStarted) => {
      markStarted();
      sends++;
      throw Error("SYNTHETIC_RESPONSE_LOST_AFTER_SEND");
    },
  });
  await assert.rejects(execute(runner, r));
  const row = await f.db
    .prepare(
      "SELECT state,payload FROM material_model_calls WHERE attempt_id=?",
    )
    .bind(r.raw.attemptId)
    .first();
  assert.equal(
    row.state,
    "complete",
    "audit writing may complete even when provider outcome is unknown",
  );
  assert.equal(JSON.parse(row.payload).billing, "unknown");
  const execution = JSON.parse(
    await f.store.read(
      `execution.${r.raw.actor.accountId}.${r.raw.operationId}`,
    ),
  );
  assert.equal(execution.state, "unknown");
  assert.equal((await f.pool()).reservations[0].state, "unknown");
  await assert.rejects(execute(f.executor(), r));
  assert.equal(sends, 1, "the unknown attempt is never resent");
});

test("unknown response/usage/settlement and unsafe duplicate JSON retain full reservation and never replay send", async (t) => {
  for (const condition of [
    "transport_loss",
    "usage",
    "settlement",
    "duplicate_json",
  ]) {
    const f = await fixture(t),
      r = await f.prepare();
    let calls = 0;
    const transport = async () => {
      calls++;
      if (condition === "transport_loss") throw new Error("LOST_RESPONSE");
      if (condition === "duplicate_json")
        return new Response(
          '{"model":"deepseek-flash","model":"wrong","choices":[]}',
        );
      return response(undefined, condition === "usage" ? null : undefined);
    };
    await assert.rejects(
      execute(
        f.executor({
          transport,
          ...(condition === "settlement"
            ? { verifySettlement: async () => null }
            : {}),
        }),
        r,
      ),
      rejected(condition === "duplicate_json" ? "UNSAFE_OUTPUT" : "UNAVAILABLE"),
    );
    assert.equal((await f.pool()).reservations[0].state, "unknown");
    f.setClock(Date.parse("2026-10-13T16:00:01Z"));
    await assert.rejects(
      execute(f.executor({ transport }), r),
      rejected("UNAVAILABLE"),
    );
    assert.equal(calls, 1);
    assert.equal((await f.pool()).reservations[0].reservedCostMicros, 1000000);
  }
});
test("intake and genuine learning resource share one actual pool without inventing intake IDs", async (t) => {
  const f = await fixture(t),
    upload = await f.prepare(),
    learning = await f.prepare(
      input({
        purpose: "private_learning_grade",
        templateId: "private_learning_grade",
        resource: { kind: "learning_session", id: crypto.randomUUID() },
      }),
    );
  await execute(f.executor(), upload);
  await execute(f.executor(), learning);
  const pool = await f.pool();
  assert.equal(pool.reservations.length, 2);
  assert.equal(pool.reservations[1].resource.kind, "learning_session");
  assert.equal(pool.reservations[1].intakeId, undefined);
});
test("OCR source comes from actual synthetic returned text/capture bytes, rejects cloned receipt and modified source", async (t) => {
  const f = await fixture(t),
    bytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
  const originalSha256 = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (v) => v.toString(16).padStart(2, "0"),
  ).join("");
  const ocr = await f.prepare(
    input({
      purpose: "ocr",
      templateId: "ocr",
      source: { kind: "image", mediaType: "image/png", bytes, originalSha256 },
    }),
  );
  const receipt = await execute(f.executor(), ocr);
  assert.throws(
    () => api.ocrSourceFromReceipt(structuredClone(receipt)),
    rejected("MODEL_DISABLED"),
  );
  const upstream = api.ocrSourceFromReceipt(receipt);
  assert.equal(api.bindVerifiedOcrSource, undefined);
  assert.equal(api.resolveVerifiedOcrSource(upstream).realm, "synthetic");
  assert.throws(() => {
    api.resolveVerifiedOcrSource(upstream).realm = "reviewed";
  }, TypeError);
  assert.equal(api.resolveVerifiedOcrSource({}), null);
  receipt.output.text = "forged afterward";
  const draft = input({
    source: {
      kind: "text",
      text: "Synthetic verified output.",
      originalSha256,
      upstream,
    },
  });
  await api.prepareModelRequest(authority(), draft, f.clock());
  await assert.rejects(
    api.prepareModelRequest(
      authority(),
      { ...draft, source: { ...draft.source, text: "oracle substituted" } },
      f.clock(),
    ),
    rejected("INVALID_INPUT"),
  );
  await assert.rejects(
    api.prepareModelRequest(
      authority(),
      { ...draft, source: { ...draft.source, originalSha256: "e".repeat(64) } },
      f.clock(),
    ),
    rejected("INVALID_INPUT"),
  );
});

test("synthetic Luna intake accepts a bounded multibyte output and reuses its captured receipt", async (t) => {
  const f = await fixture(t);
  const e = evidence();
  e.settlement.peakUncachedInputMicrosPerMillion = 5_000_000;
  e.settlement.peakOutputMicrosPerMillion = 6_000_000;
  const a = api.createSyntheticModelProofAuthority(
    { ...e, provider: "openai" },
    templates,
  );
  const r = await f.prepare(input(), a);
  const guard = f.guard(f.store, {
    priceRevision: e.priceVersion,
    syntheticCnyMicrosPerUsd: 7_000_000,
  });
  const text = "字".repeat(18000);
  let sends = 0;
  const runner = f.executor({
    guard,
    transport: async () => {
      sends++;
      return new Response(
        JSON.stringify({
          model: "gpt-6-luna",
          choices: [
            {
              index: 0,
              finish_reason: "stop",
              message: {
                role: "assistant",
                content: JSON.stringify({ text }),
                refusal: null,
              },
            },
          ],
          usage: {
            prompt_tokens: 1000,
            completion_tokens: 2,
            total_tokens: 1002,
            prompt_tokens_details: {
              cached_tokens: 100,
              cache_write_tokens: 200,
            },
          },
        }),
      );
    },
    verifySettlement: async () => ({
      currency: "CNY",
      chargedCostMicros: 3511,
      settlementRef: "synthetic-luna",
    }),
  });
  const receipt = await execute(runner, r);
  assert.equal(receipt.output.text, text);
  assert.equal(
    (await execute(runner, r)).capture.responseSha256,
    receipt.capture.responseSha256,
  );
  assert.equal(sends, 1);
});

const gradeAnswerId = "46109010-47d9-4935-a739-1b1c9a1cea26";
const gradeQuestionId = "57109010-47d9-4935-a739-1b1c9a1cea26";
const gradeLearningRequest = {
  answers: [
    {
      answerId: gradeAnswerId,
      questionId: gradeQuestionId,
      text: "synthetic answer",
    },
  ],
  source: {
    questions: [
      {
        questionId: gradeQuestionId,
        sources: [{ page: 1, excerpt: "synthetic source", unit: "page" }],
      },
    ],
  },
};
const gradeBody = (feedback) => ({
  schemaVersion: "unnc-private-grade-v1",
  items: [
    {
      answerId: gradeAnswerId,
      questionId: gradeQuestionId,
      verdict: "correct",
      errorKind: "none",
      feedback,
      nextPrompt: "Continue.",
    },
  ],
});

test("persisted private grade ledger keeps long CJK and double-encoded JSON", async (t) => {
  const f = await fixture(t);
  const r = await f.prepare(
    input({
      purpose: "private_learning_grade",
      templateId: "private_learning_grade",
      resource: { kind: "learning_session", id: crypto.randomUUID() },
    }),
  );
  const feedback = "界".repeat(43_000);
  const grade = gradeBody(feedback);
  const wrapped = JSON.stringify(JSON.stringify(grade));
  const runner = f.executor({
    validateOutput: async (output) =>
      api.bindGradeSources(output, gradeLearningRequest),
    transport: async () =>
      new Response(
        JSON.stringify({
          model: "deepseek-flash",
          choices: [
            {
              finish_reason: "stop",
              message: { role: "assistant", content: wrapped },
            },
          ],
          usage: {
            prompt_tokens: 1000,
            completion_tokens: 2,
            total_tokens: 1002,
          },
        }),
      ),
  });
  const receipt = await execute(runner, r);
  assert.equal(receipt.output.items[0].feedback, feedback);
  assert.equal(receipt.output.formatUnmatched, undefined);
  const replay = await execute(runner, r);
  assert.equal(replay.capture.responseSha256, receipt.capture.responseSha256);
  const ledger = await f.db
    .prepare("SELECT payload FROM synthetic_learning_calls WHERE attempt_id=?")
    .bind(r.raw.attemptId)
    .first();
  assert.equal(JSON.parse(ledger.payload).outcome, "succeeded");
});

test("truncated unparsed grade raw stays unmatched and is not a successful mapping", async (t) => {
  const f = await fixture(t);
  const r = await f.prepare(
    input({
      purpose: "private_learning_grade",
      templateId: "private_learning_grade",
      resource: { kind: "learning_session", id: crypto.randomUUID() },
    }),
  );
  const truncated =
    '{"schemaVersion":"unnc-private-grade-v1","items":[' + "x".repeat(5000);
  const runner = f.executor({
    validateOutput: async (output) =>
      api.bindGradeSources(output, gradeLearningRequest),
    transport: async () =>
      new Response(
        JSON.stringify({
          model: "deepseek-flash",
          choices: [
            {
              finish_reason: "stop",
              message: { role: "assistant", content: truncated },
            },
          ],
          usage: {
            prompt_tokens: 1000,
            completion_tokens: 2,
            total_tokens: 1002,
          },
        }),
      ),
  });
  const receipt = await execute(runner, r);
  assert.deepEqual(receipt.output.items, []);
  assert.equal(receipt.output.formatUnmatched.truncated, true);
  assert.ok(receipt.output.formatUnmatched.raw.length <= 4000);
  assert.equal(receipt.output.items.length, 0);
});
