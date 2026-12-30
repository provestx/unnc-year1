// Explicit settled-validation retry. Synthetic model, real service, runner, SQLite and D1.
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { COURSE_ID, textPdf } from "./fixtures/stage2-dataset.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

const OLD_B2 = "a37466e6-2408-45df-8c73-93e613d077b8";
const OLD_ATTEMPT = "ae5ab8fd-842d-44ce-806a-8a80924fee54";

async function setup(t, runtime) {
  const api = await stage2Api(t, {
    additionalExports:
      'export {IntakeRepository} from "./cloud/intake/repository.ts";export {IntakeService} from "./cloud/intake/service.ts";export {IntakeError,ModelNotSentError} from "./lib/intake/errors.ts";export {draftValidator} from "./lib/intake/validation.ts";export {runAutomaticUploads} from "./cloud/intake/automatic-runner.ts";export * from "./cloud/intake/automatic-processing.ts";export * from "./cloud/access/automatic-intake-authority.ts";export {bindSiteMaintenance} from "./cloud/access/site-maintenance.ts";export {createTextBatchState,resumeSettledValidationTextBatch} from "./cloud/intake/batch-state.ts";export {failedTextBatchRetryQuoteSchema,retryFailedTextBatchSchema} from "./lib/stage2-contracts.ts";export {buildFailedTextBatchRetryConfirm,failedTextBatchRetryCopy,failedTextBatchRetryDialogEvent,failedTextBatchRetryQuoteStatus,failedTextBatchRetryVisible,safeQuoteAttemptId,safeQuoteReason,safeQuoteValidationStage} from "./lib/intake/failed-text-batch-retry.ts";',
  });
  const f = await runtimeFixture(t, {
    largeUploadSchema: true,
    api,
    runtime,
    parseTimeoutMs: 2000,
    runtimeOptions: { requestDrivenIntake: true },
    async beforeRuntime({ DB, run }) {
      const sql = fs
        .readFileSync(
          path.resolve(
            import.meta.dirname,
            "../cloud/migrations/stage3-drafts/private-course-preferences.sql",
          ),
          "utf8",
        )
        .replace(/^--.*$/gm, "");
      for (const statement of sql
        .split(";")
        .map((part) => part.trim())
        .filter(Boolean))
        await run(statement);
      for (const statement of stage3SchemaPlan(
        "0010-owner-material-lifecycle.sql",
      ).statements)
        await run(statement);
      api.bindAccountLifecycle(DB, []);
      api.bindSiteMaintenance(DB);
      const usageSql = fs
        .readFileSync(
          path.resolve(
            import.meta.dirname,
            "../cloud/migrations/0012-ai-daily-usage.sql",
          ),
          "utf8",
        )
        .replace(/^--.*$/gm, "")
        .replace(
          "CREATE TABLE ai_daily_usage",
          "CREATE TABLE IF NOT EXISTS ai_daily_usage",
        );
      for (const statement of usageSql
        .split(";")
        .map((part) => part.trim())
        .filter(Boolean))
        await run(
          statement.replace("CREATE INDEX ", "CREATE INDEX IF NOT EXISTS "),
        );
      await run(
        "INSERT OR IGNORE INTO workbench_snapshot(id,payload) VALUES(?,?)",
        "stage2-budget:platform-ai-budget",
        JSON.stringify({
          schemaVersion: "platform-ai-budget-v2",
          policyHash: "a".repeat(64),
          revision: 0,
          reservations: [],
        }),
      );
      await run(
        "CREATE TABLE IF NOT EXISTS material_model_calls(attempt_id TEXT PRIMARY KEY,intake_id TEXT NOT NULL,state TEXT NOT NULL,payload TEXT NOT NULL)",
      );
    },
    extendModules(ports, options, { DB }) {
      return api.createStage2Modules(DB, ports, {
        ...options,
        requestDrivenIntake: true,
        materialLifecycle: true,
      });
    },
  });
  const repository = new api.IntakeRepository(f.DB, {
    materialLifecycle: true,
    largeUploads: true,
  });
  const persist = (record) =>
    f.run(
      "UPDATE material_intakes SET state=?,revision=?,attempt=?,payload=? WHERE intake_id=?",
      record.status.state,
      record.status.revision,
      record.status.attempt,
      JSON.stringify(record),
      record.status.intakeId,
    );
  async function upload() {
    const form = new FormData();
    form.set("contractVersion", "unnc-stage2-v1");
    form.set("operationId", crypto.randomUUID());
    form.set("filename", "window.pdf");
    form.set("file", new Blob([textPdf()]), "window.pdf");
    form.set("processingMode", "automatic");
    form.set("courseId", COURSE_ID);
    form.set("generateExercises", "true");
    const response = await f.call(ALICE, "/intake/upload", {
      method: "POST",
      form,
    });
    assert.equal(response.status, 200);
    return response.json();
  }
  return { ...f, api, repository, persist, upload, runtime };
}

function actor(record, accountId = ALICE) {
  return {
    kind: "account",
    accountId,
    dataOwner: accountId,
    username: accountId === ALICE ? "Alice" : "Bob",
    role: "user",
    capabilities: ["own:uploads:write", "own:intake:confirm"],
    grantRevision: record.autoProcess.grantRevision,
  };
}

function draftOf(excerpt, page = 1) {
  return {
    schemaVersion: "unnc-stage2-v1",
    classification: {
      courseId: null,
      academicYear: null,
      term: null,
      officialWeek: null,
      title: "Synthetic reading",
      materialType: "reading",
      confidence: "medium",
      evidence: [{ page, excerpt }],
    },
    tasks: [],
    warnings: [],
    recallQuestions: [
      {
        prompt: `What is on page ${page}?`,
        sources: [{ page, excerpt }],
      },
    ],
  };
}

async function seedFourTextBatches(f) {
  const uploaded = await f.upload();
  const record = await f.repository.load(uploaded.intakeId);
  const pages = [1, 2, 3, 4].map((page) => ({
    page,
    unit: "page",
    text: `page-${page}-source`,
  }));
  const parentOperationId = crypto.randomUUID();
  const textBatches = await f.api.createTextBatchState({
    ownerId: ALICE,
    intakeId: uploaded.intakeId,
    parentOperationId,
    workingRevision: record.status.revision,
    originalSha256: record.original.serverSha256,
    pages,
    batches: pages.map((page) => [
      {
        page: page.page,
        unit: "page",
        start: 0,
        end: page.text.length,
        text: page.text,
      },
    ]),
  });
  textBatches.batches[0].state = "complete";
  textBatches.batches[0].outputHash = await f.api.requestHash(
    draftOf("page-1-source", 1),
  );
  textBatches.batches[1].state = "complete";
  textBatches.batches[1].outputHash = await f.api.requestHash(
    draftOf("page-2-source", 2),
  );
  record.pages = pages;
  record.textBatches = textBatches;
  delete record.visualPreparation;
  delete record.textParse;
  delete record.draft;
  record.status.draft = null;
  record.status.receipt = null;
  record.status.state = "awaiting_confirmation";
  record.status.document = {
    mediaType: "application/pdf",
    sourceUnit: "page",
    unitCount: 450,
  };
  record.status.failure = { code: "UNSAFE_OUTPUT", retryable: false };
  record.status.modelJob = {
    operationId: parentOperationId,
    state: "failed",
    revision: record.status.revision,
    attempt: record.status.attempt,
  };
  record.autoProcess.state = "failed";
  record.autoProcess.stage = "recognize";
  record.autoProcess.errorCode = "UNSAFE_OUTPUT";
  record.autoProcess.lease = null;
  record.workDeadline = null;
  await f.persist(record);
  await f.run(
    "INSERT INTO material_intake_operations(actor_id,route,operation_id,request_hash,state,receipt,intake_id) VALUES(?,?,?,?,?,?,?)",
    ALICE,
    "/intake/draft",
    parentOperationId,
    "c".repeat(64),
    "complete",
    "{}",
    uploaded.intakeId,
  );
  return {
    uploaded,
    b0: textBatches.batches[0].operationId,
    b1: textBatches.batches[1].operationId,
    b2: textBatches.batches[2].operationId,
    b3: textBatches.batches[3].operationId,
    parentOperationId,
    hashes: {
      b0: textBatches.batches[0].outputHash,
      b1: textBatches.batches[1].outputHash,
    },
  };
}

function beijingDay() {
  return new Date()
    .toLocaleString("sv-SE", { timeZone: "Asia/Shanghai" })
    .slice(0, 10);
}

async function putSettledCharge(f, attemptId, charged = 99978) {
  await f.run(
    "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,charged_cost_micros,state) VALUES(?,?,?,?,?,0,?,?, 'settled')",
    attemptId,
    beijingDay(),
    `native:${ALICE}`,
    "upload",
    "d".repeat(64),
    Math.max(charged, 1_000_000),
    charged,
  );
}

async function putCompleteReceipt(f, operationId, output, extra = {}) {
  await f.run(
    "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)",
    `stage2-budget:execution.${ALICE}.${operationId}`,
    JSON.stringify({
      requestHash: await f.api.requestHash(output),
      actorHash: "e".repeat(64),
      attemptId: extra.attemptId ?? crypto.randomUUID(),
      state: "complete",
      result: {
        outcome: "succeeded",
        code: null,
        billing: "reported",
        usage: { completionTokens: extra.completionTokens ?? 10 },
        executionSnapshotComplete: true,
        intakeId: extra.intakeId,
        operationId,
      },
      receipt: {
        output,
        capture: { originalSha256: extra.originalSha256 },
      },
    }),
  );
}

async function putSettledValidation(f, operationId, extra = {}) {
  const attemptId = extra.attemptId ?? OLD_ATTEMPT;
  await f.run(
    "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)",
    `stage2-budget:execution.${ALICE}.${operationId}`,
    JSON.stringify({
      requestHash: "d".repeat(64),
      actorHash: "e".repeat(64),
      attemptId,
      state: extra.state ?? "unknown",
      failurePhase: extra.failurePhase ?? "response_validation",
      failureDiagnostic: {
        validationStage: extra.validationStage ?? "inner_json",
        reason: extra.reason ?? "json_structure",
      },
      result: {
        outcome: "failed",
        code: extra.code ?? "UNSAFE_OUTPUT",
        billing: extra.billing ?? "reported",
        usage: extra.billing === "not_sent" ? null : { completionTokens: 1352 },
        providerRequestId: null,
      },
      ...(extra.receipt ? { receipt: extra.receipt } : {}),
    }),
  );
  if ((extra.billing ?? "reported") === "reported" && extra.charge !== false)
    await putSettledCharge(f, attemptId, extra.charged ?? 99978);
}

function serviceWith(f, provider, now = () => new Date()) {
  return new f.api.IntakeService({
    repository: f.repository,
    storage: f.storage,
    parser: f.api.createIntakeDocumentParser(),
    provider,
    validator: f.api.draftValidator,
    tasks: {},
    autoDraft: true,
    requestDrivenIntake: true,
    parseTimeoutMs: 2000,
    now,
  });
}

async function loadPayload(f, intakeId) {
  const row = await f.DB.prepare(
    "SELECT payload FROM material_intakes WHERE intake_id=?",
  )
    .bind(intakeId)
    .first();
  return JSON.parse(row.payload);
}

async function confirmOnce(f, service, principal, quote, operationId) {
  const input = f.api.buildFailedTextBatchRetryConfirm(quote, operationId);
  assert.equal(f.api.retryFailedTextBatchSchema.safeParse(input).success, true);
  return service.retryFailedTextBatch(principal, input);
}

for (const runtime of ["SQLite", "D1"]) {
  test(`${runtime} quote is eligible for settled validation without capture and confirm is required`, async (t) => {
    const f = await setup(t, runtime);
    const seeded = await seedFourTextBatches(f);
    await putSettledValidation(f, seeded.b2);
    const service = serviceWith(f, {
      provider: "deepseek",
      mode: "synthetic",
      async classify() {
        throw new Error("quote must not send");
      },
      async recoverCaptured() {
        throw new Error("quote must not recover");
      },
    });
    const before = await f.repository.load(seeded.uploaded.intakeId);
    const quote = await service.failedTextBatchRetryQuote(
      actor(before),
      seeded.uploaded.intakeId,
    );
    assert.equal(quote.eligible, true);
    assert.equal(quote.captureRecoverable, false);
    assert.equal(quote.resumeKind, "settled");
    assert.equal(quote.batchIndex, 2);
    assert.equal(quote.failedOperationId, seeded.b2);
    assert.equal(quote.failedAttemptId, OLD_ATTEMPT);
    assert.equal(quote.reason, "json_structure");
    const snapshot = JSON.parse(
      (
        await f.DB.prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
          .bind(`stage2-budget:execution.${ALICE}.${seeded.b2}`)
          .first()
      ).payload,
    );
    assert.equal(snapshot.result.chargedCostMicros, undefined);
    const copy = f.api.failedTextBatchRetryCopy(quote);
    assert.match(copy.newCharge, /再次交给 AI.*新的费用.*取消不会发送/);
    assert.match(copy.description, /已完成的部分会保留/);
    assert.doesNotMatch(
      JSON.stringify(copy),
      /这一批|json_structure|语法|发送身份/,
    );
    for (const invalid of [
      { ...quote, resumeKind: null },
      { ...quote, resumeKind: "capture", captureRecoverable: false },
      { ...quote, resumeKind: "not_sent", captureRecoverable: true },
      { ...quote, refusal: "unknown_billing" },
      { ...quote, eligible: false },
    ]) {
      assert.throws(
        () =>
          f.api.buildFailedTextBatchRetryConfirm(invalid, crypto.randomUUID()),
        /INELIGIBLE/,
      );
    }

    assert.equal(copy.confirm, "确认继续处理");
    const posted = f.api.buildFailedTextBatchRetryConfirm(
      quote,
      "33333333-3333-4333-8333-333333333333",
    );
    assert.equal(posted.failedOperationId, seeded.b2);
    assert.equal(posted.fingerprint, quote.fingerprint);
    assert.equal("reservedCostMicros" in posted, false);
    assert.deepEqual(classifiedSafe(before), {
      b0: seeded.b0,
      b1: seeded.b1,
      b2: seeded.b2,
      b3: seeded.b3,
    });
  });

  test(`${runtime} quote still eligible when stored diagnostic fields are not DTO-shaped`, async (t) => {
    const f = await setup(t, runtime);
    const seeded = await seedFourTextBatches(f);
    await putSettledValidation(f, seeded.b2, {
      validationStage: "not-a-stage",
      reason: "Unexpected token",
    });
    const service = serviceWith(f, {
      provider: "deepseek",
      mode: "synthetic",
      async classify() {
        throw new Error("quote must not send");
      },
    });
    const before = await f.repository.load(seeded.uploaded.intakeId);
    const quote = await service.failedTextBatchRetryQuote(
      actor(before),
      seeded.uploaded.intakeId,
    );
    assert.equal(quote.eligible, true);
    assert.equal(quote.reason, null);
    assert.equal(quote.validationStage, null);
    assert.equal(
      f.api.failedTextBatchRetryQuoteSchema.safeParse(quote).success,
      true,
    );
    assert.equal(f.api.safeQuoteReason("Unexpected token"), null);
    assert.equal(f.api.safeQuoteReason("json_structure"), "json_structure");
    assert.equal(f.api.safeQuoteValidationStage("not-a-stage"), null);
    assert.equal(f.api.safeQuoteAttemptId("not-uuid"), null);
    assert.equal(f.api.failedTextBatchRetryVisible({ state: "failed" }), true);
    assert.equal(
      f.api.failedTextBatchRetryVisible({
        state: "failed",
        errorCode: "RECLAIMED",
      }),
      false,
    );
    assert.equal(
      f.api.failedTextBatchRetryVisible({
        state: "failed",
        failureDiagnostic: "model_slots_busy",
      }),
      false,
    );
    assert.equal(
      f.api.failedTextBatchRetryQuoteStatus({
        eligible: false,
        refusal: "not_eligible",
      }),
      "",
    );
    assert.match(
      f.api.failedTextBatchRetryQuoteStatus({
        eligible: false,
        refusal: "unknown_billing",
      }),
      /结果尚未确认.*不会重复发送/,
    );
    assert.equal(f.api.failedTextBatchRetryVisible({ state: "paused" }), false);
    assert.equal(f.api.failedTextBatchRetryCopy(null).title, "继续处理");
    assert.equal(
      f.api.failedTextBatchRetryQuoteStatus(null, true).includes("无法确认"),
      true,
    );
  });

  test(`${runtime} cancel/no confirm does not mint a child or send`, async (t) => {
    const f = await setup(t, runtime);
    const seeded = await seedFourTextBatches(f);
    await putSettledValidation(f, seeded.b2);
    const classified = [];
    const service = serviceWith(f, {
      provider: "deepseek",
      mode: "synthetic",
      async classify(input) {
        classified.push(input.operationId);
        return draftOf("page-3-source");
      },
    });
    const before = await f.repository.load(seeded.uploaded.intakeId);
    await service.failedTextBatchRetryQuote(
      actor(before),
      seeded.uploaded.intakeId,
    );
    await f.api.runAutomaticUploads(f.repository, service, false, false, {
      ownerId: ALICE,
      intakeId: seeded.uploaded.intakeId,
    });
    assert.deepEqual(classified, []);
    const saved = await loadPayload(f, seeded.uploaded.intakeId);
    assert.equal(saved.textBatches.batches[2].operationId, seeded.b2);
    assert.equal(saved.textBatches.batches[2].state, "pending");
  });

  test(`${runtime} one confirm replaces only b2, preserves b0/b1, then runner completes b2 and b3`, async (t) => {
    const f = await setup(t, runtime);
    const seeded = await seedFourTextBatches(f);
    await putSettledValidation(f, seeded.b2);
    const classified = [];
    const service = serviceWith(f, {
      provider: "deepseek",
      mode: "synthetic",
      async classify(input) {
        classified.push({
          index: input.textBatch.index,
          operationId: input.operationId,
        });
        assert.notEqual(input.operationId, seeded.b2);
        assert.notEqual(input.operationId, seeded.b0);
        assert.notEqual(input.operationId, seeded.b1);
        assert.notEqual(input.operationId, OLD_B2);
        assert.notEqual(input.operationId, OLD_ATTEMPT);
        if (input.textBatch.index === 2) {
          assert.notEqual(input.operationId, seeded.b3);
          return draftOf("page-3-source", 3);
        }
        assert.equal(input.operationId, seeded.b3);
        return draftOf("page-4-source", 4);
      },
      async recoverCaptured(input) {
        const page = input.textBatch.index + 1;
        return draftOf(`page-${page}-source`, page);
      },
    });
    const before = await f.repository.load(seeded.uploaded.intakeId);
    const quote = await service.failedTextBatchRetryQuote(
      actor(before),
      seeded.uploaded.intakeId,
    );
    const operationId = crypto.randomUUID();
    const resumed = await confirmOnce(
      f,
      service,
      actor(before),
      quote,
      operationId,
    );
    assert.equal(resumed.modelJob.state, "queued");
    const replay = await confirmOnce(
      f,
      service,
      actor(before),
      quote,
      operationId,
    );
    assert.equal(replay.revision, resumed.revision);
    const queued = await loadPayload(f, seeded.uploaded.intakeId);
    const replaced = queued.textBatches.batches[2].operationId;
    assert.notEqual(replaced, seeded.b2);
    assert.notEqual(replaced, OLD_B2);
    assert.equal(queued.textBatches.batches[0].outputHash, seeded.hashes.b0);
    assert.equal(queued.textBatches.batches[1].outputHash, seeded.hashes.b1);
    assert.equal(queued.textBatches.batches[0].operationId, seeded.b0);
    assert.equal(queued.textBatches.batches[1].operationId, seeded.b1);
    assert.equal(queued.textBatches.batches[3].operationId, seeded.b3);
    assert.equal(queued.textBatches.batches[3].state, "pending");
    assert.deepEqual(
      queued.largePdfPreparation ?? null,
      before.largePdfPreparation ?? null,
    );
    await f.api.runAutomaticUploads(f.repository, service, false, false, {
      ownerId: ALICE,
      intakeId: seeded.uploaded.intakeId,
    });
    assert.equal(classified.length, 2);
    assert.equal(classified[0].index, 2);
    assert.equal(classified[0].operationId, replaced);
    assert.equal(classified[1].index, 3);
    assert.equal(classified[1].operationId, seeded.b3);
    const saved = await loadPayload(f, seeded.uploaded.intakeId);
    assert.equal(saved.textBatches.batches[2].state, "complete");
    assert.equal(saved.textBatches.batches[2].operationId, replaced);
    assert.equal(saved.textBatches.batches[3].state, "complete");
    assert.equal(saved.textBatches.batches[3].operationId, seeded.b3);
    assert.equal(saved.textBatches.batches[0].operationId, seeded.b0);
    assert.equal(saved.textBatches.batches[1].operationId, seeded.b1);
    assert.equal(saved.status.modelJob.state, "complete");
    assert.equal(saved.status.failure, null);
    assert.equal(saved.draft.value.recallQuestions.length, 4);
    assert.equal(saved.status.draft.value.recallQuestions.length, 4);
    const oldSnapshot = JSON.parse(
      (
        await f.DB.prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
          .bind(`stage2-budget:execution.${ALICE}.${seeded.b2}`)
          .first()
      ).payload,
    );
    assert.equal(oldSnapshot.state, "unknown");
    assert.equal(oldSnapshot.result.billing, "reported");
    assert.equal(oldSnapshot.attemptId, OLD_ATTEMPT);
    assert.equal(oldSnapshot.receipt, undefined);
  });

  test(`${runtime} completed chargedRetry batches assemble one draft with zero new sends`, async (t) => {
    const f = await setup(t, runtime);
    const seeded = await seedFourTextBatches(f);
    const record = await f.repository.load(seeded.uploaded.intakeId);
    record.textBatches = await f.api.resumeSettledValidationTextBatch(
      record.textBatches,
      record.pages,
      2,
    );
    const charged = record.textBatches.batches[2].operationId;
    assert.notEqual(charged, seeded.b2);
    for (const [index, excerpt] of [
      "page-1-source",
      "page-2-source",
      "page-3-source",
      "page-4-source",
    ].entries()) {
      record.textBatches.batches[index].state = "complete";
      record.textBatches.batches[index].outputHash = await f.api.requestHash(
        draftOf(excerpt, index + 1),
      );
    }
    record.status.failure = {
      code: "IDEMPOTENCY_CONFLICT",
      retryable: false,
    };
    record.autoProcess.state = "failed";
    record.autoProcess.errorCode = "IDEMPOTENCY_CONFLICT";
    record.autoProcess.lease = null;
    record.workDeadline = null;
    record.draft = null;
    record.status.draft = null;
    record.largePdfPreparation = { state: "collecting", images: [] };
    await f.persist(record);
    assert.equal(f.api.completedTextBatchesNeedDraft(record), true);
    assert.equal(f.api.terminalAutomaticParseFailure(record), false);
    assert.equal(
      (await f.repository.automaticCandidates(new Date(), 24)).some(
        (item) => item.status.intakeId === seeded.uploaded.intakeId,
      ),
      true,
    );
    assert.ok(
      await f.DB.prepare(
        `SELECT intake_id FROM material_intakes WHERE intake_id=? AND ${f.api.ASSEMBLE_COMPLETED_TEXT_BATCHES_SQL}`,
      )
        .bind(seeded.uploaded.intakeId)
        .first(),
    );
    const dryRun = await f.api.runAutomaticUploads(
      f.repository,
      serviceWith(f, {
        provider: "deepseek",
        mode: "synthetic",
        async classify() {
          throw new Error("dryRun must not send");
        },
      }),
      true,
    );
    assert.equal(dryRun.includes(seeded.uploaded.intakeId), true);
    const originalSha256 = record.original.serverSha256;
    for (const [index, operationId] of [
      seeded.b0,
      seeded.b1,
      charged,
      seeded.b3,
    ].entries()) {
      await putCompleteReceipt(
        f,
        operationId,
        draftOf(`page-${index + 1}-source`, index + 1),
        { intakeId: seeded.uploaded.intakeId, originalSha256 },
      );
    }
    const classified = [];
    const recovered = [];
    const service = serviceWith(f, {
      provider: "deepseek",
      mode: "synthetic",
      async classify(input) {
        classified.push(input.operationId);
        throw new Error("assemble must not send");
      },
      async recoverCaptured(input) {
        recovered.push(input.operationId);
        assert.notEqual(input.operationId, OLD_B2);
        assert.notEqual(input.operationId, OLD_ATTEMPT);
        const row = await f.DB.prepare(
          "SELECT payload FROM workbench_snapshot WHERE id=?",
        )
          .bind(`stage2-budget:execution.${ALICE}.${input.operationId}`)
          .first();
        const snapshot = JSON.parse(row.payload);
        assert.equal(snapshot.state, "complete");
        assert.equal(snapshot.result.code, null);
        assert.equal(snapshot.result.billing, "reported");
        assert.equal(snapshot.result.executionSnapshotComplete, true);
        assert.equal(typeof snapshot.receipt.output, "object");
        return snapshot.receipt.output;
      },
    });
    const [first, second] = await Promise.all([
      f.api.runAutomaticUploads(f.repository, service, false, false, {
        ownerId: ALICE,
        intakeId: seeded.uploaded.intakeId,
      }),
      f.api.runAutomaticUploads(f.repository, service, false, false, {
        ownerId: ALICE,
        intakeId: seeded.uploaded.intakeId,
      }),
    ]);
    const third = await f.api.runAutomaticUploads(
      f.repository,
      service,
      false,
      false,
      { ownerId: ALICE, intakeId: seeded.uploaded.intakeId },
    );
    assert.deepEqual(classified, []);
    assert.equal(recovered.length, 4);
    assert.equal(new Set(recovered).size, 4);
    assert.ok(recovered.includes(seeded.b0));
    assert.ok(recovered.includes(seeded.b1));
    assert.ok(recovered.includes(charged));
    assert.ok(recovered.includes(seeded.b3));
    const saved = await loadPayload(f, seeded.uploaded.intakeId);
    assert.equal(saved.status.modelJob.state, "complete");
    assert.equal(saved.status.failure, null);
    assert.equal(saved.draft.value.recallQuestions.length, 4);
    assert.equal(saved.status.draft.value.recallQuestions.length, 4);
    assert.equal(saved.textBatches.batches[0].operationId, seeded.b0);
    assert.equal(saved.textBatches.batches[1].operationId, seeded.b1);
    assert.equal(saved.textBatches.batches[2].operationId, charged);
    assert.equal(saved.textBatches.batches[2].chargedRetry, 1);
    assert.equal(saved.textBatches.batches[3].operationId, seeded.b3);
    assert.equal(first.length + second.length > 0, true);
    assert.equal(third.length, 0);
  });

  test(`${runtime} enqueue resume-recognize of four complete batches queues without a new send`, async (t) => {
    const f = await setup(t, runtime);
    const seeded = await seedFourTextBatches(f);
    const record = await f.repository.load(seeded.uploaded.intakeId);
    record.textBatches = await f.api.resumeSettledValidationTextBatch(
      record.textBatches,
      record.pages,
      2,
    );
    const charged = record.textBatches.batches[2].operationId;
    for (const [index, excerpt] of [
      "page-1-source",
      "page-2-source",
      "page-3-source",
      "page-4-source",
    ].entries()) {
      record.textBatches.batches[index].state = "complete";
      record.textBatches.batches[index].outputHash = await f.api.requestHash(
        draftOf(excerpt, index + 1),
      );
    }
    record.status.failure = {
      code: "IDEMPOTENCY_CONFLICT",
      retryable: false,
    };
    record.autoProcess.state = "failed";
    record.autoProcess.errorCode = "IDEMPOTENCY_CONFLICT";
    record.autoProcess.lease = null;
    record.workDeadline = null;
    record.draft = null;
    record.largePdfPreparation = { state: "collecting", images: [] };
    await f.persist(record);
    const classified = [];
    const service = serviceWith(f, {
      provider: "deepseek",
      mode: "synthetic",
      async classify(input) {
        classified.push(input.operationId);
        throw new Error("enqueue must not send");
      },
      async recoverCaptured() {
        throw new Error("enqueue itself must not recover");
      },
    });
    const queued = await service.enqueue(actor(record), {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      intakeId: seeded.uploaded.intakeId,
      expectedRevision: record.status.revision,
      autoProcess: { courseId: COURSE_ID, generateExercises: true },
    });
    assert.equal(queued.modelJob.state, "queued");
    assert.deepEqual(classified, []);
    const saved = await loadPayload(f, seeded.uploaded.intakeId);
    assert.equal(saved.textBatches.batches[0].operationId, seeded.b0);
    assert.equal(saved.textBatches.batches[1].operationId, seeded.b1);
    assert.equal(saved.textBatches.batches[2].operationId, charged);
    assert.equal(saved.textBatches.batches[3].operationId, seeded.b3);
    assert.equal(saved.autoProcess.state, "queued");
    assert.equal(saved.draft, null);
  });

  test(`${runtime} concurrent confirms mint one child and send once`, async (t) => {
    const f = await setup(t, runtime);
    const seeded = await seedFourTextBatches(f);
    await putSettledValidation(f, seeded.b2);
    let offset = 0;
    const classified = [];
    const service = serviceWith(
      f,
      {
        provider: "deepseek",
        mode: "synthetic",
        async classify(input) {
          classified.push(input.operationId);
          offset = 210_000;
          return draftOf("page-3-source");
        },
      },
      () => new Date(Date.now() + offset),
    );
    const before = await f.repository.load(seeded.uploaded.intakeId);
    const quote = await service.failedTextBatchRetryQuote(
      actor(before),
      seeded.uploaded.intakeId,
    );
    const results = await Promise.allSettled([
      confirmOnce(f, service, actor(before), quote, crypto.randomUUID()),
      confirmOnce(f, service, actor(before), quote, crypto.randomUUID()),
    ]);
    const accepted = results.filter((item) => item.status === "fulfilled");
    const rejected = results.filter((item) => item.status === "rejected");
    assert.equal(accepted.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.code, "REVISION_CONFLICT");
    await f.api.runAutomaticUploads(f.repository, service, false, false, {
      ownerId: ALICE,
      intakeId: seeded.uploaded.intakeId,
    });
    assert.equal(classified.length, 1);
    const saved = await loadPayload(f, seeded.uploaded.intakeId);
    assert.equal(saved.textBatches.batches[2].operationId, classified[0]);
  });

  test(`${runtime} stale revision, other owner, later batch, running job and unknown billing are refused`, async (t) => {
    const f = await setup(t, runtime);
    const seeded = await seedFourTextBatches(f);
    await putSettledValidation(f, seeded.b2);
    const service = serviceWith(f, {
      provider: "deepseek",
      mode: "synthetic",
      async classify() {
        throw new Error("refused paths must not send");
      },
    });
    const before = await f.repository.load(seeded.uploaded.intakeId);
    const quote = await service.failedTextBatchRetryQuote(
      actor(before),
      seeded.uploaded.intakeId,
    );
    const stale = f.api.buildFailedTextBatchRetryConfirm(
      quote,
      crypto.randomUUID(),
    );
    stale.expectedRevision = crypto.randomUUID();
    await assert.rejects(
      () => service.retryFailedTextBatch(actor(before), stale),
      (error) => error.code === "REVISION_CONFLICT",
    );
    await assert.rejects(
      () =>
        service.failedTextBatchRetryQuote(
          actor(before, BOB),
          seeded.uploaded.intakeId,
        ),
      (error) => error.code === "NOT_FOUND" || error.code === "FORBIDDEN",
    );
    const wrongBatch = f.api.buildFailedTextBatchRetryConfirm(
      quote,
      crypto.randomUUID(),
    );
    wrongBatch.batchIndex = 3;
    await assert.rejects(
      () => service.retryFailedTextBatch(actor(before), wrongBatch),
      (error) =>
        error.code === "INVALID_INPUT" || error.code === "REVISION_CONFLICT",
    );
    const running = await f.repository.load(seeded.uploaded.intakeId);
    running.status.modelJob.state = "running";
    running.workDeadline = new Date(Date.now() + 60_000).toISOString();
    await f.persist(running);
    const runningQuote = await service.failedTextBatchRetryQuote(
      actor(running),
      seeded.uploaded.intakeId,
    );
    assert.equal(runningQuote.eligible, false);
    assert.equal(runningQuote.refusal, "running");
    const idle = await f.repository.load(seeded.uploaded.intakeId);
    idle.status.modelJob.state = "failed";
    idle.workDeadline = null;
    await f.persist(idle);
    await f.run(
      "DELETE FROM workbench_snapshot WHERE id=?",
      `stage2-budget:execution.${ALICE}.${seeded.b2}`,
    );
    await putSettledValidation(f, seeded.b2, {
      billing: "unknown",
      code: "UNAVAILABLE",
    });
    const unknownQuote = await service.failedTextBatchRetryQuote(
      actor(idle),
      seeded.uploaded.intakeId,
    );
    assert.equal(unknownQuote.eligible, false);
    assert.equal(unknownQuote.refusal, "unknown_billing");
  });

  test(`${runtime} a stored capture completes the old child without a new send`, async (t) => {
    const f = await setup(t, runtime);
    const seeded = await seedFourTextBatches(f);
    await putSettledValidation(f, seeded.b2, {
      receipt: { attemptId: OLD_ATTEMPT, output: draftOf("page-3-source") },
    });
    const classified = [];
    const recovered = [];
    const service = serviceWith(f, {
      provider: "deepseek",
      mode: "synthetic",
      async classify(input) {
        classified.push(input.operationId);
        return draftOf("page-3-source");
      },
      async recoverCaptured(input) {
        recovered.push(input.operationId);
        return draftOf(
          `page-${input.textBatch.index + 1}-source`,
          input.textBatch.index + 1,
        );
      },
    });
    const before = await f.repository.load(seeded.uploaded.intakeId);
    const quote = await service.failedTextBatchRetryQuote(
      actor(before),
      seeded.uploaded.intakeId,
    );
    assert.equal(quote.captureRecoverable, true);
    assert.equal(quote.resumeKind, "capture");
    await confirmOnce(f, service, actor(before), quote, crypto.randomUUID());
    assert.deepEqual(classified, []);
    assert.deepEqual(recovered, [seeded.b2]);
    const saved = await loadPayload(f, seeded.uploaded.intakeId);
    assert.equal(saved.textBatches.batches[2].operationId, seeded.b2);
    assert.equal(saved.textBatches.batches[2].state, "complete");
  });

  test(`${runtime} recover throw leaves no retry grant and cancel/double-click keep one operation id`, async (t) => {
    const f = await setup(t, runtime);
    const seeded = await seedFourTextBatches(f);
    await putSettledValidation(f, seeded.b2, {
      receipt: { attemptId: OLD_ATTEMPT, output: draftOf("page-3-source") },
    });
    const service = serviceWith(f, {
      provider: "deepseek",
      mode: "synthetic",
      async classify() {
        throw new Error("recover throw must not classify");
      },
      async recoverCaptured() {
        throw new f.api.IntakeError("UNAVAILABLE", 503, true);
      },
    });
    const before = await f.repository.load(seeded.uploaded.intakeId);
    const quote = await service.failedTextBatchRetryQuote(
      actor(before),
      seeded.uploaded.intakeId,
    );
    assert.equal(quote.captureRecoverable, true);
    assert.equal(
      f.api.failedTextBatchRetryDialogEvent(
        "cancel",
        quote,
        crypto.randomUUID(),
      ),
      null,
    );
    const operationId = crypto.randomUUID();
    const first = f.api.failedTextBatchRetryDialogEvent(
      "confirm",
      quote,
      operationId,
    );
    const second = f.api.failedTextBatchRetryDialogEvent(
      "confirm",
      quote,
      operationId,
    );
    assert.deepEqual(first, second);
    await assert.rejects(
      () => confirmOnce(f, service, actor(before), quote, operationId),
      (error) => error.code === "UNAVAILABLE",
    );
    const grantId = `stage2-budget:text-batch-retry-dispatch.${ALICE}.${OLD_ATTEMPT}`;
    assert.equal(
      await f.DB.prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
        .bind(grantId)
        .first(),
      null,
    );
    const saved = await loadPayload(f, seeded.uploaded.intakeId);
    assert.equal(saved.textBatches.batches[2].operationId, seeded.b2);
    assert.equal(saved.textBatches.batches[2].state, "pending");
    assert.equal(saved.status.revision, before.status.revision);
  });

  test(`${runtime} enqueue still will not resend reported_unknown and a new failure is not auto-retried`, async (t) => {
    const f = await setup(t, runtime);
    const seeded = await seedFourTextBatches(f);
    await putSettledValidation(f, seeded.b2);
    const classified = [];
    const service = serviceWith(f, {
      provider: "deepseek",
      mode: "synthetic",
      async classify(input) {
        classified.push(input.operationId);
        throw Object.assign(new f.api.IntakeError("UNSAFE_OUTPUT", 422), {
          retryable: false,
        });
      },
      async recoverCaptured() {
        throw new Error("reported_unknown enqueue must not invent a capture");
      },
    });
    const before = await f.repository.load(seeded.uploaded.intakeId);
    await service.enqueue(actor(before), {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      intakeId: seeded.uploaded.intakeId,
      expectedRevision: before.status.revision,
      autoProcess: { courseId: COURSE_ID, generateExercises: true },
    });
    const afterEnqueue = await loadPayload(f, seeded.uploaded.intakeId);
    assert.equal(afterEnqueue.textBatches.batches[2].operationId, seeded.b2);
    assert.deepEqual(classified, []);
    const ready = await f.repository.load(seeded.uploaded.intakeId);
    const quote = await service.failedTextBatchRetryQuote(
      actor(ready),
      seeded.uploaded.intakeId,
    );
    await confirmOnce(f, service, actor(ready), quote, crypto.randomUUID());
    await f.api.runAutomaticUploads(f.repository, service, false, false, {
      ownerId: ALICE,
      intakeId: seeded.uploaded.intakeId,
    });
    assert.equal(classified.length, 1);
    assert.notEqual(classified[0], seeded.b2);
    await f.api.runAutomaticUploads(f.repository, service, false, false, {
      ownerId: ALICE,
      intakeId: seeded.uploaded.intakeId,
    });
    assert.equal(classified.length, 1);
  });

  test(`${runtime} exhausted in-site amount ledger does not block the explicit retry`, async (t) => {
    const f = await setup(t, runtime);
    const seeded = await seedFourTextBatches(f);
    await putSettledValidation(f, seeded.b2);
    await putSettledCharge(f, crypto.randomUUID(), 10_000_000);
    const classified = [];
    const service = serviceWith(f, {
      provider: "deepseek",
      mode: "synthetic",
      async classify(input) {
        classified.push(input.operationId);
        return draftOf(
          `page-${input.textBatch.index + 1}-source`,
          input.textBatch.index + 1,
        );
      },
    });
    const before = await f.repository.load(seeded.uploaded.intakeId);
    const quote = await service.failedTextBatchRetryQuote(
      actor(before),
      seeded.uploaded.intakeId,
    );
    assert.equal(quote.eligible, true);
    await confirmOnce(f, service, actor(before), quote, crypto.randomUUID());
    await f.api.runAutomaticUploads(f.repository, service, false, false, {
      ownerId: ALICE,
      intakeId: seeded.uploaded.intakeId,
    });
    assert.equal(classified.includes(seeded.b2), false);
    assert.equal(classified.length >= 1, true);
  });

  test(`${runtime} CAS conflict rolls back the grant and the same confirm identity can continue`, async (t) => {
    const f = await setup(t, runtime);
    const seeded = await seedFourTextBatches(f);
    await putSettledValidation(f, seeded.b2);
    const service = serviceWith(f, {
      provider: "deepseek",
      mode: "synthetic",
      async classify() {
        throw new Error("conflict path must not send");
      },
    });
    const before = await f.repository.load(seeded.uploaded.intakeId);
    const quote = await service.failedTextBatchRetryQuote(
      actor(before),
      seeded.uploaded.intakeId,
    );
    const operationId = crypto.randomUUID();
    const original = f.repository.change.bind(f.repository);
    let first = true;
    f.repository.change = async (...args) => {
      if (first) {
        first = false;
        const latest = await f.repository.load(seeded.uploaded.intakeId);
        latest.status.revision = crypto.randomUUID();
        await f.persist(latest);
      }
      return original(...args);
    };
    await assert.rejects(
      () => confirmOnce(f, service, actor(before), quote, operationId),
      (error) =>
        error.code === "REVISION_CONFLICT" || error.code === "UNAVAILABLE",
    );
    const grantId = `stage2-budget:text-batch-retry-dispatch.${ALICE}.${OLD_ATTEMPT}`;
    assert.equal(
      await f.DB.prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
        .bind(grantId)
        .first(),
      null,
    );
    f.repository.change = original;
    const ready = await f.repository.load(seeded.uploaded.intakeId);
    ready.status.revision = before.status.revision;
    await f.persist(ready);
    const again = await service.failedTextBatchRetryQuote(
      actor(ready),
      seeded.uploaded.intakeId,
    );
    const resumed = await confirmOnce(
      f,
      service,
      actor(ready),
      again,
      operationId,
    );
    assert.equal(resumed.modelJob.state, "queued");
  });

  test(`${runtime} put/commit conflict on a competing revision does not dispatch and a later confirm still works`, async (t) => {
    const f = await setup(t, runtime);
    const seeded = await seedFourTextBatches(f);
    await putSettledValidation(f, seeded.b2);
    const service = serviceWith(f, {
      provider: "deepseek",
      mode: "synthetic",
      async classify() {
        throw new Error("put conflict must not send");
      },
    });
    const before = await f.repository.load(seeded.uploaded.intakeId);
    const quote = await service.failedTextBatchRetryQuote(
      actor(before),
      seeded.uploaded.intakeId,
    );
    const original = f.repository.change.bind(f.repository);
    f.repository.change = async () => false;
    await assert.rejects(
      () => confirmOnce(f, service, actor(before), quote, crypto.randomUUID()),
      (error) => error.code === "REVISION_CONFLICT",
    );
    f.repository.change = original;
    const grantId = `stage2-budget:text-batch-retry-dispatch.${ALICE}.${OLD_ATTEMPT}`;
    assert.equal(
      await f.DB.prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
        .bind(grantId)
        .first(),
      null,
    );
    const resumed = await confirmOnce(
      f,
      service,
      actor(before),
      quote,
      crypto.randomUUID(),
    );
    assert.notEqual(resumed.revision, before.status.revision);
    // Cross-isolate duplicates rely on the same D1 INSERT WHERE NOT EXISTS in
    // the CAS batch; this isolate gate is covered by the concurrent confirm test.
  });

  test(`${runtime} provider quota not_sent can be explicitly resumed without resending the same child`, async (t) => {
    const f = await setup(t, runtime);
    const seeded = await seedFourTextBatches(f);
    await putSettledValidation(f, seeded.b2);
    let offset = 0;
    const classified = [];
    const service = serviceWith(
      f,
      {
        provider: "deepseek",
        mode: "synthetic",
        async classify(input) {
          classified.push(input.operationId);
          throw new f.api.ModelNotSentError("USAGE_LIMIT", 429, true);
        },
      },
      () => new Date(Date.now() + offset),
    );
    const before = await f.repository.load(seeded.uploaded.intakeId);
    const quote = await service.failedTextBatchRetryQuote(
      actor(before),
      seeded.uploaded.intakeId,
    );
    await confirmOnce(f, service, actor(before), quote, crypto.randomUUID());
    const minted = await loadPayload(f, seeded.uploaded.intakeId);
    const paidChild = minted.textBatches.batches[2].operationId;
    await f.api.runAutomaticUploads(f.repository, service, false, false, {
      ownerId: ALICE,
      intakeId: seeded.uploaded.intakeId,
    });
    offset = 210_000;
    const refused = await loadPayload(f, seeded.uploaded.intakeId);
    refused.status.modelJob.state = "failed";
    refused.autoProcess.state = "failed";
    refused.workDeadline = null;
    await f.persist(refused);
    await f.run(
      "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)",
      `stage2-budget:execution.${ALICE}.${paidChild}`,
      JSON.stringify({
        attemptId: crypto.randomUUID(),
        state: "not_sent",
        result: { billing: "not_sent", code: "UNAVAILABLE", usage: null },
      }),
    );
    const zeroQuote = await service.failedTextBatchRetryQuote(
      actor(await f.repository.load(seeded.uploaded.intakeId)),
      seeded.uploaded.intakeId,
    );
    assert.equal(zeroQuote.eligible, true);
    assert.equal(zeroQuote.resumeKind, "not_sent");
    const zeroCopy = f.api.failedTextBatchRetryCopy(zeroQuote);
    assert.equal(zeroCopy.description.includes("没有发出"), true);
    const afterZero = await confirmOnce(
      f,
      service,
      actor(await f.repository.load(seeded.uploaded.intakeId)),
      zeroQuote,
      crypto.randomUUID(),
    );
    const replaced = await loadPayload(f, seeded.uploaded.intakeId);
    assert.notEqual(replaced.textBatches.batches[2].operationId, paidChild);
    assert.equal(replaced.textBatches.batches[2].chargedRetry, 1);
    assert.equal(classified.includes(paidChild), true);
    assert.equal(
      classified.includes(replaced.textBatches.batches[2].operationId),
      false,
    );
    assert.equal(afterZero.modelJob.state, "queued");
    offset = 0;
    await f.api.runAutomaticUploads(f.repository, service, false, false, {
      ownerId: ALICE,
      intakeId: seeded.uploaded.intakeId,
    });
    assert.equal(classified.filter((id) => id === paidChild).length, 1);
    assert.equal(
      classified.includes(replaced.textBatches.batches[2].operationId),
      true,
    );
  });
}

function classifiedSafe(record) {
  return {
    b0: record.textBatches.batches[0].operationId,
    b1: record.textBatches.batches[1].operationId,
    b2: record.textBatches.batches[2].operationId,
    b3: record.textBatches.batches[3].operationId,
  };
}
