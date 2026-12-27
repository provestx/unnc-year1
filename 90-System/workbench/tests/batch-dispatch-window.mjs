// Text/visual batch dispatch window. Synthetic model, real service, runner, SQLite and D1.
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import { runtimeFixture, ALICE } from "./fixtures/stage2-runtime-fixture.mjs";
import { COURSE_ID, textPdf } from "./fixtures/stage2-dataset.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

const OLD_CHILD = "d2e6c643-3ec2-4aef-869a-3bf61fb0f3bb";
const CURRENT_B2 = "019eb6ad-a306-43e5-8f22-5ac994a5b50f";

function childId(hash) {
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

test("production b2 operation is the one replacement of the removed child", () => {
  const hash = createHash("sha256")
    .update(
      JSON.stringify({
        namespace: "unnc-text-batch-not-sent-retry-v1",
        previous: OLD_CHILD,
      }),
    )
    .digest("hex");
  assert.equal(childId(hash), CURRENT_B2);
});

async function setup(t, runtime) {
  const api = await stage2Api(t, {
    additionalExports:
      'export {R2LargeUploadStorage} from "./cloud/intake/large-upload-storage.ts";export {IntakeRepository} from "./cloud/intake/repository.ts";export {IntakeService} from "./cloud/intake/service.ts";export {IntakeError, ModelNotSentError} from "./lib/intake/errors.ts";export {draftValidator} from "./lib/intake/validation.ts";export {runAutomaticUploads} from "./cloud/intake/automatic-runner.ts";export * from "./cloud/intake/automatic-processing.ts";export * from "./cloud/intake/automatic-runner-lease.ts";export * from "./cloud/access/automatic-intake-authority.ts";export {bindSiteMaintenance} from "./cloud/access/site-maintenance.ts";export {createTextBatchState, advanceTextBatch, verifyTextBatchState} from "./cloud/intake/batch-state.ts";export {createVisualBatchState} from "./cloud/intake/visual-batch-state.ts";',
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

function actor(record) {
  return {
    kind: "account",
    accountId: ALICE,
    dataOwner: ALICE,
    username: "Alice",
    role: "user",
    capabilities: ["own:uploads:write", "own:intake:confirm"],
    grantRevision: record.autoProcess.grantRevision,
  };
}

function draftOf(excerpt) {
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
      evidence: [{ page: 1, excerpt }],
    },
    tasks: [],
    warnings: [],
    recallQuestions: [
      { prompt: "What is on the page?", sources: [{ page: 1, excerpt }] },
    ],
  };
}

async function operationIdFor(api, binding) {
  return childId(await api.requestHash(binding));
}

async function seedFourTextBatches(f, { jobState, autoState, retryMode }) {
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
  const originalB2 = textBatches.batches[2].operationId;
  textBatches.batches[0].state = "complete";
  textBatches.batches[0].outputHash = "a".repeat(64);
  textBatches.batches[1].state = "complete";
  textBatches.batches[1].outputHash = "b".repeat(64);
  if (retryMode === 1) {
    textBatches.batches[2].retry = 1;
    textBatches.batches[2].operationId = await operationIdFor(f.api, {
      namespace: "unnc-text-batch-not-sent-retry-v1",
      previous: originalB2,
    });
  }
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
    unitCount: 4,
  };
  record.status.failure =
    jobState === "failed" ? { code: "UNAVAILABLE", retryable: true } : null;
  record.status.modelJob = {
    operationId: parentOperationId,
    state: jobState,
    revision: record.status.revision,
    attempt: record.status.attempt,
  };
  record.autoProcess.state = autoState;
  record.autoProcess.stage = "recognize";
  record.autoProcess.errorCode = jobState === "failed" ? "UNAVAILABLE" : null;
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
    originalB2,
    b0: textBatches.batches[0].operationId,
    b1: textBatches.batches[1].operationId,
    b2: textBatches.batches[2].operationId,
    b3: textBatches.batches[3].operationId,
    parentOperationId,
  };
}

async function putExecution(f, operationId, state, billing) {
  await f.run(
    "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)",
    `stage2-budget:execution.${ALICE}.${operationId}`,
    JSON.stringify({
      requestHash: "d".repeat(64),
      actorHash: "e".repeat(64),
      attemptId: crypto.randomUUID(),
      state,
      failurePhase: state === "not_sent" ? "send_authorization" : "transport",
      result: {
        outcome: "failed",
        code: "UNAVAILABLE",
        billing,
      },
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

for (const runtime of ["SQLite", "D1"]) {
  for (const seconds of [90, 170])
    test(`${runtime} ${seconds}s payload lease does not reserve or send the next text or visual batch`, (t) =>
      checkShortLease(t, seconds));

  async function checkShortLease(t, seconds) {
    const f = await setup(t, runtime);
    const seeded = await seedFourTextBatches(f, {
      jobState: "queued",
      autoState: "queued",
      retryMode: 0,
    });
    const classified = [];
    const provider = {
      provider: "deepseek",
      mode: "synthetic",
      async classify(input) {
        classified.push(input.textBatch?.index ?? input.visualBatch?.index);
        return draftOf("page-1-source");
      },
      async recoverCaptured() {
        throw new Error("capture was not requested");
      },
    };
    const service = serviceWith(f, provider);
    const current = await f.repository.load(seeded.uploaded.intakeId);
    const runner = await f.api.acquireAutomaticRunner(f.DB);
    assert.ok(runner);
    const claimed = f.api.automaticClaim(
      current,
      new Date(),
      false,
      runner.until,
    );
    claimed.autoProcess.lease.runnerToken = runner.token;
    claimed.autoProcess.lease.until = new Date(
      Date.now() + seconds * 1000,
    ).toISOString();
    const now = Date.now();
    assert.equal(
      await f.api.automaticDispatchWindowOpen(f.DB, claimed.autoProcess.lease, now),
      seconds === 170,
    );
    assert.equal(
      await f.api.automaticDispatchWindowOpen(f.DB, claimed.autoProcess.lease, now, "prepare"),
      false,
    );
    await f.persist(claimed);
    const held = await f.repository.load(seeded.uploaded.intakeId);
    const authority = await f.api.authorizeAutomaticIntake(f.repository, held);
    await service.continueAutomaticTextBatches(authority, held);
    assert.deepEqual(classified, []);
    const saved = await loadPayload(f, seeded.uploaded.intakeId);
    assert.equal(saved.textBatches.batches[0].state, "complete");
    assert.equal(saved.textBatches.batches[0].outputHash, "a".repeat(64));
    assert.equal(saved.textBatches.batches[1].outputHash, "b".repeat(64));
    assert.equal(saved.textBatches.batches[2].state, "pending");
    assert.equal(saved.textBatches.batches[2].operationId, seeded.b2);
    assert.equal(saved.textBatches.batches[3].state, "pending");
    assert.equal(saved.textBatches.batches[3].operationId, seeded.b3);
    assert.equal(saved.status.modelJob.state, "queued");
    assert.equal(saved.autoProcess.state, "queued");
    assert.equal(saved.autoProcess.lease, null);
    const calls = await f.DB.prepare(
      "SELECT COUNT(*) AS n FROM material_model_calls WHERE intake_id=?",
    )
      .bind(seeded.uploaded.intakeId)
      .first();
    assert.equal(calls.n, 0);

    const visualRecord = await f.repository.load(seeded.uploaded.intakeId);
    const images = [1, 2, 3, 4].map((page) => ({
      page,
      sha256: "f".repeat(64),
      byteLength: 32,
      mediaType: "image/png",
    }));
    visualRecord.visualBatches = await f.api.createVisualBatchState({
      ownerId: ALICE,
      intakeId: visualRecord.status.intakeId,
      parentOperationId: visualRecord.status.modelJob.operationId,
      workingRevision: visualRecord.status.revision,
      originalSha256: visualRecord.original.serverSha256,
      sourceHash: await f.api.requestHash(visualRecord.pages),
      originalByteLength: visualRecord.byteLength,
      images,
    });
    delete visualRecord.textBatches;
    visualRecord.status.modelJob.state = "queued";
    visualRecord.autoProcess.state = "processing";
    visualRecord.autoProcess.lease = {
      token: crypto.randomUUID(),
      runnerToken: runner.token,
      until: new Date(Date.now() + seconds * 1000).toISOString(),
    };
    visualRecord.workDeadline = null;
    await f.persist(visualRecord);
    const visualHeld = await f.repository.load(seeded.uploaded.intakeId);
    await service.continueAutomaticVisualBatches(
      await f.api.authorizeAutomaticIntake(f.repository, visualHeld),
      visualHeld,
    );
    assert.deepEqual(classified, []);
    const visualSaved = await loadPayload(f, seeded.uploaded.intakeId);
    assert.equal(visualSaved.visualBatches.batches[0].state, "pending");
    assert.equal(visualSaved.visualBatches.batches[1].state, "pending");
    assert.equal(visualSaved.status.modelJob.state, "queued");
    assert.equal(visualSaved.autoProcess.state, "queued");
    assert.equal(visualSaved.autoProcess.lease, null);
    const afterVisual = await f.DB.prepare(
      "SELECT COUNT(*) AS n FROM material_model_calls WHERE intake_id=?",
    )
      .bind(seeded.uploaded.intakeId)
      .first();
    assert.equal(afterVisual.n, 0);
  }

  test(`${runtime} runner stops at the 150s boundary and does not start the later batch`, async (t) => {
    const f = await setup(t, runtime);
    const seeded = await seedFourTextBatches(f, {
      jobState: "queued",
      autoState: "queued",
      retryMode: 0,
    });
    let offset = 0;
    const classified = [];
    const provider = {
      provider: "deepseek",
      mode: "synthetic",
      async classify(input) {
        classified.push(input.textBatch.index);
        offset = 210_000;
        return draftOf(`page-${input.textBatch.index + 1}-source`);
      },
      async recoverCaptured(input) {
        return draftOf(`page-${input.textBatch.index + 1}-source`);
      },
    };
    const service = serviceWith(f, provider, () => new Date(Date.now() + offset));
    const ran = await f.api.runAutomaticUploads(
      f.repository,
      service,
      false,
      false,
      { ownerId: ALICE, intakeId: seeded.uploaded.intakeId },
    );
    assert.deepEqual(ran, [seeded.uploaded.intakeId]);
    assert.deepEqual(classified, [2]);
    const saved = await loadPayload(f, seeded.uploaded.intakeId);
    assert.equal(saved.textBatches.batches[0].outputHash, "a".repeat(64));
    assert.equal(saved.textBatches.batches[1].outputHash, "b".repeat(64));
    assert.equal(saved.textBatches.batches[2].state, "complete");
    assert.equal(saved.textBatches.batches[2].operationId, seeded.b2);
    assert.equal(saved.textBatches.batches[3].state, "pending");
    assert.equal(saved.textBatches.batches[3].operationId, seeded.b3);
    assert.equal(saved.status.modelJob.state, "queued");
    assert.equal(saved.autoProcess.lease, null);
  });

  for (const retryMode of [0, 1]) {
    test(`${runtime} explicit resume replaces retry ${retryMode || "missing"} not_sent once and does not send earlier or later batches`, async (t) => {
      const f = await setup(t, runtime);
      const seeded = await seedFourTextBatches(f, {
        jobState: "failed",
        autoState: "failed",
        retryMode,
      });
      await putExecution(f, seeded.b2, "not_sent", "not_sent");
      const before = await f.repository.load(seeded.uploaded.intakeId);
      const hashes = {
        b0: before.textBatches.batches[0].outputHash,
        b1: before.textBatches.batches[1].outputHash,
      };
      let offset = 0;
      const classified = [];
      const provider = {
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
          offset = 210_000;
          return draftOf("page-3-source");
        },
        async recoverCaptured() {
          throw new Error("completed batches must not be reread as a send");
        },
      };
      const service = serviceWith(
        f,
        provider,
        () => new Date(Date.now() + offset),
      );
      const principal = actor(before);
      const resumed = await service.enqueue(principal, {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        intakeId: seeded.uploaded.intakeId,
        expectedRevision: before.status.revision,
        autoProcess: { courseId: COURSE_ID, generateExercises: true },
      });
      assert.equal(resumed.modelJob.state, "queued");
      const queued = await loadPayload(f, seeded.uploaded.intakeId);
      const replaced = queued.textBatches.batches[2].operationId;
      assert.notEqual(replaced, seeded.b2);
      assert.equal(
        replaced,
        await operationIdFor(
          f.api,
          retryMode === 1
            ? {
                namespace: "unnc-text-batch-explicit-resume-v1",
                base: seeded.originalB2,
                retry: 2,
              }
            : {
                namespace: "unnc-text-batch-not-sent-retry-v1",
                previous: seeded.originalB2,
              },
        ),
      );
      assert.equal(queued.textBatches.batches[0].outputHash, hashes.b0);
      assert.equal(queued.textBatches.batches[1].outputHash, hashes.b1);
      assert.equal(queued.textBatches.batches[3].operationId, seeded.b3);
      const callsBefore = classified.length;
      await f.api.runAutomaticUploads(f.repository, service, false, false, {
        ownerId: ALICE,
        intakeId: seeded.uploaded.intakeId,
      });
      assert.equal(classified.length, callsBefore + 1);
      assert.equal(classified[0].index, 2);
      assert.equal(classified[0].operationId, replaced);
      const saved = await loadPayload(f, seeded.uploaded.intakeId);
      assert.equal(saved.textBatches.batches[0].operationId, seeded.b0);
      assert.equal(saved.textBatches.batches[0].outputHash, hashes.b0);
      assert.equal(saved.textBatches.batches[1].operationId, seeded.b1);
      assert.equal(saved.textBatches.batches[1].outputHash, hashes.b1);
      assert.equal(saved.textBatches.batches[2].state, "complete");
      assert.equal(saved.textBatches.batches[2].operationId, replaced);
      assert.equal(saved.textBatches.batches[3].state, "pending");
      assert.equal(saved.textBatches.batches[3].operationId, seeded.b3);
      const oldSnapshot = await f.DB.prepare(
        "SELECT payload FROM workbench_snapshot WHERE id=?",
      )
        .bind(`stage2-budget:execution.${ALICE}.${seeded.b2}`)
        .first();
      assert.equal(JSON.parse(oldSnapshot.payload).state, "not_sent");
      assert.equal(
        JSON.parse(oldSnapshot.payload).result.billing,
        "not_sent",
      );
    });
  }

  test(`${runtime} unknown reported execution is not sent again and a second enqueue cannot mint another child`, async (t) => {
    const f = await setup(t, runtime);
    const seeded = await seedFourTextBatches(f, {
      jobState: "failed",
      autoState: "failed",
      retryMode: 1,
    });
    await putExecution(f, seeded.b2, "unknown", "reported");
    let offset = 0;
    const classified = [];
    const recovered = [];
    const provider = {
      provider: "deepseek",
      mode: "synthetic",
      async classify(input) {
        classified.push(input.operationId);
        return draftOf(`page-${input.textBatch.index + 1}-source`);
      },
      async recoverCaptured(input) {
        recovered.push(input.operationId);
        return draftOf(`page-${input.textBatch.index + 1}-source`);
      },
    };
    const service = serviceWith(
      f,
      provider,
      () => new Date(Date.now() + offset),
    );
    const before = await f.repository.load(seeded.uploaded.intakeId);
    await service.enqueue(actor(before), {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      intakeId: seeded.uploaded.intakeId,
      expectedRevision: before.status.revision,
      autoProcess: { courseId: COURSE_ID, generateExercises: true },
    });
    const queued = await loadPayload(f, seeded.uploaded.intakeId);
    assert.equal(queued.textBatches.batches[2].operationId, seeded.b2);
    assert.equal(queued.textBatches.batches[2].state, "unknown");
    offset = 210_000;
    await f.api.runAutomaticUploads(f.repository, service, false, false, {
      ownerId: ALICE,
      intakeId: seeded.uploaded.intakeId,
    });
    assert.deepEqual(classified, []);
    assert.deepEqual(recovered, [seeded.b2]);
    const saved = await loadPayload(f, seeded.uploaded.intakeId);
    assert.equal(saved.textBatches.batches[0].outputHash, "a".repeat(64));
    assert.equal(saved.textBatches.batches[1].outputHash, "b".repeat(64));
    assert.equal(saved.textBatches.batches[2].operationId, seeded.b2);
    const again = await f.repository.load(seeded.uploaded.intakeId);
    await assert.rejects(
      () =>
        service.enqueue(actor(again), {
          contractVersion: "unnc-stage2-v1",
          operationId: crypto.randomUUID(),
          intakeId: seeded.uploaded.intakeId,
          expectedRevision: again.status.revision,
          autoProcess: { courseId: COURSE_ID, generateExercises: true },
        }),
      (error) => error.code === "REVISION_CONFLICT",
    );
  });

  test(`${runtime} cancelling the explicit replacement keeps completed batch products`, async (t) => {
    const f = await setup(t, runtime);
    const seeded = await seedFourTextBatches(f, {
      jobState: "failed",
      autoState: "failed",
      retryMode: 1,
    });
    await putExecution(f, seeded.b2, "not_sent", "not_sent");
    const before = await f.repository.load(seeded.uploaded.intakeId);
    const service = serviceWith(f, {
      provider: "deepseek",
      mode: "synthetic",
      async classify() {
        throw new Error("cancel must not send");
      },
    });
    const principal = actor(before);
    await service.enqueue(principal, {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      intakeId: seeded.uploaded.intakeId,
      expectedRevision: before.status.revision,
      autoProcess: { courseId: COURSE_ID, generateExercises: true },
    });
    const queued = await f.repository.load(seeded.uploaded.intakeId);
    await assert.rejects(
      () =>
        service.cancel(principal, {
          contractVersion: "unnc-stage2-v1",
          operationId: crypto.randomUUID(),
          intakeId: seeded.uploaded.intakeId,
          expectedRevision: before.status.revision,
        }),
      (error) => error.code === "REVISION_CONFLICT",
    );
    const cancelled = await service.cancel(principal, {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      intakeId: seeded.uploaded.intakeId,
      expectedRevision: queued.status.revision,
    });
    assert.equal(cancelled.state, "cancelled");
    const saved = await loadPayload(f, seeded.uploaded.intakeId);
    assert.equal(saved.textBatches.batches[0].state, "complete");
    assert.equal(saved.textBatches.batches[0].outputHash, "a".repeat(64));
    assert.equal(saved.textBatches.batches[1].state, "complete");
    assert.equal(saved.textBatches.batches[1].outputHash, "b".repeat(64));
    assert.notEqual(saved.textBatches.batches[2].operationId, seeded.b2);
    assert.equal(saved.textBatches.batches[3].operationId, seeded.b3);
    const calls = await f.DB.prepare(
      "SELECT COUNT(*) AS n FROM material_model_calls WHERE intake_id=?",
    )
      .bind(seeded.uploaded.intakeId)
      .first();
    assert.equal(calls.n, 0);
  });
}
