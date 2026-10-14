// Disposable real D1 and synthetic reviewer/account receipts; outbound disabled.
import test from "node:test";
import assert from "node:assert/strict";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import { runtimeFixture, ALICE } from "./fixtures/stage2-runtime-fixture.mjs";
import { modelReviewFixture } from "./fixtures/stage8-model-review-fixture.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";
import { textPdf } from "./fixtures/stage2-dataset.mjs";
import { stage3Fixture } from "./fixtures/stage3-runtime-fixture.mjs";

const apiFor = (t) =>
  stage2Api(t, {
    additionalExports:
      'export * from "./cloud/production-model-ports.ts";export * from "./cloud/model-request-proof.ts";export * from "./cloud/model-domain-bridges.ts";export * from "./cloud/model-execution.ts";export {MaterialService} from "./cloud/materials/service.ts";export {IntakeRepository} from "./cloud/intake/repository.ts";export {createD1QuestionEvidenceVerifier} from "./cloud/materials/question-evidence.ts";export {learningModelHash} from "./cloud/learning/model.ts";',
  });
const draft = (input) => ({
  schemaVersion: "unnc-stage2-v1",
  classification: {
    courseId: input.courses[0].courseId,
    academicYear: input.courses[0].academicYear,
    term: input.courses[0].term,
    officialWeek: null,
    materialType: "lecture",
    title: "Synthetic production-path draft",
    confidence: "high",
    evidence: [{ page: 1, excerpt: input.extractedPages[0].text }],
  },
  tasks: [
    {
      draftTaskId: "33333333-3333-4333-8333-333333333333",
      title: "Review the synthetic source",
      kind: "preparation",
      deadline: { value: null, basis: "needs_confirmation" },
      body: "Read the source.",
      evidence: [{ page: 1, excerpt: input.extractedPages[0].text }],
    },
  ],
  warnings: [],
});
async function setup(t, { receipt = true } = {}) {
  const api = await apiFor(t);
  const f = await runtimeFixture(t, {
    api,
    runtime: "D1",
    provider: {
      provider: "deepseek",
      mode: "disabled",
      async classify() {
        throw Error("Disabled fixture provider");
      },
    },
  });
  for (const name of [
    "0009-private-learning.sql",
    "0010-owner-material-lifecycle.sql",
  ])
    for (const sql of stage3SchemaPlan(name).statements) await f.run(sql);
  const mr = await modelReviewFixture(api);
  let time = Date.now();
  mr.setTime(time);
  const review = mr.approval();
  review.evidence.checkedAt = new Date(time - 1000).toISOString();
  review.evidence.expiresAt = new Date(time + 3600000).toISOString();
  review.evidenceDigest = await api.requestHash(review.evidence);
  mr.replace(review);
  let sends = 0,
    keyReads = 0,
    beforeResponse = async () => {};
  const env = {
    DB: f.DB,
    get GRADER_API_KEY() {
      keyReads++;
      return "SYNTHETIC_ONLY";
    },
  };
  const options = {
    ...mr.options(),
    now: () => time,
    policy: {
      ...api.APPROVED_PLATFORM_AI_LIMITS,
      model: "deepseek-flash",
      intakeIds: [crypto.randomUUID()], // No actual future upload is registered here.
      expiresAt: new Date(time + 3600000).toISOString(),
      maxCalls: 20,
      perCallCostMicros: 100000,
      maxInputBytes: 256000,
      maxOutputTokens: 128,
    },
    identity: () => f.instance.access.identity,
    materials: () => {
      throw Error("The intake path cannot read learning materials");
    },
    outputTokens: { intake: 128, learning: 128 },
    async readSettlement(input) {
      return receipt
        ? {
            schemaVersion: "unnc-production-model-settlement-v1",
            source: "account_settlement",
            requestHash: input.requestHash,
            captureHash: input.captureHash,
            providerRequestId: input.providerRequestId,
            usage: input.usage,
            currency: "CNY",
            chargedCostMicros: 25000,
            settlementRef: "synthetic-account-receipt",
          }
        : null;
    },
    async fetch(url, init) {
      assert.equal(url, "https://api.deepseek.com/chat/completions");
      assert.equal(init.headers.Authorization, "Bearer SYNTHETIC_ONLY");
      assert.equal(init.redirect, "error");
      sends++;
      const wire = JSON.parse(init.body);
      const input = JSON.parse(JSON.parse(wire.messages[1].content).source);
      await beforeResponse(input, init.signal);
      return Response.json(
        {
          model: "deepseek-flash",
          choices: [
            {
              finish_reason: "stop",
              message: {
                role: "assistant",
                content: JSON.stringify(draft(input)),
              },
            },
          ],
          usage: {
            prompt_tokens: 1000,
            completion_tokens: 10,
            total_tokens: 1010,
          },
        },
        { headers: { "x-request-id": "synthetic-request" } },
      );
    },
  };
  // timeZone is presentation metadata; the finite policy schema is strict.
  delete options.policy.timeZone;
  const pair = await api.createProductionModelDomainPorts(env, options);
  assert.equal(keyReads, 0, "construction cannot access the Secret");
  assert.equal(sends, 0);
  async function input(text = "SYNTHETIC source one.") {
    const uploaded = await f.upload(ALICE, textPdf(text));
    assert.equal(uploaded.state, "awaiting_confirmation");
    const row = await f.DB.prepare(
      "SELECT payload FROM material_intakes WHERE intake_id=?",
    )
      .bind(uploaded.intakeId)
      .first();
    const record = JSON.parse(row.payload);
    record.status.attempt++;
    record.status.modelJob = {
      operationId: crypto.randomUUID(),
      state: "running",
      revision: record.status.revision,
      attempt: record.status.attempt,
    };
    record.workDeadline = new Date(time + 60000).toISOString();
    await f.run(
      "UPDATE material_intakes SET attempt=?,payload=? WHERE intake_id=?",
      record.status.attempt,
      JSON.stringify(record),
      uploaded.intakeId,
    );
    return {
      intakeId: uploaded.intakeId,
      operationId: record.status.modelJob.operationId,
      extractedPages: record.pages,
      document: record.status.document,
      courses: [
        JSON.parse(
          (await f.DB.prepare("SELECT payload FROM course_catalog").first())
            .payload,
        ),
      ],
    };
  }
  return {
    ...f,
    api,
    pair,
    env,
    options,
    input,
    sends: () => sends,
    keyReads: () => keyReads,
    beforeResponse(fn) {
      beforeResponse = fn;
    },
    async pool() {
      return JSON.parse(
        (
          await f.DB.prepare(
            "SELECT payload FROM workbench_snapshot WHERE id='stage2-budget:platform-ai-budget'",
          ).first()
        ).payload,
      );
    },
    async alter(input, fn) {
      const row = await f.DB.prepare(
        "SELECT payload FROM material_intakes WHERE intake_id=?",
      )
        .bind(input.intakeId)
        .first();
      const record = JSON.parse(row.payload);
      fn(record);
      await f.run(
        "UPDATE material_intakes SET state=?,payload=? WHERE intake_id=?",
        record.status.state,
        JSON.stringify(record),
        input.intakeId,
      );
    },
  };
}
test("D1: actual draft HTTP path, receipt, native ledger and two new upload scopes share one persistent approved pool; replay sends once", async (t) => {
  const f = await setup(t);
  assert.equal(f.pair.draftProvider.mode, "approved_live");
  const one = await f.input();
  const result = await f.pair.draftProvider.classify(one);
  assert.equal(result.tasks[0].title, "Review the synthetic source");
  assert.deepEqual(await f.pair.draftProvider.classify(one), result);
  assert.equal(f.sends(), 1);
  const two = await f.input("SYNTHETIC source two.");
  await f.pair.draftProvider.classify(two);
  assert.equal(f.sends(), 2);
  assert.equal(f.keyReads(), 2);
  const pool = await f.pool();
  assert.equal(pool.reservations.length, 2);
  assert.ok(pool.reservations.every((r) => r.state === "consumed"));
  assert.deepEqual(
    new Set(pool.reservations.map((r) => r.intakeId)),
    new Set([one.intakeId, two.intakeId]),
  );
  const calls = (
    await f.DB.prepare("SELECT state,payload FROM material_model_calls").all()
  ).results;
  assert.equal(calls.length, 2);
  assert.ok(
    calls.every(
      (r) =>
        r.state === "complete" && JSON.parse(r.payload).billing === "reported",
    ),
  );
  const resources = await f.api.reviewedModelExecutorResourcesBinding(
    f.pair.executor,
    f.DB,
  );
  assert.equal(resources.poolKey, "stage2-budget:platform-ai-budget");
});
test("D1: missing trusted account receipt holds unknown cost and cannot resend identical operation", async (t) => {
  const f = await setup(t, { receipt: false });
  const input = await f.input();
  await assert.rejects(
    f.pair.draftProvider.classify(input),
    (e) => e.code === "UNAVAILABLE",
  );
  await assert.rejects(
    f.pair.draftProvider.classify(input),
    (e) => e.code === "UNAVAILABLE",
  );
  assert.equal(f.sends(), 1);
  const pool = await f.pool();
  assert.equal(pool.reservations.length, 1);
  assert.equal(pool.reservations[0].state, "unknown");
  assert.equal(pool.reservations[0].reservedCostMicros, 100000);
});
test("D1: altered source, cancelled job and lost account authority refuse before Secret access or HTTP", async (t) => {
  const f = await setup(t);
  const input = await f.input();
  await assert.rejects(
    f.pair.draftProvider.classify({
      ...input,
      extractedPages: [{ page: 1, text: "Forged synthetic page." }],
    }),
    (e) => e.code === "FORBIDDEN",
  );
  await f.alter(input, (r) => {
    r.status.state = "cancelled";
    r.status.modelJob.state = "cancelled";
  });
  await assert.rejects(
    f.pair.draftProvider.classify(input),
    (e) => e.code === "FORBIDDEN",
  );
  const second = await f.input("SYNTHETIC active source.");
  f.api.bindAccountLifecycle(f.DB, []);
  await f.run(
    "INSERT INTO account_lifecycle(user_id,state,revision,updated_at) VALUES(?,'deactivated',?,?)",
    ALICE,
    crypto.randomUUID(),
    new Date().toISOString(),
  );
  await assert.rejects(
    f.pair.draftProvider.classify(second),
    (e) => e.code === "FORBIDDEN",
  );
  assert.equal(f.sends(), 0);
  assert.equal(f.keyReads(), 0);
});
test("D1: cancellation during transport suppresses model output, retains unknown and cannot send again", async (t) => {
  const f = await setup(t);
  const input = await f.input();
  const controller = new AbortController();
  f.beforeResponse(async () => {
    await f.alter(input, (r) => {
      r.status.state = "cancelled";
      r.status.modelJob.state = "unknown";
    });
    controller.abort();
  });
  await assert.rejects(
    f.pair.draftProvider.classify({ ...input, signal: controller.signal }),
    (e) => e.code === "UNAVAILABLE",
  );
  await assert.rejects(
    f.pair.draftProvider.classify(input),
    (e) => e.code === "FORBIDDEN",
  );
  assert.equal(f.sends(), 1);
  assert.equal((await f.pool()).reservations[0].state, "unknown");
});
test("no injected policy can increase approved CNY ceilings; no arbitrary provider usage is an actual settlement", async (t) => {
  const f = await setup(t);
  await assert.rejects(
    f.api.createProductionModelDomainPorts(f.env, {
      ...f.options,
      policy: { ...f.options.policy, maxDailyCostMicros: 11000000 },
    }),
    (e) => e.code === "MODEL_DISABLED",
  );
  const input = {
    requestHash: "a".repeat(64),
    captureHash: "b".repeat(64),
    providerRequestId: "synthetic",
    upperCostMicros: 100000,
    usage: {
      provider: "deepseek",
      model: "deepseek-flash",
      promptTokens: 1,
      completionTokens: 1,
      totalTokens: 2,
      cacheHitTokens: null,
      cacheMissTokens: null,
      reasoningTokens: null,
    },
  };
  const receipt = {
    schemaVersion: "unnc-production-model-settlement-v1",
    source: "account_settlement",
    ...input,
    currency: "CNY",
    chargedCostMicros: 25000,
    settlementRef: "synthetic-receipt",
  };
  delete receipt.upperCostMicros;
  for (const change of [
    { requestHash: "c".repeat(64) },
    { captureHash: "c".repeat(64) },
    { providerRequestId: "different" },
    { currency: "USD" },
    { chargedCostMicros: 100001 },
    { source: "token_formula" },
    { usage: { ...input.usage, promptTokens: 2 } },
    { extra: true },
  ]) {
    assert.equal(
      await f.api.createProductionModelSettlementVerifier(async () => ({
        ...receipt,
        ...change,
      }))(input),
      null,
    );
  }
  assert.equal(f.sends(), 0);
});

test("D1: private grading uses a genuine identity/session, verified exact-version material source and native model ledger; revoked session never sends", async (t) => {
  const f = await setup(t);
  const h = await stage3Fixture(t, { runtime: "D1", modelMode: "disabled" });
  for (const sql of stage3SchemaPlan("0010-owner-material-lifecycle.sql")
    .statements)
    await h.run(sql);
  const json = async (response) => {
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    return body;
  };
  const upload = await h.upload();
  const confirmed = await json(
    await h.call(ALICE, "/intake/confirm", {
      method: "POST",
      input: h.confirmation(upload),
    }),
  );
  const initial = await json(
    await h.call(
      ALICE,
      "/materials/initial-questions?materialVersionId=" +
        confirmed.materialVersionId,
    ),
  );
  const source = {
    materialVersionId: confirmed.materialVersionId,
    setId: initial.setId,
    setRevision: initial.revision,
    questionIds: initial.questions.map((q) => q.questionId),
  };
  const opened = await json(
    await h.call(ALICE, "/learning/open", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        source,
      },
    }),
  );
  await json(
    await h.call(ALICE, "/learning/answer", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        sessionId: opened.receipt.sessionId,
        expectedRevision: opened.receipt.revision,
        questionId: source.questionIds[0],
        answer: "SYNTHETIC_SOURCE_ONLY",
      },
    }),
  );
  const identity = h.instance.access.identity;
  const actor = await identity.resolve(
    await h.request(ALICE, "/learning/history"),
  );
  const session = JSON.parse(
    (
      await h.DB.prepare(
        "SELECT payload FROM private_learning_sessions WHERE owner_id=? AND session_id=?",
      )
        .bind(ALICE, opened.receipt.sessionId)
        .first()
    ).payload,
  );
  const input = {
    actor,
    sessionId: session.sessionId,
    operationId: crypto.randomUUID(),
    attemptId: crypto.randomUUID(),
    requestHash: "",
    source: session.source,
    answers: session.answers,
  };
  input.requestHash = await f.api.learningModelHash(input);
  session.job = {
    operationId: input.operationId,
    attemptId: input.attemptId,
    requestHash: input.requestHash,
    state: "running",
    answerIds: input.answers.map((a) => a.answerId),
    delivery: "possibly_sent",
  };
  await h.run(
    "UPDATE private_learning_sessions SET payload=? WHERE owner_id=? AND session_id=?",
    JSON.stringify(session),
    ALICE,
    session.sessionId,
  );
  const materials = new f.api.MaterialService(
    new f.api.IntakeRepository(h.DB, { materialLifecycle: true }),
    h.storage,
    { questionEvidence: f.api.createD1QuestionEvidenceVerifier(h.DB) },
  );
  let sends = 0;
  const pair = await f.api.createProductionModelDomainPorts(
    { DB: h.DB, GRADER_API_KEY: "SYNTHETIC_ONLY" },
    {
      ...f.options,
      identity: () => identity,
      materials: () => materials,
      async fetch(_url, init) {
        sends++;
        const domain = JSON.parse(
          JSON.parse(JSON.parse(init.body).messages[1].content).source,
        );
        return Response.json(
          {
            model: "deepseek-flash",
            choices: [
              {
                finish_reason: "stop",
                message: {
                  role: "assistant",
                  content: JSON.stringify({
                    schemaVersion: "unnc-private-grade-v1",
                    items: domain.answers.map((a) => ({
                      answerId: a.answerId,
                      questionId: a.questionId,
                      verdict: "correct",
                      errorKind: "none",
                      feedback: "Synthetic correct feedback.",
                      nextPrompt: "Explain the synthetic concept.",
                      sources: domain.source.questions.find(
                        (q) => q.questionId === a.questionId,
                      ).sources,
                    })),
                  }),
                },
              },
            ],
            usage: {
              prompt_tokens: 1000,
              completion_tokens: 10,
              total_tokens: 1010,
            },
          },
          { headers: { "x-request-id": "synthetic-private-response" } },
        );
      },
    },
  );
  const result = await pair.learningModel.grade(input, undefined, () =>
    identity.revalidate(actor, "own:learning:grade"),
  );
  assert.equal(result.items[0].answerId, input.answers[0].answerId);
  assert.equal(sends, 1);
  const ledger = await h.DB.prepare(
    "SELECT state,payload FROM private_learning_model_calls WHERE attempt_id=?",
  )
    .bind(input.attemptId)
    .first();
  assert.equal(ledger.state, "complete");
  assert.equal(JSON.parse(ledger.payload).result.billing, "reported");
  await h.run("DELETE FROM auth_sessions WHERE user_id=?", ALICE);
  await assert.rejects(
    pair.learningModel.grade(input, undefined, async () => {}),
    (e) => ["AUTH_REQUIRED", "FORBIDDEN"].includes(e.code),
  );
  assert.equal(sends, 1);
});
