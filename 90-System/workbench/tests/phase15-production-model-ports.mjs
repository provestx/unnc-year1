// Disposable real D1 and synthetic reviewer/provider usage; outbound disabled.
import test from "node:test";
import assert from "node:assert/strict";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { modelReviewFixture } from "./fixtures/stage8-model-review-fixture.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";
import { textPdf, screenshotPng } from "./fixtures/stage2-dataset.mjs";
import { stage3Fixture } from "./fixtures/stage3-runtime-fixture.mjs";

const apiFor = (t, syntheticParallelEnabled = false) =>
  stage2Api(t, {
    syntheticParallelEnabled,
    additionalExports:
      'export {configuredLargeUpload} from "./cloud/production-large-upload.ts";export {withLargeRangePdfParser} from "./cloud/intake/large-range-pdf.ts";export {renderLargePdfPageInBrowser} from "./cloud/intake/large-range-browser.ts";export {installDispatchFence,verifiedDispatchFence} from "./cloud/intake/dispatch-cutover.ts";export {stageLargeUpload} from "./lib/intake/large-upload-client.ts";export {IntakeService} from "./cloud/intake/service.ts";export {IntakeRepository} from "./cloud/intake/repository.ts";export {R2LargeUploadStorage} from "./cloud/intake/large-upload-storage.ts";export {withLargePdfParser} from "./cloud/intake/large-pdf-parser.ts";export {runAutomaticUploads} from "./cloud/intake/automatic-runner.ts";export {planPreparedLargePdf} from "./cloud/intake/large-pdf-preparation.ts";export {bindSiteMaintenance} from "./cloud/access/site-maintenance.ts";export {acceptedLearningPrincipal} from "./cloud/learning/background-authority.ts";export * from "./cloud/production-model-ports.ts";export * from "./cloud/model-request-proof.ts";export * from "./cloud/model-domain-bridges.ts";export * from "./cloud/model-execution.ts";export {SCAN_PLAIN_ID,SCAN_PLAIN_PROMPT,SCAN_TEXT_LEGACY_ID,SCAN_TEXT_LEGACY_PROMPT,SCAN_TEXT_TEMPLATE_ID,SCAN_TEXT_PROMPT,createDeepSeekDraftProvider,INTAKE_SYSTEM_PROMPT,INTAKE_VISUAL_SYSTEM_PROMPT,INTAKE_NO_EXERCISES_SYSTEM_PROMPT,INTAKE_NO_EXERCISES_VISUAL_SYSTEM_PROMPT} from "./cloud/intake/deepseek.ts";export {createD1PrivateLearningSource} from "./cloud/learning/private-source.ts";export {ArchivedOcrPreparation} from "./cloud/learning/ocr-preparation.ts";export {ArchivedOcrRunner} from "./cloud/learning/ocr-runner.ts";export {draftValidator} from "./lib/intake/validation.ts";export {learningModelHash} from "./cloud/learning/model.ts";export {PrivateLearningService} from "./cloud/learning/service.ts";export {D1LearningRepository} from "./cloud/learning/repository.ts";export {createD1LearningCommitGuard} from "./cloud/learning/commit-guard.ts";export * from "./cloud/intake/daily-usage.ts";export {readAccountAuthority} from "./cloud/access/grants.ts";',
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
async function seedReviewedPool(f, options) {
  const monetary = { ...options.policy };
  delete monetary.intakeIds;
  delete monetary.resourceScopes;
  const key = "stage2-budget:platform-ai-budget";
  const payload = JSON.stringify({
    schemaVersion: "platform-ai-budget-v2",
    policyHash: await f.api.requestHash(monetary),
    revision: 0,
    reservations: [],
  });
  const previous = await f.DB.prepare(
    "SELECT payload FROM workbench_snapshot WHERE id=?",
  )
    .bind(key)
    .first();
  if (!previous)
    return f.run(
      "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)",
      key,
      payload,
    );
  const old = JSON.parse(previous.payload);
  assert.equal(old.schemaVersion, "platform-ai-budget-v2");
  assert.equal(old.revision, 0);
  assert.deepEqual(old.reservations, []);
  const oldMonetary = { ...f.options.policy };
  delete oldMonetary.intakeIds;
  delete oldMonetary.resourceScopes;
  assert.equal(old.policyHash, await f.api.requestHash(oldMonetary));
  const result = await f.DB.prepare(
    "UPDATE workbench_snapshot SET payload=? WHERE id=? AND payload=?",
  )
    .bind(payload, key, previous.payload)
    .run();
  assert.equal(result.meta.changes, 1);
}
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
    syntheticParallelEnabled = false,
  } = {},
) {
  const api = await apiFor(t, syntheticParallelEnabled);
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
    "0012-ai-daily-usage.sql",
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
      assert.equal(init.redirect, "manual");
      sends++;
      const wire = JSON.parse(init.body);
      assert.deepEqual(wire.thinking, { type: "disabled" });
      assert.equal(Object.hasOwn(wire, "reasoning_effort"), false);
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
  await seedReviewedPool(f, options);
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
      const { results } = await f.DB.prepare(
        "SELECT budget_binding,state,reserved_cost_micros,charged_cost_micros FROM ai_daily_usage WHERE state!='imported'",
      ).all();
      return {
        reservations: results.map((row) => {
          assert.ok(row.budget_binding);
          return {
            ...JSON.parse(row.budget_binding).request,
            state:
              row.state === "settled"
                ? "consumed"
                : row.state === "sent"
                  ? "reserved"
                  : row.state,
            reservedCostMicros: row.reserved_cost_micros,
            ...(row.charged_cost_micros !== null
              ? { chargedCostMicros: row.charged_cost_micros }
              : {}),
          };
        }),
      };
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
        "UPDATE material_intakes SET state=?,retention_until=?,payload=? WHERE intake_id=?",
        record.status.state,
        record.status.retentionUntil,
        JSON.stringify(record),
        input.intakeId,
      );
    },
  };
}
test("D1 archived OCR uses the reviewed executor, shared ledger and immutable original", async (t) => {
  const f = await setup(t);
  await f.run(
    "CREATE TABLE IF NOT EXISTS material_display_names(owner_id TEXT,version_id TEXT,display_name TEXT)",
  );
  const uploaded = await f.upload(ALICE, textPdf("Synthetic archived page."));
  const course = JSON.parse(
    (await f.DB.prepare("SELECT payload FROM course_catalog").first()).payload,
  );
  const response = await f.call(ALICE, "/intake/confirm", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      intakeId: uploaded.intakeId,
      expectedRevision: uploaded.revision,
      draftRevision: uploaded.revision,
      classification: {
        courseId: course.courseId,
        academicYear: course.academicYear,
        term: course.term,
        officialWeek: null,
        materialType: "lecture",
        title: "Synthetic scan",
        confidence: "low",
        evidence: [],
      },
      tasks: [],
    },
  });
  assert.equal(response.status, 200, await response.clone().text());
  const receipt = await response.json();
  const row = await f.DB.prepare(
    "SELECT payload FROM material_intakes WHERE intake_id=?",
  )
    .bind(uploaded.intakeId)
    .first();
  const record = JSON.parse(row.payload);
  record.pages = record.pages.map((page) => ({ ...page, text: "" }));
  await f.run(
    "UPDATE material_intakes SET payload=? WHERE intake_id=?",
    JSON.stringify(record),
    uploaded.intakeId,
  );
  const actor = (await f.api.readAccountAuthority(f.DB, ALICE)).principal;
  const preparer = new f.api.ArchivedOcrPreparation({
    db: f.DB,
    storage: f.storage,
    materialLifecycle: true,
    identityChecks: async () => [],
  });
  const revision = await preparer.start(
    actor,
    receipt.materialVersionId,
    crypto.randomUUID(),
  );
  await preparer.stagePage(actor, revision.revisionId, 1, screenshotPng());
  const sourceText = "Synthetic recognized concept.";
  const output = {
    visualPages: [{ page: 1, unit: "page", text: sourceText }],
    draft: {
      schemaVersion: "unnc-stage2-v1",
      classification: {
        courseId: null,
        academicYear: null,
        term: null,
        officialWeek: null,
        materialType: "lecture",
        title: "Synthetic scan",
        confidence: "low",
        evidence: [],
      },
      tasks: [],
      warnings: [],
      recallQuestions: [
        {
          prompt: "What is the recognized concept?",
          sources: [{ page: 1, unit: "page", excerpt: sourceText }],
        },
      ],
    },
  };
  let sends = 0;
  const policy = { ...f.options.policy, maxInputBytes: 11444908 };
  await seedReviewedPool(f, { policy });
  const bucket = {
    async get(key) {
      const bytes = f.objects.get(key);
      return bytes
        ? {
            size: bytes.length,
            async arrayBuffer() {
              return bytes.slice().buffer;
            },
          }
        : null;
    },
  };
  const pair = await f.api.createProductionModelDomainPorts(
    { ...f.env, MATERIAL_ORIGINALS: bucket },
    {
      ...f.options,
      policy,
      async fetch() {
        sends++;
        return Response.json({
          model: "deepseek-flash",
          choices: [
            {
              finish_reason: "stop",
              message: { role: "assistant", content: JSON.stringify(output) },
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
  const wrapper = {
    provider: pair.draftProvider.provider,
    mode: "approved_live",
    async classify(input) {
      await pair.draftProvider.classify(input);
      throw Error("synthetic response lost after capture");
    },
  };
  f.api.bindReviewedIntakeRecovery(wrapper, pair, async () => {});
  const runner = new f.api.ArchivedOcrRunner({
    db: f.DB,
    storage: f.storage,
    provider: wrapper,
    validator: f.api.draftValidator,
    identityChecks: async () => [],
  });
  const uncertain = await runner.step(actor, revision.revisionId);
  assert.equal(uncertain.state, "unknown");
  assert.equal(sends, 1);
  const recognized = await runner.step(actor, revision.revisionId);
  assert.equal(recognized.state, "queued");
  assert.equal(sends, 1);
  const done = await runner.step(actor, revision.revisionId);
  assert.equal(done.state, "complete");
  assert.equal(sends, 1);
  const questionSet = await f.api
    .createD1PrivateLearningSource(f.DB, f.storage, { materialLifecycle: true })
    .initialQuestions(actor, receipt.materialVersionId);
  assert.match(questionSet.revision, /^private-ocr-v1:/);
  assert.equal(questionSet.questions[0].sourceText[0].text, sourceText);
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT count(*) n FROM material_model_calls WHERE intake_id=?",
      )
        .bind(uploaded.intakeId)
        .first()
    ).n,
    1,
  );
  assert.equal(
    JSON.parse(
      (
        await f.DB.prepare(
          "SELECT payload FROM material_intakes WHERE intake_id=?",
        )
          .bind(uploaded.intakeId)
          .first()
      ).payload,
    ).pages[0].text,
    "",
  );
});

test("D1 production root synthetic Luna intake uses real authorization, budget and ledger", async (t) => {
  const f = await setup(t);
  const record = await f.options.root.read(f.options.approvalId);
  const facts = {
    ...record.evidence,
    provider: "openai",
    settlement: {
      ...record.evidence.settlement,
      peakUncachedInputMicrosPerMillion: 5_000_000,
      peakOutputMicrosPerMillion: 6_000_000,
    },
  };
  let calls = 0;
  const pair = await f.api.createProductionModelDomainPorts(
    { DB: f.DB, MODEL_PROVIDER: "openai" },
    {
      ...f.options,
      syntheticLuna: {
        evidence: facts,
        fxRevision: "synthetic-fx-v1",
        syntheticCnyMicrosPerUsd: 7_000_000,
        transport: async (body) => {
          calls++;
          const wire = JSON.parse(body);
          assert.equal(wire.model, "gpt-6-luna");
          const input = JSON.parse(JSON.parse(wire.messages[1].content).source);
          return Response.json({
            model: "gpt-6-luna",
            choices: [
              {
                index: 0,
                finish_reason: "stop",
                message: {
                  role: "assistant",
                  content: JSON.stringify(draft(input)),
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
    },
  );
  assert.throws(() => f.api.assertModelDomainPorts(pair, "reviewed"));
  // Synthetic historical spend exceeds the previous site day/month money
  // ceilings; the production adapter must still preserve and settle new usage.
  await f.DB.prepare(
    "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,charged_cost_micros,state) VALUES(?,date('now','+8 hours'),?,'upload',?,0,100000000,100000000,'settled')",
  )
    .bind(
      crypto.randomUUID(),
      `native:${f.aliceId ?? "11111111-1111-4111-8111-111111111111"}`,
      "c".repeat(64),
    )
    .run();
  const input = await f.input();
  const result = await pair.draftProvider.classify(input);
  assert.equal(result.tasks[0].title, "Review the synthetic source");
  assert.deepEqual(await pair.draftProvider.classify(input), result);
  assert.equal(calls, 1);
  assert.equal(f.keyReads(), 0);
  const row = await f.DB.prepare(
    "SELECT state,payload FROM material_model_calls WHERE intake_id=?",
  )
    .bind(input.intakeId)
    .first();
  assert.equal(row.state, "complete");
  assert.equal(JSON.parse(row.payload).provider, "openai");
  assert.match(
    JSON.parse(row.payload).priceRevision,
    /^synthetic\.[a-f0-9]{64}$/,
  );
});
test("explicit OpenAI configuration remains disabled until reviewed pricing is wired", async (t) => {
  const f = await setup(t);
  let keyReads = 0;
  const env = {
    DB: f.DB,
    MODEL_PROVIDER: "openai",
    get OPENAI_API_KEY() {
      keyReads++;
      throw Error("MUST_NOT_READ");
    },
  };
  await assert.rejects(
    () => f.api.createProductionModelDomainPorts(env, f.options),
    (e) => e.code === "MODEL_DISABLED",
  );
  assert.equal(keyReads, 0);
  assert.equal(f.sends(), 0);
});
test("reviewed Luna root uses injected transport and independently settled CNY evidence", async (t) => {
  const f = await setup(t);
  const review = await f.options.root.read(f.options.approvalId);
  review.evidence.provider = "openai";
  review.evidence.modelVersion = "gpt-6-luna";
  review.evidence.priceVersion = "synthetic-price-fx-v1";
  review.evidence.settlement.peakUncachedInputMicrosPerMillion = 5_000_000;
  review.evidence.settlement.peakOutputMicrosPerMillion = 6_000_000;
  review.evidence.settlement.fxRevision = "synthetic-fx-v1";
  review.evidence.settlement.fxCnyMicrosPerUsdUpper = 7_000_000;
  review.evidenceDigest = await f.api.requestHash(review.evidence);
  const root = {
    read: async () => structuredClone(review),
    readEvidence: async (kind, digest) => ({
      kind,
      digest,
      approvalId: review.approvalId,
      sourceRevision: review.sourceRevision,
      evidenceDigest: review.evidenceDigest,
    }),
  };
  let sends = 0;
  const env = {
    DB: f.DB,
    MODEL_PROVIDER: "openai",
    OPENAI_API_KEY: "SYNTHETIC_ONLY",
  };
  const originalSettlement = structuredClone(review.evidence.settlement);
  for (const mutate of [
    (s) => {
      delete s.fxRevision;
    },
    (s) => {
      s.peakUncachedInputMicrosPerMillion = 1;
    },
  ]) {
    review.evidence.settlement = structuredClone(originalSettlement);
    mutate(review.evidence.settlement);
    review.evidenceDigest = await f.api.requestHash(review.evidence);
    await assert.rejects(
      () => f.api.createProductionModelDomainPorts(env, { ...f.options, root }),
      (error) => error.code === "MODEL_DISABLED",
    );
  }
  review.evidence.settlement = originalSettlement;
  review.evidenceDigest = await f.api.requestHash(review.evidence);
  const pair = await f.api.createProductionModelDomainPorts(env, {
    ...f.options,
    root,
    fetch: async (url, init) => {
      sends++;
      assert.equal(url, "https://api.openai.com/v1/chat/completions");
      const wire = JSON.parse(init.body);
      assert.equal(wire.model, "gpt-6-luna");
      const input = JSON.parse(JSON.parse(wire.messages[1].content).source);
      return Response.json({
        model: "gpt-6-luna",
        choices: [
          {
            index: 0,
            finish_reason: "stop",
            message: {
              role: "assistant",
              content: JSON.stringify(draft(input)),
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
  });
  f.api.assertModelDomainPorts(pair, "reviewed");
  const input = await f.input();
  const output = await pair.draftProvider.classify(input);
  assert.equal(output.tasks[0].title, "Review the synthetic source");
  assert.deepEqual(await pair.draftProvider.classify(input), output);
  assert.equal(sends, 1);
  const pool = await f.pool();
  assert.equal(pool.reservations[0].priceRevision, "synthetic-price-fx-v1");
  assert.equal(pool.reservations[0].fxRevision, "synthetic-fx-v1");
  assert.equal(pool.reservations[0].fxCnyMicrosPerUsdUpper, 7_000_000);
  assert.equal(pool.reservations[0].chargedCostMicros, 25_000);
  const missingKeyPair = await f.api.createProductionModelDomainPorts(
    { DB: f.DB, MODEL_PROVIDER: "openai" },
    {
      ...f.options,
      root,
      fetch: async () => {
        throw Error("MUST_NOT_SEND");
      },
    },
  );
  const missingKeyInput = await f.input("SYNTHETIC missing key source.");
  await assert.rejects(() =>
    missingKeyPair.draftProvider.classify(missingKeyInput),
  );
  assert.equal(sends, 1);
  const services = {
    identity: f.options.identity,
    materials: f.options.materials,
  };
  const defaultManaged = await f.api.createConfiguredProductionModelDomainPorts(
    f.env,
    services,
  );
  const binding = await f.api.modelDomainPortsBinding(defaultManaged);
  // The approved root uses the managed catalog. The configured runtime
  // additionally registers scan-only templates outside that reviewed catalog.
  const managedIds = f.api
    .managedProductionModelTemplates()
    .map(({ id }) => id);
  review.templates = binding.facts.authority.templates.filter(({ id }) =>
    managedIds.includes(id),
  );
  assert.deepEqual(
    review.templates.map(({ id }) => id),
    managedIds,
  );
  review.evidence.maxOutputTokens = 8192;
  review.evidenceDigest = await f.api.requestHash(review.evidence);
  // Managed OpenAI uses the USD runtime policy. Keep the reviewed-CNY test
  // above, and explicitly verify it cannot be substituted into managed mode.
  await assert.rejects(
    () =>
      f.api.createConfiguredProductionModelDomainPorts(env, services, {
        approvalId: review.approvalId,
        sourceRevision: review.sourceRevision,
        root,
      }),
    (error) => error.code === "MODEL_DISABLED",
  );
  review.evidence.priceVersion = "synthetic-usd-v1";
  review.evidence.settlement = {
    ...review.evidence.settlement,
    currency: "USD",
    peakUncachedInputMicrosPerMillion: 1_100_000,
    peakOutputMicrosPerMillion: 1_650_000,
    roundingQuantumMicros: 1,
    minimumChargeMicros: 0,
    fixedRequestChargeMicros: 0,
  };
  delete review.evidence.settlement.fxRevision;
  delete review.evidence.settlement.fxCnyMicrosPerUsdUpper;
  review.evidenceDigest = await f.api.requestHash(review.evidence);
  const managed = await f.api.createConfiguredProductionModelDomainPorts(
    env,
    services,
    {
      approvalId: review.approvalId,
      sourceRevision: review.sourceRevision,
      root,
      fetch: async (_url, init) => {
        sends++;
        const request = JSON.parse(
          JSON.parse(JSON.parse(init.body).messages[1].content).source,
        );
        return Response.json({
          model: "gpt-6-luna",
          choices: [
            {
              index: 0,
              finish_reason: "stop",
              message: {
                role: "assistant",
                content: JSON.stringify(draft(request)),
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
  const managedInput = await f.input("SYNTHETIC managed root source.");
  assert.equal(
    (await managed.draftProvider.classify(managedInput)).tasks[0].title,
    "Review the synthetic source",
  );
  assert.equal(sends, 2);
});
test("D1: a reported prompt cache observation is numeric, anonymous and emitted once across replay", async (t) => {
  const f = await setup(t, {
    usage: {
      prompt_tokens: 1000,
      prompt_cache_hit_tokens: 640,
      prompt_cache_miss_tokens: 360,
      completion_tokens: 10,
      total_tokens: 1010,
    },
  });
  const input = await f.input("Synthetic private content.");
  const events = [];
  t.mock.method(console, "info", (line) => {
    if (typeof line === "string" && line.includes("model_prompt_cache"))
      events.push(JSON.parse(line));
  });
  const first = await f.pair.draftProvider.classify(input);
  assert.deepEqual(await f.pair.draftProvider.classify(input), first);
  assert.equal(f.sends(), 1);
  assert.deepEqual(events, [
    {
      step: "model_prompt_cache",
      provider: "deepseek",
      purpose: "intake_text",
      promptTokens: 1000,
      cacheHitTokens: 640,
      cacheMissTokens: 360,
    },
  ]);
  const row = await f.DB.prepare(
    "SELECT payload FROM material_model_calls",
  ).first();
  const usage = JSON.parse(row.payload).usage;
  assert.equal(usage.cacheHitTokens, 640);
  assert.equal(usage.cacheMissTokens, 360);
});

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

test("D1: production model bridge accepts a visible course without an optional code", async (t) => {
  const f = await setup(t);
  const row = await f.DB.prepare(
    "SELECT course_id,payload FROM course_catalog",
  ).first();
  const course = { ...JSON.parse(row.payload), code: "" };
  await f.run(
    "UPDATE course_catalog SET payload=? WHERE course_id=?",
    JSON.stringify(course),
    row.course_id,
  );
  const input = await f.input();
  f.beforeResponse(async (wire) => {
    assert.equal(wire.courses[0].code, "");
  });
  const result = await f.pair.draftProvider.classify(input);
  assert.equal(result.classification.courseId, input.courses[0].courseId);
  assert.equal(f.sends(), 1);
  assert.equal(f.keyReads(), 1);
  const usage = await f.pool();
  assert.equal(usage.reservations.length, 1);
  assert.equal(usage.reservations[0].state, "consumed");
});

function automaticIntent(record, generateExercises, principal, course) {
  return {
    version: 1,
    authorizationRevision: crypto.randomUUID(),
    grantRevision: principal.grantRevision,
    courseId: course.courseId,
    courseName: course.name,
    generateExercises,
    requestedAt: new Date().toISOString(),
    uploadOperationId: crypto.randomUUID(),
    uploadRequestHash: "a".repeat(64),
    sourceSha256: record.original.serverSha256,
    parseOperationId: crypto.randomUUID(),
    archiveOperationId: crypto.randomUUID(),
    revokedAt: null,
    reviewRequired: true,
    state: "processing",
    stage: "recognize",
    errorCode: null,
    lease: {
      token: crypto.randomUUID(),
      until: new Date(Date.now() + 60000).toISOString(),
    },
  };
}

async function activeAutomaticRunner(f) {
  const runner = {
    schemaVersion: "automatic-upload-runner-v1",
    token: crypto.randomUUID(),
    until: new Date(Date.now() + 600000).toISOString(),
  };
  await f.run(
    "INSERT INTO workbench_snapshot(id,payload) VALUES('automatic-upload-runner:v1',?)",
    JSON.stringify(runner),
  );
  return runner;
}

test("D1: scheduler recovers a single paid scan failure without sending again", async (t) => {
  const f = await setup(t, {
    syntheticParallelEnabled: true,
    content: '{"invalid":true}',
  });
  f.api.bindAccountLifecycle(f.DB, []);
  f.api.bindSiteMaintenance(f.DB);
  const input = await f.input();
  const request = { ...input, generateExercises: true };
  const { principal } = await f.api.readAccountAuthority(f.DB, ALICE);
  const row = await f.DB.prepare(
    "SELECT payload FROM material_intakes WHERE intake_id=?",
  )
    .bind(input.intakeId)
    .first();
  const record = JSON.parse(row.payload);
  const intent = automaticIntent(record, true, principal, input.courses[0]);
  const runner = await activeAutomaticRunner(f);
  intent.lease.runnerToken = runner.token;
  intent.lease.until = runner.until;
  intent.uploadRequestHash = await f.api.requestHash({
    contractVersion: "unnc-stage2-v1",
    operationId: intent.uploadOperationId,
    filename: record.filename,
    serverSha256: record.original.serverSha256,
    byteLength: record.byteLength,
    ...(record.images?.length ? { images: record.images } : {}),
    autoProcess: { courseId: intent.courseId, generateExercises: true },
  });
  record.autoProcess = intent;
  await f.run(
    "UPDATE material_intakes SET payload=? WHERE intake_id=?",
    JSON.stringify(record),
    input.intakeId,
  );
  await f.run(
    "INSERT INTO material_intake_operations(actor_id,route,operation_id,request_hash,state,receipt,intake_id) VALUES(?,?,?,?,?,?,?)",
    ALICE,
    "/intake/upload",
    intent.uploadOperationId,
    intent.uploadRequestHash,
    "complete",
    "{}",
    input.intakeId,
  );
  await f.run(
    "INSERT INTO material_intake_operations(actor_id,route,operation_id,request_hash,state,receipt,intake_id) VALUES(?,?,?,?,?,?,?)",
    ALICE,
    "/intake/draft",
    input.operationId,
    "a".repeat(64),
    "pending",
    null,
    input.intakeId,
  );
  let ledger;
  f.beforeResponse(async () => {
    ledger = await f.DB.prepare(
      "SELECT attempt_id,payload FROM material_model_calls WHERE intake_id=?",
    )
      .bind(input.intakeId)
      .first();
    const altered = JSON.parse(ledger.payload);
    altered.approvalId = "synthetic-conflict";
    await f.run(
      "UPDATE material_model_calls SET payload=? WHERE attempt_id=?",
      JSON.stringify(altered),
      ledger.attempt_id,
    );
  });
  await assert.rejects(f.pair.draftProvider.classify(request), (error) => {
    assert.ok(ledger, `model did not start: ${error.code} ${error.message}`);
    return true;
  });
  assert.ok(ledger);
  await f.run(
    "UPDATE material_model_calls SET payload=? WHERE attempt_id=?",
    ledger.payload,
    ledger.attempt_id,
  );
  // The prior runner exited before recovery acquires its own lease.
  await f.run(
    "UPDATE workbench_snapshot SET payload=? WHERE id='automatic-upload-runner:v1'",
    JSON.stringify({
      ...runner,
      until: new Date(Date.now() - 1).toISOString(),
    }),
  );
  await f.alter(input, (current) => {
    current.status.modelJob.state = "unknown";
    current.status.failure = { code: "UNAVAILABLE", retryable: true };
    current.workDeadline = null;
    current.autoProcess.state = "unknown";
    current.autoProcess.lease = null;
  });
  const provider = {
    provider: f.pair.draftProvider.provider,
    mode: "approved_live",
    classify: f.pair.draftProvider.classify,
  };
  f.api.bindReviewedIntakeRecovery(provider, f.pair, () =>
    f.api.assertMaintenanceOpen(f.DB),
  );
  const repository = new f.api.IntakeRepository(f.DB, {
    materialLifecycle: true,
  });
  const service = new f.api.IntakeService({
    repository,
    provider,
    validator: f.api.draftValidator,
  });
  const change = repository.change.bind(repository);
  let interrupted = false;
  let concurrentSlot = false;
  repository.change = async (...args) => {
    if (!interrupted && args[4]) {
      interrupted = true;
      // Force the operation checkpoint to fail after the slot update and job CAS.
      args[2] = { ...args[2], requestHash: "b".repeat(64) };
    } else if (interrupted && !concurrentSlot && args[4]) {
      concurrentSlot = true;
      const key = "stage2-budget:scan-batch-slots-v1";
      const row = await f.DB.prepare(
        "SELECT payload FROM workbench_snapshot WHERE id=?",
      )
        .bind(key)
        .first();
      const state = JSON.parse(row.payload);
      const free = state.slots.findIndex((s) => s === null);
      assert.notEqual(free, -1);
      state.slots[free] = {
        ownerId: BOB,
        intakeId: crypto.randomUUID(),
        operationId: crypto.randomUUID(),
        attemptId: crypto.randomUUID(),
        token: crypto.randomUUID(),
        state: "complete",
        responseHash: "b".repeat(64),
      };
      await f.run(
        "UPDATE workbench_snapshot SET payload=? WHERE id=?",
        JSON.stringify(state),
        key,
      );
    }
    return change(...args);
  };
  await f.api.runAutomaticUploads(repository, service, false);
  assert.equal(interrupted, true);
  assert.equal(
    (await repository.load(input.intakeId)).status.modelJob.state,
    "unknown",
  );
  assert.equal(
    (await repository.operation(ALICE, "/intake/draft", input.operationId))
      .state,
    "pending",
  );
  const interruptedSlots = JSON.parse(
    (
      await f.DB.prepare(
        "SELECT payload FROM workbench_snapshot WHERE id='stage2-budget:scan-batch-slots-v1'",
      ).first()
    ).payload,
  );
  assert.equal(
    interruptedSlots.slots.find((s) => s?.intakeId === input.intakeId).state,
    "unknown",
  );
  await f.api.runAutomaticUploads(repository, service, false);
  assert.equal(concurrentSlot, true);
  assert.equal(
    (await repository.load(input.intakeId)).status.modelJob.state,
    "unknown",
  );
  await f.api.runAutomaticUploads(repository, service, false);
  const after = await repository.load(input.intakeId);
  assert.equal(after.status.modelJob.state, "failed");
  assert.equal(after.status.failure.code, "UNSAFE_OUTPUT");
  assert.equal(f.sends(), 1);
  const slots = JSON.parse(
    (
      await f.DB.prepare(
        "SELECT payload FROM workbench_snapshot WHERE id='stage2-budget:scan-batch-slots-v1'",
      ).first()
    ).payload,
  );
  assert.equal(
    slots.slots.find((s) => s?.intakeId === input.intakeId).state,
    "failed",
  );
  assert.equal(slots.slots.find((s) => s?.ownerId === BOB).state, "complete");
  const released = slots.slots.findIndex((s) => s?.intakeId === input.intakeId);
  slots.slots[released] = {
    ownerId: BOB,
    intakeId: crypto.randomUUID(),
    operationId: crypto.randomUUID(),
    attemptId: crypto.randomUUID(),
    token: crypto.randomUUID(),
    state: "held",
  };
  await f.run(
    "UPDATE workbench_snapshot SET payload=? WHERE id='stage2-budget:scan-batch-slots-v1'",
    JSON.stringify(slots),
  );
  await f.api.runAutomaticUploads(repository, service, false);
  assert.equal(
    (await repository.load(input.intakeId)).status.modelJob.state,
    "failed",
  );
  assert.equal(
    f.sends(),
    1,
    "slot reuse cannot cause the prior operation to resend",
  );
});

test("D1: scheduler restores a completed single scan after slot reuse and failed commit", async (t) => {
  const f = await setup(t, { syntheticParallelEnabled: true });
  f.api.bindAccountLifecycle(f.DB, []);
  f.api.bindSiteMaintenance(f.DB);
  const input = await f.input();
  const request = { ...input, generateExercises: true };
  const { principal } = await f.api.readAccountAuthority(f.DB, ALICE);
  const row = await f.DB.prepare(
    "SELECT payload FROM material_intakes WHERE intake_id=?",
  )
    .bind(input.intakeId)
    .first();
  const record = JSON.parse(row.payload);
  const intent = automaticIntent(record, true, principal, input.courses[0]);
  const runner = await activeAutomaticRunner(f);
  intent.lease.runnerToken = runner.token;
  intent.lease.until = runner.until;
  intent.uploadRequestHash = await f.api.requestHash({
    contractVersion: "unnc-stage2-v1",
    operationId: intent.uploadOperationId,
    filename: record.filename,
    serverSha256: record.original.serverSha256,
    byteLength: record.byteLength,
    ...(record.images?.length ? { images: record.images } : {}),
    autoProcess: { courseId: intent.courseId, generateExercises: true },
  });
  record.autoProcess = intent;
  await f.run(
    "UPDATE material_intakes SET payload=? WHERE intake_id=?",
    JSON.stringify(record),
    input.intakeId,
  );
  await f.run(
    "INSERT INTO material_intake_operations(actor_id,route,operation_id,request_hash,state,receipt,intake_id) VALUES(?,?,?,?,?,?,?)",
    ALICE,
    "/intake/upload",
    intent.uploadOperationId,
    intent.uploadRequestHash,
    "complete",
    "{}",
    input.intakeId,
  );
  await f.run(
    "INSERT INTO material_intake_operations(actor_id,route,operation_id,request_hash,state,receipt,intake_id) VALUES(?,?,?,?,?,?,?)",
    ALICE,
    "/intake/draft",
    input.operationId,
    "a".repeat(64),
    "pending",
    null,
    input.intakeId,
  );
  const first = await f.pair.draftProvider.classify(request);
  assert.equal(f.sends(), 1);
  const key = "stage2-budget:scan-batch-slots-v1";
  const slots = JSON.parse(
    (
      await f.DB.prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
        .bind(key)
        .first()
    ).payload,
  );
  const index = slots.slots.findIndex((s) => s?.intakeId === input.intakeId);
  assert.equal(slots.slots[index].state, "complete");
  slots.slots[index] = {
    ownerId: BOB,
    intakeId: crypto.randomUUID(),
    operationId: crypto.randomUUID(),
    attemptId: crypto.randomUUID(),
    token: crypto.randomUUID(),
    state: "held",
  };
  await f.run(
    "UPDATE workbench_snapshot SET payload=? WHERE id=?",
    JSON.stringify(slots),
    key,
  );
  // The prior runner exited before recovery acquires its own lease.
  await f.run(
    "UPDATE workbench_snapshot SET payload=? WHERE id='automatic-upload-runner:v1'",
    JSON.stringify({
      ...runner,
      until: new Date(Date.now() - 1).toISOString(),
    }),
  );
  await f.alter(input, (current) => {
    current.status.modelJob.state = "unknown";
    current.workDeadline = null;
    current.autoProcess.state = "unknown";
    current.autoProcess.lease = null;
  });
  const provider = {
    provider: f.pair.draftProvider.provider,
    mode: "approved_live",
    classify: f.pair.draftProvider.classify,
  };
  f.api.bindReviewedIntakeRecovery(provider, f.pair, () =>
    f.api.assertMaintenanceOpen(f.DB),
  );
  const repository = new f.api.IntakeRepository(f.DB, {
    materialLifecycle: true,
  });
  const service = new f.api.IntakeService({
    repository,
    provider,
    validator: f.api.draftValidator,
  });
  const change = repository.change.bind(repository);
  let interrupted = false;
  repository.change = async (...args) => {
    if (!interrupted && args[2]?.receipt?.modelJob?.state === "complete") {
      interrupted = true;
      // Fail the operation checkpoint after the job CAS in the same batch.
      args[2] = { ...args[2], requestHash: "b".repeat(64) };
    }
    return change(...args);
  };
  const executionKey = `stage2-budget:execution.${ALICE}.${input.operationId}`;
  const savedExecution = (
    await f.DB.prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
      .bind(executionKey)
      .first()
  ).payload;
  const foreignExecution = JSON.parse(savedExecution);
  foreignExecution.actorHash = await f.api.modelActorHash(
    (await f.api.readAccountAuthority(f.DB, BOB)).principal,
  );
  await f.run(
    "UPDATE workbench_snapshot SET payload=? WHERE id=?",
    JSON.stringify(foreignExecution),
    executionKey,
  );
  await f.api.runAutomaticUploads(repository, service, false);
  assert.equal(
    interrupted,
    false,
    "another account's receipt cannot reach the job commit",
  );
  assert.notEqual(
    (await repository.load(input.intakeId)).status.modelJob.state,
    "complete",
  );
  await f.run(
    "UPDATE workbench_snapshot SET payload=? WHERE id=?",
    savedExecution,
    executionKey,
  );
  await f.alter(input, (current) => {
    current.workDeadline = new Date(Date.now() - 1000).toISOString();
  });
  await f.api.runAutomaticUploads(repository, service, false);
  assert.equal(interrupted, true);
  assert.notEqual(
    (await repository.load(input.intakeId)).status.modelJob.state,
    "complete",
  );
  assert.equal(
    (await repository.operation(ALICE, "/intake/draft", input.operationId))
      .state,
    "pending",
  );
  await f.alter(input, (current) => {
    current.workDeadline = new Date(Date.now() - 1000).toISOString();
  });
  await f.api.runAutomaticUploads(repository, service, false);
  const after = await repository.load(input.intakeId);
  assert.equal(after.status.modelJob.state, "complete");
  assert.deepEqual(after.draft.value, first);
  assert.equal(f.sends(), 1, "recovery and failed commit never send again");
  const finalSlots = JSON.parse(
    (
      await f.DB.prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
        .bind(key)
        .first()
    ).payload,
  );
  assert.equal(finalSlots.slots[index].ownerId, BOB);
  assert.equal(finalSlots.slots[index].state, "held");
});

test("D1: configured recognition-only choice comes from the persisted intake, uses its trusted template and revalidates replay", async (t) => {
  const f = await setup(t, { syntheticParallelEnabled: true });
  const runner = await activeAutomaticRunner(f);
  const input = await f.input();
  const { principal } = await f.api.readAccountAuthority(f.DB, ALICE);
  await f.alter(input, (record) => {
    record.autoProcess = automaticIntent(
      record,
      false,
      principal,
      input.courses[0],
    );
    record.autoProcess.lease.runnerToken = runner.token;
    record.autoProcess.lease.until = runner.until;
  });
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const wire = JSON.parse(init.body);
    assert.deepEqual(wire.thinking, { type: "disabled" });
    assert.equal(Object.hasOwn(wire, "reasoning_effort"), false);
    assert.equal(wire.max_tokens, 8192);
    assert.match(wire.messages[0].content, /without generating exercises/);
    assert.match(wire.messages[0].content, /Omit recallQuestions/);
    assert.doesNotMatch(wire.messages[0].content, /propose 5-8/);
    return f.options.fetch(url, init);
  };
  t.after(() => {
    globalThis.fetch = oldFetch;
  });
  const pair = await f.api.createConfiguredProductionModelDomainPorts(f.env, {
    identity: f.options.identity,
    materials: f.options.materials,
  });
  for (const forged of [input, { ...input, generateExercises: true }])
    await assert.rejects(
      pair.draftProvider.classify(forged),
      (error) => error.code === "FORBIDDEN",
    );
  assert.equal(f.sends(), 0);
  assert.equal(f.keyReads(), 0);
  const request = { ...input, generateExercises: false };
  const result = await pair.draftProvider.classify(request);
  const slots = await f.DB.prepare(
    "SELECT payload FROM workbench_snapshot WHERE id=?",
  )
    .bind("stage2-budget:scan-batch-slots-v1")
    .first();
  assert.ok(slots, "the actual automatic model bridge persisted a batch slot");
  assert.ok(
    JSON.parse(slots.payload).slots.some(
      (slot) =>
        slot?.state === "complete" && /^[a-f0-9]{64}$/.test(slot.responseHash),
    ),
  );
  assert.equal(result.classification.courseId, input.courses[0].courseId);
  assert.equal(
    result.tasks.length,
    1,
    "Recognition still organizes task drafts",
  );
  assert.equal(result.recallQuestions, undefined);
  assert.deepEqual(await pair.draftProvider.classify(request), result);
  assert.equal(f.sends(), 1);
  await f.alter(input, (record) => {
    record.autoProcess.generateExercises = true;
  });
  await assert.rejects(
    pair.draftProvider.classify(request),
    (error) => error.code === "FORBIDDEN",
  );
  assert.equal(
    f.sends(),
    1,
    "Changed intent cannot resend or disclose the old capture",
  );
});

test("D1: old reviewed wiring fails closed on recognition-only jobs without its explicit trusted template", async (t) => {
  const f = await setup(t);
  const input = await f.input();
  const { principal } = await f.api.readAccountAuthority(f.DB, ALICE);
  await f.alter(input, (record) => {
    record.autoProcess = automaticIntent(
      record,
      false,
      principal,
      input.courses[0],
    );
  });
  await assert.rejects(
    f.pair.draftProvider.classify({ ...input, generateExercises: false }),
    (error) => error.code === "MODEL_DISABLED",
  );
  assert.equal(f.sends(), 0);
  assert.equal(f.keyReads(), 0);
  assert.equal((await f.pool()).reservations.length, 0);
});

async function bindScreenshot(f, input, bytes, hash, stored) {
  input.document = {
    mediaType: "image/png",
    sourceUnit: "image",
    unitCount: 1,
  };
  input.extractedPages = [{ page: 1, unit: "image", text: "" }];
  await f.alter(input, (record) => {
    record.filename = "synthetic.png";
    record.byteLength = bytes.length;
    record.original.serverSha256 = hash;
    record.pages = input.extractedPages;
    record.status.document = input.document;
    record.status.receipt.serverSha256 = hash;
    record.status.receipt.byteLength = bytes.length;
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
  original.mediaType = "image/png";
  await f.run(
    "UPDATE material_originals SET payload=? WHERE original_id=?",
    JSON.stringify(original),
    record.original.originalId,
  );
  stored.set(record.original.privateStorageKey, bytes);
}

test("D1: configured production prompts match the real visual templates and a sealed catalog sends nothing", async (t) => {
  const f = await setup(t);
  const seen = [];
  const stored = new Map();
  const bucket = {
    async get(key) {
      const bytes = stored.get(key);
      return bytes
        ? {
            size: bytes.length,
            async arrayBuffer() {
              return bytes.slice().buffer;
            },
          }
        : null;
    },
  };
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    seen.push(JSON.parse(init.body).messages[0].content);
    throw new Error("STOP_AFTER_CAPTURE");
  };
  t.after(() => {
    globalThis.fetch = oldFetch;
  });
  const pair = await f.api.createConfiguredProductionModelDomainPorts(
    { ...f.env, MATERIAL_ORIGINALS: bucket },
    {
      identity: f.options.identity,
      materials: f.options.materials,
    },
  );
  const png = screenshotPng();
  const digest = Buffer.from(await crypto.subtle.digest("SHA-256", png)).toString(
    "hex",
  );
  const text = await f.input();
  await assert.rejects(pair.draftProvider.classify(text), (error) =>
    error instanceof Error,
  );
  const exercises = await f.input();
  await bindScreenshot(f, exercises, png, digest, stored);
  await assert.rejects(pair.draftProvider.classify(exercises), (error) =>
    error instanceof Error,
  );
  const quiet = await f.input();
  await bindScreenshot(f, quiet, png, digest, stored);
  const { principal } = await f.api.readAccountAuthority(f.DB, ALICE);
  const runner = await activeAutomaticRunner(f);
  await f.alter(quiet, (record) => {
    record.autoProcess = automaticIntent(
      record,
      false,
      principal,
      quiet.courses[0],
    );
    record.autoProcess.lease.runnerToken = runner.token;
    record.autoProcess.lease.until = runner.until;
  });
  await assert.rejects(
    pair.draftProvider.classify({ ...quiet, generateExercises: false }),
    (error) => error instanceof Error,
  );
  assert.deepEqual(seen, [
    f.api.INTAKE_SYSTEM_PROMPT,
    f.api.INTAKE_VISUAL_SYSTEM_PROMPT,
    f.api.INTAKE_NO_EXERCISES_VISUAL_SYSTEM_PROMPT,
  ]);
  let sealedSends = 0;
  const review = structuredClone(
    await f.options.root.read(f.options.approvalId),
  );
  review.templates = review.templates.filter(
    (template) => !template.id.includes("visual"),
  );
  const sealed = await f.api.createProductionModelDomainPorts(
    { ...f.env, MATERIAL_ORIGINALS: bucket },
    {
      ...f.options,
      root: {
        read: async () => review,
        readEvidence: (kind, digest) =>
          f.options.root.readEvidence(kind, digest),
      },
      templates: f.options.templates.filter(
        (template) => !template.id.includes("visual"),
      ),
      fetch: async () => {
        sealedSends += 1;
        throw new Error("SEALED_TEXT_MAY_SEND");
      },
    },
  );
  const sealedText = await f.input();
  await assert.rejects(sealed.draftProvider.classify(sealedText), (error) =>
    error instanceof Error,
  );
  assert.equal(sealedSends, 1);
  const blocked = await f.input();
  await bindScreenshot(f, blocked, png, digest, stored);
  await assert.rejects(
    sealed.draftProvider.classify(blocked),
    (error) => error.code === "MODEL_DISABLED",
  );
  assert.equal(sealedSends, 1);
});

test("D1: automatic recognition rechecks consent, lease, grants and chosen course before send and disclosure", async (t) => {
  const f = await setup(t);
  const input = { ...(await f.input()), generateExercises: false };
  const { principal } = await f.api.readAccountAuthority(f.DB, ALICE);
  const oldFetch = globalThis.fetch;
  globalThis.fetch = f.options.fetch;
  t.after(() => {
    globalThis.fetch = oldFetch;
  });
  const pair = await f.api.createConfiguredProductionModelDomainPorts(f.env, {
    identity: f.options.identity,
    materials: f.options.materials,
  });
  const runner = {
    schemaVersion: "automatic-upload-runner-v1",
    token: crypto.randomUUID(),
    until: new Date(Date.now() - 1).toISOString(),
  };
  await f.run(
    "INSERT INTO workbench_snapshot(id,payload) VALUES('automatic-upload-runner:v1',?)",
    JSON.stringify(runner),
  );
  for (const change of [
    (intent) => {
      intent.revokedAt = new Date().toISOString();
    },
    (intent) => {
      intent.state = "queued";
    },
    (intent) => {
      intent.grantRevision = "outdated-authority";
    },
    (intent) => {
      intent.lease = null;
    },
    (intent) => {
      intent.lease.until = new Date(f.options.now() - 1).toISOString();
    },
    (intent) => {
      intent.sourceSha256 = "b".repeat(64);
    },
    (intent) => {
      intent.courseId = crypto.randomUUID();
    },
    (intent) => {
      intent.lease.runnerToken = runner.token;
    },
    (intent) => {
      intent.lease.runnerToken = crypto.randomUUID();
    },
  ]) {
    await f.alter(input, (record) => {
      record.autoProcess = automaticIntent(
        record,
        false,
        principal,
        input.courses[0],
      );
      change(record.autoProcess);
    });
    await assert.rejects(pair.draftProvider.classify(input), (error) =>
      ["FORBIDDEN", "UNAVAILABLE"].includes(error.code),
    );
  }
  assert.equal(f.sends(), 0);
  assert.equal(f.keyReads(), 0);
  assert.equal((await f.pool()).reservations.length, 0);
  runner.until = new Date(Date.now() + 600000).toISOString();
  await f.run(
    "UPDATE workbench_snapshot SET payload=? WHERE id='automatic-upload-runner:v1'",
    JSON.stringify(runner),
  );
  await f.alter(input, (record) => {
    record.autoProcess = automaticIntent(
      record,
      false,
      principal,
      input.courses[0],
    );
    record.autoProcess.lease.runnerToken = runner.token;
    record.autoProcess.lease.until = runner.until;
  });
  f.beforeResponse(async () => {
    await f.alter(input, (record) => {
      record.autoProcess.lease.token = crypto.randomUUID();
    });
  });
  await assert.rejects(
    pair.draftProvider.classify(input),
    (error) => error.code === "FORBIDDEN",
  );
  assert.equal(
    f.sends(),
    1,
    "A changed lease never causes an automatic second send",
  );
  // The executor first retains the reported response, then requires a
  // currently authorized owner before finalizing the ledger or disclosing it.
  const captured = await f.DB.prepare(
    "SELECT payload FROM workbench_snapshot WHERE id=?",
  )
    .bind(`stage2-budget:execution.${ALICE}.${input.operationId}`)
    .first();
  const entry = JSON.parse(captured.payload);
  assert.equal(entry.state, "captured");
  assert.equal(entry.result.billing, "reported");
  assert.equal((await f.pool()).reservations[0].state, "reserved");
  const authorized = await pair.draftProvider.classify(input);
  assert.equal(authorized.classification.courseId, input.courses[0].courseId);
  assert.equal(f.sends(), 1, "A fresh lease recovers the same paid response");
  const pool = await f.pool();
  assert.equal(pool.reservations.length, 1);
  assert.equal(
    pool.reservations[0].state,
    "consumed",
    "Recovered usage settles once after fresh authorization",
  );
  const next = {
    ...(await f.input("SYNTHETIC second runner source.")),
    generateExercises: false,
  };
  runner.until = new Date(Date.now() + 600000).toISOString();
  await f.run(
    "UPDATE workbench_snapshot SET payload=? WHERE id='automatic-upload-runner:v1'",
    JSON.stringify(runner),
  );
  await f.alter(next, (record) => {
    record.autoProcess = automaticIntent(
      record,
      false,
      principal,
      next.courses[0],
    );
    record.autoProcess.lease.runnerToken = runner.token;
    record.autoProcess.lease.until = runner.until;
  });
  f.beforeResponse(async () => {
    await f.run(
      "UPDATE workbench_snapshot SET payload=? WHERE id='automatic-upload-runner:v1'",
      JSON.stringify({ ...runner, token: crypto.randomUUID() }),
    );
  });
  await assert.rejects(
    pair.draftProvider.classify(next),
    (error) => error.code === "FORBIDDEN",
  );
  assert.equal(
    f.sends(),
    2,
    "A replaced global runner cannot disclose or resend its paid result",
  );
});

async function verifyDerivedImage(
  t,
  originalBytes,
  expectedStill,
  mediaType,
  filename,
) {
  const f = await setup(t),
    input = await f.input();
  const hash = Buffer.from(
    await crypto.subtle.digest("SHA-256", originalBytes),
  ).toString("hex");
  input.document = { mediaType, sourceUnit: "image", unitCount: 1 };
  input.extractedPages = [{ page: 1, unit: "image", text: "" }];
  await f.alter(input, (r) => {
    r.filename = filename;
    r.byteLength = originalBytes.length;
    r.original.serverSha256 = hash;
    r.pages = input.extractedPages;
    r.status.document = input.document;
    r.status.receipt.serverSha256 = hash;
    r.status.receipt.byteLength = originalBytes.length;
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
  original.mediaType = mediaType;
  await f.run(
    "UPDATE material_originals SET payload=? WHERE original_id=?",
    JSON.stringify(original),
    record.original.originalId,
  );
  let stored = originalBytes,
    sends = 0;
  const visualPages = [
    { page: 1, unit: "image", text: "Synthetic recognized text." },
  ];
  const value = draft({ ...input, extractedPages: visualPages });
  value.classification.evidence.forEach((item) => (item.unit = "image"));
  value.tasks.forEach((task) =>
    task.evidence.forEach((item) => (item.unit = "image")),
  );
  const policy = { ...f.options.policy, maxInputBytes: 11444908 };
  await seedReviewedPool(f, { policy });
  const pair = await f.api.createProductionModelDomainPorts(
    {
      ...f.env,
      MATERIAL_ORIGINALS: {
        async get(key) {
          assert.equal(key, record.original.privateStorageKey);
          return {
            size: stored.length,
            async arrayBuffer() {
              return stored.slice().buffer;
            },
          };
        },
      },
    },
    {
      ...f.options,
      policy,
      fetch: async (_url, init) => {
        sends++;
        const wire = JSON.parse(init.body);
        assert.match(wire.messages[1].content[0].text, /Stop immediately after the final closing brace/);
        assert.equal(
          wire.messages[1].content[1].image_url.url,
          `data:${mediaType};base64,` + expectedStill,
        );
        return Response.json({
          model: "deepseek-flash",
          choices: [
            {
              finish_reason: "stop",
              message: {
                role: "assistant",
                content: JSON.stringify({ visualPages, draft: value }) +
                  (mediaType === "image/png" ? "\n以上是图片识别结果。" : ""),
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
  assert.deepEqual(await pair.draftProvider.classify(input), {
    visualPages,
    draft: value,
  });
  assert.deepEqual(await pair.draftProvider.classify(input), {
    visualPages,
    draft: value,
  });
  assert.equal(sends, 1);
  stored = Uint8Array.from(originalBytes);
  stored[stored.length - 1] ^= 1;
  await assert.rejects(
    pair.draftProvider.classify(input),
    (error) => error.code === "FORBIDDEN",
  );
  assert.equal(sends, 1);
}
test("D1: animated PNG sends only its verified default image and keeps the original bound", (t) =>
  verifyDerivedImage(
    t,
    Uint8Array.from(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACGFjVEwAAAACAAAAAPONk3AAAAAaZmNUTAAAAAAAAAABAAAAAQAAAAAAAAAAAAEACgAAWn8w0AAAAA1JREFUeJxj+M/A8B8ABQAB/4mZPR0AAAAaZmNUTAAAAAEAAAABAAAAAQAAAAAAAAAAAAEACgAAwQzaBAAAABFmZEFUAAAAAnicY2Bg+P8fAAMCAf/1e6XXAAAAAElFTkSuQmCC",
        "base64",
      ),
    ),
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
    "image/png",
    "synthetic.png",
  ));
test("D1: JPEG with video sends only its verified still and keeps the original bound", (t) => {
  const still = Uint8Array.from([
    255, 216, 255, 192, 0, 11, 8, 0, 1, 0, 1, 1, 1, 17, 0, 255, 218, 0, 8, 1, 1,
    0, 0, 63, 0, 1, 255, 217,
  ]);
  const original = Uint8Array.from(
    Buffer.concat([
      Buffer.from(still),
      Buffer.from([
        0, 0, 0, 16, 102, 116, 121, 112, 105, 115, 111, 109, 0, 0, 0, 0,
      ]),
      Buffer.from([0, 0, 0, 12, 109, 100, 97, 116, 1, 2, 3, 4]),
    ]),
  );
  return verifyDerivedImage(
    t,
    original,
    Buffer.from(still).toString("base64"),
    "image/jpeg",
    "synthetic.jpg",
  );
});

for (const mode of ["manual", "automatic-off", "automatic-on"])
  test(`D1: ${mode} native visual classification captures the authorized review prompt and sends once`, async (t) => {
    const f = await setup(t),
      input = await f.input();
    const markerBytes = Uint8Array.from([
      255, 216, 255, 192, 0, 11, 8, 0, 1, 0, 1, 1, 1, 17, 0, 255, 218, 0, 8, 1,
      1, 0, 0, 63, 0, 1, 255, 217,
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
    if (mode !== "manual") {
      const runner = await activeAutomaticRunner(f);
      input.generateExercises = mode === "automatic-on";
      const { principal } = await f.api.readAccountAuthority(f.DB, ALICE);
      await f.alter(input, (r) => {
        r.autoProcess = automaticIntent(
          r,
          input.generateExercises,
          principal,
          input.courses[0],
        );
        r.autoProcess.lease.runnerToken = runner.token;
        r.autoProcess.lease.until = runner.until;
      });
    }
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
    const visualPolicy = { ...f.options.policy, maxInputBytes: 11444908 };
    await seedReviewedPool(f, { policy: visualPolicy });
    const fetch = async (url, init) => {
      sends++;
      const wire = JSON.parse(init.body);
      assert.deepEqual(wire.thinking, { type: "disabled" });
      assert.equal(Object.hasOwn(wire, "reasoning_effort"), false);
      const actualPrompt = JSON.parse(wire.messages[1].content[0].text).source;
      if (mode === "manual")
        assert.match(actualPrompt, /Recognition requires user review\./);
      else {
        assert.doesNotMatch(actualPrompt, /Recognition requires user review\./);
        assert.match(actualPrompt, /not-human-verified source marker/);
        assert.match(
          actualPrompt,
          /only for actual OCR or classification ambiguity/,
        );
        assert.match(
          actualPrompt,
          /do not suppress warnings or inflate classification confidence/,
        );
        if (mode === "automatic-off") {
          assert.match(
            wire.messages[0].content,
            /without generating exercises/,
          );
          assert.match(wire.messages[0].content, /Omit recallQuestions/);
        } else assert.match(wire.messages[0].content, /propose 5-8/);
      }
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
    };
    let pair;
    if (mode === "manual")
      pair = await f.api.createProductionModelDomainPorts(env, {
        ...f.options,
        policy: visualPolicy,
        fetch,
      });
    else {
      const previousFetch = globalThis.fetch;
      globalThis.fetch = fetch;
      t.after(() => {
        globalThis.fetch = previousFetch;
      });
      pair = await f.api.createConfiguredProductionModelDomainPorts(env, {
        identity: f.options.identity,
        materials: f.options.materials,
      });
    }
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

// Synthetic nine-page PDF and private PNG/JPEG group; no external storage/model.
async function scanFixture(t) {
  const f = await setup(t),
    input = await f.input();
  const pdfObjects = Array.from(
    new TextDecoder()
      .decode(textPdf(""))
      .matchAll(/\d+ 0 obj\n([\s\S]*?)\nendobj/g),
    (m) => m[1],
  );
  const pageRefs = [3, ...Array.from({ length: 8 }, (_, i) => i + 6)];
  pdfObjects[1] = `<< /Type /Pages /Kids [${pageRefs.map((n) => `${n} 0 R`).join(" ")}] /Count 9 >>`;
  pdfObjects.push(...Array(8).fill(pdfObjects[2]));
  let pdf = "%PDF-1.7\n";
  const offsets = [];
  pdfObjects.forEach((value, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${value}\nendobj\n`;
  });
  const start = pdf.length;
  pdf += `xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n${offsets.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  const originalBytes = new TextEncoder().encode(pdf);
  const jpeg = Uint8Array.from([
    255, 216, 255, 192, 0, 11, 8, 0, 1, 0, 1, 1, 1, 17, 0, 255, 218, 0, 8, 1, 1,
    0, 0, 63, 0, 1, 255, 217,
  ]);
  const images = Array.from({ length: 8 }, (_, i) =>
    i % 2 ? jpeg : screenshotPng(),
  );
  const hash = async (bytes) =>
    Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("hex");
  const metadata = await Promise.all(
    images.map(async (bytes, i) => ({
      sha256: await hash(bytes),
      byteLength: bytes.length,
      mediaType: i % 2 ? "image/jpeg" : "image/png",
    })),
  );
  input.document = {
    mediaType: "application/pdf",
    sourceUnit: "page",
    unitCount: 9,
    visualPageCount: 8,
  };
  input.extractedPages = Array.from({ length: 9 }, (_, i) => ({
    page: i + 1,
    unit: "page",
    text: "",
  }));
  const originalHash = await hash(originalBytes);
  let record;
  await f.alter(input, (r) => {
    record = r;
    r.byteLength = originalBytes.length;
    r.original.serverSha256 = originalHash;
    r.status.receipt.serverSha256 = originalHash;
    r.status.receipt.byteLength = originalBytes.length;
    r.pages = input.extractedPages;
    r.status.document = input.document;
    r.images = metadata;
  });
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
  await f.run(
    "UPDATE material_originals SET payload=? WHERE original_id=?",
    JSON.stringify(original),
    record.original.originalId,
  );
  const refs = images.map(
    (_, i) => `visual/${ALICE}/${input.intakeId}/${i + 1}`,
  );
  const objects = new Map([
    [record.original.privateStorageKey, originalBytes],
    ...refs.map((key, i) => [key, images[i]]),
  ]);
  const visualPages = images.map((_, i) => ({
    page: i + 1,
    unit: "page",
    text: `Synthetic recognized page ${i + 1}.`,
  }));
  const response = {
    visualPages,
    draft: draft({ ...input, extractedPages: visualPages }),
  };
  let sends = 0,
    keyReads = 0,
    fault,
    beforeRead = async () => {};
  const scanPolicy = { ...f.options.policy, maxInputBytes: 11444908 };
  await seedReviewedPool(f, { policy: scanPolicy });
  const pair = await f.api.createProductionModelDomainPorts(
    {
      DB: f.DB,
      get GRADER_API_KEY() {
        keyReads++;
        return "SYNTHETIC_ONLY";
      },
      MATERIAL_ORIGINALS: {
        async get(key) {
          if (key === fault) throw Error("PRIVATE_RAW_STORAGE_FAILURE");
          const bytes = objects.get(key);
          await beforeRead(key);
          return bytes
            ? {
                size: bytes.length,
                async arrayBuffer() {
                  return bytes.slice().buffer;
                },
              }
            : null;
        },
      },
    },
    {
      ...f.options,
      policy: scanPolicy,
      async fetch(url, init) {
        sends++;
        const wire = JSON.parse(init.body),
          content = wire.messages[1].content;
        assert.deepEqual(wire.thinking, { type: "disabled" });
        assert.equal(Object.hasOwn(wire, "reasoning_effort"), false);
        assert.equal(content.length, 9);
        assert.deepEqual(
          content.slice(1).map((part) => part.image_url.url),
          images.map(
            (bytes, i) =>
              `data:${metadata[i].mediaType};base64,${Buffer.from(bytes).toString("base64")}`,
          ),
        );
        assert.deepEqual(
          JSON.parse(JSON.parse(content[0].text).source.split("\n")[0])
            .document,
          input.document,
        );
        return Response.json({
          model: "deepseek-flash",
          choices: [
            {
              finish_reason: "stop",
              message: { role: "assistant", content: JSON.stringify(response) },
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
  return {
    ...f,
    input,
    pair,
    response,
    objects,
    refs,
    originalRef: record.original.privateStorageKey,
    fault(key) {
      fault = key;
    },
    beforeRead(fn) {
      beforeRead = fn;
    },
    sends: () => sends,
    keyReads: () => keyReads,
    async assertUncharged() {
      assert.equal(sends, 0);
      assert.equal(keyReads, 0);
      assert.deepEqual((await f.pool()).reservations, []);
      assert.equal(
        (
          await f.DB.prepare(
            "SELECT COUNT(*) AS n FROM material_model_calls",
          ).first()
        ).n,
        0,
      );
    },
  };
}
test("D1: scan PDF original/image hash substitution or changed private group metadata refuses before Secret, HTTP or budget/native ledger creation", async (t) => {
  const f = await scanFixture(t);
  for (const ref of [f.originalRef, f.refs[0]]) {
    const bytes = f.objects.get(ref),
      forged = bytes.slice();
    forged[forged.length - 1] ^= 1;
    f.objects.set(ref, forged);
    await assert.rejects(
      f.pair.draftProvider.classify(f.input),
      (e) => e.code === "FORBIDDEN",
    );
    f.objects.set(ref, bytes);
  }
  let replaced = false;
  f.beforeRead(async (ref) => {
    if (replaced || ref !== f.refs.at(-1)) return;
    replaced = true;
    await f.alter(f.input, (r) => {
      r.images[0] = r.images[1];
    });
    f.objects.set(f.refs[0], f.objects.get(f.refs[1]));
  });
  await assert.rejects(
    f.pair.draftProvider.classify(f.input),
    (e) => e.code === "FORBIDDEN",
  );
  assert.equal(replaced, true);
  await f.assertUncharged();
});
test("D1: scan PDF private original or image read errors stay controlled and disclose no storage message or charge", async (t) => {
  const f = await scanFixture(t);
  for (const ref of [f.originalRef, f.refs[0]]) {
    f.fault(ref);
    await assert.rejects(
      f.pair.draftProvider.classify(f.input),
      (e) =>
        e.code === "UNAVAILABLE" &&
        !String(e).includes("PRIVATE_RAW_STORAGE_FAILURE"),
    );
  }
  await f.assertUncharged();
});
test("D1: scan PDF missing private image or metadata count mismatch refuses before Secret, HTTP or budget/native ledger creation", async (t) => {
  const f = await scanFixture(t),
    ref = f.refs[0],
    bytes = f.objects.get(ref);
  f.objects.delete(ref);
  await assert.rejects(
    f.pair.draftProvider.classify(f.input),
    (e) => e.code === "FORBIDDEN",
  );
  f.objects.set(ref, bytes);
  await f.alter(f.input, (r) => {
    r.images.pop();
  });
  await assert.rejects(
    f.pair.draftProvider.classify(f.input),
    (e) => e.code === "FORBIDDEN",
  );
  await f.assertUncharged();
});
test("D1: nine-page scan sends all eight private images in one HTTP, preserves page metadata, settles actual usage and replays without resending", async (t) => {
  const f = await scanFixture(t);
  assert.equal(f.keyReads(), 0);
  assert.deepEqual(await f.pair.draftProvider.classify(f.input), f.response);
  assert.deepEqual(await f.pair.draftProvider.classify(f.input), f.response);
  assert.equal(f.sends(), 1);
  assert.equal(f.keyReads(), 1);
  const pool = await f.pool();
  assert.equal(pool.reservations.length, 1);
  assert.equal(pool.reservations[0].state, "consumed");
  assert.equal(pool.reservations[0].chargedCostMicros, 2080);
  const calls = (
    await f.DB.prepare("SELECT state,payload FROM material_model_calls").all()
  ).results;
  assert.equal(calls.length, 1);
  assert.equal(calls[0].state, "complete");
  const ledger = JSON.parse(calls[0].payload);
  assert.equal(ledger.billing, "reported");
  assert.equal(ledger.usage.totalTokens, 1010);
});
test("D1: mixed PDF preserves extracted text while visual text fills an empty page", async (t) => {
  const f = await scanFixture(t);
  f.input.extractedPages[0].text = "Original extracted lecture text.";
  await f.alter(f.input, (record) => {
    record.pages = structuredClone(f.input.extractedPages);
  });
  f.response.visualPages[0].text = "Different OCR text for first page.";
  f.response.draft = draft({
    ...f.input,
    extractedPages: [
      f.input.extractedPages[0],
      ...f.response.visualPages.slice(1),
    ],
  });
  const output = await f.pair.draftProvider.classify(f.input);
  assert.equal(
    output.draft.classification.evidence[0].excerpt,
    "Original extracted lecture text.",
  );
  assert.equal(output.visualPages[1].text, "Synthetic recognized page 2.");
  assert.equal(f.sends(), 1);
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
test("D1: reported usage settles for length-limited or invalid outputs without resending", async (t) => {
  for (const invalid of [
    { finishReason: "length" },
    { content: "PRIVATE_NON_JSON_OUTPUT" },
    { content: JSON.stringify({ ownerId: "PRIVATE_INVALID_OUTPUT" }) },
  ]) {
    const f = await setup(t, invalid);
    const input = await f.input();
    if (invalid.finishReason === "length") {
      const result = await f.pair.draftProvider.classify(input);
      assert.ok(
        result.warnings.some((warning) => warning.includes("输出长度上限")),
      );
      assert.deepEqual(await f.pair.draftProvider.classify(input), result);
    } else {
      await assert.rejects(
        f.pair.draftProvider.classify(input),
        (e) => e.code === "UNSAFE_OUTPUT",
      );
      await assert.rejects(
        f.pair.draftProvider.classify(input),
        (e) => e.code === "UNSAFE_OUTPUT",
      );
    }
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
    assert.equal(
      result.outcome,
      invalid.finishReason === "length" ? "succeeded" : "failed",
    );
    assert.equal(
      result.code,
      invalid.finishReason === "length" ? null : "UNSAFE_OUTPUT",
    );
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

for (const [assisted, background, luna] of [
  [false, false],
  [false, true],
  [true, false],
  [true, true],
  [false, false, true],
  [true, false, true],
])
  test(`D1: ${luna ? "synthetic Luna " : ""}${background ? "accepted background" : "foreground"} native account ${assisted ? "understanding" : "recall"} grades its own real job once; forged actors, altered answers and withdrawn sources refuse before dispatch`, async (t) => {
    const f = await setup(t);
    const h = await stage3Fixture(t, {
      api: f.api,
      runtime: "D1",
      modelMode: "disabled",
    });
    for (const sql of stage3SchemaPlan("0010-owner-material-lifecycle.sql")
      .statements)
      await h.run(sql);
    for (const sql of stage3SchemaPlan("0012-ai-daily-usage.sql").statements)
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
          ...(assisted
            ? {
                mode: "understanding",
                understanding: {
                  question: "SYNTHETIC_SOURCE_ONLY",
                  excerpt: initial.questions[0].sourceText[0].text,
                },
              }
            : {}),
        },
      }),
    );
    const saved = await json(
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
    const materials = f.api.createD1PrivateLearningSource(h.DB, h.storage, {
      materialLifecycle: true,
    });
    let sends = 0,
      keyReads = 0;
    const options = {
      ...f.options,
      externalAccounting: !luna,
      identity: () => identity,
      materials: () => materials,
      async fetch(_url, init) {
        sends++;
        const input = JSON.parse(
          JSON.parse(JSON.parse(init.body).messages[1].content).source,
        );
        return Response.json({
          model: "deepseek-flash",
          choices: [
            {
              finish_reason: "stop",
              message: {
                role: "assistant",
                content: JSON.stringify({
                  schemaVersion: "unnc-private-grade-v1",
                  items: input.answers.map((answer) => ({
                    answerId: answer.answerId,
                    questionId: answer.questionId,
                    verdict: "correct",
                    errorKind: "none",
                    feedback: "SYNTHETIC_ONLY",
                    nextPrompt: assisted
                      ? "What is the synthetic SOURCE marker?"
                      : "SYNTHETIC_ONLY",
                    ...(input.understanding && !input.understanding.checkPrompt
                      ? {
                          understanding: {
                            explanation:
                              "The synthetic marker is literally supplied by this source.",
                            example:
                              "Hypothetical extra marker example, not a quotation.",
                            limitation:
                              "Only the supplied synthetic excerpt is confirmed.",
                          },
                        }
                      : {}),
                    sources: input.source.questions.find(
                      (q) => q.questionId === answer.questionId,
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
        });
      },
    };
    if (luna) {
      const reviewed = await options.root.read(options.approvalId);
      const facts = {
        ...reviewed.evidence,
        provider: "openai",
        settlement: {
          ...reviewed.evidence.settlement,
          peakUncachedInputMicrosPerMillion: 5_000_000,
          peakOutputMicrosPerMillion: 6_000_000,
        },
      };
      const syntheticResponse = options.fetch;
      options.syntheticLuna = {
        evidence: facts,
        fxRevision: "synthetic-fx-v1",
        syntheticCnyMicrosPerUsd: 7_000_000,
        transport: async (body) => {
          const value = await (
            await syntheticResponse("unused", { body })
          ).json();
          value.model = "gpt-6-luna";
          value.choices[0].index = 0;
          value.choices[0].message.refusal = null;
          return Response.json(value);
        },
      };
    }
    await seedReviewedPool({ ...h, api: f.api }, options);
    const pair = await f.api.createProductionModelDomainPorts(
      {
        DB: h.DB,
        MODEL_PROVIDER: luna ? "openai" : undefined,
        get GRADER_API_KEY() {
          keyReads++;
          return "SYNTHETIC_ONLY";
        },
      },
      options,
    );
    const bob = await identity.resolve(
      await h.request(BOB, "/learning/history"),
    );
    let input;
    const service = new f.api.PrivateLearningService({
      identity,
      materials,
      repository: new f.api.D1LearningRepository(h.DB),
      commitGuard: f.api.createD1LearningCommitGuard(h.DB, identity, {
        materialLifecycle: true,
      }),
      model: {
        enabled: true,
        async grade(request, signal, authorize) {
          input = request;
          for (const attemptedActor of [
            bob,
            { ...actor, role: "administrator" },
          ])
            await assert.rejects(
              pair.learningModel.grade(
                { ...request, actor: attemptedActor },
                signal,
                authorize,
              ),
              (e) => e.code === "FORBIDDEN",
            );
          if (request.understanding) {
            const changedContext = {
              ...request,
              understanding: {
                ...request.understanding,
                question: "ALTERED_HELP",
              },
            };
            changedContext.requestHash =
              await f.api.learningModelHash(changedContext);
            await assert.rejects(
              pair.learningModel.grade(changedContext, signal, authorize),
              (e) => e.code === "FORBIDDEN",
            );
          }
          const altered = {
            ...request,
            answers: request.answers.map((a) => ({ ...a, text: "ALTERED" })),
          };
          await assert.rejects(
            pair.learningModel.grade(altered, signal, authorize),
            (e) => e.code === "INVALID_INPUT",
          );
          // Withdraw the actual owner source, rather than the retired shared
          // proof store. Restore the exact original JSON before the valid send.
          const receipts = (
            await h.DB.prepare(
              "SELECT receipt_id,payload FROM material_upload_receipts WHERE owner_id=? AND version_id=? AND revoked_at IS NULL",
            )
              .bind(actor.accountId, source.materialVersionId)
              .all()
          ).results;
          assert.equal(receipts.length, 1);
          const revokedAt = new Date().toISOString();
          await h.DB.batch(
            receipts.map((receipt) =>
              h.DB.prepare(
                "UPDATE material_upload_receipts SET revoked_at=?,payload=json_set(payload,'$.revokedAt',?) WHERE receipt_id=?",
              ).bind(revokedAt, revokedAt, receipt.receipt_id),
            ),
          );
          await assert.rejects(
            pair.learningModel.grade(request, signal, authorize),
            (e) => ["SOURCE_UNAVAILABLE", "FORBIDDEN"].includes(e.code),
          );
          await h.DB.batch(
            receipts.map((receipt) =>
              h.DB.prepare(
                "UPDATE material_upload_receipts SET revoked_at=NULL,payload=? WHERE receipt_id=?",
              ).bind(receipt.payload, receipt.receipt_id),
            ),
          );
          assert.equal(keyReads, 0);
          assert.equal(sends, 0);
          assert.equal(
            await h.DB.prepare(
              "SELECT COUNT(*) n FROM private_learning_model_calls",
            ).first("n"),
            0,
          );
          return pair.learningModel.grade(request, signal, authorize);
        },
      },
    });
    const gradeInput = {
      operationId: crypto.randomUUID(),
      sessionId: opened.receipt.sessionId,
      expectedRevision: saved.receipt.revision,
    };
    const queued = await service.requestGrade(actor, gradeInput);
    const executor = background
      ? await f.api.acceptedLearningPrincipal(
          h.DB,
          queued.sessionId,
          queued.operationId,
        )
      : actor;
    assert.ok(executor);
    await service.executeGrade(executor, queued.sessionId, queued.operationId);
    const session = await service.readSession(actor, queued.sessionId);
    assert.equal(
      session.answers[0].grade.verdict,
      assisted ? "incorrect" : "correct",
    );
    if (assisted) {
      assert.ok(session.answers[0].grade.understanding);
      assert.equal(
        session.understanding.checkPrompt,
        "What is the synthetic SOURCE marker?",
      );
      assert.equal(session.answers[0].grade.report, undefined);
    }
    assert.equal(session.job.state, "complete");
    if (!luna) {
      const receipt = await service.readOperationReceipt(
        actor,
        "grade",
        gradeInput.operationId,
      );
      assert.deepEqual(await service.readGradeDelivery(actor, receipt), {
        delivery: "answered",
        accounting: "external",
        questions: 1,
      });
      assert.deepEqual(
        await service.readGradeDelivery(actor, {
          ...receipt,
          operationId: crypto.randomUUID(),
        }),
        { delivery: "unknown", accounting: "unknown", questions: null },
      );
    }
    assert.deepEqual(await service.requestGrade(actor, gradeInput), queued);
    await service.executeGrade(actor, queued.sessionId, queued.operationId);
    assert.equal(keyReads, luna ? 0 : 1);
    assert.equal(sends, 1);
    const remaining = await new f.api.D1DailyUsage(h.DB).remaining(
      `native:${ALICE}`,
    );
    assert.equal(remaining.questions, 99);
    assert.equal(
      (await new f.api.D1DailyUsage(h.DB).remaining(`native:${BOB}`)).questions,
      100,
    );
    const ledger = await h.DB.prepare(
      "SELECT state,payload FROM private_learning_model_calls WHERE attempt_id=?",
    )
      .bind(input.attemptId)
      .first();
    assert.equal(ledger.state, "complete");
    assert.equal(JSON.parse(ledger.payload).result.billing, "reported");
    assert.equal(
      await h.DB.prepare("SELECT COUNT(*) n FROM cloud_reviews").first("n"),
      0,
    );
    await h.run("DELETE FROM auth_sessions WHERE user_id=?", ALICE);
    await assert.rejects(
      pair.learningModel.grade(input, undefined, async () => {}),
      (e) => ["AUTH_REQUIRED", "FORBIDDEN"].includes(e.code),
    );
    assert.equal(sends, 1);
    assert.equal(keyReads, luna ? 0 : 1);
  });

for (const boundary of [
  "2026-10-16T15:59:59.500Z",
  "2026-10-31T15:59:59.500Z",
  "2026-11-03T15:59:59.500Z",
]) {
  for (const phase of [
    "after_ledger",
    "before_fetch",
    "fetch_started",
    "after_ledger_proof_lost",
  ]) {
    test(`D1 configured executor ${boundary} ${phase}: refund proven zero-send once, preserve an uncertain actual fetch`, async (t) => {
      // Ledger.begin also reads Date directly; keep it on the same controlled
      // clock as the injected runtime instead of expiring this fixed fixture.
      t.mock.timers.enable({ apis: ["Date"], now: Date.parse(boundary) });
      const f = await setup(t);
      const quotaExpiry = boundary === "2026-11-03T15:59:59.500Z";
      if (quotaExpiry) {
        const nativePrepare = f.DB.prepare.bind(f.DB);
        f.DB.prepare = (sql) =>
          nativePrepare(
            sql.replaceAll("unixepoch('now')", `unixepoch('${boundary}')`),
          );
      }
      const input = await f.input();
      let clock = Date.parse(boundary),
        sends = 0,
        proofAttempts = 0,
        crossed = false;
      const uncertain = ["fetch_started", "after_ledger_proof_lost"].includes(
        phase,
      );
      const reservedAt = clock;
      const oldDay = new Date(reservedAt + 8 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10);
      const oldLedger = new f.api.D1DailyUsage(f.DB, {
        now: () => new Date(reservedAt),
      });
      const beforeRemaining = await oldLedger.remaining(`native:${ALICE}`);
      assert.equal(beforeRemaining.day, oldDay);
      assert.deepEqual((await f.pool()).reservations, []);
      await f.alter(input, (record) => {
        record.workDeadline = new Date(clock + 60000).toISOString();
        record.status.retentionUntil = new Date(clock + 86400000).toISOString();
      });
      const cross = () => {
        if (!crossed) {
          clock += 1000;
          t.mock.timers.setTime(clock);
          crossed = true;
        }
      };
      // Instrument actual D1 row reads; all SQL still executes in Miniflare.
      const prepare = f.DB.prepare.bind(f.DB);
      if (phase.startsWith("after_ledger")) {
        const watch = (statement) =>
          new Proxy(statement, {
            get(target, property) {
              if (property === "bind")
                return (...values) => watch(target.bind(...values));
              if (property === "first")
                return async (...args) => {
                  const row = await target.first(...args);
                  if (row?.state === "sent") cross();
                  return row;
                };
              const member = Reflect.get(target, property);
              return typeof member === "function"
                ? member.bind(target)
                : member;
            },
          });
        f.DB.prepare = (sql) => {
          if (
            phase === "after_ledger_proof_lost" &&
            sql.startsWith(
              "UPDATE ai_daily_usage SET state='reserved',sent_at=NULL",
            )
          ) {
            proofAttempts++;
            throw Error("SYNTHETIC_PROOF_STORAGE_UNAVAILABLE");
          }
          return sql.startsWith("SELECT *,attempt_id AS")
            ? watch(prepare(sql))
            : prepare(sql);
        };
      }
      const pair = await f.api.createProductionModelDomainPorts(
        {
          DB: f.DB,
          get GRADER_API_KEY() {
            if (phase === "before_fetch") cross();
            return "SYNTHETIC_ONLY";
          },
        },
        {
          ...f.options,
          configured: true,
          templates: f.api.managedProductionModelTemplates(),
          policy: f.api.RUNTIME_PLATFORM_BUDGET_POLICY,
          now: () => clock,
          async fetch() {
            sends++;
            cross();
            throw Error("SYNTHETIC_RESPONSE_LOST");
          },
        },
      );
      await assert.rejects(pair.draftProvider.classify(input), (error) =>
        uncertain
          ? error.code === "UNAVAILABLE"
          : error.name === "ModelNotSentError",
      );
      assert.equal(crossed, true);
      assert.equal(proofAttempts, phase === "after_ledger_proof_lost" ? 1 : 0);
      assert.equal(sends, phase === "fetch_started" ? 1 : 0);
      const usage = await f.DB.prepare(
        "SELECT attempt_id,day,state,sent_at,reserved_cost_micros,charged_cost_micros FROM ai_daily_usage WHERE state!='imported'",
      ).first();
      assert.equal(usage.state, uncertain ? "unknown" : "not_sent");
      assert.equal(usage.sent_at === null, !uncertain);
      assert.equal(usage.day, oldDay);
      assert.equal(usage.reserved_cost_micros, 0);
      assert.equal(usage.charged_cost_micros, uncertain ? null : 0);
      const pool = await f.pool();
      assert.equal(pool.reservations.length, 1);
      assert.equal(pool.reservations[0].attemptId, usage.attempt_id);
      assert.equal(
        pool.reservations[0].reservedCostMicros,
        usage.reserved_cost_micros,
      );
      assert.equal(
        pool.reservations[0].state,
        uncertain ? "unknown" : "not_sent",
      );
      assert.equal(
        pool.reservations[0].chargedCostMicros,
        uncertain ? undefined : 0,
      );
      // Query the production money accounting at the original day, rather
      // than mistaking the new day's empty allowance for a released reserve.
      const oldRemaining = await oldLedger.remaining(`native:${ALICE}`);
      const held = uncertain ? usage.reserved_cost_micros : 0;
      assert.equal(oldRemaining.day, oldDay);
      assert.equal(
        oldRemaining.dailyCostMicros,
        beforeRemaining.dailyCostMicros - held,
      );
      assert.equal(
        oldRemaining.monthlyCostMicros,
        beforeRemaining.monthlyCostMicros - held,
      );
      const call = await f.DB.prepare(
        "SELECT state,payload FROM material_model_calls",
      ).first();
      assert.equal(
        JSON.parse(call.payload).billing,
        uncertain ? "unknown" : "not_sent",
      );
      const nextLedger = new f.api.D1DailyUsage(f.DB, {
        now: () => new Date(clock),
      });
      const beforeReplay = await nextLedger.remaining(`native:${ALICE}`);
      // The current fixed quota window expires at Beijing midnight.
      assert.notEqual(beforeReplay.day, oldDay);
      await assert.rejects(pair.draftProvider.classify(input), (error) =>
        uncertain
          ? error.code === "UNAVAILABLE"
          : error.name === "ModelNotSentError",
      );
      assert.equal(sends, phase === "fetch_started" ? 1 : 0);
      assert.equal(proofAttempts, phase === "after_ledger_proof_lost" ? 1 : 0);
      const replay = await f.DB.prepare(
        "SELECT attempt_id,day,state,sent_at,reserved_cost_micros,charged_cost_micros FROM ai_daily_usage WHERE state!='imported'",
      ).first();
      assert.deepEqual(replay, usage);
      assert.deepEqual(await f.pool(), pool);
      assert.deepEqual(
        await nextLedger.remaining(`native:${ALICE}`),
        beforeReplay,
      );
      assert.deepEqual(
        await oldLedger.remaining(`native:${ALICE}`),
        oldRemaining,
      );
    });
  }
}

for (const dimension of [1800, 2700])
  test(`D1: ${dimension}px large image preview is bound to the verified owner original and sent only once`, async (t) => {
    const { default: sharp } = await import("sharp"),
      f = await setup(t),
      input = await f.input();
    const originalBytes = await sharp({
      create: {
        width: dimension,
        height: dimension,
        channels: 3,
        background: "white",
      },
    })
      .png({ compressionLevel: 0 })
      .toBuffer();
    assert.ok(originalBytes.length > 8 * 1024 * 1024);
    const originalSha = Buffer.from(
      await crypto.subtle.digest("SHA-256", originalBytes),
    ).toString("hex");
    const preview = await sharp({
      create: { width: 1, height: 1, channels: 3, background: "white" },
    })
      .jpeg()
      .toBuffer();
    input.document = {
      mediaType: "image/png",
      sourceUnit: "image",
      unitCount: 1,
    };
    input.extractedPages = [{ page: 1, unit: "image", text: "" }];
    await f.alter(input, (r) => {
      r.filename = "synthetic.png";
      r.byteLength = originalBytes.length;
      r.original.serverSha256 = originalSha;
      r.pages = input.extractedPages;
      r.status.document = input.document;
      r.status.receipt.serverSha256 = originalSha;
      r.status.receipt.byteLength = originalBytes.length;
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
    original.mediaType = "image/png";
    await f.run(
      "UPDATE material_originals SET payload=? WHERE original_id=?",
      JSON.stringify(original),
      record.original.originalId,
    );
    let stored = originalBytes,
      version = "synthetic-version",
      sends = 0,
      previews = 0;
    const bucket = {
      async head(key) {
        assert.equal(key, record.original.privateStorageKey);
        return { size: stored.length, version };
      },
      async get(key, options) {
        assert.equal(key, record.original.privateStorageKey);
        const part = options?.range
          ? stored.subarray(
              options.range.offset,
              options.range.offset + options.range.length,
            )
          : stored;
        return {
          size: stored.length,
          version,
          body: new ReadableStream({
            start(c) {
              c.enqueue(part);
              c.close();
            },
          }),
        };
      },
    };
    const namespace = {
      idFromName(name) {
        assert.equal(name, "large-image-parser-v1");
        return name;
      },
      get() {
        return {
          async fetch(request) {
            previews++;
            const bytes = new Uint8Array(await request.arrayBuffer());
            assert.equal(
              Buffer.from(
                await crypto.subtle.digest("SHA-256", bytes),
              ).toString("hex"),
              originalSha,
            );
            return Response.json({
              format: "unnc-large-image-v1",
              sha256: originalSha,
              kind: "png",
              preview: {
                inspection: {
                  mediaType: "image/png",
                  byteLength: originalBytes.length,
                  width: dimension,
                  height: dimension,
                },
                mediaType: "image/jpeg",
                width: 1,
                height: 1,
                base64: preview.toString("base64"),
              },
            });
          },
        };
      },
    };
    const visualPages = [
        { page: 1, unit: "image", text: "Synthetic recognized text." },
      ],
      value = draft({ ...input, extractedPages: visualPages });
    value.classification.evidence.forEach((item) => (item.unit = "image"));
    value.tasks.forEach((task) =>
      task.evidence.forEach((item) => (item.unit = "image")),
    );
    const policy = { ...f.options.policy, maxInputBytes: 11444908 };
    await seedReviewedPool(f, { policy });
    const pair = await f.api.createProductionModelDomainPorts(
      {
        ...f.env,
        MATERIAL_ORIGINALS: bucket,
        LARGE_UPLOADS_ENABLED: "true",
        LARGE_IMAGE_UPLOADS_ENABLED: "true",
        LARGE_IMAGE_CONTAINER: namespace,
      },
      {
        ...f.options,
        policy,
        ...(dimension === 2700
          ? {
              largeImageRangeRenderer: {
                async render(source, filename, signal) {
                  assert.equal(filename, "synthetic.png");
                  assert.equal(signal.aborted, false);
                  previews++;
                  const chunks = [];
                  for (
                    let offset = 0;
                    offset < source.byteLength;
                    offset += 1024 * 1024
                  )
                    chunks.push(
                      Buffer.from(
                        await source.read(
                          offset,
                          Math.min(1024 * 1024, source.byteLength - offset),
                        ),
                      ),
                    );
                  assert.equal(
                    Buffer.from(
                      await crypto.subtle.digest(
                        "SHA-256",
                        Buffer.concat(chunks),
                      ),
                    ).toString("hex"),
                    originalSha,
                  );
                  return {
                    sourceMediaType: "image/png",
                    mediaType: "image/jpeg",
                    bytes: new Uint8Array(preview),
                    sha256: Buffer.from(
                      await crypto.subtle.digest("SHA-256", preview),
                    ).toString("hex"),
                  };
                },
              },
            }
          : {}),
        fetch: async (_url, init) => {
          sends++;
          const wire = JSON.parse(init.body);
          assert.equal(
            wire.messages[1].content[1].image_url.url,
            `data:image/jpeg;base64,${preview.toString("base64")}`,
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
      },
    );
    const old = globalThis.FixedLengthStream;
    globalThis.FixedLengthStream = class extends TransformStream {
      constructor() {
        super();
      }
    };
    try {
      assert.deepEqual(await pair.draftProvider.classify(input), {
        visualPages,
        draft: value,
      });
      assert.deepEqual(await pair.draftProvider.classify(input), {
        visualPages,
        draft: value,
      });
      assert.equal(sends, 1);
      assert.ok(previews >= 1);
      // R2 issues a new immutable version for replaced bytes.
      version = "synthetic-replaced";
      stored = Buffer.from(originalBytes);
      stored[stored.length - 1] ^= 1;
      await assert.rejects(
        pair.draftProvider.classify(input),
        (error) => error.code === "FORBIDDEN",
      );
      assert.equal(sends, 1);
    } finally {
      globalThis.FixedLengthStream = old;
    }
  });

test("D1: large scanned PDF model request binds generated page hash and replays once", async (t) => {
  const { default: sharp } = await import("sharp"),
    f = await setup(t),
    input = await f.input();
  const bytes = Buffer.alloc(20 * 1024 * 1024 + 1, 71),
    sourceSha = Buffer.from(
      await crypto.subtle.digest("SHA-256", bytes),
    ).toString("hex");
  const preview = await sharp({
    create: { width: 1, height: 1, channels: 3, background: "white" },
  })
    .jpeg()
    .toBuffer();
  const previewSha = Buffer.from(
    await crypto.subtle.digest("SHA-256", preview),
  ).toString("hex");
  input.document = {
    mediaType: "application/pdf",
    sourceUnit: "page",
    unitCount: 1,
    visualPageCount: 1,
  };
  input.extractedPages = [{ page: 1, unit: "page", text: "" }];
  await f.alter(input, (record) => {
    record.filename = "synthetic.pdf";
    record.byteLength = bytes.length;
    record.original.serverSha256 = sourceSha;
    record.pages = input.extractedPages;
    record.status.document = input.document;
    record.status.receipt.serverSha256 = sourceSha;
    record.status.receipt.byteLength = bytes.length;
    record.derivedLargePdfVisual = true;
    record.images = [
      {
        sha256: previewSha,
        byteLength: preview.length,
        mediaType: "image/jpeg",
      },
    ];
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
  original.mediaType = "application/pdf";
  await f.run(
    "UPDATE material_originals SET payload=? WHERE original_id=?",
    JSON.stringify(original),
    record.original.originalId,
  );
  const bucket = {
    async head(key) {
      assert.equal(key, record.original.privateStorageKey);
      return { size: bytes.length, version: "synthetic-version" };
    },
    async get(key, options) {
      assert.equal(key, record.original.privateStorageKey);
      const part = options?.range
        ? bytes.subarray(
            options.range.offset,
            options.range.offset + options.range.length,
          )
        : bytes;
      return {
        size: bytes.length,
        version: "synthetic-version",
        body: new ReadableStream({
          start(c) {
            c.enqueue(part);
            c.close();
          },
        }),
      };
    },
  };
  let renders = 0,
    sends = 0;
  const namespace = {
    idFromName(name) {
      assert.equal(name, "large-pdf-parser-v1");
      return name;
    },
    get() {
      return {
        async fetch(request) {
          renders++;
          const source = new Uint8Array(await request.arrayBuffer());
          assert.equal(
            Buffer.from(await crypto.subtle.digest("SHA-256", source)).toString(
              "hex",
            ),
            sourceSha,
          );
          return Response.json({
            format: "unnc-large-pdf-v1",
            sha256: sourceSha,
            pages: [{ page: 1, text: "" }],
            visuals: [
              {
                page: 1,
                mediaType: "image/jpeg",
                base64: preview.toString("base64"),
              },
            ],
          });
        },
      };
    },
  };
  const visualPages = [
      { page: 1, unit: "page", text: "Synthetic recognized text." },
    ],
    value = draft({ ...input, extractedPages: visualPages });
  const policy = { ...f.options.policy, maxInputBytes: 11444908 };
  await seedReviewedPool(f, { policy });
  const pair = await f.api.createProductionModelDomainPorts(
    {
      ...f.env,
      MATERIAL_ORIGINALS: bucket,
      LARGE_UPLOADS_ENABLED: "true",
      LARGE_PDF_CONTAINER: namespace,
    },
    {
      ...f.options,
      policy,
      fetch: async (_url, init) => {
        sends++;
        const wire = JSON.parse(init.body);
        assert.match(wire.messages[1].content[0].text, /Stop immediately after the final closing brace/);
        assert.equal(
          wire.messages[1].content[1].image_url.url,
          `data:image/jpeg;base64,${preview.toString("base64")}`,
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
    },
  );
  const old = globalThis.FixedLengthStream;
  globalThis.FixedLengthStream = class extends TransformStream {
    constructor() {
      super();
    }
  };
  try {
    assert.deepEqual(await pair.draftProvider.classify(input), {
      visualPages,
      draft: value,
    });
    assert.deepEqual(await pair.draftProvider.classify(input), {
      visualPages,
      draft: value,
    });
    assert.equal(sends, 1);
    assert.ok(renders >= 1);
    await f.alter(input, (next) => {
      next.images[0].sha256 = "a".repeat(64);
    });
    await assert.rejects(
      pair.draftProvider.classify(input),
      (error) => error.code === "FORBIDDEN",
    );
    assert.equal(sends, 1);
  } finally {
    globalThis.FixedLengthStream = old;
  }
});

test("D1: prepared mixed PDF batch uses stored visuals and immutable version without rereading original", async (t) => {
  const { default: sharp } = await import("sharp"),
    f = await setup(t),
    input = await f.input();
  const preview = await sharp({
    create: { width: 1, height: 1, channels: 3, background: "white" },
  })
    .jpeg()
    .toBuffer();
  const digest = Buffer.from(
    await crypto.subtle.digest("SHA-256", preview),
  ).toString("hex");
  const pages = [
    { page: 1, unit: "page", text: "Synthetic source text." },
    { page: 2, unit: "page", text: "" },
  ];
  const sourceSha = "c".repeat(64),
    bytes = 100_000_000;
  input.document = {
    mediaType: "application/pdf",
    sourceUnit: "page",
    unitCount: 2,
    visualPageCount: 2,
  };
  await f.alter(input, (record) => {
    record.filename = "mixed.pdf";
    record.byteLength = bytes;
    record.original.serverSha256 = sourceSha;
    record.pages = pages;
    record.status.document = input.document;
    record.status.receipt.serverSha256 = sourceSha;
    record.status.receipt.byteLength = bytes;
    record.images = pages.map(() => ({
      sha256: digest,
      byteLength: preview.length,
      mediaType: "image/jpeg",
    }));
    record.largePdfPreparation = {
      version: 1,
      originalSha256: sourceSha,
      originalVersion: "verified-v1",
      sourceHash: "pending",
      state: "ready",
      images: pages.map(({ page }) => ({
        page,
        sha256: digest,
        byteLength: preview.length,
        mediaType: "image/jpeg",
        artifactId: crypto.randomUUID(),
        privateRef: `visual/${record.ownerId}/${input.intakeId}/continuation/${page}-${digest}`,
      })),
    };
  });
  let record = JSON.parse(
    (
      await f.DB.prepare(
        "SELECT payload FROM material_intakes WHERE intake_id=?",
      )
        .bind(input.intakeId)
        .first()
    ).payload,
  );
  record.largePdfPreparation.sourceHash = await f.api.requestHash(pages);
  const parent = input.operationId;
  record.visualBatches = await f.api.planPreparedLargePdf(
    record,
    parent,
    record.status.revision,
  );
  await f.run(
    "UPDATE material_intakes SET payload=? WHERE intake_id=?",
    JSON.stringify(record),
    input.intakeId,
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
  original.mediaType = "application/pdf";
  await f.run(
    "UPDATE material_originals SET payload=? WHERE original_id=?",
    JSON.stringify(original),
    record.original.originalId,
  );
  input.operationId = record.visualBatches.batches[0].operationId;
  input.visualBatch = { parentOperationId: parent, index: 0 };
  input.extractedPages = pages;
  let originalReads = 0,
    sends = 0,
    version = "verified-v1";
  const bucket = {
    async head(key) {
      assert.equal(key, record.original.privateStorageKey);
      return { size: bytes, version };
    },
    async get(key) {
      if (key === record.original.privateStorageKey) {
        originalReads++;
        throw Error("original must not be reread");
      }
      assert.ok(
        record.largePdfPreparation.images.some(
          (item) => item.privateRef === key,
        ),
      );
      return {
        size: preview.length,
        async arrayBuffer() {
          return Uint8Array.from(preview).buffer;
        },
      };
    },
  };
  const recognized = [
    { page: 1, unit: "page", text: "Synthetic source text." },
    { page: 2, unit: "page", text: "Synthetic recognized scan." },
  ];
  const value = draft({ ...input, extractedPages: recognized });
  const policy = { ...f.options.policy, maxInputBytes: 11444908 };
  await seedReviewedPool(f, { policy });
  let separateOriginalReads = 0,
    joinedReads = 0;
  const prepare = f.DB.prepare.bind(f.DB);
  f.DB.prepare = (sql) => {
    if (/SELECT payload FROM material_originals WHERE original_id=/i.test(sql))
      separateOriginalReads++;
    if (/material_intakes/i.test(sql) && /material_originals/i.test(sql))
      joinedReads++;
    return prepare(sql);
  };
  const pair = await f.api.createProductionModelDomainPorts(
    { ...f.env, MATERIAL_ORIGINALS: bucket, LARGE_UPLOADS_ENABLED: "true" },
    {
      ...f.options,
      policy,
      async fetch(_url, init) {
        sends++;
        const wire = JSON.parse(init.body);
        assert.equal(
          wire.messages[1].content.filter((item) => item.type === "image_url")
            .length,
          2,
        );
        return Response.json({
          model: "deepseek-flash",
          choices: [
            {
              finish_reason: "stop",
              message: {
                role: "assistant",
                content: JSON.stringify({
                  visualPages: recognized,
                  draft: value,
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
    },
  );
  assert.deepEqual(await pair.draftProvider.classify(input), {
    visualPages: recognized,
    draft: value,
  });
  assert.deepEqual(await pair.draftProvider.classify(input), {
    visualPages: recognized,
    draft: value,
  });
  assert.equal(sends, 1);
  assert.equal(originalReads, 0);
  version = "replaced";
  await assert.rejects(
    pair.draftProvider.classify(input),
    (error) => error.code === "FORBIDDEN",
  );
  assert.equal(sends, 1);
  assert.equal(originalReads, 0);
  t.diagnostic(
    `original metadata: ${separateOriginalReads} separate, ${joinedReads} joined`,
  );
  assert.equal(separateOriginalReads, 0);
  assert.ok(joinedReads >= 3);
  version = "verified-v1";
  await f.run(
    "UPDATE material_originals SET payload=? WHERE original_id=?",
    JSON.stringify({
      ...original,
      original: { ...original.original, serverSha256: "d".repeat(64) },
    }),
    record.original.originalId,
  );
  await assert.rejects(
    pair.draftProvider.classify(input),
    (error) => error.code === "FORBIDDEN",
  );
  assert.equal(sends, 1);
});

test("D1: parallel users retain billing and isolation through large PDF rebind and recovery", async (t) => {
  const emptyScan = process.env.INTAKE_SYNTHETIC_EMPTY_SCAN === "1";
  const slowPreflight = process.env.INTAKE_SYNTHETIC_SLOW_PREFLIGHT === "1";
  const { mixedPdfPages } = await import("./fixtures/synthetic-large-pdf.mjs");
  const { createLargePdfServer } =
    await import("../services/large-pdf/server.mjs");
  const fs = await import("node:fs");
  const f = await setup(t);
  let clockOffset = 0;
  if (slowPreflight) {
    const originalPrepare = f.DB.prepare.bind(f.DB);
    f.DB.prepare = (sql) => {
      const statement = originalPrepare(sql);
      if (
        !sql.startsWith(
          "SELECT payload FROM material_model_calls WHERE attempt_id=? AND intake_id=? AND state='pending'",
        )
      )
        return statement;
      return new Proxy(statement, {
        get(target, property) {
          if (property === "bind")
            return (...args) => {
              const bound = target.bind(...args);
              return new Proxy(bound, {
                get(obj, key) {
                  if (key === "first")
                    return async (...params) => {
                      const result = await obj.first(...params);
                      if (result) clockOffset = 31000;
                      return result;
                    };
                  const value = obj[key];
                  return typeof value === "function" ? value.bind(obj) : value;
                },
              });
            };
          const value = target[property];
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    };
  }
  await f.run(
    "INSERT INTO task_sync_state(id,payload) VALUES('site:maintenance',?)",
    JSON.stringify({ enabled: true }),
  );
  await f.api.installDispatchFence(f.DB);
  assert.equal(await f.api.verifiedDispatchFence(f.DB), true);
  await f.run("DELETE FROM task_sync_state WHERE id='site:maintenance'");
  for (const statement of fs
    .readFileSync(
      new URL(
        "../cloud/migrations/stage2-drafts/0024-large-upload.sql",
        import.meta.url,
      ),
      "utf8",
    )
    .replace(/^--.*$/gm, "")
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean))
    await f.run(statement);
  const form = new FormData(),
    uploadOperationId = crypto.randomUUID();
  for (const [key, value] of Object.entries({
    contractVersion: "unnc-stage2-v1",
    operationId: uploadOperationId,
    filename: "source.pdf",
    processingMode: "automatic",
    courseId: "11111111-1111-4111-8111-111111111111",
    generateExercises: "true",
    reviewBeforeArchive: "true",
  }))
    form.set(key, value);
  const course = JSON.parse(
    (await f.DB.prepare("SELECT payload FROM course_catalog").first()).payload,
  );
  form.set("courseId", course.courseId);
  form.set("file", new Blob([textPdf()]), "source.pdf");
  const upload = await f.call(ALICE, "/intake/upload", {
    method: "POST",
    form,
  });
  assert.equal(upload.status, 200, await upload.clone().text());
  const { intakeId } = await upload.json();
  const otherForm = new FormData();
  for (const [key, value] of Object.entries({
    contractVersion: "unnc-stage2-v1",
    operationId: crypto.randomUUID(),
    filename: "other.pdf",
    processingMode: "automatic",
    courseId: course.courseId,
    generateExercises: "true",
    reviewBeforeArchive: "true",
  }))
    otherForm.set(key, value);
  otherForm.set(
    "file",
    new Blob([textPdf("Second account synthetic source.")]),
    "other.pdf",
  );
  const otherUpload = await f.call(BOB, "/intake/upload", {
    method: "POST",
    form: otherForm,
  });
  assert.equal(otherUpload.status, 200, await otherUpload.clone().text());
  const otherIntakeId = (await otherUpload.json()).intakeId;
  const body = mixedPdfPages(10, 21 * 1024 * 1024, true, emptyScan),
    sourceSha = Buffer.from(
      await crypto.subtle.digest("SHA-256", body),
    ).toString("hex");
  const row = await f.DB.prepare(
      "SELECT payload FROM material_intakes WHERE intake_id=?",
    )
      .bind(intakeId)
      .first(),
    record = JSON.parse(row.payload);
  record.filename = "mixed.pdf";
  record.byteLength = body.length;
  record.original.serverSha256 = sourceSha;
  record.original.privateStorageKey = `original/large/${record.ownerId}/${record.original.originalId}`;
  record.autoProcess.sourceSha256 = sourceSha;
  const uploadHash = await f.api.requestHash({
    contractVersion: "unnc-stage2-v1",
    operationId: uploadOperationId,
    filename: record.filename,
    serverSha256: sourceSha,
    byteLength: body.length,
    autoProcess: {
      courseId: course.courseId,
      generateExercises: true,
      reviewBeforeArchive: true,
    },
  });
  record.autoProcess.uploadRequestHash = uploadHash;
  await f.run(
    "UPDATE material_intakes SET payload=? WHERE intake_id=?",
    JSON.stringify(record),
    intakeId,
  );
  await f.run(
    "UPDATE material_intake_operations SET request_hash=? WHERE actor_id=? AND operation_id=?",
    uploadHash,
    ALICE,
    uploadOperationId,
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
  original.mediaType = "application/pdf";
  await f.run(
    "UPDATE material_originals SET payload=? WHERE original_id=?",
    JSON.stringify(original),
    record.original.originalId,
  );
  let originalReads = 0,
    sends = 0,
    version = "fixture-v1";
  const storage = f.storage;
  const bucket = {
    async head(key) {
      if (key === record.original.privateStorageKey)
        return { size: body.length, version };
      return null;
    },
    async get(key, options) {
      if (key === record.original.privateStorageKey) {
        originalReads++;
        const part = options?.range
          ? body.subarray(
              options.range.offset,
              options.range.offset + options.range.length,
            )
          : body;
        return {
          size: body.length,
          version,
          body: new ReadableStream({
            start(controller) {
              controller.enqueue(part);
              controller.close();
            },
          }),
        };
      }
      const bytes = f.objects.get(key);
      return bytes
        ? {
            size: bytes.length,
            async arrayBuffer() {
              return Uint8Array.from(bytes).buffer;
            },
          }
        : null;
    },
  };
  const server = createLargePdfServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const inspected = await fetch(
    `http://127.0.0.1:${server.address().port}/parse`,
    {
      method: "POST",
      headers: {
        "Content-Length": String(body.length),
        "X-Source-Sha256": sourceSha,
      },
      body,
    },
  );
  assert.equal(inspected.status, 200);
  assert.equal((await inspected.json()).hasImageObjects, false);
  const fetcher = {
    fetch: (request) =>
      fetch(
        `http://127.0.0.1:${server.address().port}${new URL(request.url).pathname}`,
        {
          method: "POST",
          headers: request.headers,
          body: request.body,
          duplex: "half",
          signal: request.signal,
        },
      ),
  };
  const policy = {
    ...f.options.policy,
    intakeIds: [intakeId, otherIntakeId],
    maxInputBytes: 11444908,
  };
  await seedReviewedPool(f, { policy });
  let firstAlice = false,
    firstBob = false,
    releaseBoth;
  const bothInFlight = new Promise((resolve) => {
    releaseBoth = resolve;
  });
  const sentByOwner = new Map();
  const pair = await f.api.createProductionModelDomainPorts(
    { ...f.env, MATERIAL_ORIGINALS: bucket, LARGE_UPLOADS_ENABLED: "true" },
    {
      ...f.options,
      ...(slowPreflight ? { now: () => Date.now() + clockOffset } : {}),
      policy,
      async fetch(_url, init) {
        sends++;
        const wire = JSON.parse(init.body),
          message = wire.messages[1].content;
        const input = JSON.parse(
          JSON.parse(
            (Array.isArray(message) ? message[0].text : message).split("\n")[0],
          ).source.split("\n")[0],
        );
        assert.ok([intakeId, otherIntakeId].includes(input.intakeId));
        sentByOwner.set(
          input.intakeId,
          (sentByOwner.get(input.intakeId) ?? 0) + 1,
        );
        if (input.intakeId === intakeId) firstAlice = true;
        if (input.intakeId === otherIntakeId) firstBob = true;
        if (firstAlice && firstBob) releaseBoth();
        await Promise.race([
          bothInFlight,
          new Promise((_, reject) => {
            const timer = setTimeout(
              () => reject(Error("two user model calls did not overlap")),
              30000,
            );
            timer.unref();
          }),
        ]);
        const visualPages = input.extractedPages.map((page) => ({
          page: page.page,
          unit: "page",
          text:
            emptyScan && input.intakeId === intakeId
              ? ""
              : page.text.trim() || `Synthetic scan page ${page.page}`,
        }));
        const first = visualPages[0],
          value = {
            schemaVersion: "unnc-stage2-v1",
            classification: {
              courseId: course.courseId,
              academicYear: course.academicYear,
              term: course.term,
              officialWeek: null,
              materialType: "lecture",
              title: "Synthetic mixed PDF",
              confidence: "high",
              evidence: [
                { page: first.page, unit: "page", excerpt: first.text },
              ],
            },
            tasks: [],
            warnings: [],
            recallQuestions: [
              {
                prompt: `What is on page ${first.page}?`,
                sources: [
                  { page: first.page, unit: "page", excerpt: first.text },
                ],
              },
            ],
          };
        return Response.json({
          model: "deepseek-flash",
          choices: [
            {
              finish_reason: "stop",
              message: {
                role: "assistant",
                content: JSON.stringify(
                  Array.isArray(message)
                    ? { visualPages, draft: value }
                    : value,
                ),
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
  let lostReply = false;
  const wrapper = {
    provider: pair.draftProvider.provider,
    mode: "approved_live",
    async classify(input) {
      const result = await pair.draftProvider.classify(input);
      if (!lostReply && input.intakeId === intakeId) {
        lostReply = true;
        throw Error("synthetic response loss after durable capture");
      }
      return result;
    },
  };
  f.api.bindReviewedIntakeRecovery(wrapper, pair, async () => {});
  const repository = new f.api.IntakeRepository(f.DB, { largeUploads: true }),
    service = new f.api.IntakeService({
      repository,
      storage,
      parser: f.api.withLargePdfParser(
        f.api.createIntakeDocumentParser(),
        fetcher,
      ),
      largePdfParser: fetcher,
      largeOriginalStorage: new f.api.R2LargeUploadStorage(bucket),
      provider: wrapper,
      validator: f.api.draftValidator,
      tasks: {},
      autoDraft: true,
      requestDrivenIntake: true,
    });
  const old = globalThis.FixedLengthStream;
  globalThis.FixedLengthStream = class extends TransformStream {
    constructor() {
      super();
    }
  };
  try {
    let current,
      sawUnknown = false,
      restored = false;
    for (let i = 0; i < 12; i++) {
      await f.api.runAutomaticUploads(repository, service, false);
      current = await repository.load(intakeId);
      if (current.status.modelJob?.state === "unknown") {
        sawUnknown = true;
        if (!restored) {
          version = "restored-v2";
          restored = true;
        }
      }
      if (
        current.status.modelJob?.state === "complete" ||
        current.status.state === "failed"
      )
        break;
    }
    assert.equal(
      current.status.modelJob?.state,
      "complete",
      JSON.stringify({
        state: current.status.state,
        failure: current.status.failure,
        job: current.status.modelJob,
        auto: current.autoProcess,
        batches: current.visualBatches,
        sends,
      }),
    );
    assert.equal(current.pages.length, 10);
    assert.equal(current.ownerId, ALICE);
    if (emptyScan) {
      assert.ok(current.pages.every((page) => !page.text.trim()));
      assert.equal(current.draft.value.classification.title, "未识别到文字");
      assert.equal(current.draft.value.classification.courseId, null);
      assert.deepEqual(current.draft.value.tasks, []);
      assert.match(current.draft.value.warnings.join(" "), /人工核对/);
    } else assert.match(current.pages[1].text, /Synthetic scan page 2/);
    assert.equal(current.autoProcess.state, "needs_review");
    if (slowPreflight) assert.equal(clockOffset, 31000);
    assert.equal(sawUnknown, true);
    assert.equal(sends, 6);
    assert.equal(sentByOwner.get(intakeId), 5);
    assert.equal(sentByOwner.get(otherIntakeId), 1);
    assert.ok(firstAlice && firstBob, "different users actually overlapped");
    const other = await repository.load(otherIntakeId);
    assert.equal(other.ownerId, BOB);
    assert.equal(other.status.modelJob?.state, "complete");
    assert.equal(
      (await f.call(BOB, `/intake/status?intakeId=${intakeId}`)).status,
      404,
    );
    assert.equal(
      (await f.call(ALICE, `/intake/status?intakeId=${otherIntakeId}`)).status,
      404,
    );
    const calls = await f.DB.prepare(
      "SELECT intake_id,state,payload FROM material_model_calls WHERE intake_id IN (?,?)",
    )
      .bind(intakeId, otherIntakeId)
      .all();
    assert.equal(calls.results.length, 6);
    assert.ok(
      calls.results.every(
        (call) =>
          call.state === "complete" &&
          JSON.parse(call.payload).billing === "reported",
      ),
    );
    const charges = await f.DB.prepare(
      "SELECT principal_key,state,charged_cost_micros FROM ai_daily_usage WHERE principal_key IN (?,?)",
    )
      .bind(`native:${ALICE}`, `native:${BOB}`)
      .all();
    assert.equal(charges.results.length, 6);
    assert.equal(
      charges.results.filter(
        (charge) => charge.principal_key === `native:${ALICE}`,
      ).length,
      5,
    );
    assert.equal(
      charges.results.filter(
        (charge) => charge.principal_key === `native:${BOB}`,
      ).length,
      1,
    );
    assert.ok(
      charges.results.every(
        (charge) =>
          charge.state === "settled" && charge.charged_cost_micros > 0,
      ),
    );
    assert.ok(originalReads > 0);
    assert.equal(current.largePdfPreparation.originalVersion, "restored-v2");
    const actor = (await f.api.readAccountAuthority(f.DB, ALICE)).principal;
    const progress = await service.visualProgress(actor, intakeId);
    assert.equal(progress.stagedThrough, 10);
  } finally {
    globalThis.FixedLengthStream = old;
  }
});

async function run100MbMixedPdf(t, useRange) {
  const { mixedPdfPages } = await import("./fixtures/synthetic-large-pdf.mjs"),
    { createLargePdfServer } = await import("../services/large-pdf/server.mjs");
  const { Miniflare, NoOpLog } = await import("miniflare"),
    fs = await import("node:fs"),
    path = await import("node:path"),
    os = await import("node:os");
  const f = await setup(t);
  for (const statement of fs
    .readFileSync(
      new URL(
        "../cloud/migrations/stage2-drafts/0024-large-upload.sql",
        import.meta.url,
      ),
      "utf8",
    )
    .replace(/^--.*$/gm, "")
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean))
    await f.run(statement);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "mixed-100mb-full-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const pageCount = useRange ? 2 : 10;
  const sampleLength = mixedPdfPages(pageCount, 10_000_000).length,
    padding = 10_000_000 + 90_000_000 - sampleLength,
    filePath = path.join(temp, "mixed.pdf");
  fs.writeFileSync(filePath, mixedPdfPages(pageCount, padding));
  assert.equal(fs.statSync(filePath).size, 90_000_000);
  const mf = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('synthetic')}}",
    compatibilityDate: "2026-05-15",
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    r2Buckets: ["ORIGINALS"],
    r2Persist: false,
    outboundService: () => {
      throw Error("external requests forbidden");
    },
  });
  t.after(() => mf.dispose());
  const r2 = await mf.getR2Bucket("ORIGINALS");
  const bucket = {
    get: (...args) => r2.get(...args),
    head: (...args) => r2.head(...args),
    createMultipartUpload: (...args) => r2.createMultipartUpload(...args),
    resumeMultipartUpload: (...args) => r2.resumeMultipartUpload(...args),
    put: async (key, stream, options) =>
      r2.put(key, await new Response(stream).arrayBuffer(), options),
  };
  const storage = {
    async put(key, bytes) {
      await bucket.put(key, bytes);
    },
    async get(key) {
      const object = await bucket.get(key);
      return object ? new Uint8Array(await object.arrayBuffer()) : null;
    },
    async remove(key) {
      await r2.delete(key);
    },
  };
  const server = useRange ? null : createLargePdfServer();
  if (server) {
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));
  }
  const nativeFetch = globalThis.fetch,
    fetcher = {
      fetch: (request) =>
        nativeFetch(
          `http://127.0.0.1:${server.address().port}${new URL(request.url).pathname}`,
          {
            method: "POST",
            headers: request.headers,
            body: request.body,
            duplex: "half",
            signal: request.signal,
          },
        ),
    };
  let renderer;
  if (useRange) {
    const { chromium } = await import("playwright");
    const { createHash } = await import("node:crypto");
    const executablePath = [
      "/usr/bin/chromium",
      "/usr/bin/google-chrome",
      "/usr/bin/google-chrome-stable",
    ].find((file) => fs.existsSync(file));
    if (!executablePath) throw Error("Local Chromium or Chrome unavailable");
    const browser = await chromium.launch({
      executablePath,
      headless: true,
    });
    t.after(() => browser.close());
    const pdfModule = fs.readFileSync(
        "node_modules/pdfjs-dist/legacy/build/pdf.mjs",
      ),
      pdfWorker = fs.readFileSync(
        "node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs",
      );
    const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
    const assets = {
      pdfModule,
      pdfWorker,
      pdfModuleSha256: digest(pdfModule),
      pdfWorkerSha256: digest(pdfWorker),
    };
    renderer = {
      render: (source, page, signal) =>
        f.api.renderLargePdfPageInBrowser(
          browser,
          source,
          assets,
          page,
          signal,
        ),
    };
  }
  const env = {
      DB: f.DB,
      ASSETS: {
        fetch() {
          throw Error("static fallback forbidden");
        },
      },
      ACCOUNTS_ENABLED: "true",
      ACCOUNT_PREVIEW: "isolated-local",
      ACCOUNT_PREVIEW_HTTP_ORIGIN: f.origin,
      STAGE2_ACCESS_ENABLED: "true",
    },
    jobs = [];
  f.api.createStage2Runtime(env, {
    createModules: (ports) =>
      f.api.createStage2Modules(f.DB, ports, {
        storage,
        parser: f.api.createIntakeDocumentParser(),
        dispatcher: {
          async enqueue(job) {
            jobs.push(job);
          },
        },
        provider: {
          provider: "deepseek",
          mode: "synthetic",
          async classify() {
            throw Error("upload-only provider");
          },
        },
        largeUploads: true,
        largeUploadBucket: bucket,
        isolatedLargeOriginals: true,
        ...(useRange
          ? f.api.configuredLargeUpload(
              {
                LARGE_UPLOADS_ENABLED: "true",
                LARGE_OFFICE_UPLOADS_ENABLED: "true",
                LARGE_IMAGE_UPLOADS_ENABLED: "true",
                LARGE_RANGE_UPLOADS_ENABLED: "true",
                MATERIAL_ORIGINALS: bucket,
              },
              { bucket, pdfRenderer: renderer, imageRenderer: renderer },
            )
          : { largePdfParser: fetcher }),
        requestDrivenIntake: true,
      }),
  });
  const call = async (route, options) =>
    f.api.cloudRequest(await f.request(ALICE, route, options), env);
  const course = JSON.parse(
      (await f.DB.prepare("SELECT payload FROM course_catalog").first())
        .payload,
    ),
    operationId = crypto.randomUUID();
  const oldFetch = globalThis.fetch,
    oldFixed = globalThis.FixedLengthStream;
  globalThis.FixedLengthStream = class extends TransformStream {
    constructor() {
      super();
    }
  };
  try {
    globalThis.fetch = async (url, init) => {
      const headers = { ...init.headers };
      delete headers["X-Workbench-CSRF"];
      return f.api.cloudRequest(
        await f.request(ALICE, String(url), {
          method: init.method,
          form: init.body,
          headers,
        }),
        env,
      );
    };
    const file = new File([await fs.openAsBlob(filePath)], "mixed.pdf", {
      type: "application/pdf",
    });
    const staged = await f.api.stageLargeUpload(file, {
      operationId,
      courseId: course.courseId,
      generateExercises: true,
      reviewBeforeArchive: true,
      csrfToken: "fixture",
      signal: new AbortController().signal,
    });
    assert.equal(staged.state, "verified");
    const publication = await call("/intake/large-publish", {
      method: "POST",
      input: { contractVersion: "unnc-stage2-v1", operationId },
    });
    assert.equal(publication.status, 200, await publication.clone().text());
    const { intakeId } = await publication.json();
    globalThis.fetch = nativeFetch;
    let sends = 0;
    const policy = {
      ...f.options.policy,
      intakeIds: [intakeId],
      maxInputBytes: 11444908,
    };
    await seedReviewedPool(f, { policy });
    const pair = await f.api.createProductionModelDomainPorts(
      { ...f.env, MATERIAL_ORIGINALS: bucket, LARGE_UPLOADS_ENABLED: "true" },
      {
        ...f.options,
        policy,
        async fetch(_url, init) {
          sends++;
          const wire = JSON.parse(init.body),
            input = JSON.parse(
              JSON.parse(
                wire.messages[1].content[0].text.split("\n")[0],
              ).source.split("\n")[0],
            );
          const visualPages = input.extractedPages.map((page) => ({
              page: page.page,
              unit: "page",
              text: page.text.trim() || `Synthetic scan page ${page.page}`,
            })),
            first = visualPages[0];
          const evidence = [
              { page: first.page, unit: "page", excerpt: first.text },
            ],
            value = {
              schemaVersion: "unnc-stage2-v1",
              classification: {
                courseId: course.courseId,
                academicYear: course.academicYear,
                term: course.term,
                officialWeek: null,
                materialType: "lecture",
                title: "Synthetic 90 MB mixed PDF",
                confidence: "high",
                evidence,
              },
              tasks: [],
              warnings: [],
              recallQuestions: [
                {
                  prompt: `What is on page ${first.page}?`,
                  sources: evidence,
                },
              ],
            };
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
      },
    );
    let lostRangeResponse = false;
    const wrapper = {
      provider: pair.draftProvider.provider,
      mode: "approved_live",
      async classify(input) {
        const result = await pair.draftProvider.classify(input);
        if (useRange && !lostRangeResponse) {
          lostRangeResponse = true;
          throw Error("synthetic response loss after durable capture");
        }
        return result;
      },
    };
    f.api.bindReviewedIntakeRecovery(wrapper, pair, async () => {});
    const repository = new f.api.IntakeRepository(f.DB, {
        largeUploads: true,
      }),
      service = new f.api.IntakeService({
        repository,
        storage,
        parser: useRange
          ? f.api.withLargeRangePdfParser(f.api.createIntakeDocumentParser())
          : f.api.withLargePdfParser(
              f.api.createIntakeDocumentParser(),
              fetcher,
            ),
        ...(useRange
          ? { largePdfRangeRenderer: renderer }
          : { largePdfParser: fetcher }),
        largeOriginalStorage: new f.api.R2LargeUploadStorage(bucket),
        provider: wrapper,
        validator: f.api.draftValidator,
        tasks: {},
        autoDraft: true,
        requestDrivenIntake: true,
      });
    let current,
      sawRangeUnknown = false;
    for (let i = 0; i < 12; i++) {
      await f.api.runAutomaticUploads(repository, service, false);
      current = await repository.load(intakeId);
      if (useRange && current.status.modelJob?.state === "unknown")
        sawRangeUnknown = true;
      if (
        current.status.modelJob?.state === "complete" ||
        current.status.state === "failed" ||
        (!useRange && current.status.modelJob?.state === "unknown")
      )
        break;
    }
    assert.equal(
      current.status.modelJob?.state,
      "complete",
      JSON.stringify({
        state: current.status.state,
        failure: current.status.failure,
        job: current.status.modelJob,
        auto: current.autoProcess,
      }),
    );
    assert.equal(sends, useRange ? 1 : 5);
    if (useRange) assert.equal(sawRangeUnknown, true);
    assert.equal(current.byteLength, 90_000_000);
    assert.match(current.pages[1].text, /Synthetic scan page 2/);
    const statusResponse = await call(`/intake/status?intakeId=${intakeId}`, {
      headers: { "X-Workbench-Queue-Summary": "facts-v2" },
    });
    assert.equal(
      statusResponse.status,
      200,
      await statusResponse.clone().text(),
    );
    assert.equal(
      (await statusResponse.json()).coverage.visualPagesProvided,
      null,
    );
    const derivedBytes = current.largePdfPreparation.images.reduce(
      (sum, image) => sum + image.byteLength,
      0,
    );
    assert.ok(derivedBytes > 0 && derivedBytes < 32 * 1024 * 1024);
    const confirmation = await call("/intake/confirm", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        intakeId,
        expectedRevision: current.status.revision,
        draftRevision: current.draft.revision,
        classification: current.draft.value.classification,
        tasks: current.draft.value.tasks,
      },
    });
    assert.equal(confirmation.status, 200, await confirmation.clone().text());
    const savedReceipt = await confirmation.json();
    assert.equal(savedReceipt.saved, true);
    const temporary = await f.DB.prepare(
      "SELECT state, retention_until FROM material_intake_artifacts WHERE intake_id=? AND private_ref LIKE 'visual/%/continuation/%'",
    ).bind(intakeId).all();
    assert.equal(temporary.results.length, current.largePdfPreparation.images.length);
    for (const item of temporary.results) {
      assert.equal(item.state, "temporary");
      assert.equal(item.retention_until, savedReceipt.savedAt);
    }
    const archivedStatus = await call(
      `/intake/status?intakeId=${intakeId}`,
      {},
    );
    assert.equal(archivedStatus.status, 200);
    assert.equal((await archivedStatus.json()).state, "committed");
    const originalResponse = await call(
      `/materials/original?originalId=${current.status.receipt.originalId}`,
      {},
    );
    assert.equal(originalResponse.status, 200);
    const reader = originalResponse.body.getReader();
    const firstChunk = await reader.read();
    assert.equal(
      new TextDecoder().decode(firstChunk.value.subarray(0, 4)),
      "%PDF",
    );
    if (useRange) {
      const { createHash } = await import("node:crypto");
      const digest = createHash("sha256");
      digest.update(firstChunk.value);
      let count = firstChunk.value.length;
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        count += chunk.value.length;
        digest.update(chunk.value);
      }
      assert.equal(count, 90_000_000);
      assert.equal(digest.digest("hex"), staged.originalSha256);
      assert.equal(
        (
          await f.call(
            BOB,
            `/materials/original?originalId=${current.status.receipt.originalId}`,
          )
        ).status,
        404,
      );
    } else await reader.cancel();
    process.stdout.write(
      `synthetic 90 MB mixed PDF: ${current.pages.length} pages, ${derivedBytes} derived bytes, ${sends} synthetic model sends\n`,
    );
  } finally {
    globalThis.fetch = oldFetch;
    globalThis.FixedLengthStream = oldFixed;
  }
}

test("D1: 90 MB mixed PDF container goes from multipart upload through reviewed recognition and archive", (t) =>
  run100MbMixedPdf(t, false));
test("D1: 90 MB mixed PDF range goes from multipart upload through reviewed recognition and archive", (t) =>
  run100MbMixedPdf(t, true));

// Collected 120-page scan, then the same reviewed visual-batch path production
// uses after the last page image is stored. Legal output must persist a draft
// and questions. Illegal output must stay failed and must not become a draft.
async function runCollectedScan120(t, defect = null) {
  const f = await setup(t);
  const compact = ["compact", "compact-full", "compact-invalid"].includes(defect);
  const checkpoints = [];
  const course = JSON.parse(
    (await f.DB.prepare("SELECT payload FROM course_catalog").first()).payload,
  );
  const png = screenshotPng();
  const digest = Buffer.from(await crypto.subtle.digest("SHA-256", png)).toString(
    "hex",
  );
  const form = new FormData();
  for (const [key, value] of Object.entries({
    contractVersion: "unnc-stage2-v1",
    operationId: crypto.randomUUID(),
    filename: "synthetic.pdf",
    processingMode: "automatic",
    courseId: course.courseId,
    generateExercises: "true",
    reviewBeforeArchive: "true",
    ...(compact ? {} : {visualContinuation: "true"}),
  }))
    form.set(key, value);
  form.set(
    "file",
    new Blob([textPdf("Synthetic scan seed.")]),
    "synthetic.pdf",
  );
  for (let page = 1; !compact && page <= 8; page++)
    form.set(
      `image${page}`,
      new Blob([png], { type: "image/png" }),
      `p${page}.png`,
    );
  const uploadedResponse = await f.call(ALICE, "/intake/upload", {
    method: "POST",
    form,
  });
  assert.equal(
    uploadedResponse.status,
    200,
    await uploadedResponse.clone().text(),
  );
  const uploaded = await uploadedResponse.json();
  const row = await f.DB.prepare(
    "SELECT owner_id,state,revision,attempt,payload FROM material_intakes WHERE intake_id=?",
  )
    .bind(uploaded.intakeId)
    .first();
  const record = JSON.parse(row.payload);

  const ocr = compact || defect === "text-only";
  let overlap = 0;
  if (ocr) {
    const proto = f.api.IntakeRepository.prototype;
    const { courses, confirmationCourse } = proto;
    let listing = 0;
    t.mock.method(proto, "courses", async function (...args) {
      listing++;
      try {
        return await courses.apply(this, args);
      } finally {
        listing--;
      }
    });
    t.mock.method(proto, "confirmationCourse", function (...args) {
      if (listing) overlap++;
      return confirmationCourse.apply(this, args);
    });
  }
  const pageCount = defect === "compact-full" ? 104 : ocr ? 10 : 120;
  const pageText = (page) =>
    `Synthetic scan page ${page} keeps a unique sentence.`;
  record.pages = Array.from({ length: pageCount }, (_, index) => ({
    page: index + 1,
    unit: "page",
    text:
      ocr || defect === "scan-quote" && [4, 5, 6, 7, 16, 17, 18, 19].includes(index)
        ? ""
        : pageText(index + 1),
  }));
  record.status.state = "awaiting_confirmation";
  record.status.document = {
    mediaType: "application/pdf",
    sourceUnit: "page",
    unitCount: pageCount,
    visualPageCount: 8,
  };
  record.visualPreparation = {
    ...record.visualPreparation,
    state: "ready",
    images: Array.from({ length: pageCount - 8 }, (_, index) => {
      const page = index + 9;
      return {
        page,
        sha256: digest,
        byteLength: png.length,
        mediaType: "image/png",
        privateRef: `visual/${record.ownerId}/${record.status.intakeId}/continuation/${page}-${digest}`,
        artifactId: crypto.randomUUID(),
        stagedAt: record.uploadedAt,
      };
    }),
  };
  delete record.draft;
  delete record.textParse;
  delete record.visualBatches;
  delete record.largePdfPreparation;
  let jpeg;
  if (compact) {
    const { default: sharp } = await import("sharp");
    jpeg = await sharp({ create: { width: 8, height: 8, channels: 3, background: "white" } }).jpeg().toBuffer();
    const sha256 = Buffer.from(await crypto.subtle.digest("SHA-256", jpeg)).toString("hex");
    delete record.visualPreparation;
    record.largePdfPreparation = {
      version: 1, compactOcr: true, state: "ready",
      originalSha256: record.original.serverSha256, originalVersion: "fixture-v1",
      sourceHash: await f.api.requestHash(record.pages),
      images: record.pages.map(({ page }) => ({
        page, sha256, byteLength: jpeg.length, mediaType: "image/jpeg",
        artifactId: crypto.randomUUID(),
        privateRef: `visual/${record.ownerId}/${record.status.intakeId}/continuation/${page}-${sha256}`,
      })),
    };
    record.images = record.largePdfPreparation.images.slice(0,8).map(
      ({ sha256, byteLength, mediaType }) => ({ sha256, byteLength, mediaType }),
    );
  }
  record.status.draft = null;
  record.status.failure = null;
  delete record.failureDiagnostic;
  record.workDeadline = null;
  record.parsedRevision = record.status.revision;
  record.status.receipt = {
    receiptId: crypto.randomUUID(),
    intakeId: record.status.intakeId,
    accountId: record.ownerId,
    serverSha256: record.original.serverSha256,
    byteLength: record.byteLength,
    originalId: record.original.originalId,
    verifiedAt: record.uploadedAt,
    materialVersionId: null,
    committedAt: null,
  };
  record.status.modelJob = {
    operationId: crypto.randomUUID(),
    state: "queued",
    revision: record.status.revision,
    attempt: record.status.attempt,
  };
  record.autoProcess = {
    ...record.autoProcess,
    state: "queued",
    stage: "recognize",
    errorCode: null,
    lease: null,
  };
  await f.run(
    "UPDATE material_intakes SET state=?,revision=?,attempt=?,payload=? WHERE intake_id=?",
    record.status.state,
    record.status.revision,
    record.status.attempt,
    JSON.stringify(record),
    record.status.intakeId,
  );
  const objects = new Map();
  const original = await f.storage.get(record.original.privateStorageKey);
  assert.ok(original);
  objects.set(record.original.privateStorageKey, original);
  for (let page = 1; page <= 8; page++)
    objects.set(
      `visual/${record.ownerId}/${record.status.intakeId}/${page}`,
      png,
    );
  for (const image of (record.largePdfPreparation ?? record.visualPreparation).images)
    objects.set(image.privateRef, jpeg ?? png);
  const bucket = {
    async get(key) {
      const bytes = objects.get(key);
      if (!bytes) return null;
      return {
        size: bytes.length,
        async arrayBuffer() {
          const copy = Uint8Array.from(bytes);
          return copy.buffer;
        },
      };
    },
    async put(key, bytes) {
      objects.set(key, Uint8Array.from(bytes));
      return { key };
    },
    async head(key) {
      const bytes = objects.get(key);
      return bytes ? { size: bytes.length, version: "fixture-v1" } : null;
    },
    async delete(key) {
      objects.delete(key);
    },
  };
  const policy = {
    ...f.options.policy,
    intakeIds: [record.status.intakeId],
    maxCalls: 80,
  };
  await seedReviewedPool(f, { policy });
  let sends = 0;
  const pair = await f.api.createProductionModelDomainPorts(
    { ...f.env, MATERIAL_ORIGINALS: bucket, LARGE_UPLOADS_ENABLED: "true" },
    {
      ...f.options,
      ...(ocr ? {
        configured: true,
        templates: [...f.api.managedProductionModelTemplates(), ...(compact ? [
          { id: f.api.SCAN_PLAIN_ID, purpose: "intake_draft", text: f.api.SCAN_PLAIN_PROMPT },
          { id: f.api.SCAN_TEXT_LEGACY_ID, purpose: "intake_draft", text: f.api.SCAN_TEXT_LEGACY_PROMPT },
        ] : []), {
          id: f.api.SCAN_TEXT_TEMPLATE_ID, purpose: "intake_draft", text: f.api.SCAN_TEXT_PROMPT,
        }],
      } : {}),
      policy,
      async fetch(_url, init) {
        sends++;
        const wire = JSON.parse(init.body);
        const message = wire.messages[1].content;
        const source = JSON.parse(
          JSON.parse(
            (Array.isArray(message) ? message[0].text : message).split("\n")[0],
          ).source.split("\n")[0],
        );
        if (ocr) {
          if (compact) {
            assert.equal(wire.response_format, undefined);
            assert.equal(wire.messages[0].content, f.api.SCAN_PLAIN_PROMPT);
            source.pages = source.markers.map(marker => Number(/^\[PAGE (\d+)\]$/.exec(marker)[1]));
          } else {
            assert.equal(wire.response_format.type, "json_object");
            assert.equal(wire.messages[0].content, f.api.SCAN_TEXT_PROMPT);
          }
          const width = compact ? 4 : 2;
          assert.deepEqual(source.pages, record.pages.slice((sends - 1) * width, sends * width).map(p => p.page));
          assert.equal(message.length, source.pages.length + 1);
          assert.ok(!("courses" in source));
          return Response.json({
            model: "deepseek-flash",
            choices: [{ finish_reason: "stop", message: { role: "assistant",
              content: defect === "compact-invalid" && sends === 2
                ? "[PAGE 5]\npartial"
                : compact
                ? source.markers.map((marker,i) => marker + "\n" + pageText(source.pages[i])).join("\n")
                : JSON.stringify({ visualPages: source.pages.map(page => ({
                page, unit: "page", text: pageText(page),
              })) }),
            } }],
            usage: { prompt_tokens: 1000, completion_tokens: 10, total_tokens: 1010 },
          });
        }
        const pages = source.extractedPages;
        assert.equal(pages.length <= 2 && pages.length >= 1, true);
        const visualPages = pages.map((page) => ({
          page: page.page,
          unit: "page",
          text:
            defect === "markup" && page.page === pages[0].page
              ? "<script>alert(1)</script>"
              : defect === "scan-quote"
                ? pageText(page.page)
                : page.text,
        }));
        const quoted =
          defect === "evidence"
            ? "this excerpt is not on the page"
            : visualPages[0].text;
        const value = {
          schemaVersion: "unnc-stage2-v1",
          classification: {
            courseId: course.courseId,
            academicYear: course.academicYear,
            term: course.term,
            officialWeek: null,
            materialType: "lecture",
            title: "Synthetic 120 page scan",
            confidence: "high",
            evidence: [
              { page: pages[0].page, unit: "page", excerpt: quoted },
            ],
          },
          tasks: [],
          warnings: [],
          recallQuestions: [
            {
              prompt: `What sentence is kept on page ${pages[0].page}?`,
              sources: [
                { page: pages[0].page, unit: "page", excerpt: quoted },
              ],
            },
          ],
        };
        if (defect === "scan-quote" && pages[0].page === 5)
          value.classification.evidence[0].excerpt = "unsupported classification";
        if (defect === "scan-quote" && pages[0].page === 7)
          value.classification.courseSuggestion = null;
        if (defect === "scan-quote" && pages[0].page === 19)
          Object.assign(value, { classification: null, tasks: null, warnings: null });
        let content = JSON.stringify(
          Array.isArray(message) ? { visualPages, draft: value } : value,
        );
        if (defect === "scan-quote" && pages[0].page === 17)
          content = content.replace('"title":', '"title":"conflicting title","title":');
        return Response.json({
          model: "deepseek-flash",
          choices: [
            {
              finish_reason: "stop",
              message: {
                role: "assistant",
                content,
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
  const provider = {
    provider: pair.draftProvider.provider,
    mode: "approved_live",
    classify: (input) => pair.draftProvider.classify(input),
    recoverCaptured: (input) => pair.draftProvider.recoverCaptured(input),
  };
  f.api.bindReviewedIntakeRecovery(provider, pair, async () => {});
  const repository = new f.api.IntakeRepository(f.DB);
  const service = new f.api.IntakeService({
    repository,
    storage: f.storage,
    ...(compact ? {largeOriginalStorage:new f.api.R2LargeUploadStorage(bucket)} : {}),
    provider,
    validator: f.api.draftValidator,
    tasks: {},
    autoDraft: true,
    requestDrivenIntake: true,
  });
  const change = repository.change.bind(repository);
  repository.change = async (...args) => {
    const saved = await change(...args);
    const [prior, next] = args;
    if (saved && next.visualBatches?.batches.some((batch, i) =>
      batch.state === "complete" && prior.visualBatches?.batches[i]?.state !== "complete"))
      checkpoints.push(next.status.modelJob.state);
    return saved;
  };
  const old = globalThis.FixedLengthStream;
  globalThis.FixedLengthStream = class extends TransformStream {
    constructor() {
      super();
    }
  };
  try {
    let current;
    for (let round = 0; round < 80; round++) {
      await f.api.runAutomaticUploads(repository, service, false);
      current = await repository.load(record.status.intakeId);
      if (
        current?.status.modelJob?.state === "complete" ||
        current?.status.modelJob?.state === "failed" ||
        current?.autoProcess?.state === "failed" ||
        current?.autoProcess?.state === "needs_review"
      )
        break;
    }
    return { current, sends, overlap, checkpoints, intakeId: record.status.intakeId, f };
  } finally {
    globalThis.FixedLengthStream = old;
  }
}

test("D1: legal 120-page scan persists a draft and questions after every visual batch", async (t) => {
  const { current, sends } = await runCollectedScan120(t, null);
  assert.equal(
    current?.status.failure?.code ?? null,
    null,
    JSON.stringify({
      state: current?.status.state,
      failure: current?.status.failure,
      job: current?.status.modelJob,
      auto: current?.autoProcess?.state,
      batches: current?.visualBatches?.batches.map((batch) => batch.state),
      sends,
    }),
  );
  assert.equal(current.status.state, "awaiting_confirmation");
  assert.equal(current.status.modelJob.state, "complete");
  assert.equal(current.pages.length, 120);
  assert.equal(current.draft.value.classification.title, "Synthetic 120 page scan");
  assert.ok(current.draft.value.recallQuestions.length >= 1);
  assert.ok(current.draft.value.recallQuestions.length <= 8);
  assert.notEqual(current.draft.value.classification.title, "未识别到文字");
  for (const question of current.draft.value.recallQuestions) {
    assert.ok(
      current.pages.some((page) => page.text.includes(question.sources[0].excerpt)),
    );
  }
  assert.equal(sends, 60);
});

test("D1: a 120-page scan keeps OCR through unsupported classification and malformed course suggestions", async (t) => {
  const { current, sends } = await runCollectedScan120(t, "scan-quote");
  assert.equal(current.status.modelJob.state, "complete");
  assert.equal(sends, 60);
  assert.equal(current.pages[4].text, "Synthetic scan page 5 keeps a unique sentence.");
  for (const hint of ["分类依据", "分类信息", "前后不一致", "整理建议无法核实"])
    assert.ok(current.draft.value.warnings.some((item) => item.includes(hint)));
  assert.ok(current.draft.value.recallQuestions.length > 0);
  assert.ok(!JSON.stringify(current.draft).includes("unsupported classification"));
});

test("D1: a 120-page scan quote that is not on the page stays failed and stores no draft", async (t) => {
  const { current, sends, f, intakeId } = await runCollectedScan120(
    t,
    "evidence",
  );
  assert.equal(
    current?.status.failure?.code,
    "UNSAFE_OUTPUT",
    JSON.stringify({
      state: current?.status.state,
      failure: current?.status.failure,
      job: current?.status.modelJob,
      auto: current?.autoProcess,
      pages: current?.pages?.length,
      visuals: current?.visualPreparation?.state,
      images: current?.images?.length,
      batches: current?.visualBatches?.batches?.map((batch) => batch.state),
      sends,
      diagnostic: current?.failureDiagnostic ?? null,
    }),
  );
  assert.equal(current.status.modelJob.state, "failed");
  assert.equal(current.draft ?? null, null);
  assert.equal(current.pages.length, 120);
  assert.equal(current.failureDiagnostic ?? null, null);
  assert.equal(sends, 1);
  const saved = await f.DB.prepare(
    "SELECT id,payload FROM workbench_snapshot WHERE id LIKE '%execution%'",
  ).all();
  const diagnostic = saved.results
    .map((row) => {
      try {
        return JSON.parse(row.payload);
      } catch {
        return null;
      }
    })
    .find((entry) => entry?.failureDiagnostic);
  assert.equal(diagnostic.failureDiagnostic.reason, "evidence_excerpt");
  assert.equal(diagnostic.failureDiagnostic.validationStage, "business");
  assert.equal(diagnostic.result.code, "UNSAFE_OUTPUT");
  assert.equal(intakeId, current.status.intakeId);
});

test("D1: markup in a 120-page scan OCR page is rejected and stores no draft", async (t) => {
  const { current, sends, f } = await runCollectedScan120(t, "markup");
  assert.equal(current.status.failure.code, "UNSAFE_OUTPUT");
  assert.equal(current.status.modelJob.state, "failed");
  assert.equal(current.draft ?? null, null);
  assert.equal(current.pages.length, 120);
  assert.equal(current.failureDiagnostic ?? null, null);
  assert.equal(sends, 1);
  const saved = await f.DB.prepare(
    "SELECT id,payload FROM workbench_snapshot WHERE id LIKE '%execution%'",
  ).all();
  const diagnostic = saved.results
    .map((row) => {
      try {
        return JSON.parse(row.payload);
      } catch {
        return null;
      }
    })
    .find((entry) => entry?.failureDiagnostic);
  assert.equal(diagnostic.failureDiagnostic.reason, "forbidden_text");
  assert.equal(diagnostic.failureDiagnostic.validationStage, "business");
  assert.equal(diagnostic.result.code, "UNSAFE_OUTPUT");
});

async function exhaustSiteCny(f) {
  await f.DB.prepare(
    "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,charged_cost_micros,state) VALUES(?,date('now','+8 hours'),?,'upload',?,0,100000000,100000000,'settled')",
  )
    .bind(crypto.randomUUID(), `native:${ALICE}`, "c".repeat(64))
    .run();
}

async function runtimeUsage(f) {
  const { results } = await f.DB.prepare(
    "SELECT state,json_extract(budget_binding,'$.accounting') AS accounting,reserved_cost_micros,charged_cost_micros FROM ai_daily_usage WHERE budget_binding IS NOT NULL AND state!='imported' ORDER BY reserved_at",
  ).all();
  return results.map((row) => ({
    state: row.state,
    accounting: row.accounting,
    reservedCostMicros: row.reserved_cost_micros,
    chargedCostMicros: row.charged_cost_micros,
  }));
}

function jpegMarker() {
  return Uint8Array.from([
    255, 216, 255, 192, 0, 11, 8, 0, 1, 0, 1, 1, 1, 17, 0, 255, 218, 0, 8, 1, 1,
    0, 0, 63, 0, 1, 255, 217,
  ]);
}

test("D1: configured ports send and settle after exhausted CNY and a quote above 1e6", async (t) => {
  const f = await setup(t);
  await exhaustSiteCny(f);
  const oldFetch = globalThis.fetch;
  globalThis.fetch = f.options.fetch;
  t.after(() => {
    globalThis.fetch = oldFetch;
  });
  const pair = await f.api.createConfiguredProductionModelDomainPorts(f.env, {
    identity: f.options.identity,
    materials: f.options.materials,
  });
  const text = await f.input();
  const first = await pair.draftProvider.classify(text);
  assert.equal(first.tasks[0].title, "Review the synthetic source");
  assert.equal(f.sends(), 1);
  const textRow = (await runtimeUsage(f)).at(-1);
  assert.equal(textRow.state, "settled");
  assert.equal(textRow.accounting, "external");
  assert.equal(textRow.reservedCostMicros, 0);
  assert.equal(textRow.chargedCostMicros, 0);
  assert.ok(textRow.chargedCostMicros < 1_000_000);
  const input = await f.input();
  const marker = jpegMarker();
  const bytes = new Uint8Array(600000);
  bytes.set(marker.subarray(0, marker.length - 2));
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
  const env = {
    ...f.env,
    MATERIAL_ORIGINALS: {
      async get(key) {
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
  const visualPages = [
    { page: 1, unit: "image", text: "Synthetic recognized text." },
  ];
  const value = draft({ ...input, extractedPages: visualPages });
  value.classification.evidence.forEach((e) => (e.unit = "image"));
  value.tasks.forEach((task) =>
    task.evidence.forEach((e) => (e.unit = "image")),
  );
  let visualSends = 0;
  const visualFetch = async (url, init) => {
    visualSends++;
    const wire = JSON.parse(init.body);
    assert.equal(
      wire.messages[1].content[1].image_url.url.startsWith(
        "data:image/jpeg;base64,",
      ),
      true,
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
  };
  globalThis.fetch = visualFetch;
  const visualPair = await f.api.createConfiguredProductionModelDomainPorts(
    env,
    {
      identity: f.options.identity,
      materials: f.options.materials,
    },
  );
  assert.deepEqual(await visualPair.draftProvider.classify(input), {
    visualPages,
    draft: value,
  });
  assert.equal(visualSends, 1);
  const visualRow = (await runtimeUsage(f)).at(-1);
  assert.equal(visualRow.state, "settled");
  assert.equal(visualRow.accounting, "external");
  assert.equal(visualRow.reservedCostMicros, 0);
  assert.equal(visualRow.chargedCostMicros, 0);
  assert.ok(visualRow.chargedCostMicros <= visualRow.reservedCostMicros);
});

test("D1: configured ports classify provider 429 as unknown and empty key as not_sent without a resend loop", async (t) => {
  const f = await setup(t);
  await exhaustSiteCny(f);
  let sends = 0;
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    sends++;
    return new Response(JSON.stringify({ error: { type: "insufficient_quota" } }), {
      status: 429,
      headers: { "content-type": "application/json" },
    });
  };
  t.after(() => {
    globalThis.fetch = oldFetch;
  });
  const limited = await f.api.createConfiguredProductionModelDomainPorts(
    f.env,
    {
      identity: f.options.identity,
      materials: f.options.materials,
    },
  );
  const quotaInput = await f.input();
  await assert.rejects(
    limited.draftProvider.classify(quotaInput),
    (error) => error.code === "UNAVAILABLE",
  );
  assert.equal(sends, 1);
  await assert.rejects(
    limited.draftProvider.classify(quotaInput),
    (error) => error.code === "UNAVAILABLE",
  );
  assert.equal(sends, 1);
  const unknown = (await runtimeUsage(f)).find(
    (row) => row.state === "unknown",
  );
  assert.ok(unknown);
  const emptyEnv = { ...f.env, GRADER_API_KEY: "" };
  const closed = await f.api.createConfiguredProductionModelDomainPorts(
    emptyEnv,
    {
      identity: f.options.identity,
      materials: f.options.materials,
    },
  );
  const missing = await f.input();
  await assert.rejects(
    closed.draftProvider.classify(missing),
    (error) => error.name === "ModelNotSentError",
  );
  assert.equal(sends, 1);
  await assert.rejects(
    closed.draftProvider.classify(missing),
    (error) => error.name === "ModelNotSentError",
  );
  assert.equal(sends, 1);
  const notSent = (await runtimeUsage(f)).find(
    (row) => row.state === "not_sent",
  );
  assert.ok(notSent);
  globalThis.fetch = f.options.fetch;
  const retry = await f.api.createConfiguredProductionModelDomainPorts(f.env, {
    identity: f.options.identity,
    materials: f.options.materials,
  });
  const next = await f.input();
  const result = await retry.draftProvider.classify(next);
  assert.equal(result.tasks[0].title, "Review the synthetic source");
  assert.equal(f.sends(), 1);
});

test("D1: text-only OCR merges verified pages without per-batch suggestions", async (t) => {
  const { current, sends, overlap } = await runCollectedScan120(t, "text-only");
  assert.ok(overlap >= sends);
  t.diagnostic(`Concurrent course rechecks: ${overlap} for ${sends} OCR sends`);
  assert.equal(current.status.modelJob.state, "complete", JSON.stringify(current.status.failure));
  assert.equal(sends, 5);
  assert.equal(current.pages[9].text, "Synthetic scan page 10 keeps a unique sentence.");
  assert.equal(current.draft.value.recallQuestions?.length ?? 0, 0);
  assert.equal(current.draft.value.tasks.length, 0);
  assert.equal(current.draft.value.classification.confidence, "low");
});

test("D1: compact OCR verifies four-page batches and merges a two-page tail", async (t) => {
  const { current, sends } = await runCollectedScan120(t, "compact");
  assert.equal(current.status.modelJob.state, "complete", JSON.stringify(current.status.failure));
  assert.equal(sends, 3);
  assert.equal(current.draft.value.recallQuestions?.length ?? 0, 0);
  assert.deepEqual(current.pages.map(p => p.text), Array.from({length:10}, (_,i) =>
    `Synthetic scan page ${i+1} keeps a unique sentence.`));
});

test("D1: 104 compact OCR pages retain all 26 checkpoints across paired dispatch", async (t) => {
  const { current, sends, checkpoints } = await runCollectedScan120(t, "compact-full");
  assert.equal(current.status.modelJob.state, "complete", JSON.stringify(current.status.failure));
  assert.equal(sends, 26);
  assert.deepEqual(checkpoints, Array.from({ length: 26 }, (_, i) =>
    i % 2 === 0 || i === 25 ? "running" : "queued"));
  assert.deepEqual(current.pages.map(p => p.text), Array.from({length:104}, (_,i) =>
    `Synthetic scan page ${i+1} keeps a unique sentence.`));
  assert.equal(current.draft.value.recallQuestions?.length ?? 0, 0);
});

test("D1: a malformed second OCR response leaves the first checkpoint intact and stops sending", async (t) => {
  const { current, sends, checkpoints } = await runCollectedScan120(t, "compact-invalid");
  assert.equal(current.status.modelJob.state, "failed");
  assert.equal(current.status.failure.code, "UNSAFE_OUTPUT");
  assert.equal(sends, 2);
  assert.deepEqual(checkpoints, ["running"]);
  assert.equal(current.visualBatches.batches[0].state, "complete");
  assert.equal(current.visualBatches.batches[2].state, "pending");
});
