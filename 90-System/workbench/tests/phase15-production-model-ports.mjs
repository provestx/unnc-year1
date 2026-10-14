// Disposable real D1 and synthetic reviewer/provider usage; outbound disabled.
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
      'export * from "./cloud/production-model-ports.ts";export * from "./cloud/model-request-proof.ts";export * from "./cloud/model-domain-bridges.ts";export * from "./cloud/model-execution.ts";export {createDeepSeekDraftProvider} from "./cloud/intake/deepseek.ts";export {MaterialService} from "./cloud/materials/service.ts";export {IntakeRepository} from "./cloud/intake/repository.ts";export {createD1QuestionEvidenceVerifier} from "./cloud/materials/question-evidence.ts";export {learningModelHash} from "./cloud/learning/model.ts";',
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
async function setup(
  t,
  {
    usage = {
      prompt_tokens: 1000,
      completion_tokens: 10,
      total_tokens: 1010,
    },
    finishReason = "stop",
    content,
  } = {},
) {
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
    async readSettlement() {
      throw Error("ACCOUNT_SETTLEMENT_MUST_NOT_BE_READ");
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
              finish_reason: finishReason,
              message: {
                role: "assistant",
                content: content ?? JSON.stringify(draft(input)),
              },
            },
          ],
          ...(usage === null ? {} : { usage }),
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
test("D1: response usage settles draft HTTP, native ledger and two upload scopes in the same pool without account receipts; replay sends once", async (t) => {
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
  assert.ok(pool.reservations.every((r) => r.chargedCostMicros === 2080));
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
  for (const call of calls) {
    const payload = JSON.parse(call.payload);
    assert.equal(payload.usage.promptTokens, 1000);
    assert.equal(payload.usage.completionTokens, 10);
  }
  const resources = await f.api.reviewedModelExecutorResourcesBinding(
    f.pair.executor,
    f.DB,
  );
  assert.equal(resources.poolKey, "stage2-budget:platform-ai-budget");
});

test("D1: approved_live adapter delegates only to the genuine reviewed pair and replays through the same pool and native ledger", async (t) => {
  const f = await setup(t);
  const source = await f.input();
  let legacyKeyReads = 0;
  const legacy = {
    get apiKey() {
      legacyKeyReads++;
      return "LEGACY_SYNTHETIC_ONLY";
    },
    fetch: async () => {
      throw Error("LEGACY_HTTP_MUST_NOT_RUN");
    },
  };
  for (const refused of [
    { reviewed: { ...f.pair } },
    { live: legacy },
    { reviewed: f.pair, live: legacy },
    { reviewed: f.pair, synthetic: async () => draft(source) },
    {
      reviewed: f.pair,
      syntheticHttp: {
        respond: async () => {
          throw Error("MIXED_HTTP_MUST_NOT_RUN");
        },
      },
    },
  ]) {
    await assert.rejects(
      f.api
        .createDeepSeekDraftProvider({ mode: "approved_live", ...refused })
        .classify(source),
      (error) => error.code === "MODEL_DISABLED",
    );
  }
  assert.equal(legacyKeyReads, 0);
  assert.equal(f.keyReads(), 0);
  assert.equal(f.sends(), 0);
  const adapter = f.api.createDeepSeekDraftProvider({
    mode: "approved_live",
    reviewed: f.pair,
  });
  assert.equal(f.keyReads(), 0);
  const result = await adapter.classify(source);
  assert.equal(result.tasks[0].title, "Review the synthetic source");
  assert.deepEqual(await adapter.classify(source), result);
  assert.deepEqual(await f.pair.draftProvider.classify(source), result);
  assert.equal(f.sends(), 1);
  assert.equal(f.keyReads(), 1);
  const pool = await f.pool();
  assert.equal(pool.reservations.length, 1);
  assert.equal(pool.reservations[0].chargedCostMicros, 2080);
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT COUNT(*) AS n FROM material_model_calls",
      ).first()
    ).n,
    1,
  );
});

test("D1: native visual classification reads the hash-bound private image and sends it once without an OCR request", async (t) => {
  const f = await setup(t),
    input = await f.input();
  const markerBytes = Uint8Array.from([
    255, 216, 255, 192, 0, 11, 8, 0, 1, 0, 1, 1, 1, 17, 0, 255, 218, 0, 8, 1, 1,
    0, 0, 63, 0, 1, 255, 217,
  ]);
  // Synthetic marker/scan bytes exceed the old 256 KiB request ceiling.
  const bytes = new Uint8Array(300000);
  bytes.set(markerBytes.subarray(0, markerBytes.length - 2));
  bytes.set([255, 217], bytes.length - 2);
  const hash = Buffer.from(
    await crypto.subtle.digest("SHA-256", bytes),
  ).toString("hex");
  const document = {
    mediaType: "image/jpeg",
    sourceUnit: "image",
    unitCount: 1,
  };
  input.document = document;
  input.extractedPages = [{ page: 1, unit: "image", text: "" }];
  await f.alter(input, (r) => {
    r.filename = "synthetic.jpeg";
    r.byteLength = bytes.length;
    r.original.serverSha256 = hash;
    r.pages = input.extractedPages;
    r.status.document = document;
    r.status.receipt.serverSha256 = hash;
    r.status.receipt.byteLength = bytes.length;
  });
  const record = JSON.parse(
    (
      await f.DB.prepare(
        "SELECT payload FROM material_intakes WHERE intake_id=?",
      )
        .bind(input.intakeId)
        .first()
    ).payload,
  );
  const original = JSON.parse(
    (
      await f.DB.prepare(
        "SELECT payload FROM material_originals WHERE original_id=?",
      )
        .bind(record.original.originalId)
        .first()
    ).payload,
  );
  original.original = record.original;
  original.mediaType = "image/jpeg";
  await f.run(
    "UPDATE material_originals SET payload=? WHERE original_id=?",
    JSON.stringify(original),
    record.original.originalId,
  );
  const visualPages = [
    { page: 1, unit: "image", text: "Synthetic recognized text." },
  ];
  const value = draft({ ...input, extractedPages: visualPages });
  value.classification.evidence.forEach((e) => (e.unit = "image"));
  value.tasks.forEach((task) =>
    task.evidence.forEach((e) => (e.unit = "image")),
  );
  let reads = 0,
    sends = 0;
  const env = {
    ...f.env,
    MATERIAL_ORIGINALS: {
      async get(key) {
        reads++;
        assert.equal(key, record.original.privateStorageKey);
        return {
          size: bytes.length,
          async arrayBuffer() {
            return bytes.slice().buffer;
          },
        };
      },
    },
  };
  const pair = await f.api.createProductionModelDomainPorts(env, {
    ...f.options,
    policy: { ...f.options.policy, maxInputBytes: 11444908 },
    async fetch(url, init) {
      sends++;
      const wire = JSON.parse(init.body);
      assert.equal(
        wire.messages[1].content[1].image_url.url,
        "data:image/jpeg;base64," + Buffer.from(bytes).toString("base64"),
      );
      return Response.json({
        model: "deepseek-flash",
        choices: [
          {
            finish_reason: "stop",
            message: {
              role: "assistant",
              content: JSON.stringify({ visualPages, draft: value }),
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
  });
  assert.deepEqual(await pair.draftProvider.classify(input), {
    visualPages,
    draft: value,
  });
  assert.deepEqual(await pair.draftProvider.classify(input), {
    visualPages,
    draft: value,
  });
  assert.equal(sends, 1);
  assert.ok(reads >= 2);
  assert.equal((await f.pool()).reservations[0].state, "consumed");
});

test("D1: trusted complete_encoder review uses the default text byte bound without a serialized callback", async (t) => {
  const f = await setup(t),
    approved = await f.options.root.read(f.options.approvalId);
  approved.evidence.bound = {
    kind: "complete_encoder",
    completeAcceptedBillableInput: true,
    evidenceSha256: "a".repeat(64),
  };
  approved.evidenceDigest = await f.api.requestHash(approved.evidence);
  const root = {
    async read() {
      return structuredClone(approved);
    },
    async readEvidence(kind, digest) {
      return {
        kind,
        digest,
        approvalId: approved.approvalId,
        sourceRevision: approved.sourceRevision,
        evidenceDigest: approved.evidenceDigest,
      };
    },
  };
  const pair = await f.api.createProductionModelDomainPorts(f.env, {
    ...f.options,
    root,
  });
  const input = await f.input();
  assert.equal(
    (await pair.draftProvider.classify(input)).classification.title,
    "Synthetic production-path draft",
  );
  assert.equal(f.sends(), 1);
  assert.equal((await f.pool()).reservations[0].state, "consumed");
  const invalid = structuredClone(approved);
  invalid.sourceRevision = "c".repeat(40);
  await assert.rejects(
    f.api.createProductionModelDomainPorts(f.env, {
      ...f.options,
      root: {
        ...root,
        async read() {
          return invalid;
        },
      },
    }),
    (e) => e.code === "MODEL_DISABLED",
  );
});
test("D1: missing response usage retains the reservation and cannot resend identical operation", async (t) => {
  const f = await setup(t, { usage: null });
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
  assert.equal(pool.reservations[0].chargedCostMicros, undefined);
});
test("D1: valid response usage settles before output rejection and cannot repeat a failed response", async (t) => {
  for (const invalid of [
    { finishReason: "length" },
    { content: "PRIVATE_NON_JSON_OUTPUT" },
    { content: JSON.stringify({ ownerId: "PRIVATE_INVALID_OUTPUT" }) },
  ]) {
    const f = await setup(t, invalid);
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
    assert.equal(pool.reservations[0].state, "consumed");
    assert.equal(pool.reservations[0].chargedCostMicros, 2080);
    const calls = (
      await f.DB.prepare("SELECT payload FROM material_model_calls").all()
    ).results;
    assert.equal(calls.length, 1);
    const result = JSON.parse(calls[0].payload);
    assert.equal(result.billing, "reported");
    assert.equal(result.usage.totalTokens, 1010);
    assert.equal(result.outcome, "failed");
    assert.equal(result.code, "UNAVAILABLE");
    assert.ok(!JSON.stringify(result).includes("PRIVATE"));
  }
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
test("approved CNY ceilings cannot increase; bounded valid response usage settles without a reader", async (t) => {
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
      promptTokens: 1000,
      completionTokens: 10,
      totalTokens: 1010,
      cacheHitTokens: null,
      cacheMissTokens: null,
      reasoningTokens: null,
    },
  };
  for (const verify of [
    f.api.createProductionModelSettlementVerifier(),
    f.api.createProductionModelSettlementVerifier(async () => {
      throw Error("ACCOUNT_SETTLEMENT_MUST_NOT_BE_READ");
    }),
  ]) {
    const settled = await verify(input);
    assert.equal(settled.currency, "CNY");
    assert.equal(settled.chargedCostMicros, 2080);
    assert.match(settled.settlementRef, /^[a-z0-9_.:-]{1,120}$/i);
  }
  const verify = f.api.createProductionModelSettlementVerifier();
  for (const usage of [
    null,
    { ...input.usage, promptTokens: null },
    { ...input.usage, completionTokens: null },
    { ...input.usage, totalTokens: null },
    { ...input.usage, promptTokens: -1 },
    { ...input.usage, completionTokens: 1.5 },
    { ...input.usage, totalTokens: 1011 },
    { ...input.usage, model: "another-model" },
    { ...input.usage, reasoningTokens: 11 },
    {
      ...input.usage,
      promptTokens: Number.MAX_SAFE_INTEGER,
      completionTokens: 0,
      totalTokens: Number.MAX_SAFE_INTEGER,
    },
  ]) {
    assert.equal(await verify({ ...input, usage }), null);
  }
  assert.equal(await verify({ ...input, upperCostMicros: 2079 }), null);
  assert.equal(f.sends(), 0);
});

test("D1: native user and claimed business administrator cannot grade without a reviewed legacy admin mapping; no Secret, reservation or HTTP", async (t) => {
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
  assert.equal(actor.kind, "account");
  assert.equal(actor.role, "user");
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
  let sends = 0,
    keyReads = 0;
  const pair = await f.api.createProductionModelDomainPorts(
    {
      DB: h.DB,
      get GRADER_API_KEY() {
        keyReads++;
        return "SYNTHETIC_ONLY";
      },
    },
    {
      ...f.options,
      identity: () => identity,
      materials: () => materials,
      async fetch() {
        sends++;
        throw Error("NATIVE_GRADE_HTTP_MUST_NOT_RUN");
      },
    },
  );
  for (const attemptedActor of [actor, { ...actor, role: "administrator" }]) {
    await assert.rejects(
      pair.learningModel.grade(
        { ...input, actor: attemptedActor },
        undefined,
        () => identity.revalidate(actor, "own:learning:grade"),
      ),
      (error) => {
        assert.equal(error.code, "FORBIDDEN");
        assert.equal(error.status, 403);
        return true;
      },
    );
  }
  assert.equal(keyReads, 0);
  assert.equal(sends, 0);
  const ledger = await h.DB.prepare(
    "SELECT state,payload FROM private_learning_model_calls WHERE attempt_id=?",
  )
    .bind(input.attemptId)
    .first();
  assert.equal(ledger, null);
  assert.equal(
    await h.DB.prepare(
      "SELECT payload FROM workbench_snapshot WHERE id='stage2-budget:platform-ai-budget'",
    ).first(),
    null,
  );
  await h.run("DELETE FROM auth_sessions WHERE user_id=?", ALICE);
  await assert.rejects(
    pair.learningModel.grade(input, undefined, async () => {}),
    (e) => ["AUTH_REQUIRED", "FORBIDDEN"].includes(e.code),
  );
  assert.equal(sends, 0);
  assert.equal(keyReads, 0);
});
