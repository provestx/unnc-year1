// Synthetic domain/model facts, actual disposable SQLite/D1 budget and ledger.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Miniflare, NoOpLog } from "miniflare";
import { sqliteDriver } from "./fixtures/stage2-runtime-fixture.mjs";
import { setup as learningServiceFixture } from "./stage3-learning-fixture.mjs";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-stage8-domain-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents: [
      'export * from "./cloud/model-domain-bridges.ts";',
      'export {UNDERSTANDING_TEMPLATE} from "./cloud/learning/understanding-template.ts";',
      'export * from "./cloud/model-request-proof.ts";',
      'export * from "./cloud/model-execution.ts";',
      'export * from "./cloud/intake/budget.ts";',
      'export * from "./cloud/intake/ledger.ts";',
      'export {learningModelHash} from "./cloud/learning/model.ts";',
      'export {requestHash} from "./lib/intake/primitives.ts";',
      'export {createProductionOpenAITransport} from "./cloud/production-openai.ts";',
      'export {learningSourceFingerprint} from "./cloud/learning/source.ts";',
      'export {strictGradeValidator} from "./lib/learning/validation.ts";',
      'export {bindGradeSources} from "./cloud/learning/source-binding.ts";',
      'export {LearningError} from "./lib/learning/domain.ts";',
      'export {PrivateLearningService} from "./cloud/learning/service.ts";',
      'export {IntakeError, ModelNotSentError} from "./lib/intake/errors.ts";',
      'export {isLimitedRecallOutput, trustedRecallDiscardedCount} from "./lib/intake/validation.ts";',
      'export {validateRecallQuestionsDraft} from "./lib/intake/validation.ts";',
    ].join("\n"),
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "api.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const api = await import(pathToFileURL(path.join(temp, "api.mjs")));
const fetchOriginal = globalThis.fetch;
let externalAttempts = 0;
globalThis.fetch = () => {
  externalAttempts++;
  throw new Error("OUTBOUND_DISABLED");
};
after(() => {
  globalThis.fetch = fetchOriginal;
  assert.equal(externalAttempts, 0);
});
const id = () => crypto.randomUUID();
const clone = (x) => structuredClone(x);
const epoch = Date.parse("2026-10-13T12:00:00Z");
const rejects = (code) => (error) => {
  assert.equal(error.code, code);
  return true;
};
const templates = [
  ...["intake_draft", "private_learning_grade", "ocr"].map((purpose) => ({
    id: `domain-${purpose}`,
    purpose,
    text: `SYNTHETIC ${purpose}: validate against the complete serialized domain input. Return strict JSON only.`,
  })),
  {
    id: "domain-intake-visual",
    purpose: "intake_draft",
    text: "SYNTHETIC visual root: visualPages must be a JSON array and the earlier object is draft.",
  },
  {
    id: "domain-intake-no-exercises-visual",
    purpose: "intake_draft",
    text: "SYNTHETIC no-exercises visual root: visualPages must be a JSON array and the earlier object is draft.",
  },
];
const evidence = {
  evidenceRef: "synthetic-domain-only",
  modelVersion: "SYNTHETIC",
  priceVersion: "SYNTHETIC",
  checkedAt: "2026-10-13T11:00:00Z",
  expiresAt: "2026-10-13T14:00:00Z",
  purposes: ["intake_draft", "private_learning_grade", "ocr"],
  bound: {
    kind: "hosted_complete_input",
    inputTokens: 10000,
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
  maxOutputTokens: 512,
};
function envelope(output, finishReason = "stop") {
  return Response.json(
    {
      model: "deepseek-flash",
      choices: [
        {
          finish_reason: finishReason,
          message: { role: "assistant", content: JSON.stringify(output) },
        },
      ],
      usage: { prompt_tokens: 1000, completion_tokens: 10, total_tokens: 1010 },
    },
    { headers: { "x-request-id": "synthetic-domain-response" } },
  );
}
function draft(input) {
  const source = input.extractedPages[0],
    course = input.courses[0];
  const evidence = {
    page: source.page,
    excerpt: source.text,
    ...(source.unit ? { unit: source.unit } : {}),
  };
  return {
    schemaVersion: "unnc-stage2-v1",
    classification: {
      courseId: course.courseId,
      academicYear: course.academicYear,
      term: course.term,
      officialWeek: 3,
      materialType: "lecture",
      title: "Synthetic lecture",
      confidence: "high",
      evidence: [evidence],
    },
    tasks: [
      {
        draftTaskId: "33333333-3333-4333-8333-333333333333",
        title: "Prepare chapter two",
        kind: "preparation",
        deadline: { value: null, basis: "needs_confirmation" },
        body: "Read chapter two.",
        evidence: [evidence],
      },
    ],
    warnings: [],
  };
}
function grade(input) {
  return {
    schemaVersion: "unnc-private-grade-v1",
    items: input.answers.map((answer) => ({
      answerId: answer.answerId,
      questionId: answer.questionId,
      verdict: "correct",
      errorKind: "none",
      feedback: "Synthetic verified feedback.",
      nextPrompt: "Apply the synthetic concept.",
      sources: clone(
        input.source.questions.find((q) => q.questionId === answer.questionId)
          .sources,
      ),
    })),
  };
}
async function fixture(t, runtime = "SQLite") {
  let db;
  if (runtime === "D1") {
    let workerEgress = 0;
    const mf = new Miniflare({
      modules: true,
      script: "export default {fetch(){return new Response('synthetic')}}",
      compatibilityDate: "2026-05-15",
      host: "127.0.0.1",
      port: 0,
      inspectorPort: 0,
      cf: false,
      log: new NoOpLog(),
      d1Databases: { DB: "stage8-domains" },
      d1Persist: false,
      outboundService: () => {
        workerEgress++;
        throw new Error("OUTBOUND_DISABLED");
      },
    });
    t.after(async () => {
      await mf.dispose();
      assert.equal(workerEgress, 0);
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
    "CREATE TABLE private_learning_model_calls(attempt_id TEXT PRIMARY KEY,owner_id TEXT NOT NULL,session_id TEXT NOT NULL,state TEXT NOT NULL,payload TEXT NOT NULL)",
  ])
    await db.prepare(ddl).run();
  const actor = {
    kind: "account",
    accountId: id(),
    dataOwner: "",
    username: "Synthetic_User",
    role: "user",
    capabilities: ["own:uploads:write", "own:learning:grade"],
    grantRevision: "synthetic-1",
  };
  actor.dataOwner = actor.accountId;
  const intake = {
    intakeId: id(),
    operationId: id(),
    document: {
      mediaType: "application/pdf",
      sourceUnit: "page",
      unitCount: 1,
    },
    extractedPages: [{ page: 1, unit: "page", text: "Prepare chapter two." }],
    courses: [
      {
        courseId: id(),
        academicYear: "2026-2027",
        term: "semester_1",
        name: "Synthetic economics",
        code: "SYN",
        aliases: [{ source: "legacy", value: "Synthetic old course" }],
      },
    ],
  };
  const resolved = {
    actor,
    operationId: intake.operationId,
    attemptId: id(),
    originalSha256: "c".repeat(64),
  };
  await db
    .prepare("INSERT INTO material_intakes VALUES(?,'awaiting_confirmation',?)")
    .bind(
      intake.intakeId,
      JSON.stringify({
        workDeadline: "2030-01-01T00:00:00Z",
        status: { modelJob: { operationId: intake.operationId } },
      }),
    )
    .run();
  const source = {
    selection: {
      materialVersionId: id(),
      setId: id(),
      setRevision: "set-1",
      questionIds: ["Q1"],
    },
    questions: [
      {
        questionId: "Q1",
        prompt: "Explain synthetic concept.",
        sources: [{ page: 1, excerptHash: "d".repeat(64), unit: "page" }],
      },
    ],
    fingerprint: "",
    qualificationRevision: id(),
  };
  source.fingerprint = await api.learningSourceFingerprint(
    source.selection,
    source.questions,
    source.qualificationRevision,
  );
  const learning = {
    actor,
    sessionId: id(),
    operationId: id(),
    attemptId: id(),
    requestHash: "",
    source,
    answers: [
      {
        answerId: id(),
        questionId: "Q1",
        text: "Synthetic private answer.",
        savedAt: "2026-10-13T10:00:00Z",
        grade: null,
      },
    ],
  };
  learning.requestHash = await api.learningModelHash(learning);
  const authority = api.createSyntheticModelProofAuthority(evidence, templates),
    store = new api.D1BudgetStateStore(db),
    intakeLedger = new api.D1DraftAttemptLedger(db);
  const learningLedger = {
    async begin(start) {
      await db
        .prepare(
          "INSERT INTO private_learning_model_calls VALUES(?,?,?,'pending',?)",
        )
        .bind(
          start.attemptId,
          start.ownerId,
          start.resource.id,
          JSON.stringify(start),
        )
        .run();
    },
    async finish(result) {
      const prior = await db
        .prepare(
          "SELECT payload,state FROM private_learning_model_calls WHERE attempt_id=?",
        )
        .bind(result.attemptId)
        .first();
      assert.ok(prior);
      if (prior.state === "complete") {
        assert.equal(prior.payload, JSON.stringify(result));
        return;
      }
      await db
        .prepare(
          "UPDATE private_learning_model_calls SET state='complete',payload=? WHERE attempt_id=? AND payload=?",
        )
        .bind(JSON.stringify(result), result.attemptId, prior.payload)
        .run();
    },
  };
  const { timeZone, ...limits } = api.APPROVED_PLATFORM_AI_LIMITS;
  assert.equal(timeZone, "Asia/Shanghai");
  function guard(override = store, syntheticLunaPricing) {
    return new api.FiniteBudgetGuard({
      store: override,
      syntheticLunaPricing,
      now: () => new Date(epoch),
      policy: {
        ...limits,
        model: "deepseek-flash",
        intakeIds: [intake.intakeId],
        resourceScopes: [{ kind: "learning_session", id: learning.sessionId }],
        expiresAt: "2026-10-13T14:00:00Z",
        maxCalls: 1000,
        perCallCostMicros: 1000000,
        maxInputBytes: 256000,
        maxOutputTokens: 512,
      },
    });
  }
  let sends = 0,
    authorizations = 0;
  const bodies = [];
  const transport = async (body) => {
    sends++;
    const payload = JSON.parse(JSON.parse(body).messages[1].content).source;
    const domain = JSON.parse(payload);
    bodies.push(domain);
    if (domain.domain === "unnc-intake-model-v1")
      return envelope(draft(domain));
    const modelOutput = grade(domain);
    for (const item of modelOutput.items) delete item.sources;
    return envelope(modelOutput);
  };
  const options = () => ({
    authority,
    execution: {
      store,
      guard: guard(),
      intakeLedger,
      learningLedger,
      now: () => epoch,
      transport,
      verifySettlement: async () => ({
        currency: "CNY",
        chargedCostMicros: 2080,
        settlementRef: "synthetic-domain-settlement",
      }),
    },
    revalidatePrepared: async () => {},
    resolveIntake: async () => ({ ...resolved }),
    authorizeIntake: async () => {
      authorizations++;
    },
    learningEgress: {
      async authorize() {
        authorizations++;
      },
    },
    learningValidator: api.strictGradeValidator,
    templates: {
      intake: "domain-intake_draft",
      intakeVisual: "domain-intake-visual",
      intakeNoExercisesVisual: "domain-intake-no-exercises-visual",
      learning: "domain-private_learning_grade",
    },
    outputTokens: { intake: 512, learning: 512 },
    maxDomainBytes: 256000,
    permitTtlMs: 60000,
  });
  return {
    db,
    actor,
    intake,
    learning,
    resolved,
    authority,
    store,
    intakeLedger,
    learningLedger,
    options,
    guard,
    transport,
    bodies,
    sends: () => sends,
    authorizations: () => authorizations,
    bridge(overrides = {}) {
      return api.createSyntheticModelDomainBridges({
        ...options(),
        ...overrides,
      });
    },
    async pool() {
      return JSON.parse(await store.read("platform-ai-budget"));
    },
  };
}

test("text planning covers escaped Unicode source without a model call", async (t) => {
  const f = await fixture(t);
  const pair = f.bridge();
  const text = '中"\\\n😀'.repeat(18000);
  const input = {
    ...f.intake,
    extractedPages: [{ page: 1, unit: "page", text }],
  };
  const batches = await api.planIntakeTextBatches(
    pair,
    input,
    f.actor,
    f.resolved.originalSha256,
    epoch,
  );
  assert.ok(batches.length > 1);
  assert.equal(
    batches
      .flat()
      .map((slice) => slice.text)
      .join(""),
    text,
  );
  assert.equal(f.sends(), 0);
  await assert.rejects(
    api.planIntakeTextBatches(
      pair,
      input,
      { ...f.actor, dataOwner: id() },
      f.resolved.originalSha256,
      epoch,
    ),
  );
});

test("Luna synthetic domain bridge validates intake and recall with provider-aware budget", async (t) => {
  const f = await fixture(t);
  const e = clone(evidence);
  e.settlement.peakUncachedInputMicrosPerMillion = 5_000_000;
  e.settlement.peakOutputMicrosPerMillion = 6_000_000;
  const authority = api.createSyntheticModelProofAuthority(
    { ...e, provider: "openai" },
    templates,
  );
  const opts = f.options();
  let calls = 0;
  const pair = f.bridge({
    authority,
    execution: {
      ...opts.execution,
      guard: f.guard(f.store, {
        priceRevision: e.priceVersion,
        syntheticCnyMicrosPerUsd: 7_000_000,
      }),
      transport: async (body) => {
        const wire = JSON.parse(body);
        assert.equal(wire.model, "gpt-6-luna");
        calls++;
        const domain = JSON.parse(JSON.parse(wire.messages[1].content).source);
        if (domain.domain === "unnc-learning-model-v1")
          assert.deepEqual(Object.keys(domain).slice(0, 3), [
            "domain",
            "source",
            "actorHash",
          ]);
        const output =
          domain.domain === "unnc-intake-model-v1"
            ? draft(domain)
            : grade(domain);
        return Response.json({
          model: "gpt-6-luna",
          choices: [
            {
              index: 0,
              finish_reason: "stop",
              message: {
                role: "assistant",
                content: JSON.stringify(output),
                refusal: null,
              },
            },
          ],
          usage: {
            prompt_tokens: 1000,
            completion_tokens: 10,
            total_tokens: 1010,
          },
        });
      },
      verifySettlement: async () => ({
        currency: "CNY",
        chargedCostMicros: 3553,
        settlementRef: "synthetic-luna",
      }),
    },
  });
  assert.equal(pair.draftProvider.provider, "openai");
  assert.equal(
    (await pair.draftProvider.classify(f.intake)).classification.title,
    "Synthetic lecture",
  );
  assert.equal(
    (await pair.learningModel.grade(f.learning, undefined, async () => {}))
      .items[0].verdict,
    "correct",
  );
  await pair.learningModel.recover(
    f.learning,
    new AbortController().signal,
    async () => {},
  );
  assert.equal(calls, 2);
});

test("Luna missing usage holds the reservation and retry never sends again", async (t) => {
  const f = await fixture(t);
  const e = clone(evidence);
  e.settlement.peakUncachedInputMicrosPerMillion = 5_000_000;
  const authority = api.createSyntheticModelProofAuthority(
    { ...e, provider: "openai" },
    templates,
  );
  const opts = f.options();
  let calls = 0;
  const pair = f.bridge({
    authority,
    execution: {
      ...opts.execution,
      guard: f.guard(f.store, {
        priceRevision: e.priceVersion,
        syntheticCnyMicrosPerUsd: 7_000_000,
      }),
      transport: async () => {
        calls++;
        return Response.json({
          model: "gpt-6-luna",
          choices: [
            {
              index: 0,
              finish_reason: "stop",
              message: { role: "assistant", content: "{}", refusal: null },
            },
          ],
        });
      },
    },
  });
  await assert.rejects(() => pair.draftProvider.classify(f.intake));
  await assert.rejects(() => pair.draftProvider.classify(f.intake));
  assert.equal(calls, 1);
  const pool = await f.pool();
  assert.equal(pool.reservations[0].state, "unknown");
  assert.equal(pool.reservations[0].reservedCostMicros, 1_000_000);
});

test("structured recall binds provider identity pairs and replays without another send", async (t) => {
  const f = await fixture(t),
    e = clone(evidence),
    opts = f.options();
  e.settlement.peakUncachedInputMicrosPerMillion = 5_000_000;
  e.settlement.peakOutputMicrosPerMillion = 6_000_000;
  const authority = api.createSyntheticModelProofAuthority(
    { ...e, provider: "openai" },
    templates,
  );
  let sends = 0;
  const transport = api.createProductionOpenAITransport(
    { OPENAI_API_KEY: "synthetic" },
    {
      fetch: async (_url, init) => {
        sends++;
        const wire = JSON.parse(init.body),
          format = wire.response_format;
        assert.equal(format.type, "json_schema");
        const branch =
          format.json_schema.schema.properties.items.items.anyOf[0];
        assert.deepEqual(branch.properties.answerId.enum, [
          f.learning.answers[0].answerId,
        ]);
        assert.deepEqual(branch.properties.questionId.enum, [
          f.learning.answers[0].questionId,
        ]);
        const output = grade(f.learning);
        delete output.items[0].sources;
        output.items[0].keyPoints = null;
        output.items[0].report = null;
        return Response.json({
          model: "gpt-6-luna",
          choices: [
            {
              index: 0,
              finish_reason: "stop",
              message: {
                role: "assistant",
                content: JSON.stringify(output),
                refusal: null,
              },
            },
          ],
          usage: {
            prompt_tokens: 1000,
            completion_tokens: 10,
            total_tokens: 1010,
          },
        });
      },
    },
  );
  const pair = f.bridge({
    authority,
    execution: {
      ...opts.execution,
      guard: f.guard(f.store, {
        priceRevision: e.priceVersion,
        syntheticCnyMicrosPerUsd: 7_000_000,
      }),
      transport,
      verifySettlement: async () => ({
        currency: "CNY",
        chargedCostMicros: 3553,
        settlementRef: "synthetic-luna",
      }),
    },
  });
  const result = await pair.learningModel.grade(
    f.learning,
    undefined,
    async () => {},
  );
  assert.equal(result.items[0].questionId, f.learning.answers[0].questionId);
  assert.deepEqual(
    await pair.learningModel.grade(f.learning, undefined, async () => {}),
    result,
  );
  assert.equal(sends, 1);
  assert.equal((await f.pool()).reservations.length, 1);
});

test("structured recall still rejects a provider response with a foreign question ID", async (t) => {
  const f = await fixture(t),
    e = clone(evidence),
    opts = f.options();
  e.settlement.peakUncachedInputMicrosPerMillion = 5_000_000;
  e.settlement.peakOutputMicrosPerMillion = 6_000_000;
  const authority = api.createSyntheticModelProofAuthority(
    { ...e, provider: "openai" },
    templates,
  );
  let sends = 0;
  const transport = api.createProductionOpenAITransport(
    { OPENAI_API_KEY: "synthetic" },
    {
      fetch: async (_url, init) => {
        sends++;
        assert.equal(JSON.parse(init.body).response_format.type, "json_schema");
        const output = grade(f.learning);
        output.items[0].questionId = "SYNTHETIC-FOREIGN";
        delete output.items[0].sources;
        return Response.json({
          model: "gpt-6-luna",
          choices: [
            {
              index: 0,
              finish_reason: "stop",
              message: {
                role: "assistant",
                content: JSON.stringify(output),
                refusal: null,
              },
            },
          ],
          usage: {
            prompt_tokens: 1000,
            completion_tokens: 10,
            total_tokens: 1010,
          },
        });
      },
    },
  );
  const pair = f.bridge({
    authority,
    execution: {
      ...opts.execution,
      guard: f.guard(f.store, {
        priceRevision: e.priceVersion,
        syntheticCnyMicrosPerUsd: 7_000_000,
      }),
      transport,
      verifySettlement: async () => ({
        currency: "CNY",
        chargedCostMicros: 3553,
        settlementRef: "synthetic-luna",
      }),
    },
  });
  const result = await pair.learningModel.grade(
    f.learning,
    undefined,
    async () => {},
  );
  assert.deepEqual(result.items, []);
  assert.equal(result.failures[0].reason, "mismatch");
  assert.equal(
    JSON.parse(result.formatUnmatched.raw)[0].questionId,
    "SYNTHETIC-FOREIGN",
  );
  assert.deepEqual(
    await pair.learningModel.grade(f.learning, undefined, async () => {}),
    result,
  );
  assert.equal(sends, 1);
});

test("D1 structured recall preserves identity binding and one settled call", async (t) => {
  const f = await fixture(t, "D1"),
    e = clone(evidence),
    opts = f.options();
  e.settlement.peakUncachedInputMicrosPerMillion = 5_000_000;
  e.settlement.peakOutputMicrosPerMillion = 6_000_000;
  const authority = api.createSyntheticModelProofAuthority(
    { ...e, provider: "openai" },
    templates,
  );
  let sends = 0;
  const transport = api.createProductionOpenAITransport(
    { OPENAI_API_KEY: "synthetic" },
    {
      fetch: async (_url, init) => {
        sends++;
        const wire = JSON.parse(init.body);
        assert.equal(wire.response_format.type, "json_schema");
        const output = grade(f.learning);
        delete output.items[0].sources;
        output.items[0].keyPoints = null;
        output.items[0].report = null;
        return Response.json({
          model: "gpt-6-luna",
          choices: [
            {
              index: 0,
              finish_reason: "stop",
              message: {
                role: "assistant",
                content: JSON.stringify(output),
                refusal: null,
              },
            },
          ],
          usage: {
            prompt_tokens: 1000,
            completion_tokens: 10,
            total_tokens: 1010,
          },
        });
      },
    },
  );
  const pair = f.bridge({
    authority,
    execution: {
      ...opts.execution,
      guard: f.guard(f.store, {
        priceRevision: e.priceVersion,
        syntheticCnyMicrosPerUsd: 7_000_000,
      }),
      transport,
      verifySettlement: async () => ({
        currency: "CNY",
        chargedCostMicros: 3553,
        settlementRef: "synthetic-luna",
      }),
    },
  });
  const result = await pair.learningModel.grade(
    f.learning,
    undefined,
    async () => {},
  );
  assert.equal(result.items[0].answerId, f.learning.answers[0].answerId);
  assert.deepEqual(
    await pair.learningModel.recover(
      f.learning,
      new AbortController().signal,
      async () => {},
    ),
    result,
  );
  assert.equal(sends, 1);
  assert.equal((await f.pool()).reservations.length, 1);
});

test("concurrent structured recall attempts never dispatch the same operation twice", async (t) => {
  const f = await fixture(t),
    e = clone(evidence),
    opts = f.options();
  e.settlement.peakUncachedInputMicrosPerMillion = 5_000_000;
  e.settlement.peakOutputMicrosPerMillion = 6_000_000;
  const authority = api.createSyntheticModelProofAuthority(
    { ...e, provider: "openai" },
    templates,
  );
  let sends = 0,
    entered,
    release;
  const sent = new Promise((resolve) => {
    entered = resolve;
  });
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const transport = async () => {
    sends++;
    entered();
    await gate;
    const output = grade(f.learning);
    delete output.items[0].sources;
    return Response.json({
      model: "gpt-6-luna",
      choices: [
        {
          index: 0,
          finish_reason: "stop",
          message: {
            role: "assistant",
            content: JSON.stringify(output),
            refusal: null,
          },
        },
      ],
      usage: { prompt_tokens: 1000, completion_tokens: 10, total_tokens: 1010 },
    });
  };
  const pair = f.bridge({
    authority,
    execution: {
      ...opts.execution,
      guard: f.guard(f.store, {
        priceRevision: e.priceVersion,
        syntheticCnyMicrosPerUsd: 7_000_000,
      }),
      transport,
      verifySettlement: async () => ({
        currency: "CNY",
        chargedCostMicros: 3553,
        settlementRef: "synthetic-luna",
      }),
    },
  });
  const first = pair.learningModel.grade(f.learning, undefined, async () => {});
  await sent;
  await assert.rejects(
    pair.learningModel.grade(f.learning, undefined, async () => {}),
  );
  release();
  assert.equal(
    (await first).items[0].questionId,
    f.learning.answers[0].questionId,
  );
  assert.equal(sends, 1);
  assert.equal((await f.pool()).reservations.length, 1);
});

test("an oversized structured schema keeps a previously supported large round available", async (t) => {
  const f = await fixture(t),
    e = clone(evidence),
    opts = f.options();
  e.settlement.peakUncachedInputMicrosPerMillion = 5_000_000;
  e.settlement.peakOutputMicrosPerMillion = 6_000_000;
  const authority = api.createSyntheticModelProofAuthority(
    { ...e, provider: "openai" },
    templates,
  );
  const request = clone(f.learning);
  const template = request.source.questions[0];
  request.source.questions = Array.from({ length: 20 }, (_, i) => ({
    ...clone(template),
    questionId: `Q${i + 1}`,
    prompt: "P".repeat(4000),
  }));
  request.source.selection.questionIds = request.source.questions.map(
    (q) => q.questionId,
  );
  request.source.fingerprint = await api.learningSourceFingerprint(
    request.source.selection,
    request.source.questions,
    request.source.qualificationRevision,
  );
  request.answers = request.source.questions.map((q) => ({
    ...clone(f.learning.answers[0]),
    answerId: id(),
    questionId: q.questionId,
    text: "A".repeat(8000),
  }));
  request.requestHash = await api.learningModelHash(request);
  let sends = 0;
  const transport = async (body) => {
    sends++;
    const wire = JSON.parse(body);
    assert.equal(wire.response_format.type, "json_object");
    const input = JSON.parse(JSON.parse(wire.messages[1].content).source),
      output = grade(input);
    for (const item of output.items) delete item.sources;
    return Response.json({
      model: "gpt-6-luna",
      choices: [
        {
          index: 0,
          finish_reason: "stop",
          message: {
            role: "assistant",
            content: JSON.stringify(output),
            refusal: null,
          },
        },
      ],
      usage: { prompt_tokens: 1000, completion_tokens: 10, total_tokens: 1010 },
    });
  };
  const pair = f.bridge({
    authority,
    execution: {
      ...opts.execution,
      guard: f.guard(f.store, {
        priceRevision: e.priceVersion,
        syntheticCnyMicrosPerUsd: 7_000_000,
      }),
      transport,
      verifySettlement: async () => ({
        currency: "CNY",
        chargedCostMicros: 3553,
        settlementRef: "synthetic-luna",
      }),
    },
  });
  const result = await pair.learningModel.grade(
    request,
    undefined,
    async () => {},
  );
  assert.equal(result.items.length, 20);
  assert.equal(sends, 1);
});

test("legacy unknown recall request uses its original body and is never resent", async (t) => {
  const f = await fixture(t),
    e = clone(evidence),
    opts = f.options();
  e.settlement.peakUncachedInputMicrosPerMillion = 5_000_000;
  e.settlement.peakOutputMicrosPerMillion = 6_000_000;
  const authority = api.createSyntheticModelProofAuthority(
    { ...e, provider: "openai" },
    templates,
  );
  const { actor, ...wire } = f.learning;
  const text = JSON.stringify({
    domain: "unnc-learning-model-v1",
    actorHash: await api.requestHash(actor),
    ...wire,
  });
  const prepared = await api.prepareModelRequest(
    authority,
    {
      actor,
      purpose: "private_learning_grade",
      domainBinding: {
        requestHash: wire.requestHash,
        sourceFingerprint: wire.source.fingerprint,
      },
      operationId: wire.operationId,
      attemptId: wire.attemptId,
      resource: { kind: "learning_session", id: wire.sessionId },
      templateId: opts.templates.learning,
      maxOutputTokens: 512,
      source: { kind: "text", text, originalSha256: wire.source.fingerprint },
    },
    epoch,
  );
  const key = `execution.${actor.accountId}.${wire.operationId}`;
  const record = JSON.stringify({
    requestHash: prepared.requestHash,
    actorHash: await api.modelActorHash(actor),
    attemptId: wire.attemptId,
    state: "unknown",
  });
  assert.equal(await f.store.compareAndSwap(key, null, record), true);
  let sends = 0;
  const pair = f.bridge({
    authority,
    execution: {
      ...opts.execution,
      guard: f.guard(f.store, {
        priceRevision: e.priceVersion,
        syntheticCnyMicrosPerUsd: 7_000_000,
      }),
      transport: async () => {
        sends++;
        throw new Error("must not send");
      },
    },
  });
  await assert.rejects(
    pair.learningModel.recover(
      f.learning,
      new AbortController().signal,
      async () => {},
    ),
  );
  assert.equal(await f.store.read(key), record);
  assert.equal(sends, 0);
});

test("cancelled format lookup cannot send or declare a previous attempt unsent", async (t) => {
  const f = await fixture(t),
    e = clone(evidence),
    opts = f.options();
  e.settlement.peakUncachedInputMicrosPerMillion = 5_000_000;
  e.settlement.peakOutputMicrosPerMillion = 6_000_000;
  const authority = api.createSyntheticModelProofAuthority(
    { ...e, provider: "openai" },
    templates,
  );
  let started;
  const entered = new Promise((resolve) => {
    started = resolve;
  });
  const store = {
    read: async (key) =>
      key.startsWith("execution.")
        ? (started(), new Promise(() => {}))
        : f.store.read(key),
    compareAndSwap: (...args) => f.store.compareAndSwap(...args),
  };
  let sends = 0;
  const pair = f.bridge({
    authority,
    execution: {
      ...opts.execution,
      store,
      guard: f.guard(store, {
        priceRevision: e.priceVersion,
        syntheticCnyMicrosPerUsd: 7_000_000,
      }),
      transport: async () => {
        sends++;
        throw new Error("must not send");
      },
    },
  });
  const controller = new AbortController();
  const result = pair.learningModel.grade(
    f.learning,
    controller.signal,
    async () => {},
  );
  await entered;
  controller.abort();
  await assert.rejects(
    result,
    (error) => error.code === "UNAVAILABLE" && error.outcome !== "not_sent",
  );
  assert.equal(sends, 0);
});

test("a completed legacy recall capture replays using its original format", async (t) => {
  const f = await fixture(t),
    e = clone(evidence),
    opts = f.options();
  e.settlement.peakUncachedInputMicrosPerMillion = 5_000_000;
  e.settlement.peakOutputMicrosPerMillion = 6_000_000;
  const authority = api.createSyntheticModelProofAuthority(
    { ...e, provider: "openai" },
    [
      ...templates,
      {
        id: "learning-v2-test",
        purpose: "private_learning_grade",
        text: "New version synthetic prompt",
      },
    ],
  );
  let sends = 0;
  const transport = async (body) => {
    sends++;
    const wire = JSON.parse(body);
    assert.equal(wire.response_format.type, "json_object");
    const input = JSON.parse(JSON.parse(wire.messages[1].content).source),
      output = grade(input);
    delete output.items[0].sources;
    return Response.json({
      model: "gpt-6-luna",
      choices: [
        {
          index: 0,
          finish_reason: "stop",
          message: {
            role: "assistant",
            content: JSON.stringify(output),
            refusal: null,
          },
        },
      ],
      usage: { prompt_tokens: 1000, completion_tokens: 10, total_tokens: 1010 },
    });
  };
  const pricing = {
    priceRevision: e.priceVersion,
    syntheticCnyMicrosPerUsd: 7_000_000,
  };
  const settlement = async () => ({
    currency: "CNY",
    chargedCostMicros: 3553,
    settlementRef: "synthetic-luna",
  });
  const first = f.bridge({
    authority,
    syntheticLegacyLearning: true,
    execution: {
      ...opts.execution,
      guard: f.guard(f.store, pricing),
      transport,
      verifySettlement: settlement,
    },
  });
  const result = await first.learningModel.grade(
    f.learning,
    undefined,
    async () => {},
  );
  const replay = f.bridge({
    authority,
    templates: {
      ...opts.templates,
      learning: "learning-v2-test",
      learningLegacy: opts.templates.learning,
    },
    execution: {
      ...opts.execution,
      guard: f.guard(f.store, pricing),
      transport,
      verifySettlement: settlement,
    },
  });
  assert.deepEqual(
    await replay.learningModel.recover(
      f.learning,
      new AbortController().signal,
      async () => {},
    ),
    result,
  );
  assert.equal(sends, 1);
  assert.equal((await f.pool()).reservations.length, 1);
});

for (const failure of ["refusal", "length", "bad-json"]) {
  test(`Luna ${failure} settles reported usage but never resends`, async (t) => {
    const f = await fixture(t);
    const e = clone(evidence);
    e.settlement.peakUncachedInputMicrosPerMillion = 5_000_000;
    e.settlement.peakOutputMicrosPerMillion = 6_000_000;
    const authority = api.createSyntheticModelProofAuthority(
      { ...e, provider: "openai" },
      templates,
    );
    const opts = f.options();
    let calls = 0;
    const pair = f.bridge({
      authority,
      execution: {
        ...opts.execution,
        guard: f.guard(f.store, {
          priceRevision: e.priceVersion,
          syntheticCnyMicrosPerUsd: 7_000_000,
        }),
        transport: async () => {
          calls++;
          return Response.json({
            model: "gpt-6-luna",
            choices: [
              {
                index: 0,
                finish_reason: failure === "length" ? "length" : "stop",
                message: {
                  role: "assistant",
                  content: failure === "bad-json" ? '{"a":1,"a":2}' : "{}",
                  refusal: failure === "refusal" ? "refused" : null,
                },
              },
            ],
            usage: {
              prompt_tokens: 1000,
              completion_tokens: 10,
              total_tokens: 1010,
            },
          });
        },
        verifySettlement: async () => ({
          currency: "CNY",
          chargedCostMicros: 3553,
          settlementRef: "synthetic-luna",
        }),
      },
    });
    await assert.rejects(() => pair.draftProvider.classify(f.intake));
    await assert.rejects(() => pair.draftProvider.classify(f.intake));
    assert.equal(calls, 1);
    assert.equal((await f.pool()).reservations[0].state, "consumed");
  });
}

test("Luna synthetic initial questions preserve literal source evidence", async (t) => {
  const f = await fixture(t);
  const e = clone(evidence);
  e.settlement.peakUncachedInputMicrosPerMillion = 5_000_000;
  e.settlement.peakOutputMicrosPerMillion = 6_000_000;
  const questionTemplate = {
    id: "synthetic-luna-questions",
    purpose: "intake_draft",
    text: "SYNTHETIC questions",
  };
  const authority = api.createSyntheticModelProofAuthority(
    { ...e, provider: "openai" },
    [...templates, questionTemplate],
  );
  const opts = f.options();
  const source = f.intake.extractedPages[0];
  source.text = "Literal source evidence. ".repeat(520).slice(0, 12330);
  const expected = {
    schemaVersion: "unnc-stage2-v1",
    recallQuestions: [
      {
        prompt: "What is the synthetic concept?",
        sources: [
          {
            page: source.page,
            excerpt: source.text.slice(0, 6000),
            ...(source.unit ? { unit: source.unit } : {}),
          },
          ...[100, 200, 300].map((start) => ({
            page: source.page,
            excerpt: source.text.slice(start, start + 80),
            ...(source.unit ? { unit: source.unit } : {}),
          })),
        ],
      },
    ],
  };
  let calls = 0;
  const pair = f.bridge({
    authority,
    templates: { ...opts.templates, intakeRecall: questionTemplate.id },
    resolveIntake: async () => ({
      ...f.resolved,
      committedQuestionGeneration: true,
    }),
    execution: {
      ...opts.execution,
      guard: f.guard(f.store, {
        priceRevision: e.priceVersion,
        syntheticCnyMicrosPerUsd: 7_000_000,
      }),
      transport: async () => {
        calls++;
        return Response.json({
          model: "gpt-6-luna",
          choices: [
            {
              index: 0,
              finish_reason: "stop",
              message: {
                role: "assistant",
                content: JSON.stringify(expected),
                refusal: null,
              },
            },
          ],
          usage: {
            prompt_tokens: 1000,
            completion_tokens: 10,
            total_tokens: 1010,
          },
        });
      },
      verifySettlement: async () => ({
        currency: "CNY",
        chargedCostMicros: 3553,
        settlementRef: "synthetic-luna",
      }),
    },
  });
  const output = await pair.draftProvider.classify({
    ...f.intake,
    generationIntent: "recall_questions",
  });
  assert.equal(
    output.recallQuestions[0].sources.map((part) => part.excerpt).join(""),
    source.text.slice(0, 6000),
  );
  assert.deepEqual(
    await pair.draftProvider.classify({
      ...f.intake,
      generationIntent: "recall_questions",
    }),
    output,
  );
  assert.equal(calls, 1);
});

test("new Luna question generation uses the same reasoning mode as upload", async (t) => {
  const f = await fixture(t),
    e = clone(evidence),
    opts = f.options();
  e.settlement.peakUncachedInputMicrosPerMillion = 5_000_000;
  e.settlement.peakOutputMicrosPerMillion = 6_000_000;
  const template = {
    id: "intake-recall-only-v1",
    purpose: "intake_draft",
    text: "SYNTHETIC recall",
  };
  const authority = api.createSyntheticModelProofAuthority(
    { ...e, provider: "openai" },
    [...templates, template],
  );
  let sends = 0;
  const pair = f.bridge({
    authority,
    templates: { ...opts.templates, intakeRecall: template.id },
    resolveIntake: async () => ({
      ...f.resolved,
      committedQuestionGeneration: true,
    }),
    execution: {
      ...opts.execution,
      guard: f.guard(f.store, {
        priceRevision: e.priceVersion,
        syntheticCnyMicrosPerUsd: 7_000_000,
      }),
      transport: async (body) => {
        sends++;
        assert.equal(JSON.parse(body).reasoning_effort, "none");
        return Response.json({
          model: "gpt-6-luna",
          choices: [
            {
              index: 0,
              finish_reason: "stop",
              message: {
                role: "assistant",
                refusal: null,
                content: JSON.stringify({
                  schemaVersion: "unnc-stage2-v1",
                  recallQuestions: [
                    {
                      prompt: "What is prepared?",
                      sources: [
                        {
                          page: 1,
                          unit: "page",
                          excerpt: "Prepare chapter two.",
                        },
                      ],
                    },
                  ],
                }),
              },
            },
          ],
          usage: {
            prompt_tokens: 1000,
            completion_tokens: 10,
            total_tokens: 1010,
          },
        });
      },
      verifySettlement: async () => ({
        currency: "CNY",
        chargedCostMicros: 3553,
        settlementRef: "synthetic",
      }),
    },
  });
  const input = { ...f.intake, generationIntent: "recall_questions" };
  assert.equal(
    (await pair.draftProvider.classify(input)).recallQuestions.length,
    1,
  );
  assert.equal(
    (await pair.draftProvider.classify(input)).recallQuestions.length,
    1,
  );
  assert.equal(sends, 1);
});

test("new Luna question without independent zero-send proof retains its reservation", async (t) => {
  const f = await fixture(t),
    e = clone(evidence),
    opts = f.options();
  e.settlement.peakUncachedInputMicrosPerMillion = 5_000_000;
  e.settlement.peakOutputMicrosPerMillion = 6_000_000;
  const template = {
    id: "intake-recall-only-v1",
    purpose: "intake_draft",
    text: "SYNTHETIC recall",
  };
  const authority = api.createSyntheticModelProofAuthority(
    { ...e, provider: "openai" },
    [...templates, template],
  );
  let sends = 0;
  const pair = f.bridge({
    authority,
    templates: { ...opts.templates, intakeRecall: template.id },
    resolveIntake: async () => ({
      ...f.resolved,
      committedQuestionGeneration: true,
    }),
    execution: {
      ...opts.execution,
      guard: f.guard(f.store, {
        priceRevision: e.priceVersion,
        syntheticCnyMicrosPerUsd: 7_000_000,
      }),
      transport: async () => {
        sends++;
        throw new api.ModelNotSentError();
      },
    },
  });
  await assert.rejects(
    () =>
      pair.draftProvider.classify({
        ...f.intake,
        generationIntent: "recall_questions",
      }),
    (error) => !(error instanceof api.ModelNotSentError),
  );
  const pool = await f.pool();
  assert.equal(pool.reservations.length, 1);
  assert.equal(pool.reservations[0].state, "unknown");
  assert.equal(sends, 1);
});

test("DeepSeek preserves an old unknown question operation across early failure and provider mismatch", async (t) => {
  const f = await fixture(t);
  const input = { ...f.intake, generationIntent: "recall_questions" };
  const key = `execution.${f.resolved.actor.accountId}.${input.operationId}`;
  const saved = JSON.stringify({
    requestHash: "a".repeat(64),
    actorHash: await api.modelActorHash(f.resolved.actor),
    attemptId: f.resolved.attemptId,
    state: "unknown",
  });
  assert.equal(await f.store.compareAndSwap(key, null, saved), true);
  let calls = 0;
  const opts = f.options();
  const overrides = {
    templates: { ...opts.templates, intakeRecall: "domain-intake_draft" },
    execution: {
      ...opts.execution,
      transport: async () => {
        calls++;
        throw new Error("must not send");
      },
    },
  };
  const interrupted = f.bridge({
    ...overrides,
    resolveIntake: async () => {
      throw new api.ModelNotSentError();
    },
  });
  await assert.rejects(
    interrupted.draftProvider.classify(input),
    (error) =>
      error.code === "UNAVAILABLE" && !(error instanceof api.ModelNotSentError),
  );
  const resumed = f.bridge({
    ...overrides,
    resolveIntake: async () => ({
      ...f.resolved,
      committedQuestionGeneration: true,
    }),
  });
  await assert.rejects(
    resumed.draftProvider.classify(input),
    (error) => error.code === "UNAVAILABLE" && error.retryable,
  );
  assert.equal(await f.store.read(key), saved);
  assert.equal(calls, 0);
});

test("capture-only scan recovery never reports a local source failure as unsent", async (t) => {
  const f = await fixture(t);
  const pair = f.bridge({
    resolveIntake: async () => {
      throw new api.ModelNotSentError();
    },
  });
  await assert.rejects(
    pair.draftProvider.recoverCaptured(f.intake),
    (error) =>
      error.code === "UNAVAILABLE" && !(error instanceof api.ModelNotSentError),
  );
  assert.equal(f.sends(), 0);
});

test("old Luna question operation keeps its original request hash and is never resent", async (t) => {
  const f = await fixture(t),
    e = clone(evidence),
    opts = f.options();
  e.settlement.peakUncachedInputMicrosPerMillion = 5_000_000;
  e.settlement.peakOutputMicrosPerMillion = 6_000_000;
  const template = {
    id: "intake-recall-only-v1",
    purpose: "intake_draft",
    text: "SYNTHETIC recall",
  };
  const authority = api.createSyntheticModelProofAuthority(
    { ...e, provider: "openai" },
    [...templates, template],
  );
  const input = { ...f.intake, generationIntent: "recall_questions" };
  const text = JSON.stringify({
    domain: "unnc-intake-model-v1",
    actorHash: await api.requestHash(f.resolved.actor),
    intakeId: input.intakeId,
    extractedPages: input.extractedPages.map(({ page, text, unit }) => ({
      page,
      text,
      unit,
    })),
    document: input.document,
    generationIntent: input.generationIntent,
    courses: input.courses,
    operationId: input.operationId,
  });
  const request = {
    actor: f.resolved.actor,
    purpose: "intake_draft",
    operationId: f.resolved.operationId,
    attemptId: f.resolved.attemptId,
    resource: { kind: "intake", id: input.intakeId },
    templateId: template.id,
    maxOutputTokens: 512,
    source: { kind: "text", text, originalSha256: f.resolved.originalSha256 },
  };
  const previous = await api.prepareModelRequest(
    authority,
    { ...request, legacyRecallReasoning: true },
    epoch,
  );
  const aligned = await api.prepareModelRequest(authority, request, epoch);
  assert.notEqual(previous.requestHash, aligned.requestHash);
  const key = `execution.${f.resolved.actor.accountId}.${input.operationId}`;
  const saved = JSON.stringify({
    requestHash: previous.requestHash,
    actorHash: await api.modelActorHash(f.resolved.actor),
    attemptId: f.resolved.attemptId,
    state: "unknown",
  });
  assert.equal(await f.store.compareAndSwap(key, null, saved), true);
  let sends = 0;
  const pair = f.bridge({
    authority,
    templates: { ...opts.templates, intakeRecall: template.id },
    resolveIntake: async () => ({
      ...f.resolved,
      committedQuestionGeneration: true,
    }),
    execution: {
      ...opts.execution,
      guard: f.guard(f.store, {
        priceRevision: e.priceVersion,
        syntheticCnyMicrosPerUsd: 7_000_000,
      }),
      transport: async () => {
        sends++;
        throw new Error("must not send");
      },
    },
  });
  await assert.rejects(
    () => pair.draftProvider.classify(input),
    (error) => error.code !== "IDEMPOTENCY_CONFLICT",
  );
  assert.equal(await f.store.read(key), saved);
  assert.equal(sends, 0);
  await f.db
    .prepare("DELETE FROM workbench_snapshot WHERE id=?")
    .bind(`stage2-budget:${key}`)
    .run();
  let injected = false;
  const racingStore = {
    async read(id) {
      if (id === key && !injected) {
        injected = true;
        assert.equal(await f.store.compareAndSwap(key, null, saved), true);
        return null;
      }
      return f.store.read(id);
    },
    compareAndSwap: (...args) => f.store.compareAndSwap(...args),
  };
  const racing = f.bridge({
    authority,
    templates: { ...opts.templates, intakeRecall: template.id },
    resolveIntake: async () => ({
      ...f.resolved,
      committedQuestionGeneration: true,
    }),
    execution: {
      ...opts.execution,
      store: racingStore,
      guard: f.guard(racingStore, {
        priceRevision: e.priceVersion,
        syntheticCnyMicrosPerUsd: 7_000_000,
      }),
      transport: async () => {
        sends++;
        throw new Error("must not send");
      },
    },
  });
  await assert.rejects(
    () => racing.draftProvider.classify(input),
    (error) => error.code === "UNAVAILABLE" && error.retryable,
  );
  assert.equal(await f.store.read(key), saved);
  assert.equal(sends, 0);
  const cannotPrepare = f.bridge({
    authority,
    templates: { ...opts.templates, intakeRecall: template.id },
    outputTokens: { ...opts.outputTokens, intake: 513 },
    resolveIntake: async () => ({
      ...f.resolved,
      committedQuestionGeneration: true,
    }),
    execution: {
      ...opts.execution,
      transport: async () => {
        sends++;
        throw new Error("must not send");
      },
    },
  });
  await assert.rejects(
    () => cannotPrepare.draftProvider.classify(input),
    (error) => !(error instanceof api.ModelNotSentError),
  );
  assert.equal(await f.store.read(key), saved);
  assert.equal(sends, 0);
});

test("completed old Luna question capture recovers without another charge or send", async (t) => {
  const f = await fixture(t),
    e = clone(evidence),
    opts = f.options();
  e.settlement.peakUncachedInputMicrosPerMillion = 5_000_000;
  e.settlement.peakOutputMicrosPerMillion = 6_000_000;
  const template = {
    id: "intake-recall-only-v1",
    purpose: "intake_draft",
    text: "SYNTHETIC recall",
  };
  const authority = api.createSyntheticModelProofAuthority(
    { ...e, provider: "openai" },
    [
      ...templates,
      template,
      {
        id: "intake-recall-only-v2",
        purpose: "intake_draft",
        text: "SYNTHETIC current recall",
      },
    ],
  );
  const input = { ...f.intake, generationIntent: "recall_questions" };
  const text = JSON.stringify({
    domain: "unnc-intake-model-v1",
    actorHash: await api.requestHash(f.resolved.actor),
    intakeId: input.intakeId,
    extractedPages: input.extractedPages.map(({ page, text, unit }) => ({
      page,
      text,
      unit,
    })),
    document: input.document,
    generationIntent: input.generationIntent,
    courses: input.courses,
    operationId: input.operationId,
  });
  const request = {
    actor: f.resolved.actor,
    purpose: "intake_draft",
    operationId: f.resolved.operationId,
    attemptId: f.resolved.attemptId,
    resource: { kind: "intake", id: input.intakeId },
    templateId: template.id,
    maxOutputTokens: 512,
    source: { kind: "text", text, originalSha256: f.resolved.originalSha256 },
    legacyRecallReasoning: true,
  };
  const prepared = await api.prepareModelRequest(authority, request, epoch);
  const guard = f.guard(f.store, {
    priceRevision: e.priceVersion,
    syntheticCnyMicrosPerUsd: 7_000_000,
  });
  let sends = 0;
  const output = {
    schemaVersion: "unnc-stage2-v1",
    recallQuestions: [
      {
        prompt: "What is prepared?",
        sources: [{ page: 1, unit: "page", excerpt: "Prepare chapter two." }],
      },
    ],
  };
  const executor = api.createSyntheticModelExecutor({
    ...opts.execution,
    guard,
    revalidate: async () => {},
    validateOutput: async (value) =>
      api.validateRecallQuestionsDraft(value, input),
    transport: async (body) => {
      sends++;
      assert.equal(JSON.parse(body).reasoning_effort, "low");
      return Response.json({
        model: "gpt-6-luna",
        choices: [
          {
            index: 0,
            finish_reason: "stop",
            message: {
              role: "assistant",
              refusal: null,
              content: JSON.stringify(output),
            },
          },
        ],
        usage: {
          prompt_tokens: 1000,
          completion_tokens: 10,
          total_tokens: 1010,
        },
      });
    },
    verifySettlement: async () => ({
      currency: "CNY",
      chargedCostMicros: 3553,
      settlementRef: "synthetic",
    }),
  });
  const quote = api.quoteModelRequest(prepared, epoch);
  const permit = api.issueModelExecutionPermit(
    quote,
    new Date(epoch + 60000).toISOString(),
    epoch,
  );
  await executor.execute(prepared, quote, permit);
  const before = await f.store.read("platform-ai-budget");
  const pair = f.bridge({
    authority,
    templates: {
      ...opts.templates,
      intakeRecall: "intake-recall-only-v2",
      intakeRecallLegacy: template.id,
    },
    resolveIntake: async () => ({
      ...f.resolved,
      committedQuestionGeneration: true,
    }),
    execution: {
      ...opts.execution,
      guard,
      transport: async () => {
        sends++;
        throw new Error("must not resend");
      },
      verifySettlement: async () => ({
        currency: "CNY",
        chargedCostMicros: 3553,
        settlementRef: "synthetic",
      }),
    },
  });
  assert.equal(
    (await pair.draftProvider.classify(input, true)).recallQuestions.length,
    1,
  );
  assert.equal(await f.store.read("platform-ai-budget"), before);
  assert.equal(sends, 1);
});

test("unavailable Luna operation lookup cannot be declared not sent", async (t) => {
  const f = await fixture(t),
    e = clone(evidence),
    opts = f.options();
  e.settlement.peakUncachedInputMicrosPerMillion = 5_000_000;
  e.settlement.peakOutputMicrosPerMillion = 6_000_000;
  const template = {
    id: "intake-recall-only-v1",
    purpose: "intake_draft",
    text: "SYNTHETIC recall",
  };
  const authority = api.createSyntheticModelProofAuthority(
    { ...e, provider: "openai" },
    [...templates, template],
  );
  const store = {
    read: async () => {
      throw new Error("synthetic read failure");
    },
    compareAndSwap: (...args) => f.store.compareAndSwap(...args),
  };
  let sends = 0;
  const pair = f.bridge({
    authority,
    templates: { ...opts.templates, intakeRecall: template.id },
    resolveIntake: async () => ({
      ...f.resolved,
      committedQuestionGeneration: true,
    }),
    execution: {
      ...opts.execution,
      store,
      transport: async () => {
        sends++;
        throw new Error("must not send");
      },
    },
  });
  await assert.rejects(
    () =>
      pair.draftProvider.classify({
        ...f.intake,
        generationIntent: "recall_questions",
      }),
    (error) => !(error instanceof api.ModelNotSentError),
  );
  assert.equal(sends, 0);
});

for (const supplement of [false, true])
  test(`Luna synthetic guided follow-up uses the saved question and answer${supplement ? " and confirmed prior text" : ""}`, async (t) => {
    const f = await fixture(t);
    const e = clone(evidence);
    e.settlement.peakUncachedInputMicrosPerMillion = 5_000_000;
    e.settlement.peakOutputMicrosPerMillion = 6_000_000;
    const authority = api.createSyntheticModelProofAuthority(
      { ...e, provider: "openai" },
      templates,
    );
    const learning = clone(f.learning);
    learning.guided = {
      basis: { sessionId: crypto.randomUUID(), answerId: crypto.randomUUID() },
      questionId: learning.answers[0].questionId,
      prompt: "Which synthetic concept?",
      state: "answering",
    };
    if (supplement) {
      learning.guided.priorAnswers = ["Synthetic original, verbatim."];
      learning.answers[0].guidedSubmission = {
        mode: "supplement",
        baseAnswerId: crypto.randomUUID(),
      };
    }
    learning.requestHash = await api.learningModelHash(learning);
    const opts = f.options();
    let calls = 0;
    const pair = f.bridge({
      authority,
      execution: {
        ...opts.execution,
        guard: f.guard(f.store, {
          priceRevision: e.priceVersion,
          syntheticCnyMicrosPerUsd: 7_000_000,
        }),
        transport: async (body) => {
          calls++;
          const sent = JSON.parse(
            JSON.parse(JSON.parse(body).messages[1].content).source,
          );
          assert.equal(sent.guided.prompt, "Which synthetic concept?");
          assert.equal(sent.guided.questionId, learning.guided.questionId);
          assert.equal(sent.guided.basis, undefined);
          assert.equal(sent.answers[0].guidedSubmission, undefined);
          assert.deepEqual(
            sent.guided.priorAnswers,
            learning.guided.priorAnswers,
          );
          assert.equal(Boolean(sent.guided.gradingRule), supplement);
          if (supplement)
            assert.ok(
              !body.includes(learning.answers[0].guidedSubmission.baseAnswerId),
            );
          const output = grade(sent);
          output.items[0].keyPoints = supplement
            ? ["A", "B", "C", "Additional text"]
            : ["Synthetic concept"];
          output.items[0].nextPrompt = "Which condition applies?";
          return Response.json({
            model: "gpt-6-luna",
            choices: [
              {
                index: 0,
                finish_reason: "stop",
                message: {
                  role: "assistant",
                  content: JSON.stringify(output),
                  refusal: null,
                },
              },
            ],
            usage: {
              prompt_tokens: 1000,
              completion_tokens: 10,
              total_tokens: 1010,
            },
          });
        },
        verifySettlement: async () => ({
          currency: "CNY",
          chargedCostMicros: 3553,
          settlementRef: "synthetic-luna",
        }),
      },
    });
    const output = await pair.learningModel.grade(
      learning,
      undefined,
      async () => {},
    );
    assert.equal(output.items[0].questionId, learning.guided.questionId);
    if (supplement)
      assert.equal(output.items[0].keyPoints[3], "Additional text");
    assert.equal(calls, 1);
  });

test("authenticated pair/executor binding rejects production synthetic, mixed or cloned ports and caller mode", async (t) => {
  const f = await fixture(t),
    options = f.options(),
    pair = f.bridge();
  assert.equal(pair.draftProvider.mode, "synthetic");
  api.assertModelDomainPorts(pair, "synthetic");
  assert.throws(
    () => api.createModelDomainBridges({ ...options, mode: "approved_live" }),
    rejects("MODEL_DISABLED"),
  );
  assert.throws(
    () => api.assertModelDomainPorts(pair, "reviewed"),
    rejects("MODEL_DISABLED"),
  );
  assert.throws(
    () => api.assertModelDomainPorts({ ...pair }, "synthetic"),
    rejects("MODEL_DISABLED"),
  );
  assert.throws(
    () => api.assertModelExecutor({ ...pair.executor }, "synthetic"),
    rejects("MODEL_DISABLED"),
  );
  assert.throws(
    () =>
      api.assertModelDomainPorts(
        { ...pair, learningModel: f.bridge().learningModel },
        "synthetic",
      ),
    rejects("MODEL_DISABLED"),
  );
  assert.throws(() => {
    pair.draftProvider.mode = "approved_live";
  }, TypeError);
  const binding = await api.modelDomainPortsBinding(pair);
  assert.equal(binding.facts.realm, "synthetic");
  assert.match(binding.digest, /^[a-f0-9]{64}$/);
  assert.equal(
    binding.executorInstanceId,
    api.modelExecutorBinding(pair.executor).instanceId,
  );
  const same = await api.modelDomainPortsBinding(f.bridge());
  assert.equal(same.digest, binding.digest);
  assert.notEqual(same.executorInstanceId, binding.executorInstanceId);
  const changed = await api.modelDomainPortsBinding(
    f.bridge({ outputTokens: { intake: 511, learning: 512 } }),
  );
  assert.notEqual(changed.digest, binding.digest);
  assert.equal(f.sends(), 0);
});
for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: full strict draft and private grade use one actual executor/pool and restore lost returned results`, async (t) => {
    const f = await fixture(t, runtime),
      pair = f.bridge();
    let checked = 0;
    const draftOutput = await pair.draftProvider.classify(f.intake),
      gradeOutput = await pair.learningModel.grade(
        f.learning,
        undefined,
        async () => {
          checked++;
        },
      );
    assert.deepEqual(draftOutput, draft(f.intake));
    assert.deepEqual(gradeOutput, grade(f.learning));
    assert.deepEqual(
      await f.bridge().draftProvider.classify(f.intake),
      draftOutput,
    );
    assert.deepEqual(
      await f.bridge().learningModel.grade(f.learning, undefined, async () => {
        checked++;
      }),
      gradeOutput,
    );
    assert.equal(f.sends(), 2);
    assert.ok(checked >= 4);
    assert.ok(f.authorizations() >= 6);
    const pool = await f.pool();
    assert.equal(pool.reservations.length, 2);
    assert.equal(pool.reservations[1].resource.kind, "learning_session");
    assert.equal(pool.reservations[1].payloadHash, f.learning.requestHash);
    assert.equal(
      pool.reservations[1].sourceFingerprint,
      f.learning.source.fingerprint,
    );
    assert.equal(pool.reservations[1].intakeId, undefined);
    assert.ok(pool.reservations.every((r) => r.state === "consumed"));
    assert.deepEqual(f.bodies[0].courses, f.intake.courses);
    assert.deepEqual(f.bodies[0].document, f.intake.document);
    assert.deepEqual(f.bodies[0].extractedPages, f.intake.extractedPages);
    assert.deepEqual(f.bodies[1].source, f.learning.source);
    assert.deepEqual(f.bodies[1].answers, f.learning.answers);
  });
for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: domain dispatch acknowledgment loss holds one reservation and never invokes transport`, async (t) => {
    const f = await fixture(t, runtime);
    let lost = false;
    const store = {
      read: (key) => f.store.read(key),
      async compareAndSwap(key, before, after) {
        const success = await f.store.compareAndSwap(key, before, after);
        if (
          key === "platform-ai-budget" &&
          JSON.parse(after).reservations.some((r) => r.dispatchedAt) &&
          !lost
        ) {
          lost = true;
          throw new Error("DOMAIN_DISPATCH_ACK_LOST");
        }
        return success;
      },
    };
    await assert.rejects(
      f
        .bridge({
          execution: { ...f.options().execution, guard: f.guard(store) },
        })
        .draftProvider.classify(f.intake),
      rejects("UNAVAILABLE"),
    );
    assert.equal(lost, true);
    await assert.rejects(
      f.bridge().draftProvider.classify(f.intake),
      rejects("UNAVAILABLE"),
    );
    assert.equal(f.sends(), 0);
    const pool = await f.pool();
    assert.equal(pool.reservations.length, 1);
    assert.ok(pool.reservations[0].dispatchedAt);
    assert.equal(pool.reservations[0].state, "unknown");
    assert.equal(pool.reservations[0].reservedCostMicros, 1000000);
    assert.equal(pool.reservations[0].chargedCostMicros, undefined);
  });
test("learning settlement acknowledgment loss recovers same persisted result without another grade send", async (t) => {
  const f = await fixture(t);
  let lost = false;
  const store = {
    read: (key) => f.store.read(key),
    async compareAndSwap(key, before, after) {
      const success = await f.store.compareAndSwap(key, before, after);
      if (
        key === "platform-ai-budget" &&
        JSON.parse(after).reservations.some((r) => r.state === "consumed") &&
        !lost
      ) {
        lost = true;
        throw new Error("LEARNING_SETTLE_ACK_LOST");
      }
      return success;
    },
  };
  await assert.rejects(
    f
      .bridge({
        execution: { ...f.options().execution, guard: f.guard(store) },
      })
      .learningModel.grade(f.learning, undefined, async () => {}),
    rejects("UNAVAILABLE"),
  );
  assert.equal(lost, true);
  const persisted = (
    await f.db
      .prepare("SELECT payload FROM private_learning_model_calls")
      .first()
  ).payload;
  assert.deepEqual(
    await f.bridge().learningModel.grade(f.learning, undefined, async () => {}),
    grade(f.learning),
  );
  assert.equal(
    (
      await f.db
        .prepare("SELECT payload FROM private_learning_model_calls")
        .first()
    ).payload,
    persisted,
  );
  assert.equal(f.sends(), 1);
  assert.equal((await f.pool()).reservations.length, 1);
});

test("pair-authenticated prepared context supplies exact original learning job hashes without exposing mutable private snapshot", async (t) => {
  const f = await fixture(t);
  let pair,
    calls = 0;
  pair = f.bridge({
    revalidatePrepared: async (prepared, actor) => {
      const context = api.modelDomainRequestContext(pair, prepared);
      assert.equal(context.kind, "learning");
      assert.equal(context.input.actor, actor);
      assert.equal(context.input.requestHash, f.learning.requestHash);
      const state = api.requirePreparedModelRequest(prepared);
      assert.equal(state.domainBinding.requestHash, f.learning.requestHash);
      assert.equal(
        state.domainBinding.sourceFingerprint,
        f.learning.source.fingerprint,
      );
      assert.throws(() => {
        state.domainBinding.requestHash = "f".repeat(64);
      }, TypeError);
      assert.throws(
        () => api.modelDomainRequestContext({ ...pair }, prepared),
        rejects("MODEL_DISABLED"),
      );
      assert.throws(
        () => api.modelDomainRequestContext(f.bridge(), prepared),
        rejects("MODEL_DISABLED"),
      );
      context.input.answers[0].text = "outside resolver mutation";
      calls++;
    },
  });
  assert.deepEqual(
    await pair.learningModel.grade(f.learning, undefined, async () => {}),
    grade(f.learning),
  );
  assert.ok(calls >= 4);
  assert.equal(f.bodies[0].answers[0].text, f.learning.answers[0].text);
});
test("learning condition metadata is accepted and excluded from the actual model prompt", async (t) => {
  const f = await fixture(t);
  const request = clone(f.learning);
  request.answers[0].condition = "independent";
  assert.equal(await api.learningModelHash(request), f.learning.requestHash);
  let checked = 0;
  const result = await f
    .bridge({
      learningEgress: {
        async authorize(value) {
          assert.equal(value.answers[0].condition, "independent");
          checked++;
        },
      },
    })
    .learningModel.grade(request, undefined, async () => {});
  assert.deepEqual(result, grade(f.learning));
  assert.equal(f.sends(), 1);
  assert.ok(checked > 0);
  assert.equal(Object.hasOwn(f.bodies[0].answers[0], "condition"), false);
  assert.deepEqual(f.bodies[0].answers, f.learning.answers);
});
test("model output without source hashes receives only verified question sources and replays without a second send", async (t) => {
  const f = await fixture(t);
  let sends = 0;
  const pair = f.bridge({
    execution: {
      ...f.options().execution,
      transport: async (body) => {
        sends++;
        const request = JSON.parse(
          JSON.parse(JSON.parse(body).messages[1].content).source,
        );
        const output = grade(request);
        for (const item of output.items) delete item.sources;
        return envelope(output);
      },
    },
  });
  const result = await pair.learningModel.grade(
    f.learning,
    undefined,
    async () => {},
  );
  assert.deepEqual(result, grade(f.learning));
  assert.deepEqual(
    await pair.learningModel.grade(f.learning, undefined, async () => {}),
    result,
  );
  assert.equal(sends, 1);
});

test("foreign question ID from provider stays ungraded despite a matching answer ID", async (t) => {
  const f = await fixture(t);
  let sends = 0;
  const pair = f.bridge({
    execution: {
      ...f.options().execution,
      transport: async (body) => {
        sends++;
        const input = JSON.parse(
          JSON.parse(JSON.parse(body).messages[1].content).source,
        );
        assert.equal(input.answers[0].answerId, f.learning.answers[0].answerId);
        assert.equal(
          input.answers[0].questionId,
          f.learning.answers[0].questionId,
        );
        assert.ok(
          input.source.questions.some(
            (q) => q.questionId === input.answers[0].questionId,
          ),
        );
        const output = grade(input);
        output.items[0].questionId = "SYNTHETIC-FOREIGN-QUESTION";
        delete output.items[0].sources;
        return envelope(output);
      },
    },
  });
  const result = await pair.learningModel.grade(
    f.learning,
    undefined,
    async () => {},
  );
  assert.deepEqual(result.items, []);
  assert.equal(result.failures[0].reason, "mismatch");
  assert.equal(result.failures[0].answerId, f.learning.answers[0].answerId);
  const raw = JSON.parse(result.formatUnmatched.raw);
  assert.equal(raw[0].answerId, f.learning.answers[0].answerId);
  assert.equal(raw[0].questionId, "SYNTHETIC-FOREIGN-QUESTION");
  assert.equal(sends, 1);
  assert.equal((await f.pool()).reservations.length, 1);
});
test("valid long answers exceeding the domain envelope persist failed/not_sent and permit an explicit new attempt", async (t) => {
  const f = await fixture(t);
  const local = await learningServiceFixture(t);
  const hash = async (text) =>
    Buffer.from(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
    ).toString("hex");
  const text = "来源".repeat(250);
  const excerptHash = await hash(text);
  const questions = Array.from({ length: 8 }, (_, i) => ({
    questionId: `LONG-Q${i + 1}`,
    prompt: "问题".repeat(1000),
    sources: Array.from({ length: 4 }, () => ({
      page: 1,
      excerptHash,
      unit: "page",
    })),
    sourceText: Array.from({ length: 4 }, () => ({
      page: 1,
      excerptHash,
      unit: "page",
      text,
    })),
  }));
  const materialVersionId = "33333333-3333-4333-8333-333333333333";
  const set = {
    materialVersionId,
    setId: id(),
    revision: "long-valid-v1",
    provenance: "existing_verified",
    questions,
  };
  local.source(set);
  const model = f.bridge().learningModel;
  // Service and bridge come from the same bundle, retaining the real typed
  // not_sent outcome; identity/repository are the actual local fixture ports.
  const service = new api.PrivateLearningService({
    ...local.dependencies,
    model,
  });
  let saved = await service.open(local.alice, {
    operationId: id(),
    source: {
      materialVersionId,
      setId: set.setId,
      setRevision: set.revision,
      questionIds: questions.map((q) => q.questionId),
    },
  });
  for (const question of questions)
    saved = await service.saveAnswer(local.alice, {
      operationId: id(),
      sessionId: saved.sessionId,
      expectedRevision: saved.revision,
      questionId: question.questionId,
      answer: "答案".repeat(4000),
    });
  const request = {
    operationId: id(),
    sessionId: saved.sessionId,
    expectedRevision: saved.revision,
  };
  await service.requestGrade(local.alice, request);
  await assert.rejects(
    service.executeGrade(local.alice, saved.sessionId, request.operationId),
    (error) => {
      assert.equal(error.code, "INVALID_INPUT");
      assert.equal(error.outcome, "not_sent");
      return true;
    },
  );
  const current = await service.readSession(local.alice, saved.sessionId);
  assert.equal(current.job.state, "failed");
  assert.equal(current.job.delivery, "not_sent");
  assert.equal(current.answers.length, 8);
  assert.ok(
    current.answers.every((answer) => answer.text === "答案".repeat(4000)),
  );
  assert.equal(f.sends(), 0);
  assert.equal(f.authorizations(), 0);
  assert.equal(
    await f.pool(),
    null,
    "preparation never creates a budget reservation",
  );
  assert.equal(
    (
      await f.db
        .prepare("SELECT COUNT(*) n FROM private_learning_model_calls")
        .first()
    ).n,
    0,
  );
  const next = await service.requestGrade(local.alice, {
    operationId: id(),
    sessionId: saved.sessionId,
    expectedRevision: current.revision,
  });
  assert.notEqual(next.revision, current.revision);
  assert.equal(
    (await service.readSession(local.alice, saved.sessionId)).job.state,
    "queued",
  );
  assert.equal(f.sends(), 0);
});

test("complete intake JSON at length limit is retained with an incomplete-output warning and replays once", async (t) => {
  const f = await fixture(t);
  let calls = 0;
  const pair = f.bridge({
    execution: {
      ...f.options().execution,
      transport: async (body) => {
        calls++;
        const input = JSON.parse(
          JSON.parse(JSON.parse(body).messages[1].content).source,
        );
        return envelope(draft(input), "length");
      },
    },
  });
  const result = await pair.draftProvider.classify(f.intake);
  assert.ok(result.warnings.some((warning) => /输出长度上限/.test(warning)));
  assert.deepEqual(await pair.draftProvider.classify(f.intake), result);
  assert.equal(calls, 1);
});

test("length-limited recall output keeps its warning marker across capture replay", async (t) => {
  const f = await fixture(t);
  const questionTemplate = {
    id: "synthetic-length-questions",
    purpose: "intake_draft",
    text: "SYNTHETIC questions",
  };
  const authority = api.createSyntheticModelProofAuthority(evidence, [
    ...templates,
    questionTemplate,
  ]);
  const opts = f.options();
  const source = f.intake.extractedPages[0];
  const output = {
    schemaVersion: "unnc-stage2-v1",
    recallQuestions: [
      {
        prompt: "What is the synthetic concept?",
        sources: [
          { page: source.page, excerpt: source.text, unit: source.unit },
        ],
      },
    ],
  };
  let calls = 0;
  const pair = f.bridge({
    authority,
    templates: { ...opts.templates, intakeRecall: questionTemplate.id },
    resolveIntake: async () => ({
      ...f.resolved,
      committedQuestionGeneration: true,
    }),
    execution: {
      ...opts.execution,
      transport: async () => {
        calls++;
        return envelope(output, "length");
      },
    },
  });
  const input = { ...f.intake, generationIntent: "recall_questions" };
  assert.equal(
    api.isLimitedRecallOutput(await pair.draftProvider.classify(input)),
    true,
  );
  assert.equal(
    api.isLimitedRecallOutput(await pair.draftProvider.classify(input)),
    true,
  );
  assert.equal(calls, 1);
});
test("extra recall questions keep their count through the verified capture replay", async (t) => {
  const f = await fixture(t);
  const questionTemplate = {
    id: "synthetic-extra-questions",
    purpose: "intake_draft",
    text: "SYNTHETIC questions",
  };
  const authority = api.createSyntheticModelProofAuthority(evidence, [
    ...templates,
    questionTemplate,
  ]);
  const opts = f.options(),
    source = f.intake.extractedPages[0];
  const output = {
    schemaVersion: "unnc-stage2-v1",
    recallQuestions: Array.from({ length: 9 }, (_, index) => ({
      prompt: `Question ${index + 1}?`,
      sources: [{ page: source.page, excerpt: source.text, unit: source.unit }],
    })),
  };
  let calls = 0;
  const pair = f.bridge({
    authority,
    templates: { ...opts.templates, intakeRecall: questionTemplate.id },
    resolveIntake: async () => ({
      ...f.resolved,
      committedQuestionGeneration: true,
    }),
    execution: {
      ...opts.execution,
      transport: async () => {
        calls++;
        return envelope(output);
      },
    },
  });
  const input = { ...f.intake, generationIntent: "recall_questions" };
  const first = await pair.draftProvider.classify(input);
  const replay = await pair.draftProvider.classify(input);
  assert.equal(first.recallQuestions.length, 8);
  assert.equal(api.trustedRecallDiscardedCount(first), 1);
  assert.equal(api.trustedRecallDiscardedCount(replay), 1);
  assert.equal(calls, 1);
});

test("long intake sends every source page within the existing bounded envelope", async (t) => {
  const f = await fixture(t);
  const pages = Array.from({ length: 148 }, (_, i) => ({
    page: i + 1,
    unit: "page",
    text: i === 0 ? "Prepare chapter two." : "x".repeat(1020),
  }));
  pages[147].text += "x".repeat(
    151100 - pages.reduce((n, p) => n + p.text.length, 0),
  );
  const input = {
    ...f.intake,
    document: { ...f.intake.document, unitCount: pages.length },
    extractedPages: pages,
  };
  const authority = api.createSyntheticModelProofAuthority(
    {
      ...evidence,
      bound: {
        kind: "complete_encoder",
        evidenceSha256: "a".repeat(64),
        completeAcceptedBillableInput: true,
        countUpperTokens: (body) => body.length + 512,
      },
    },
    templates,
  );
  const result = await f.bridge({ authority }).draftProvider.classify(input);
  assert.equal(result.classification.title, "Synthetic lecture");
  assert.equal(f.sends(), 1);
  assert.deepEqual(f.bodies[0].extractedPages, pages);
  const pool = await f.pool();
  assert.equal(pool.reservations.length, 1);
  assert.ok(pool.reservations[0].reservedCostMicros > 300000);
  assert.ok(pool.reservations[0].reservedCostMicros <= 1000000);
  const row = await f.db
    .prepare("SELECT payload FROM material_model_calls")
    .first();
  assert.ok(
    row,
    "the single bounded request is recorded in the existing ledger",
  );
});

test("long intake above character or encoded request limits fails before model dispatch", async (t) => {
  for (const [text, diagnostic] of [
    ["x".repeat(160001), "source_characters"],
    ["中".repeat(100000), "request_bytes"],
  ]) {
    const f = await fixture(t);
    await assert.rejects(
      f.bridge().draftProvider.classify({
        ...f.intake,
        extractedPages: [{ page: 1, unit: "page", text }],
      }),
      (error) => {
        assert.ok(error instanceof api.ModelNotSentError);
        assert.equal(error.code, "INVALID_INPUT");
        assert.equal(error.retryable, false);
        assert.equal(error.failureReason, diagnostic);
        return true;
      },
    );
    assert.equal(f.sends(), 0);
    assert.equal(await f.pool(), null);
  }
});

test("Chinese source within the byte envelope reaches the model intact and reserves a bounded quote", async (t) => {
  const f = await fixture(t);
  const pages = [
    f.intake.extractedPages[0],
    { page: 2, unit: "page", text: "中文课程内容".repeat(13000) },
  ];
  const authority = api.createSyntheticModelProofAuthority(
    {
      ...evidence,
      bound: {
        kind: "complete_encoder",
        evidenceSha256: "a".repeat(64),
        completeAcceptedBillableInput: true,
        countUpperTokens: (body) => body.length + 512,
      },
    },
    templates,
  );
  await f.bridge({ authority }).draftProvider.classify({
    ...f.intake,
    document: { ...f.intake.document, unitCount: 2 },
    extractedPages: pages,
  });
  assert.equal(f.sends(), 1);
  assert.deepEqual(f.bodies[0].extractedPages, pages);
  const pool = await f.pool();
  assert.equal(pool.reservations.length, 1);
  assert.ok(pool.reservations[0].reservedCostMicros > 400000);
  assert.ok(pool.reservations[0].reservedCostMicros <= 1000000);
});

test("intake preparation failures prove no executor entry without inventing UNKNOWN", async (t) => {
  for (const kind of ["source-unavailable", "unexpected", "aborted"]) {
    const f = await fixture(t);
    const pair = f.bridge({
      resolveIntake: async () => {
        if (kind === "source-unavailable")
          throw new api.IntakeError("UNAVAILABLE", 503, true);
        if (kind === "unexpected") throw new Error("PRIVATE_SOURCE_ERROR");
        return { ...f.resolved };
      },
    });
    await assert.rejects(
      pair.draftProvider.classify({
        ...f.intake,
        ...(kind === "aborted" ? { signal: AbortSignal.abort() } : {}),
      }),
      (error) => {
        assert.ok(error instanceof api.ModelNotSentError, kind);
        assert.equal(error.code, "UNAVAILABLE");
        assert.equal(error.status, 503);
        assert.ok(!error.message.includes("PRIVATE_SOURCE_ERROR"));
        return true;
      },
    );
    assert.equal(f.sends(), 0);
    assert.equal(await f.pool(), null);
    assert.equal(
      (
        await f.db
          .prepare("SELECT count(*) n FROM material_model_calls")
          .first()
      ).n,
      0,
    );
  }
});

test("intake transport failure after executor entry remains uncertain and never proves not_sent", async (t) => {
  const f = await fixture(t);
  let calls = 0;
  const pair = f.bridge({
    execution: {
      ...f.options().execution,
      transport: async () => {
        calls++;
        throw new Error("SYNTHETIC_TRANSPORT_UNCERTAIN");
      },
    },
  });
  await assert.rejects(pair.draftProvider.classify(f.intake), (error) => {
    assert.ok(!(error instanceof api.ModelNotSentError));
    assert.equal(error.code, "UNAVAILABLE");
    return true;
  });
  assert.equal(calls, 1);
  const pool = await f.pool();
  assert.equal(pool.reservations.length, 1);
  assert.equal(pool.reservations[0].state, "unknown");
  assert.ok(pool.reservations[0].reservedCostMicros > 0);
});

test("a transport error after executor entry never becomes a proven preparation not_sent", async (t) => {
  const f = await fixture(t);
  let calls = 0;
  const pair = f.bridge({
    execution: {
      ...f.options().execution,
      transport: async () => {
        calls++;
        throw new Error("SYNTHETIC_TRANSPORT_UNCERTAIN");
      },
    },
  });
  await assert.rejects(
    pair.learningModel.grade(f.learning, undefined, async () => {}),
    (error) => {
      assert.notEqual(error.outcome, "not_sent");
      return true;
    },
  );
  assert.equal(calls, 1);
  const pool = await f.pool();
  assert.equal(pool.reservations.length, 1);
  assert.ok(pool.reservations[0].reservedCostMicros > 0);
});

test("same operation changes to course aliases, document metadata or answer savedAt conflict; unsafe and overlength inputs never return", async (t) => {
  const f = await fixture(t);
  await f.bridge().draftProvider.classify(f.intake);
  const changed = clone(f.intake);
  changed.courses[0].aliases[0].value = "Another alias";
  await assert.rejects(
    f.bridge().draftProvider.classify(changed),
    rejects("IDEMPOTENCY_CONFLICT"),
  );
  const metadata = clone(f.intake);
  metadata.document.unitCount = null;
  await assert.rejects(
    f.bridge().draftProvider.classify(metadata),
    rejects("IDEMPOTENCY_CONFLICT"),
  );
  await f.bridge().learningModel.grade(f.learning, undefined, async () => {});
  const different = clone(f.learning);
  different.actor = f.actor;
  different.answers[0].savedAt = "2026-10-13T10:00:01Z";
  assert.equal(await api.learningModelHash(different), different.requestHash);
  await assert.rejects(
    f.bridge().learningModel.grade(different, undefined, async () => {}),
    rejects("IDEMPOTENCY_CONFLICT"),
  );
  const long = clone(f.learning);
  long.actor = f.actor;
  long.answers[0].text = "x".repeat(8001);
  long.requestHash = await api.learningModelHash(long);
  await assert.rejects(
    f.bridge().learningModel.grade(long, undefined, async () => {}),
    rejects("INVALID_INPUT"),
  );
  await assert.rejects(
    f.bridge().draftProvider.classify({ ...f.intake, files: ["private.pdf"] }),
    rejects("INVALID_INPUT"),
  );
  assert.equal(f.sends(), 2);
});
test("strict invalid output stays private while reported usage settles without duplicate dispatch", async (t) => {
  for (const domain of ["draft", "grade"]) {
    const f = await fixture(t);
    let sends = 0;
    const transport = async () => {
      sends++;
      const output = domain === "draft" ? draft(f.intake) : grade(f.learning);
      if (domain === "draft")
        output.tasks[0].evidence[0].excerpt = "invented source text";
      else output.items[0].feedback = "Synthetic \u0000 concealed text";
      return envelope(output);
    };
    const pair = f.bridge({
      execution: { ...f.options().execution, transport },
    });
    const invoke = () =>
      domain === "draft"
        ? pair.draftProvider.classify(f.intake)
        : pair.learningModel.grade(f.learning, undefined, async () => {});
    if (domain === "draft") {
      await assert.rejects(invoke(), rejects("UNSAFE_OUTPUT"));
      await assert.rejects(invoke(), rejects("UNSAFE_OUTPUT"));
    } else {
      const result = await invoke();
      assert.equal(result.items.length, 0);
      assert.equal(result.failures.length, 1);
      assert.deepEqual(await invoke(), result);
    }
    assert.equal(sends, 1);
    assert.equal((await f.pool()).reservations[0].state, "consumed");
    const row = await f.db
      .prepare(
        "SELECT payload FROM workbench_snapshot WHERE id LIKE '%execution.%'",
      )
      .first();
    const receipt = JSON.parse(row.payload).receipt;
    if (domain === "draft") assert.equal(receipt, undefined);
    else assert.equal(receipt.output.items.length, 0);
  }
});
test("pre-aborted signal and late authorizeExecution failure do not send or leak a grade", async (t) => {
  const f = await fixture(t),
    controller = new AbortController();
  controller.abort();
  await assert.rejects(
    f
      .bridge()
      .draftProvider.classify({ ...f.intake, signal: controller.signal }),
    rejects("UNAVAILABLE"),
  );
  await assert.rejects(
    f
      .bridge()
      .learningModel.grade(f.learning, controller.signal, async () => {}),
    rejects("UNAVAILABLE"),
  );
  let checks = 0;
  await assert.rejects(
    f.bridge().learningModel.grade(f.learning, undefined, async () => {
      if (++checks === 3) throw new Error("RUNNING_JOB_CHANGED");
    }),
    rejects("UNAVAILABLE"),
  );
  assert.equal(checks, 3);
  assert.equal(f.sends(), 0);
  assert.ok((await f.pool()).reservations[0].dispatchedAt);
});
test("mutation by egress/semantic adapters cannot alter the frozen serialized request or private source validation", async (t) => {
  const f = await fixture(t);
  const pair = f.bridge({
    authorizeIntake: async (_context, data) => {
      data.extractedPages[0].text = "adapter mutation";
    },
    learningEgress: {
      async authorize(data) {
        data.answers[0].text = "adapter mutation";
      },
    },
    learningValidator: {
      async validate(value, context) {
        context.answers[0].text = "semantic adapter mutation";
        return value;
      },
    },
  });
  assert.deepEqual(
    await pair.draftProvider.classify(f.intake),
    draft(f.intake),
  );
  assert.deepEqual(
    await pair.learningModel.grade(f.learning, undefined, async () => {}),
    grade(f.learning),
  );
  assert.equal(
    f.bodies[0].extractedPages[0].text,
    f.intake.extractedPages[0].text,
  );
  assert.equal(f.bodies[1].answers[0].text, f.learning.answers[0].text);
});
test("image domain draft requires actual private OCR receipt source, matching bytes/hash and returned text", async (t) => {
  const f = await fixture(t),
    bytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
  const hash = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (v) => v.toString(16).padStart(2, "0"),
  ).join("");
  const operationId = id(),
    attemptId = id();
  await f.db
    .prepare("UPDATE material_intakes SET payload=?")
    .bind(
      JSON.stringify({
        workDeadline: "2030-01-01T00:00:00Z",
        status: { modelJob: { operationId } },
      }),
    )
    .run();
  const prepared = await api.prepareModelRequest(
    f.authority,
    {
      actor: f.actor,
      purpose: "ocr",
      operationId,
      attemptId,
      resource: { kind: "intake", id: f.intake.intakeId },
      templateId: "domain-ocr",
      maxOutputTokens: 512,
      source: {
        kind: "image",
        bytes,
        mediaType: "image/png",
        originalSha256: hash,
      },
    },
    epoch,
  );
  const quote = api.quoteModelRequest(prepared, epoch),
    permit = api.issueModelExecutionPermit(
      quote,
      "2026-10-13T12:01:00Z",
      epoch,
    );
  const receipt = await api
    .createSyntheticModelExecutor({
      ...f.options().execution,
      revalidate: async () => {},
      validateOutput: async (x) => x,
      transport: async () =>
        envelope({ text: "Actual synthetic returned OCR text." }),
    })
    .execute(prepared, quote, permit);
  const upstream = api.ocrSourceFromReceipt(receipt);
  const image = clone(f.intake);
  image.document = {
    mediaType: "image/png",
    sourceUnit: "image",
    unitCount: 1,
  };
  image.extractedPages = [
    { page: 1, unit: "image", text: "Actual synthetic returned OCR text." },
  ];
  await f.db
    .prepare("UPDATE material_intakes SET payload=?")
    .bind(
      JSON.stringify({
        workDeadline: "2030-01-01T00:00:00Z",
        status: { modelJob: { operationId: f.intake.operationId } },
      }),
    )
    .run();
  const resolved = {
    ...f.resolved,
    originalSha256: hash,
    upstreamOcr: upstream,
  };
  await assert.rejects(
    f.bridge().draftProvider.classify(image),
    rejects("INVALID_INPUT"),
  );
  await assert.rejects(
    f
      .bridge({ resolveIntake: async () => ({ ...resolved, upstreamOcr: {} }) })
      .draftProvider.classify(image),
    rejects("INVALID_INPUT"),
  );
  assert.deepEqual(
    await f
      .bridge({ resolveIntake: async () => resolved })
      .draftProvider.classify(image),
    draft(image),
  );
  const changed = clone(image);
  changed.extractedPages[0].text = "Oracle substitution";
  await assert.rejects(
    f
      .bridge({ resolveIntake: async () => resolved })
      .draftProvider.classify(changed),
    rejects("INVALID_INPUT"),
  );
});

test("native visual intake sends one image request and returns source plus draft without a separate OCR call", async (t) => {
  const f = await fixture(t),
    bytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
  const imageHash = Buffer.from(
    await crypto.subtle.digest("SHA-256", bytes),
  ).toString("hex");
  const input = {
    ...f.intake,
    document: { mediaType: "image/png", sourceUnit: "image", unitCount: 1 },
    extractedPages: [{ page: 1, unit: "image", text: "" }],
  };
  const pages = [{ page: 1, unit: "image", text: "Prepare chapter two." }];
  const expected = {
    visualPages: pages,
    draft: draft({ ...input, extractedPages: pages }),
  };
  let sends = 0;
  const pair = f.bridge({
    resolveIntake: async () => ({
      ...f.resolved,
      originalSha256: imageHash,
      image: { bytes, mediaType: "image/png" },
    }),
    execution: {
      ...f.options().execution,
      transport: async (body) => {
        sends++;
        const wire = JSON.parse(body);
        assert.equal(wire.messages[1].content.length, 2);
        assert.equal(
          wire.messages[1].content[1].image_url.url,
          "data:image/png;base64," + Buffer.from(bytes).toString("base64"),
        );
        assert.ok(wire.messages[1].content[0].text.includes(input.intakeId));
        return envelope(expected);
      },
    },
  });
  assert.deepEqual(await pair.draftProvider.classify(input), expected);
  assert.deepEqual(await pair.draftProvider.classify(input), expected);
  assert.equal(sends, 1);
  assert.equal((await f.pool()).reservations.length, 1);
});

test("native visual proof quotes text bytes plus one visual allowance, accepts above 256 KiB and rejects above 8 MiB", async (t) => {
  const f = await fixture(t);
  const authority = api.createSyntheticModelProofAuthority(
    {
      ...evidence,
      bound: {
        kind: "complete_encoder",
        completeAcceptedBillableInput: true,
        evidenceSha256: "a".repeat(64),
        countUpperTokens: (body) => body.length + 64,
      },
    },
    templates,
  );
  for (const size of [300000, 8 * 1024 * 1024 + 1]) {
    const bytes = new Uint8Array(size);
    bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
    const originalSha256 = Buffer.from(
      await crypto.subtle.digest("SHA-256", bytes),
    ).toString("hex");
    const request = {
      actor: f.actor,
      purpose: "intake_draft",
      operationId: id(),
      attemptId: id(),
      resource: { kind: "intake", id: f.intake.intakeId },
      templateId: "domain-intake_draft",
      maxOutputTokens: 512,
      source: {
        kind: "image",
        bytes,
        mediaType: "image/png",
        originalSha256,
        text: "Synthetic visual metadata",
      },
    };
    if (size > 8 * 1024 * 1024) {
      await assert.rejects(
        api.prepareModelRequest(authority, request, epoch),
        rejects("INVALID_INPUT"),
      );
      continue;
    }
    const prepared = await api.prepareModelRequest(authority, request, epoch),
      quote = api.quoteModelRequest(prepared, epoch);
    assert.ok(prepared.inputBytes > 256000);
    assert.ok(quote.inputUpperTokens >= 1088);
    assert.ok(quote.inputUpperTokens < 2000);
  }
});
test("native visual intake rejects image substitutions and extra pages, and discards suggestions without recognized text", async (t) => {
  for (const invalid of ["hash", "empty", "extra"]) {
    const f = await fixture(t),
      bytes = Uint8Array.from([255, 216, 255, 0]);
    const imageHash = Buffer.from(
      await crypto.subtle.digest("SHA-256", bytes),
    ).toString("hex");
    const input = {
      ...f.intake,
      document: { mediaType: "image/jpeg", sourceUnit: "image", unitCount: 1 },
      extractedPages: [{ page: 1, unit: "image", text: "" }],
    };
    let sends = 0;
    const pages = [
      {
        page: 1,
        unit: "image",
        text: invalid === "empty" ? "" : "Prepare chapter two.",
      },
    ];
    const result = {
      visualPages: pages,
      draft: draft({ ...input, extractedPages: pages }),
    };
    if (invalid === "extra")
      result.visualPages.push({ page: 2, unit: "image", text: "Extra page" });
    const pair = f.bridge({
      resolveIntake: async () => ({
        ...f.resolved,
        originalSha256: invalid === "hash" ? "a".repeat(64) : imageHash,
        image: { bytes, mediaType: "image/jpeg" },
      }),
      execution: {
        ...f.options().execution,
        transport: async () => {
          sends++;
          return envelope(result);
        },
      },
    });
    if (invalid === "empty") {
      const neutral = await pair.draftProvider.classify(input);
      assert.deepEqual(neutral.visualPages, pages);
      assert.equal(neutral.draft.classification.courseId, null);
      assert.equal(neutral.draft.classification.confidence, "low");
      assert.deepEqual(neutral.draft.classification.evidence, []);
      assert.deepEqual(neutral.draft.tasks, []);
      assert.equal(neutral.draft.recallQuestions, undefined);
      assert.match(neutral.draft.warnings[0], /人工核对/);
      assert.deepEqual(await pair.draftProvider.classify(input), neutral);
    } else {
      await assert.rejects(
        pair.draftProvider.classify(input),
        rejects(invalid === "hash" ? "INVALID_INPUT" : "UNSAFE_OUTPUT"),
      );
    }
    assert.equal(sends, invalid === "hash" ? 0 : 1);
  }
});

test("scan metadata without a private image group refuses before an empty text request or reservation", async (t) => {
  const f = await fixture(t);
  const input = {
    ...f.intake,
    document: { ...f.intake.document, visualPageCount: 1 },
    extractedPages: [{ page: 1, unit: "page", text: "" }],
  };
  await assert.rejects(
    f.bridge().draftProvider.classify(input),
    rejects("INVALID_INPUT"),
  );
  assert.equal(f.sends(), 0);
  assert.equal(
    (await f.db.prepare("SELECT count(*) n FROM material_model_calls").first())
      .n,
    0,
  );
});

test("reported failure credential is bound to its exact executor/request/actor/realm and cannot be copied or consumed twice", async (t) => {
  const f = await fixture(t);
  const raw = {
    actor: f.actor,
    purpose: "private_learning_grade",
    operationId: f.learning.operationId,
    attemptId: f.learning.attemptId,
    resource: { kind: "learning_session", id: f.learning.sessionId },
    templateId: "domain-private_learning_grade",
    maxOutputTokens: 512,
    source: {
      kind: "text",
      text: "SYNTHETIC bound input",
      originalSha256: f.learning.source.fingerprint,
    },
  };
  const prepared = await api.prepareModelRequest(f.authority, raw, epoch);
  const quote = api.quoteModelRequest(prepared, epoch);
  const permit = api.issueModelExecutionPermit(
    quote,
    new Date(epoch + 60000).toISOString(),
    epoch,
  );
  const options = {
    ...f.options().execution,
    revalidate: async () => {},
    transport: async () => envelope({ invalid: true }),
    validateOutput: async () => {
      throw new api.LearningError("UNSAFE_OUTPUT", 422);
    },
  };
  const executor = api.createSyntheticModelExecutor(options);
  let error;
  await assert.rejects(executor.execute(prepared, quote, permit), (e) => {
    error = e;
    return e.code === "UNSAFE_OUTPUT";
  });
  assert.equal((await f.pool()).reservations[0].chargedCostMicros, 2080);
  const forged = Object.assign(new Error("PRIVATE_UNTRUSTED"), {
    billing: "reported",
    outcome: "reported",
    code: "UNSAFE_OUTPUT",
  });
  assert.equal(
    api.consumeReportedModelFailure(forged, executor, prepared),
    null,
  );
  assert.equal(
    api.consumeReportedModelFailure(
      new api.LearningError(error.code, error.status),
      executor,
      prepared,
    ),
    null,
  );
  assert.equal(
    api.consumeReportedModelFailure(error, { ...executor }, prepared),
    null,
  );
  assert.equal(
    api.consumeReportedModelFailure(
      error,
      api.createSyntheticModelExecutor(options),
      prepared,
    ),
    null,
  );
  assert.equal(
    api.consumeReportedModelFailure(
      error,
      api.createModelExecutor(options),
      prepared,
    ),
    null,
  );
  const sameBytesAnotherRequest = await api.prepareModelRequest(
    f.authority,
    raw,
    epoch,
  );
  assert.equal(sameBytesAnotherRequest.requestHash, prepared.requestHash);
  assert.equal(
    api.consumeReportedModelFailure(error, executor, sameBytesAnotherRequest),
    null,
  );
  assert.equal(
    api.consumeReportedModelFailure(error, executor, { ...prepared }),
    null,
  );
  assert.deepEqual(api.consumeReportedModelFailure(error, executor, prepared), {
    code: "UNSAFE_OUTPUT",
    status: 422,
  });
  assert.equal(
    api.consumeReportedModelFailure(error, executor, prepared),
    null,
  );
});

test("an acknowledged reported internal validation failure preserves UNAVAILABLE instead of inventing a schema failure", async (t) => {
  const f = await fixture(t);
  const pair = f.bridge({
    learningValidator: {
      async validate() {
        throw Object.assign(new Error("PRIVATE_INTERNAL_ERROR"), {
          code: "UNSAFE_OUTPUT",
          billing: "reported",
        });
      },
    },
  });
  await assert.rejects(
    pair.learningModel.grade(f.learning, undefined, async () => {}),
    (error) => {
      assert.equal(error.code, "UNAVAILABLE");
      assert.equal(error.outcome, "reported");
      assert.equal(String(error).includes("PRIVATE_INTERNAL"), false);
      return true;
    },
  );
  assert.equal(f.sends(), 1);
  assert.equal((await f.pool()).reservations[0].state, "consumed");
  assert.equal((await f.pool()).reservations[0].chargedCostMicros, 2080);
  await assert.rejects(
    pair.learningModel.grade(f.learning, undefined, async () => {}),
    rejects("UNAVAILABLE"),
  );
  assert.equal(f.sends(), 1);
});

test("recall partial feedback crosses executor validation and durable receipt recovery without another send", async (t) => {
  const f = await fixture(t);
  f.learning.source.selection.questionIds.push("Q2");
  f.learning.source.questions.push({
    questionId: "Q2",
    prompt: "Explain another synthetic concept.",
    sources: [{ page: 2, excerptHash: "e".repeat(64), unit: "page" }],
  });
  f.learning.answers[0].kind = "text";
  f.learning.answers.push({
    ...clone(f.learning.answers[0]),
    answerId: id(),
    questionId: "Q2",
    text: "Another actual written synthetic answer.",
  });
  f.learning.source.fingerprint = await api.learningSourceFingerprint(
    f.learning.source.selection,
    f.learning.source.questions,
    f.learning.source.qualificationRevision,
  );
  f.learning.requestHash = await api.learningModelHash(f.learning);
  let calls = 0;
  const pair = f.bridge({
    execution: {
      ...f.options().execution,
      transport: async (body) => {
        calls++;
        const domain = JSON.parse(
          JSON.parse(JSON.parse(body).messages[1].content).source,
        );
        const output = grade(domain);
        for (const item of output.items) delete item.sources;
        output.items[0].feedback = "";
        return envelope(output);
      },
    },
  });
  const output = await pair.learningModel.grade(
    f.learning,
    undefined,
    async () => {},
  );
  assert.equal(output.items.length, 1);
  assert.equal(output.items[0].questionId, "Q2");
  assert.deepEqual(output.failures, [
    {
      answerId: f.learning.answers[0].answerId,
      questionId: "Q1",
      reason: "invalid",
      formatRaw: JSON.stringify(
        {
          verdict: "correct",
          errorKind: "none",
          feedback: "",
          nextPrompt: "Apply the synthetic concept.",
        },
        null,
        2,
      ),
      formatTruncated: false,
    },
  ]);
  assert.deepEqual(
    await pair.learningModel.grade(f.learning, undefined, async () => {}),
    output,
  );
  assert.equal(calls, 1);
});

test("complete capture recovers after prompt body change without another provider send", async (t) => {
  const f = await fixture(t);
  const before = await f.bridge().draftProvider.classify(f.intake);
  assert.equal(f.sends(), 1);
  const changed = {
    id: "domain-intake_draft",
    purpose: "intake_draft",
    text: "SYNTHETIC intake: JSON must escape every newline in strings.",
  };
  const authority = api.createSyntheticModelProofAuthority(evidence, [
    ...templates.filter((item) => item.id !== "domain-intake_draft"),
    changed,
  ]);
  const recovered = await f
    .bridge({
      authority,
      templates: { ...f.options().templates, intake: changed.id },
    })
    .draftProvider.recoverCaptured(f.intake);
  assert.deepEqual(recovered, before);
  assert.equal(f.sends(), 1);
});

test("old material template recovers after upgrade without another provider send", async (t) => {
  const f = await fixture(t);
  const current = {
    id: "intake-v2-test",
    purpose: "intake_draft",
    text: "SYNTHETIC updated intake prompt",
  };
  const authority = api.createSyntheticModelProofAuthority(evidence, [
    ...templates,
    current,
  ]);
  const oldBridge = f.bridge({ authority });
  const before = await oldBridge.draftProvider.classify(f.intake);
  assert.equal(f.sends(), 1);
  const upgraded = f.bridge({
    authority,
    templates: {
      ...f.options().templates,
      intake: current.id,
      intakeLegacy: "domain-intake_draft",
    },
  });
  assert.deepEqual(
    await upgraded.draftProvider.recoverCaptured(f.intake),
    before,
  );
  assert.equal(f.sends(), 1);
});

test("image intake uses the visual template and a bare draft remains a visualPages type failure", async (t) => {
  const f = await fixture(t);
  const visual = {
    id: "intake-visual-test",
    purpose: "intake_draft",
    text: "SYNTHETIC visual root: visualPages must be a JSON array and the earlier object is draft.",
  };
  const authority = api.createSyntheticModelProofAuthority(evidence, [
    ...templates,
    visual,
  ]);
  const bytes = Uint8Array.from(
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC",
      "base64",
    ),
  );
  const imageHash = Buffer.from(
    await crypto.subtle.digest("SHA-256", bytes),
  ).toString("hex");
  const page = "Prepare chapter two.";
  const input = {
    ...f.intake,
    document: {
      mediaType: "application/pdf",
      sourceUnit: "page",
      unitCount: 2,
      visualPageCount: 2,
    },
    extractedPages: [
      { page: 1, unit: "page", text: page },
      { page: 2, unit: "page", text: page },
    ],
    visualBatch: { parentOperationId: id(), index: 0 },
  };
  let system = "";
  const images = [
    { bytes, mediaType: "image/png" },
    { bytes, mediaType: "image/png" },
  ];
  const pair = f.bridge({
    authority,
    templates: { ...f.options().templates, intakeVisual: visual.id },
    resolveIntake: async (domainInput) => ({
      ...f.resolved,
      operationId: domainInput.operationId,
      attemptId: id(),
      originalSha256: imageHash,
      ...(domainInput.document.visualPageCount
        ? { images, visualBatch: true }
        : {}),
    }),
    execution: {
      ...f.options().execution,
      transport: async (body) => {
        const wire = JSON.parse(body);
        system = wire.messages[0].content;
        assert.deepEqual(wire.response_format, { type: "json_object" });
        const content = wire.messages[1].content;
        const text = typeof content === "string" ? content : content[0].text;
        const domain = JSON.parse(JSON.parse(text).source.split("\n")[0]);
        if (!domain.document?.visualPageCount) return envelope(draft(domain));
        if (domain.operationId === input.operationId)
          return envelope(draft(domain));
        return envelope({
          visualPages: domain.extractedPages.map((item) => ({
            page: item.page,
            unit: "page",
            text: "recognized " + item.page,
          })),
          draft: draft(domain),
        });
      },
    },
  });
  await assert.rejects(
    pair.draftProvider.classify(input),
    rejects("UNSAFE_OUTPUT"),
  );
  assert.equal(system, visual.text);
  const failed = JSON.parse(
    await f.store.read(`execution.${f.actor.accountId}.${input.operationId}`),
  );
  assert.deepEqual(failed.failureDiagnostic, {
    validationStage: "business",
    reason: "visual_schema",
    schemaPath: "visualPages",
    schemaIssue: "type",
    received: "missing",
    finishReason: "stop",
    contentChars: JSON.stringify(draft(input)).length,
  });
  assert.equal(failed.receipt, undefined);
  assert.equal(Object.hasOwn(failed, "rawResponse"), false);
  const legalId = id();
  const retarget = (operationId) =>
    f.db
      .prepare("UPDATE material_intakes SET payload=? WHERE intake_id=?")
      .bind(
        JSON.stringify({
          workDeadline: "2030-01-01T00:00:00Z",
          status: { modelJob: { operationId } },
        }),
        f.intake.intakeId,
      )
      .run();
  await retarget(legalId);
  const legal = await pair.draftProvider.classify({
    ...input,
    operationId: legalId,
  });
  assert.equal(system, visual.text);
  assert.equal(Array.isArray(legal.visualPages), true);
  assert.equal(legal.visualPages.length, 2);
  const textId = id();
  await retarget(textId);
  const text = await pair.draftProvider.classify({
    ...f.intake,
    operationId: textId,
  });
  assert.equal(
    system,
    "SYNTHETIC intake_draft: validate against the complete serialized domain input. Return strict JSON only.",
  );
  assert.equal(text.classification.title, "Synthetic lecture");
});

test("provider-facing prefixes put course and question evidence before volatile IDs; separate owners never share results", async (t) => {
  const a = await fixture(t),
    b = await fixture(t);
  const observed = [];
  for (const f of [a, b]) {
    const options = f.options();
    const pair = f.bridge({
      execution: {
        ...options.execution,
        transport: async (body) => {
          const messages = JSON.parse(body).messages;
          assert.deepEqual(
            messages.map((m) => m.role),
            ["system", "user"],
          );
          observed.push(messages);
          return f.transport(body);
        },
      },
    });
    await pair.draftProvider.classify(f.intake);
    await pair.learningModel.grade(f.learning, undefined, async () => {});
    await pair.learningModel.grade(f.learning, undefined, async () => {});
    assert.equal(f.sends(), 2);
    const [intake, learn] = f.bodies;
    assert.ok(
      Object.keys(intake).indexOf("extractedPages") <
        Object.keys(intake).indexOf("intakeId"),
    );
    assert.equal(Object.keys(intake).at(-1), "actorHash");
    assert.match(intake.replyChecklist, /Match page numbers and units/);
    assert.match(learn.replyChecklist, /Copy each answerId and its questionId/);
    assert.equal(Object.keys(learn.source)[0], "questions");
    assert.equal(learn.actorHash, await api.requestHash(f.actor));
    assert.equal(learn.answers[0].answerId, f.learning.answers[0].answerId);
    for (const key of ["attemptId", "sessionId", "operationId", "requestHash"])
      assert.equal(Object.hasOwn(learn, key), false);
  }
  assert.equal(observed.length, 4);
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(observed[i][0], observed[i + 2][0]);
    assert.notEqual(observed[i][1].content, observed[i + 2][1].content);
  }
  const stable = (body) => JSON.stringify(body.source.questions);
  assert.equal(stable(a.bodies[1]), stable(b.bodies[1]));
  assert.notEqual(a.bodies[1].actorHash, b.bodies[1].actorHash);
});

test("compact learning receipt still replays when historical bodies exceed the current size limit", async (t) => {
  const f = await fixture(t);
  const invoke = (pair) =>
    pair.learningModel.grade(f.learning, undefined, async () => {});
  const grade = await invoke(f.bridge());
  const maxDomainBytes = Buffer.byteLength(JSON.stringify(f.bodies[0]));
  assert.deepEqual(await invoke(f.bridge({ maxDomainBytes })), grade);
  assert.equal(f.sends(), 1);
});

test("previous source-first grading format replays the original complete receipt without resending", async (t) => {
  const f = await fixture(t);
  const { actor, source, ...dynamic } = f.learning;
  const text = JSON.stringify({
    domain: "unnc-learning-model-v1",
    source,
    actorHash: await api.requestHash(actor),
    ...dynamic,
  });
  const opts = f.options();
  const prepared = await api.prepareModelRequest(
    f.authority,
    {
      actor,
      domainBinding: {
        requestHash: dynamic.requestHash,
        sourceFingerprint: source.fingerprint,
      },
      operationId: dynamic.operationId,
      attemptId: dynamic.attemptId,
      purpose: "private_learning_grade",
      resource: { kind: "learning_session", id: dynamic.sessionId },
      templateId: opts.templates.learning,
      maxOutputTokens: 512,
      source: { kind: "text", text, originalSha256: source.fingerprint },
    },
    epoch,
  );
  const executor = api.createSyntheticModelExecutor({
    ...opts.execution,
    revalidate: async () => {},
    validateOutput: async () =>
      api.strictGradeValidator.validate(grade(f.learning), f.learning),
  });
  const quote = api.quoteModelRequest(prepared, epoch);
  const permit = api.issueModelExecutionPermit(
    quote,
    new Date(epoch + 60000).toISOString(),
    epoch,
  );
  const receipt = await executor.execute(prepared, quote, permit);
  const replay = await f
    .bridge()
    .learningModel.grade(f.learning, undefined, async () => {});
  assert.deepEqual(replay, receipt.output);
  assert.equal(f.sends(), 1);
});

test("only a matched explanation may move a sibling example inside understanding", async (t) => {
  const { learning } = await fixture(t);
  const { answerId, questionId } = learning.answers[0];
  const q = learning.source.questions[0];
  q.sourceText = [{ ...q.sources[0], text: "Slope gives the unit cost." }];
  const context = {
    ...learning,
    understanding: { question: "How does slope work?" },
  };
  const sample = "For example, the cost is two kites per lamp.";
  const item = {
    answerId,
    questionId,
    verdict: "incorrect",
    errorKind: "core",
    feedback: "Explanation",
    nextPrompt: "What is the opportunity cost?",
    understanding: {
      explanation: "Use the absolute slope.",
      limitation: "Only for this frontier.",
    },
    example: sample,
  };
  const bind = (row, request = context) =>
    api.bindGradeSources(
      { schemaVersion: "unnc-private-grade-v1", items: [row] },
      request,
    );
  const duplicate = { ...item, nextPrompt2: item.nextPrompt };
  const same = await api.strictGradeValidator.validate(
    bind(duplicate),
    context,
  );
  assert.equal(same.items[0].nextPrompt, item.nextPrompt);
  assert.equal(same.items[0].understanding.example, sample);
  const normalized = bind(item).items[0];
  const accepted = await api.strictGradeValidator.validate(bind(item), context);
  assert.equal(accepted.items[0].understanding.example, sample);
  assert.equal(normalized.understanding.example, sample);
  assert.equal(Object.hasOwn(normalized, "example"), false);
  assert.deepEqual(normalized.sources, learning.source.questions[0].sources);
  assert.deepEqual(bind({ ...item, answerId: id() }).items[0].example, sample);
  assert.equal(
    bind(item, {
      ...context,
      understanding: { ...context.understanding, checkPrompt: "Check?" },
    }).items[0].example,
    sample,
  );
  assert.equal(
    bind(item, { ...learning, guided: {} }).items[0].example,
    sample,
  );
  for (const extra of [
    { nextPrompt2: "A different question?" },
    { nextPrompt2: ["Bad"] },
    { example: ["not text"] },
    { example: "x".repeat(801) },
    { example: "Bad\u202eexample" },
    {
      understanding: { ...item.understanding, example: "Conflicting example." },
    },
    { authority: "owner" },
    { sourceOrigin: "foreign" },
  ])
    await assert.rejects(() =>
      api.strictGradeValidator.validate(bind({ ...item, ...extra }), context),
    );
});

test("understanding sends an identical help thread only once, preserving excerpt and the full subsequent check context", async (t) => {
  for (const checking of [false, true]) {
    const f = await fixture(t);
    const question =
      "Why was the example conditional? Synthetic conversation so far.";
    const excerpt = "Synthetic excerpt.";
    const checkPrompt = "Which condition is fixed? Use the supplied example.";
    const source = f.learning.source;
    const text = "Reading. " + excerpt;
    const hash = Buffer.from(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
    ).toString("hex");
    const reference = { page: 1, excerptHash: hash, unit: "page" };
    source.questions[0].sources = [reference];
    source.questions[0].sourceText = [{ ...reference, text }];
    source.fingerprint = await api.learningSourceFingerprint(
      source.selection,
      source.questions,
      source.qualificationRevision,
    );
    f.learning.understanding = {
      question,
      excerpt,
      ...(checking ? { checkPrompt } : {}),
    };
    f.learning.answers[0].text = checking ? "A fixed rate." : question;
    f.learning.requestHash = await api.learningModelHash(f.learning);
    let sends = 0;
    // Exercise both a new tutoring call and recovery of a previously
    // delivered check under the original template after the upgrade.
    const options = f.options();
    const authority = api.createSyntheticModelProofAuthority(evidence, [
      ...templates,
      api.UNDERSTANDING_TEMPLATE,
    ]);
    const upgraded = {
      ...options.templates,
      understanding: api.UNDERSTANDING_TEMPLATE.id,
    };
    const wiring = {
      authority,
      learningEgress: {
        authorize: async (request) =>
          assert.deepEqual(request.understanding, f.learning.understanding),
      },
      execution: {
        ...f.options().execution,
        transport: async (body) => {
          sends++;
          const wire = JSON.parse(body);
          assert.equal(
            wire.messages[0].content,
            checking ? templates[1].text : api.UNDERSTANDING_TEMPLATE.text,
          );
          const text = JSON.parse(wire.messages[1].content).source;
          const sent = JSON.parse(text);
          assert.equal(text.split(question).length, 2);
          assert.equal(sent.understanding.excerpt, excerpt);
          assert.equal(sent.answers[0].text, f.learning.answers[0].text);
          if (checking)
            assert.deepEqual(sent.understanding, f.learning.understanding);
          const output = grade(sent);
          const item = output.items[0];
          delete item.sources;
          item.nextPrompt = checkPrompt;
          if (!checking)
            Object.assign(item, {
              verdict: "incorrect",
              errorKind: "core",
              example: "For example, hold speed constant.",
              understanding: {
                explanation: "A fixed factor matters.",
                limitation: "Only this excerpt is confirmed.",
              },
            });
          return envelope(output);
        },
      },
    };
    const pair = f.bridge({
      ...wiring,
      templates: checking ? options.templates : upgraded,
    });
    const first = await pair.learningModel.grade(
      f.learning,
      undefined,
      async () => {},
    );
    assert.equal(first.items[0].nextPrompt, checkPrompt);
    if (!checking)
      assert.equal(
        first.items[0].understanding.example,
        "For example, hold speed constant.",
      );
    assert.deepEqual(
      await f
        .bridge({ ...wiring, templates: upgraded })
        .learningModel.grade(f.learning, undefined, async () => {}),
      first,
    );
    assert.equal(sends, 1);
  }
});
