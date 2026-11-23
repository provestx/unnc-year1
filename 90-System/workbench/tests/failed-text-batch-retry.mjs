// Explicit settled-validation retry. Synthetic model, real service, runner, SQLite and D1.
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import { runtimeFixture, ALICE, BOB } from "./fixtures/stage2-runtime-fixture.mjs";
import { COURSE_ID, textPdf } from "./fixtures/stage2-dataset.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

const OLD_B2 = "a37466e6-2408-45df-8c73-93e613d077b8";
const OLD_ATTEMPT = "ae5ab8fd-842d-44ce-806a-8a80924fee54";

async function setup(t, runtime) {
  const api = await stage2Api(t, {
    additionalExports:
      'export {IntakeRepository} from "./cloud/intake/repository.ts";export {IntakeService} from "./cloud/intake/service.ts";export {IntakeError} from "./lib/intake/errors.ts";export {draftValidator} from "./lib/intake/validation.ts";export {runAutomaticUploads} from "./cloud/intake/automatic-runner.ts";export * from "./cloud/intake/automatic-processing.ts";export * from "./cloud/access/automatic-intake-authority.ts";export {bindSiteMaintenance} from "./cloud/access/site-maintenance.ts";export {createTextBatchState} from "./cloud/intake/batch-state.ts";export {failedTextBatchRetryQuoteSchema,retryFailedTextBatchSchema} from "./lib/stage2-contracts.ts";export {buildFailedTextBatchRetryConfirm,failedTextBatchRetryCopy} from "./lib/intake/failed-text-batch-retry.ts";export {D1DailyUsage} from "./cloud/intake/daily-usage.ts";',
  });
  const f = await runtimeFixture(t, {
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
      { prompt: "What is on the page?", sources: [{ page: 1, excerpt }] },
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
  textBatches.batches[0].outputHash = "a".repeat(64);
  textBatches.batches[1].state = "complete";
  textBatches.batches[1].outputHash = "b".repeat(64);
  record.pages = pages;
  record.textBatches = textBatches;
  delete record.largePdfPreparation;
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
    hashes: { b0: "a".repeat(64), b1: "b".repeat(64) },
  };
}

async function putSettledValidation(f, operationId, extra = {}) {
  await f.run(
    "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)",
    `stage2-budget:execution.${ALICE}.${operationId}`,
    JSON.stringify({
      requestHash: "d".repeat(64),
      actorHash: "e".repeat(64),
      attemptId: extra.attemptId ?? OLD_ATTEMPT,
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
        usage: { completionTokens: 1352 },
        chargedCostMicros: 99978,
      },
      ...(extra.receipt ? { receipt: extra.receipt } : {}),
    }),
  );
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
  assert.equal(
    f.api.retryFailedTextBatchSchema.safeParse(input).success,
    true,
  );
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
    assert.equal(quote.requiresNewCharge, true);
    assert.equal(quote.captureRecoverable, false);
    assert.equal(quote.batchIndex, 2);
    assert.equal(quote.failedOperationId, seeded.b2);
    assert.equal(quote.failedAttemptId, OLD_ATTEMPT);
    assert.equal(quote.previousChargedMicros, 99978);
    assert.equal(quote.reason, "json_structure");
    const copy = f.api.failedTextBatchRetryCopy(quote);
    assert.equal(copy.unrefunded.includes("不会退回"), true);
    assert.equal(copy.newCharge.includes("确认后才会新增"), true);
    assert.equal(copy.syntax.includes("未转义换行"), true);
    assert.equal(copy.confirm, "确认新增费用并重做这一批");
    assert.deepEqual(classifiedSafe(before), {
      b0: seeded.b0,
      b1: seeded.b1,
      b2: seeded.b2,
      b3: seeded.b3,
    });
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

  test(`${runtime} one confirm replaces only b2, preserves b0/b1, then runner sends the new child once and leaves b3 pending until success`, async (t) => {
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
          classified.push({
            index: input.textBatch.index,
            operationId: input.operationId,
          });
          assert.notEqual(input.operationId, seeded.b2);
          assert.notEqual(input.operationId, seeded.b0);
          assert.notEqual(input.operationId, seeded.b1);
          assert.notEqual(input.operationId, seeded.b3);
          assert.notEqual(input.operationId, OLD_B2);
          assert.notEqual(input.operationId, OLD_ATTEMPT);
          offset = 210_000;
          return draftOf("page-3-source");
        },
        async recoverCaptured() {
          throw new Error("no capture for the failed child");
        },
      },
      () => new Date(Date.now() + offset),
    );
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
    await f.api.runAutomaticUploads(f.repository, service, false, false, {
      ownerId: ALICE,
      intakeId: seeded.uploaded.intakeId,
    });
    assert.equal(classified.length, 1);
    assert.equal(classified[0].index, 2);
    assert.equal(classified[0].operationId, replaced);
    const saved = await loadPayload(f, seeded.uploaded.intakeId);
    assert.equal(saved.textBatches.batches[2].state, "complete");
    assert.equal(saved.textBatches.batches[2].operationId, replaced);
    assert.equal(saved.textBatches.batches[3].state, "pending");
    assert.equal(saved.textBatches.batches[3].operationId, seeded.b3);
    const oldSnapshot = JSON.parse(
      (
        await f.DB.prepare(
          "SELECT payload FROM workbench_snapshot WHERE id=?",
        )
          .bind(`stage2-budget:execution.${ALICE}.${seeded.b2}`)
          .first()
      ).payload,
    );
    assert.equal(oldSnapshot.state, "unknown");
    assert.equal(oldSnapshot.result.billing, "reported");
    assert.equal(oldSnapshot.attemptId, OLD_ATTEMPT);
    assert.equal(oldSnapshot.receipt, undefined);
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
    await putSettledValidation(f, seeded.b2, { billing: "unknown", code: "UNAVAILABLE" });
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
    assert.equal(quote.requiresNewCharge, false);
    await confirmOnce(f, service, actor(before), quote, crypto.randomUUID());
    assert.deepEqual(classified, []);
    assert.deepEqual(recovered, [seeded.b2]);
    const saved = await loadPayload(f, seeded.uploaded.intakeId);
    assert.equal(saved.textBatches.batches[2].operationId, seeded.b2);
    assert.equal(saved.textBatches.batches[2].state, "complete");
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
}

function classifiedSafe(record) {
  return {
    b0: record.textBatches.batches[0].operationId,
    b1: record.textBatches.batches[1].operationId,
    b2: record.textBatches.batches[2].operationId,
    b3: record.textBatches.batches[3].operationId,
  };
}
