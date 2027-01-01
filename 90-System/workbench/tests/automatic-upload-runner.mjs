// Actual intake/task services and SQLite/native D1; synthetic model, no egress.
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
import {
  COURSE,
  COURSE_ID,
  pictureOnlySlides,
  textPdf,
  syntheticProvider,
} from "./fixtures/stage2-dataset.mjs";
import { draft } from "./stage2-intake-storage-helper.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

async function trustedDraft(input, { tasks = false } = {}) {
  const value = await syntheticProvider.classify(input);
  value.classification.confidence = "high";
  value.warnings = [];
  if (!tasks) value.tasks = [];
  return value;
}

async function setup(
  t,
  runtime,
  {
    classify,
    parser,
    beforeArchive,
    parseTimeoutMs,
    withoutPreferences = false,
    syntheticParallelEnabled = true,
    parseNoop = false,
  } = {},
) {
  const api = await stage2Api(t, {
    syntheticParallelEnabled,
    additionalExports:
      'export {createProductionDeepSeekTransport} from "./cloud/production-deepseek.ts";export * from "./cloud/intake/durable-batch-slots.ts";export {installDispatchFence} from "./cloud/intake/dispatch-cutover.ts";export {R2LargeUploadStorage} from "./cloud/intake/large-upload-storage.ts";export {IntakeRepository} from "./cloud/intake/repository.ts";export {IntakeService} from "./cloud/intake/service.ts";export {IntakeError,ModelNotSentError} from "./lib/intake/errors.ts";export {draftValidator} from "./lib/intake/validation.ts";export {runAutomaticUploads} from "./cloud/intake/automatic-runner.ts";export * from "./cloud/intake/automatic-processing.ts";export * from "./cloud/intake/automatic-runner-lease.ts";export * from "./cloud/access/automatic-intake-authority.ts";export {bindSiteMaintenance} from "./cloud/access/site-maintenance.ts";',
  });
  if (parseNoop) {
    const original = api.IntakeService.prototype.parseAutomatic;
    t.after(() => {
      api.IntakeService.prototype.parseAutomatic = original;
    });
    api.IntakeService.prototype.parseAutomatic =
      async function parseAutomatic() {
        return true;
      };
  }
  let modules,
    direct,
    calls = 0,
    archivePreparations = 0;
  const provider = {
    provider: "deepseek",
    mode: "synthetic",
    async classify(input) {
      calls++;
      const value = await (classify ? classify(input) : trustedDraft(input));
      if (input.generateExercises && !value.recallQuestions?.length)
        value.recallQuestions = [
          {
            prompt: "What is the synthetic source?",
            sources: value.classification.evidence,
          },
        ];
      return input.generationIntent === "recall_questions"
        ? {
            schemaVersion: value.schemaVersion,
            recallQuestions: value.recallQuestions,
          }
        : value;
    },
  };
  const f = await runtimeFixture(t, {
    api,
    runtime,
    provider,
    parser,
    parseTimeoutMs,
    runtimeOptions: { requestDrivenIntake: true },
    async beforeRuntime({ DB, run }) {
      if (!withoutPreferences) {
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
      }
      for (const sql of stage3SchemaPlan("0010-owner-material-lifecycle.sql")
        .statements)
        await run(sql);
      api.bindAccountLifecycle(DB, []);
      api.bindSiteMaintenance(DB);
    },
    extendModules(ports, options, { DB }) {
      const archivePorts = beforeArchive
        ? {
            ...ports,
            tasks: {
              ...ports.tasks,
              async prepareAutomatic(...args) {
                const plan = await ports.tasks.prepareAutomatic(...args);
                archivePreparations++;
                await beforeArchive();
                return plan;
              },
            },
          }
        : ports;
      modules = api.createStage2Modules(DB, archivePorts, {
        ...options,
        requestDrivenIntake: true,
        materialLifecycle: true,
      });
      direct = new api.IntakeService({
        ...options,
        repository: new api.IntakeRepository(DB),
        validator: api.draftValidator,
        tasks: ports.tasks,
        autoDraft: true,
        requestDrivenIntake: true,
      });
      return modules;
    },
  });
  const repository = new api.IntakeRepository(f.DB, {
    materialLifecycle: true,
  });
  async function upload(
    generateExercises = false,
    courseOrReview = COURSE_ID,
    actor = ALICE,
  ) {
    const selectedCourse =
      typeof courseOrReview === "string" ? courseOrReview : COURSE_ID;
    const reviewBeforeArchive = courseOrReview === true;
    const form = new FormData();
    form.set("contractVersion", "unnc-stage2-v1");
    form.set("operationId", crypto.randomUUID());
    form.set("filename", "队列.pdf");
    form.set("file", new Blob([textPdf()]), "队列.pdf");
    form.set("processingMode", "automatic");
    form.set("courseId", selectedCourse);
    form.set("generateExercises", String(generateExercises));
    if (reviewBeforeArchive) form.set("reviewBeforeArchive", "true");
    const response = await f.call(actor, "/intake/upload", {
      method: "POST",
      form,
    });
    assert.equal(response.status, 200);
    return response.json();
  }
  const persist = (r) =>
    f.run(
      "UPDATE material_intakes SET state=?,revision=?,payload=? WHERE intake_id=?",
      r.status.state,
      r.status.revision,
      JSON.stringify(r),
      r.status.intakeId,
    );
  return {
    ...f,
    repository,
    upload,
    persist,
    direct,
    runAutomatic: (dryRun = false) => f.instance.automatic(dryRun),
    calls: () => calls,
    archivePreparations: () => archivePreparations,
  };
}

test("automatic upload remains available before the preferences migration", async (t) => {
  const f = await setup(t, "SQLite", { withoutPreferences: true });
  const uploaded = await f.upload(false);
  await f.runAutomatic();
  const record = await f.repository.load(uploaded.intakeId);
  assert.equal(record.status.state, "committed");
  assert.equal(record.autoProcess.state, "archived");
  assert.equal(record.status.modelJob, undefined);
  assert.equal(f.calls(), 0);
});

for (const reason of ["model_window_closed"]) {
  test(
    "automatic recognition retains the unsent diagnostic: " + reason,
    async (t) => {
      const f = await setup(t, "SQLite", {
        async classify() {
          throw new f.api.ModelNotSentError("UNAVAILABLE", 503, true, reason);
        },
      });
      const uploaded = await f.upload(true);
      await f.runAutomatic();
      const record = await f.repository.load(uploaded.intakeId);
      assert.equal(record.status.state, "awaiting_confirmation");
      assert.equal(record.status.modelJob.state, "failed");
      assert.equal(record.status.draft, null);
      assert.equal(record.autoProcess.stage, "recognize");
      assert.equal(record.autoProcess.state, "failed");
      assert.equal(f.api.automaticQueueItem(record).failureDiagnostic, reason);
      await f.runAutomatic();
      assert.equal(f.calls(), 1);
    },
  );
}

test("automatic parse failure preserves a non-sensitive diagnostic through queue finalization", async (t) => {
  let f;
  f = await setup(t, "SQLite", {
    parser: {
      async parse() {
        throw new f.api.IntakeError("UNAVAILABLE", 503, true, "parser_range");
      },
    },
  });
  const uploaded = await f.upload(true);
  await f.runAutomatic();
  const record = await f.repository.load(uploaded.intakeId);
  assert.equal(record.status.state, "failed");
  assert.deepEqual(record.failureDiagnostic, {
    revision: record.status.revision,
    reason: "parser_range",
  });
  assert.equal(
    f.api.automaticQueueItem(record).failureDiagnostic,
    "parser_range",
  );
  assert.equal(f.calls(), 0);
});

test("repeated parse stalls fail the intake so the queue can show reprocess", async (t) => {
  const f = await setup(t, "SQLite", { parseNoop: true });
  const uploaded = await f.upload(true);
  const record = await f.repository.load(uploaded.intakeId);
  await f.run(
    "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)",
    `automatic-upload-backoff:v1:${record.status.intakeId}`,
    JSON.stringify({
      schemaVersion: "automatic-upload-backoff-v1",
      stalls: 5,
      until: new Date(Date.now() - 1000).toISOString(),
    }),
  );
  await f.runAutomatic();
  const failed = await f.repository.load(uploaded.intakeId);
  assert.equal(failed.status.state, "failed");
  assert.equal(failed.status.failure.code, "UNAVAILABLE");
  assert.equal(failed.failureDiagnostic.reason, "parser_timeout");
  const item = f.api.automaticQueueItem(failed);
  assert.equal(f.api.AUTOMATIC_TASK_STALL_LIMIT, 6);
  assert.equal(item.state, "failed");
  assert.equal(item.failureDiagnostic, "parser_timeout");
  assert.equal(item.errorCode, "PARSER_TIMEOUT");
  assert.equal(failed.status.failure.code, "UNAVAILABLE");
  assert.equal(failed.autoProcess.errorCode, "PARSER_TIMEOUT");
  assert.equal(item.parseProgress, undefined);
  assert.equal(
    (await (await f.call(ALICE, "/intake/queue")).json()).items[0].errorCode,
    "PARSER_TIMEOUT",
  );
  assert.equal(f.calls(), 0);
  await f.run(
    "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)",
    `automatic-upload-backoff:v1:${failed.status.intakeId}`,
    JSON.stringify({
      schemaVersion: "automatic-upload-backoff-v1",
      stalls: 3,
      until: new Date(Date.now() + 120000).toISOString(),
    }),
  );
  assert.equal(
    await f.api.automaticTaskReady(f.DB, failed.status.intakeId),
    false,
  );
  const accepted = await f.call(ALICE, "/intake/enqueue", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      intakeId: failed.status.intakeId,
      expectedRevision: failed.status.revision,
      autoProcess: { courseId: COURSE_ID, generateExercises: true },
    },
  });
  assert.equal(accepted.status, 200, await accepted.clone().text());
  assert.equal(
    await f.api.automaticTaskReady(f.DB, failed.status.intakeId),
    true,
  );
  const queued = await f.repository.load(failed.status.intakeId);
  assert.equal(queued.pages.length, 0);
  assert.equal(queued.textParse, undefined);
});

test("parser_timeout stall with a checkpoint requeues from saved pages", async (t) => {
  const starts = [];
  const f = await setup(t, "SQLite", {
    parser: {
      async parse(_bytes, _filename, options) {
        const firstPage = options?.pageRange?.first ?? 1;
        starts.push(firstPage);
        const last = Math.min(options?.pageRange?.last ?? firstPage, 40);
        return {
          mediaType: "application/pdf",
          pageCount: 40,
          pages: Array.from({ length: last - firstPage + 1 }, (_, index) => ({
            page: firstPage + index,
            text: `synthetic-page-${firstPage + index}`,
          })),
        };
      },
    },
  });
  const originalParse = f.api.IntakeService.prototype.parseAutomatic;
  f.api.IntakeService.prototype.parseAutomatic =
    async function parseAutomatic() {
      return true;
    };
  t.after(() => {
    f.api.IntakeService.prototype.parseAutomatic = originalParse;
  });
  const uploaded = await f.upload(true);
  const record = await f.repository.load(uploaded.intakeId);
  record.pages = Array.from({ length: 8 }, (_, index) => ({
    page: index + 1,
    text: `p${index + 1}`,
  }));
  record.textParse = {
    version: 1,
    originalSha256: record.original.serverSha256,
    totalPages: 40,
  };
  record.status.document = {
    mediaType: "application/pdf",
    sourceUnit: "page",
    unitCount: 40,
  };
  await f.persist(record);
  await f.run(
    "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)",
    `automatic-upload-backoff:v1:${record.status.intakeId}`,
    JSON.stringify({
      schemaVersion: "automatic-upload-backoff-v1",
      stalls: 5,
      until: new Date(Date.now() - 1000).toISOString(),
    }),
  );
  await f.runAutomatic();
  const failed = await f.repository.load(uploaded.intakeId);
  assert.equal(failed.status.state, "failed");
  assert.equal(failed.pages.length, 8);
  assert.equal(failed.textParse.totalPages, 40);
  const item = f.api.automaticQueueItem(failed);
  assert.equal(item.errorCode, "PARSER_TIMEOUT");
  assert.equal(failed.autoProcess.errorCode, "PARSER_TIMEOUT");
  assert.equal(failed.status.failure.code, "UNAVAILABLE");
  assert.equal(item.failureDiagnostic, "parser_timeout");
  assert.deepEqual(item.parseProgress, { parsedPages: 8, totalPages: 40 });
  const accepted = await f.call(ALICE, "/intake/enqueue", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      intakeId: failed.status.intakeId,
      expectedRevision: failed.status.revision,
      autoProcess: { courseId: COURSE_ID, generateExercises: true },
    },
  });
  assert.equal(accepted.status, 200, await accepted.clone().text());
  const queued = await f.repository.load(uploaded.intakeId);
  assert.equal(queued.status.state, "validating");
  assert.equal(queued.pages.length, 8);
  assert.equal(queued.textParse.totalPages, 40);
  f.api.IntakeService.prototype.parseAutomatic = originalParse;
  starts.length = 0;
  await f.runAutomatic();
  assert.equal(starts[0], 9);
  const resumed = await f.repository.load(uploaded.intakeId);
  assert.ok(resumed.pages.length > 8);
});

test("old UNAVAILABLE failure with unread checkpoint pages can continue from them", async (t) => {
  const starts = [];
  const f = await setup(t, "SQLite", {
    parser: {
      async parse(_bytes, _filename, options) {
        const firstPage = options?.pageRange?.first ?? 1;
        starts.push(firstPage);
        const last = Math.min(options?.pageRange?.last ?? firstPage, 12);
        return {
          mediaType: "application/pdf",
          pageCount: 12,
          pages: Array.from({ length: last - firstPage + 1 }, (_, index) => ({
            page: firstPage + index,
            text: `legacy-${firstPage + index}`,
          })),
        };
      },
    },
  });
  const uploaded = await f.upload(false);
  const record = await f.repository.load(uploaded.intakeId);
  record.status.state = "failed";
  record.status.failure = { code: "UNAVAILABLE", retryable: true };
  record.autoProcess.state = "failed";
  record.autoProcess.errorCode = "UNAVAILABLE";
  record.autoProcess.stage = "parse";
  record.autoProcess.lease = null;
  record.workDeadline = null;
  record.pages = Array.from({ length: 8 }, (_, index) => ({
    page: index + 1,
    text: `kept-${index + 1}`,
  }));
  delete record.textParse;
  if (record.status.document)
    record.status.document = { ...record.status.document, unitCount: null };
  await f.persist(record);
  assert.equal(f.api.restartableFailedAutomatic(record), false);
  assert.deepEqual(f.api.automaticQueueItem(record).parseProgress, {
    parsedPages: 8,
    totalPages: 9,
  });
  const accepted = await f.call(ALICE, "/intake/enqueue", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      intakeId: record.status.intakeId,
      expectedRevision: record.status.revision,
      autoProcess: { courseId: COURSE_ID, generateExercises: false },
    },
  });
  assert.equal(accepted.status, 200, await accepted.clone().text());
  const queued = await f.repository.load(uploaded.intakeId);
  assert.equal(queued.pages.length, 8);
  assert.equal(queued.pages[0].text, "kept-1");
  starts.length = 0;
  await f.runAutomatic();
  assert.equal(starts[0], 9);
  const done = await f.repository.load(uploaded.intakeId);
  assert.notEqual(done.status.state, "failed");
  assert.ok(done.pages.length > 8);
  assert.equal(
    done.pages.filter((page) => page.page === 1 && page.text === "kept-1")
      .length,
    1,
  );
});

test("old numbered pages from a different original fingerprint restart instead of appending", async (t) => {
  const starts = [];
  const f = await setup(t, "SQLite", {
    parser: {
      async parse(_bytes, _filename, options) {
        const firstPage = options?.pageRange?.first ?? 1;
        starts.push(firstPage);
        return {
          mediaType: "application/pdf",
          pageCount: 4,
          pages: Array.from({ length: 4 }, (_, index) => ({
            page: index + 1,
            text: `fresh-${index + 1}`,
          })),
        };
      },
    },
  });
  const uploaded = await f.upload(false);
  const record = await f.repository.load(uploaded.intakeId);
  record.status.state = "failed";
  record.status.failure = { code: "UNAVAILABLE", retryable: true };
  record.autoProcess.state = "failed";
  record.autoProcess.errorCode = "UNAVAILABLE";
  record.autoProcess.stage = "parse";
  record.autoProcess.lease = null;
  record.workDeadline = null;
  record.pages = Array.from({ length: 8 }, (_, index) => ({
    page: index + 1,
    text: `stale-${index + 1}`,
  }));
  record.textParse = {
    version: 1,
    originalSha256: "ab".repeat(32),
    totalPages: 40,
  };
  if (record.status.document)
    record.status.document = { ...record.status.document, unitCount: null };
  await f.persist(record);
  assert.equal(f.api.restartableFailedAutomatic(record), true);
  assert.equal(f.api.automaticQueueItem(record).parseProgress, undefined);
  const accepted = await f.call(ALICE, "/intake/enqueue", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      intakeId: record.status.intakeId,
      expectedRevision: record.status.revision,
      autoProcess: { courseId: COURSE_ID, generateExercises: false },
    },
  });
  assert.equal(accepted.status, 200, await accepted.clone().text());
  const queued = await f.repository.load(uploaded.intakeId);
  assert.equal(queued.pages.length, 0);
  assert.equal(queued.textParse, undefined);
  starts.length = 0;
  await f.runAutomatic();
  assert.equal(starts[0], 1);
  const done = await f.repository.load(uploaded.intakeId);
  assert.equal(done.pages[0].text, "fresh-1");
  assert.equal(
    done.pages.some((page) => String(page.text).startsWith("stale-")),
    false,
  );
});

test("stall timeout with a checkpoint exposes read pages, not UNAVAILABLE", async (t) => {
  const f = await setup(t, "SQLite", { parseNoop: true });
  const uploaded = await f.upload(true);
  const record = await f.repository.load(uploaded.intakeId);
  record.pages = [
    { page: 1, text: "p1", unit: "page" },
    { page: 2, text: "p2", unit: "page" },
  ];
  record.textParse = {
    version: 1,
    originalSha256: record.original.serverSha256,
    totalPages: 40,
  };
  record.status.document = {
    mediaType: "application/pdf",
    sourceUnit: "page",
    unitCount: 40,
  };
  await f.persist(record);
  await f.run(
    "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)",
    `automatic-upload-backoff:v1:${record.status.intakeId}`,
    JSON.stringify({
      schemaVersion: "automatic-upload-backoff-v1",
      stalls: 5,
      until: new Date(Date.now() - 1000).toISOString(),
    }),
  );
  await f.runAutomatic();
  const failed = await f.repository.load(uploaded.intakeId);
  const item = f.api.automaticQueueItem(failed);
  assert.equal(failed.status.state, "failed");
  assert.equal(failed.status.failure.code, "UNAVAILABLE");
  assert.equal(failed.autoProcess.errorCode, "PARSER_TIMEOUT");
  assert.equal(item.errorCode, "PARSER_TIMEOUT");
  assert.equal(item.failureDiagnostic, "parser_timeout");
  assert.deepEqual(item.parseProgress, { parsedPages: 2, totalPages: 40 });
  assert.equal(failed.pages.length, 2);
});

test("resume after PARSER_TIMEOUT without largePdfPreparation is scheduled again", async (t) => {
  const f = await setup(t, "SQLite", { parseNoop: true });
  const uploaded = await f.upload(true);
  const record = await f.repository.load(uploaded.intakeId);
  record.pages = [
    { page: 1, text: "p1", unit: "page" },
    { page: 2, text: "p2", unit: "page" },
  ];
  record.textParse = {
    version: 1,
    originalSha256: record.original.serverSha256,
    totalPages: 40,
  };
  record.status.document = {
    mediaType: "application/pdf",
    sourceUnit: "page",
    unitCount: 40,
  };
  await f.persist(record);
  await f.run(
    "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)",
    `automatic-upload-backoff:v1:${record.status.intakeId}`,
    JSON.stringify({
      schemaVersion: "automatic-upload-backoff-v1",
      stalls: 5,
      until: new Date(Date.now() - 1000).toISOString(),
    }),
  );
  await f.runAutomatic();
  const failed = await f.repository.load(uploaded.intakeId);
  assert.equal(failed.status.state, "failed");
  assert.equal(failed.autoProcess.errorCode, "PARSER_TIMEOUT");
  assert.equal(failed.largePdfPreparation, undefined);
  assert.equal(
    (await f.repository.automaticCandidates(new Date())).some(
      (candidate) => candidate.status.intakeId === uploaded.intakeId,
    ),
    false,
  );
  const resume = await f.call(ALICE, "/intake/resume", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      intakeId: failed.status.intakeId,
      expectedRevision: failed.status.revision,
    },
  });
  assert.equal(resume.status, 200, await resume.clone().text());
  const queued = await f.repository.load(uploaded.intakeId);
  assert.equal(queued.status.state, "validating");
  assert.equal(queued.autoProcess.state, "queued");
  assert.equal(queued.autoProcess.errorCode, null);
  assert.equal(queued.largePdfPreparation, undefined);
  assert.equal(f.api.terminalAutomaticParseFailure(queued), false);
  assert.equal(
    (await f.repository.automaticCandidates(new Date())).some(
      (candidate) => candidate.status.intakeId === uploaded.intakeId,
    ),
    true,
  );
  await f.runAutomatic();
  const after = await f.repository.load(uploaded.intakeId);
  assert.notEqual(after.autoProcess.errorCode, "PARSER_TIMEOUT");
  assert.notEqual(after.status.state, "failed");
});

test("completed parse waiting for recognize is not labeled unread text", async (t) => {
  const f = await setup(t, "SQLite");
  const uploaded = await f.upload(true);
  const record = await f.repository.load(uploaded.intakeId);
  record.status.state = "awaiting_confirmation";
  record.pages = [{ page: 1, text: "SYNTHETIC_SOURCE_ONLY" }];
  record.status.document = {
    mediaType: "application/pdf",
    sourceUnit: "page",
    unitCount: 1,
  };
  delete record.textParse;
  record.status.modelJob = {
    operationId: crypto.randomUUID(),
    state: "queued",
    revision: record.status.revision,
    attempt: record.status.attempt,
  };
  record.autoProcess.state = "queued";
  record.autoProcess.stage = "parse";
  record.autoProcess.lease = null;
  const item = f.api.automaticQueueItem(record);
  assert.equal(item.state, "queued");
  assert.equal(item.stage, "recognize");
  assert.equal(item.parseProgress, undefined);
});

for (const runtime of ["SQLite", "D1"]) {
  test(`${runtime}: old parser_timeout without checkpoint can enqueue a from-scratch reread`, async (t) => {
    let allowParse = false;
    let parseStarts = 0;
    const f = await setup(t, runtime, {
      parser: {
        async parse() {
          parseStarts += 1;
          if (!allowParse)
            throw new f.api.IntakeError(
              "UNAVAILABLE",
              503,
              true,
              "parser_timeout",
            );
          return {
            mediaType: "application/pdf",
            pages: [{ page: 1, text: "SYNTHETIC_SOURCE_ONLY" }],
          };
        },
      },
    });
    const uploaded = await f.upload(false);
    await f.runAutomatic();
    const failed = await f.repository.load(uploaded.intakeId);
    assert.equal(failed.status.state, "failed");
    assert.equal(failed.pages.length, 0);
    assert.equal(failed.textParse, undefined);
    assert.equal(failed.status.document?.unitCount ?? null, null);
    assert.equal(f.api.automaticQueueItem(failed).parseProgress, undefined);
    assert.equal(f.api.automaticClaim(failed, new Date()), null);
    const now = Date.now();
    failed.workDeadline = new Date(now + 120000).toISOString();
    failed.autoProcess.lease = {
      token: crypto.randomUUID(),
      until: new Date(now + 120000).toISOString(),
    };
    failed.parseAttempts = 3;
    await f.persist(failed);
    assert.equal(
      (await f.repository.automaticCandidates(new Date())).length,
      0,
    );
    const input = {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      intakeId: uploaded.intakeId,
      expectedRevision: failed.status.revision,
      autoProcess: { courseId: COURSE_ID, generateExercises: false },
    };
    const accepted = await f.call(ALICE, "/intake/enqueue", {
      method: "POST",
      input,
    });
    assert.equal(accepted.status, 200, await accepted.clone().text());
    const queued = await f.repository.load(uploaded.intakeId);
    assert.equal(queued.status.state, "validating");
    assert.equal(queued.autoProcess.state, "queued");
    assert.equal(queued.autoProcess.lease, null);
    assert.equal(queued.workDeadline, null);
    assert.equal(queued.pages.length, 0);
    assert.equal(queued.textParse, undefined);
    assert.equal(queued.parseAttempts, 0);
    assert.equal(queued.status.failure, null);
    const replay = await f.call(ALICE, "/intake/enqueue", {
      method: "POST",
      input,
    });
    assert.equal(replay.status, 200);
    assert.equal(f.calls(), 0);
    allowParse = true;
    const beforeParse = parseStarts;
    await f.runAutomatic();
    const done = await f.repository.load(uploaded.intakeId);
    assert.equal(done.status.state, "awaiting_confirmation");
    assert.equal(done.autoProcess.state, "needs_review");
    assert.equal(done.status.modelJob, undefined);
    assert.ok(parseStarts > beforeParse);
    assert.equal(f.calls(), 0);
    const again = await f.call(ALICE, "/intake/enqueue", {
      method: "POST",
      input: {
        ...input,
        operationId: crypto.randomUUID(),
        expectedRevision: done.status.revision,
      },
    });
    assert.equal(again.status, 409);
    assert.equal(
      (await f.repository.load(uploaded.intakeId)).status.state,
      "awaiting_confirmation",
    );
  });

  test(`${runtime}: live automatic lease blocks a second from-scratch reread`, async (t) => {
    const f = await setup(t, runtime, {
      parser: {
        async parse() {
          throw new f.api.IntakeError(
            "UNAVAILABLE",
            503,
            true,
            "parser_timeout",
          );
        },
      },
    });
    const uploaded = await f.upload(false);
    await f.runAutomatic();
    const failed = await f.repository.load(uploaded.intakeId);
    const token = crypto.randomUUID();
    const runnerToken = crypto.randomUUID();
    const until = new Date(Date.now() + 120000).toISOString();
    failed.autoProcess.lease = { token, until, runnerToken };
    await f.persist(failed);
    await f.run(
      "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)",
      `automatic-upload-task:v1:${failed.status.intakeId}`,
      JSON.stringify({
        schemaVersion: "automatic-upload-runner-v1",
        token: runnerToken,
        until,
      }),
    );
    const before = await f.repository.load(uploaded.intakeId);
    const rejected = await f.call(ALICE, "/intake/enqueue", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        intakeId: uploaded.intakeId,
        expectedRevision: failed.status.revision,
        autoProcess: { courseId: COURSE_ID, generateExercises: false },
      },
    });
    assert.equal(rejected.status, 409);
    assert.equal((await rejected.json()).error.reason, "still-processing");
    assert.deepEqual(await f.repository.load(uploaded.intakeId), before);
    assert.equal(f.calls(), 0);
  });

  test(`${runtime}: missing original tells enqueue the source is unavailable`, async (t) => {
    const f = await setup(t, runtime, {
      parser: {
        async parse() {
          throw new f.api.IntakeError(
            "UNAVAILABLE",
            503,
            true,
            "parser_timeout",
          );
        },
      },
    });
    const uploaded = await f.upload(false);
    await f.runAutomatic();
    const failed = await f.repository.load(uploaded.intakeId);
    await f.run(
      "DELETE FROM material_originals WHERE original_id=?",
      failed.original.originalId,
    );
    const rejected = await f.call(ALICE, "/intake/enqueue", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        intakeId: uploaded.intakeId,
        expectedRevision: failed.status.revision,
        autoProcess: { courseId: COURSE_ID, generateExercises: false },
      },
    });
    assert.equal(rejected.status, 503);
    assert.equal((await rejected.json()).error.code, "UNAVAILABLE");
    const current = await f.repository.load(uploaded.intakeId);
    assert.equal(current.status.state, "failed");
    assert.equal(current.status.revision, failed.status.revision);
    assert.equal(f.calls(), 0);
  });

  test(`${runtime}: leftover visual markers are cleared before a from-scratch reread`, async (t) => {
    let allowParse = false;
    let parseStarts = 0;
    const f = await setup(t, runtime, {
      parser: {
        async parse() {
          parseStarts += 1;
          if (!allowParse)
            throw new f.api.IntakeError(
              "UNAVAILABLE",
              503,
              true,
              "parser_timeout",
            );
          return {
            mediaType: "application/pdf",
            pages: [{ page: 1, text: "SYNTHETIC_SOURCE_ONLY" }],
          };
        },
      },
    });
    const uploaded = await f.upload(false);
    await f.runAutomatic();
    const failed = await f.repository.load(uploaded.intakeId);
    failed.sourceWarnings = [
      "PDF 没有可用文字，可归档后补做识别。",
      "PDF 部分页面没有可用文字，可能是空白页或图片页，请对照原件。",
    ];
    failed.emptyPageCount = 4;
    failed.visualPreparation = {
      version: 1,
      uploadOperationId: crypto.randomUUID(),
      state: "collecting",
      images: [],
    };
    failed.images = [
      {
        sha256: "aa".repeat(32),
        byteLength: 12,
        mediaType: "image/jpeg",
      },
    ];
    failed.derivedLargePdfVisual = true;
    failed.questionRecovery = {
      operationId: crypto.randomUUID(),
      workingRevision: failed.status.revision,
      attempt: 1,
    };
    if (failed.status.document)
      failed.status.document = {
        ...failed.status.document,
        unitCount: null,
      };
    await f.persist(failed);
    const accepted = await f.call(ALICE, "/intake/enqueue", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        intakeId: uploaded.intakeId,
        expectedRevision: failed.status.revision,
        autoProcess: { courseId: COURSE_ID, generateExercises: false },
      },
    });
    assert.equal(accepted.status, 200, await accepted.clone().text());
    const queued = await f.repository.load(uploaded.intakeId);
    assert.equal(queued.status.state, "validating");
    assert.equal(queued.sourceWarnings, undefined);
    assert.equal(queued.emptyPageCount, undefined);
    assert.equal(queued.visualPreparation, undefined);
    assert.equal(queued.images, undefined);
    assert.equal(queued.derivedLargePdfVisual, undefined);
    assert.equal(queued.questionRecovery, undefined);
    assert.equal(queued.pages.length, 0);
    assert.equal(queued.textParse, undefined);
    assert.equal(queued.status.document?.unitCount ?? null, null);
    assert.equal(queued.status.document?.visualPageCount, undefined);
    allowParse = true;
    const beforeParse = parseStarts;
    await f.runAutomatic();
    const done = await f.repository.load(uploaded.intakeId);
    assert.equal(done.status.state, "awaiting_confirmation");
    assert.equal(done.autoProcess.state, "needs_review");
    assert.equal(done.status.modelJob, undefined);
    assert.ok(parseStarts > beforeParse);
    assert.equal(f.calls(), 0);
  });

  test(`${runtime}: live task snapshot blocks reread after payload lease is cleared`, async (t) => {
    const f = await setup(t, runtime, {
      parser: {
        async parse() {
          throw new f.api.IntakeError(
            "UNAVAILABLE",
            503,
            true,
            "parser_timeout",
          );
        },
      },
    });
    const uploaded = await f.upload(false);
    await f.runAutomatic();
    const failed = await f.repository.load(uploaded.intakeId);
    failed.autoProcess.lease = null;
    await f.persist(failed);
    await f.run(
      "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)",
      `automatic-upload-task:v1:${failed.status.intakeId}`,
      JSON.stringify({
        schemaVersion: "automatic-upload-runner-v1",
        token: crypto.randomUUID(),
        until: new Date(Date.now() + 120000).toISOString(),
      }),
    );
    const before = await f.repository.load(uploaded.intakeId);
    const rejected = await f.call(ALICE, "/intake/enqueue", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        intakeId: uploaded.intakeId,
        expectedRevision: failed.status.revision,
        autoProcess: { courseId: COURSE_ID, generateExercises: false },
      },
    });
    assert.equal(rejected.status, 409);
    assert.equal((await rejected.json()).error.reason, "still-processing");
    assert.deepEqual(await f.repository.load(uploaded.intakeId), before);
    assert.equal(f.calls(), 0);
  });

  test(`${runtime}: expired task snapshot and payload lease do not block reread`, async (t) => {
    const f = await setup(t, runtime, {
      parser: {
        async parse() {
          throw new f.api.IntakeError(
            "UNAVAILABLE",
            503,
            true,
            "parser_timeout",
          );
        },
      },
    });
    const uploaded = await f.upload(false);
    await f.runAutomatic();
    const failed = await f.repository.load(uploaded.intakeId);
    const until = new Date(Date.now() - 1000).toISOString();
    failed.autoProcess.lease = {
      token: crypto.randomUUID(),
      until,
      runnerToken: crypto.randomUUID(),
    };
    await f.persist(failed);
    await f.run(
      "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)",
      `automatic-upload-task:v1:${failed.status.intakeId}`,
      JSON.stringify({
        schemaVersion: "automatic-upload-runner-v1",
        token: failed.autoProcess.lease.runnerToken,
        until,
      }),
    );
    const accepted = await f.call(ALICE, "/intake/enqueue", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        intakeId: uploaded.intakeId,
        expectedRevision: failed.status.revision,
        autoProcess: { courseId: COURSE_ID, generateExercises: false },
      },
    });
    assert.equal(accepted.status, 200, await accepted.clone().text());
    const queued = await f.repository.load(uploaded.intakeId);
    assert.equal(queued.status.state, "validating");
    assert.equal(queued.autoProcess.state, "queued");
    assert.equal(queued.autoProcess.lease, null);
    assert.equal(f.calls(), 0);
  });

  test(`${runtime}: stale expected revision says the record changed`, async (t) => {
    const f = await setup(t, runtime, {
      parser: {
        async parse() {
          throw new f.api.IntakeError(
            "UNAVAILABLE",
            503,
            true,
            "parser_timeout",
          );
        },
      },
    });
    const uploaded = await f.upload(false);
    await f.runAutomatic();
    const failed = await f.repository.load(uploaded.intakeId);
    const rejected = await f.call(ALICE, "/intake/enqueue", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        intakeId: uploaded.intakeId,
        expectedRevision: "not-the-current-revision",
        autoProcess: { courseId: COURSE_ID, generateExercises: false },
      },
    });
    assert.equal(rejected.status, 409);
    assert.equal((await rejected.json()).error.reason, "state-changed");
    assert.equal(
      (await f.repository.load(uploaded.intakeId)).status.revision,
      failed.status.revision,
    );
    assert.equal(f.calls(), 0);
  });

  test(`${runtime}: missing original bytes reclaim a from-scratch reread`, async (t) => {
    const f = await setup(t, runtime, {
      parser: {
        async parse() {
          throw new f.api.IntakeError(
            "UNAVAILABLE",
            503,
            true,
            "parser_timeout",
          );
        },
      },
    });
    const uploaded = await f.upload(false);
    await f.runAutomatic();
    const failed = await f.repository.load(uploaded.intakeId);
    await f.storage.remove(failed.original.privateStorageKey);
    const rejected = await f.call(ALICE, "/intake/enqueue", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        intakeId: uploaded.intakeId,
        expectedRevision: failed.status.revision,
        autoProcess: { courseId: COURSE_ID, generateExercises: false },
      },
    });
    assert.equal(rejected.status, 409);
    assert.equal((await rejected.json()).error.code, "RECLAIMED");
    const current = await f.repository.load(uploaded.intakeId);
    assert.equal(current.status.state, "failed");
    assert.equal(current.status.revision, failed.status.revision);
    assert.equal(f.calls(), 0);
  });
}

test("ordinary scan without screenshots is parked for review without a model request", async (t) => {
  const f = await setup(t, "SQLite", {
    parser: {
      async parse(_bytes, _filename, options) {
        assert.equal(options.allowEmptyPdf, true);
        return { mediaType: "application/pdf", pages: [{ page: 1, text: "" }] };
      },
    },
  });
  const uploaded = await f.upload(true);
  await f.runAutomatic();
  const record = await f.repository.load(uploaded.intakeId);
  assert.equal(record.status.state, "awaiting_confirmation");
  assert.equal(record.status.modelJob, undefined);
  assert.equal(record.autoProcess.state, "needs_review");
  assert.equal(record.autoProcess.errorCode, null);
  assert.ok(
    record.sourceWarnings.includes("PDF 没有可用文字，可归档后补做识别。"),
  );
  assert.equal(f.calls(), 0);
});

test("mixed ordinary PDF with uncovered scan pages cannot automatically archive a high-confidence draft", async (t) => {
  const f = await setup(t, "SQLite", {
    parser: {
      async parse() {
        return {
          mediaType: "application/pdf",
          pages: [
            { page: 1, text: "SYNTHETIC_SOURCE_ONLY" },
            { page: 2, text: "" },
          ],
        };
      },
    },
  });
  const uploaded = await f.upload(true);
  await f.runAutomatic();
  const record = await f.repository.load(uploaded.intakeId);
  assert.equal(record.status.state, "awaiting_confirmation");
  assert.equal(record.status.modelJob.state, "complete");
  assert.equal(record.draft.value.classification.confidence, "high");
  assert.equal(record.autoProcess.state, "needs_review");
  assert.ok(
    record.draft.value.warnings.includes(
      "PDF 部分页面没有可用文字，可能是空白页或图片页，请对照原件。",
    ),
  );
  assert.equal(
    (await f.DB.prepare("SELECT count(*) n FROM material_versions").first()).n,
    0,
  );
});

test("text-only ordinary PDF without missing page coverage can still automatically archive", async (t) => {
  const f = await setup(t, "SQLite");
  const uploaded = await f.upload(true);
  await f.runAutomatic();
  assert.equal(
    (await f.repository.load(uploaded.intakeId)).status.state,
    "committed",
  );
});

test("two files for one account and one file for another all advance in one sweep", async (t) => {
  const f = await setup(t, "SQLite");
  const a1 = await f.upload(true, COURSE_ID, ALICE);
  const a2 = await f.upload(true, COURSE_ID, ALICE);
  const b1 = await f.upload(true, COURSE_ID, BOB);
  await f.runAutomatic();
  assert.equal(
    (await f.repository.load(a1.intakeId)).status.state,
    "committed",
  );
  assert.equal(
    (await f.repository.load(a2.intakeId)).status.state,
    "committed",
  );
  assert.equal(
    (await f.repository.load(b1.intakeId)).status.state,
    "committed",
  );
  assert.equal(f.calls(), 3);
});

test("candidate background only claims the selected owner's selected upload", async (t) => {
  const f = await setup(t, "SQLite");
  const alice = await f.upload(false, COURSE_ID, ALICE);
  const bob = await f.upload(false, COURSE_ID, BOB);
  assert.deepEqual(
    await f.instance.automaticCandidate(ALICE, bob.intakeId),
    [],
  );
  assert.equal(f.calls(), 0);
  await f.instance.automaticCandidate(ALICE, alice.intakeId);
  assert.equal(
    (await f.repository.load(alice.intakeId)).status.state,
    "committed",
  );
  assert.equal(
    (await f.repository.load(alice.intakeId)).autoProcess.state,
    "archived",
  );
  assert.equal((await f.repository.load(bob.intakeId)).status.state, "staged");
  assert.equal(f.calls(), 0);
});

test("automatic consent remains bound to uploaded bytes after server-derived visual metadata is added", async (t) => {
  const f = await setup(t, "SQLite"),
    uploaded = await f.upload(false);
  const previous = await f.repository.load(uploaded.intakeId),
    claimed = f.api.automaticClaim(previous, new Date());
  assert.ok(claimed);
  claimed.images = [
    { sha256: "a".repeat(64), byteLength: 100, mediaType: "image/jpeg" },
  ];
  claimed.largePdfPreparation = {
    version: 1,
    originalSha256: claimed.original.serverSha256,
    originalVersion: "synthetic-version",
    sourceHash: await f.api.requestHash(claimed.pages),
    state: "collecting",
    images: [],
  };
  await f.persist(claimed);
  const authority = await f.api.authorizeAutomaticIntake(f.repository, claimed);
  assert.ok(f.api.automaticAuthorityContext(authority, f.repository, claimed));
  const progress = await f.call(
    ALICE,
    `/intake/visual-progress?intakeId=${uploaded.intakeId}`,
  );
  assert.equal(progress.status, 200, await progress.clone().text());
  assert.equal((await progress.json()).stagedThrough, 0);
});

test("restored PDF version cannot rebind when the original bytes differ", async (t) => {
  const f = await setup(t, "SQLite"),
    uploaded = await f.upload(false),
    previous = await f.repository.load(uploaded.intakeId);
  const claimed = f.api.automaticClaim(previous, new Date()),
    bytes = await f.storage.get(previous.original.privateStorageKey);
  assert.ok(claimed && bytes);
  bytes[0] ^= 1;
  claimed.largePdfPreparation = {
    version: 1,
    originalSha256: claimed.original.serverSha256,
    originalVersion: "before-restore",
    sourceHash: await f.api.requestHash(claimed.pages),
    state: "collecting",
    images: [],
  };
  await f.persist(claimed);
  const authority = await f.api.authorizeAutomaticIntake(f.repository, claimed);
  const bucket = {
    async head() {
      return { size: bytes.length, version: "after-restore" };
    },
    async get() {
      return {
        size: bytes.length,
        version: "after-restore",
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(bytes);
            controller.close();
          },
        }),
      };
    },
  };
  const service = new f.api.IntakeService({
    repository: f.repository,
    storage: f.storage,
    parser: f.api.createIntakeDocumentParser(),
    largeOriginalStorage: new f.api.R2LargeUploadStorage(bucket),
    provider: { mode: "synthetic" },
    validator: {},
    tasks: {},
  });
  await assert.rejects(
    service.rebindLargePdfOriginal(authority, claimed),
    (error) => error.code === "SOURCE_UNAVAILABLE",
  );
  assert.equal(
    (await f.repository.load(uploaded.intakeId)).largePdfPreparation
      .originalVersion,
    "before-restore",
  );
});

test("omitted Office content remains visible and requires review before automatic archive", async (t) => {
  let f;
  f = await setup(t, "SQLite", {
    parser: {
      async parse(...args) {
        const result = await f.api.createIntakeDocumentParser().parse(...args);
        return { ...result, warnings: ["嵌入对象未提取，请对照原件。"] };
      },
    },
  });
  const uploaded = await f.upload(true);
  await f.runAutomatic();
  const record = await f.repository.load(uploaded.intakeId);
  assert.equal(record.autoProcess.state, "needs_review");
  assert.ok(
    record.draft.value.warnings.includes("嵌入对象未提取，请对照原件。"),
  );
  assert.notEqual(record.status.state, "committed");
});

test("PDF failed-page notice survives persistence and requires review", async (t) => {
  let f;
  const warning = "PDF 页面文字提取失败（第 3 页），请对照原件。";
  f = await setup(t, "SQLite", {
    parser: {
      async parse(...args) {
        const result = await f.api.createIntakeDocumentParser().parse(...args);
        return { ...result, warnings: [warning] };
      },
    },
  });
  const uploaded = await f.upload(true);
  await f.runAutomatic();
  const record = await f.repository.load(uploaded.intakeId);
  assert.equal(record.autoProcess.state, "needs_review");
  assert.ok(record.draft.value.warnings.includes(warning));
  assert.notEqual(record.status.state, "committed");
});

test("picture-only PPTX with exercises goes directly to manual review", async (t) => {
  const f = await setup(t, "SQLite");
  const form = new FormData();
  form.set("contractVersion", "unnc-stage2-v1");
  form.set("operationId", crypto.randomUUID());
  form.set("filename", "课件.pptx");
  form.set("file", new Blob([pictureOnlySlides()]), "课件.pptx");
  form.set("processingMode", "automatic");
  form.set("courseId", COURSE_ID);
  form.set("generateExercises", "true");
  const response = await f.call(ALICE, "/intake/upload", {
    method: "POST",
    form,
  });
  assert.equal(response.status, 200);
  const { intakeId } = await response.json();
  await f.runAutomatic();
  await f.runAutomatic();
  const record = await f.repository.load(intakeId);
  assert.equal(record.status.state, "awaiting_confirmation");
  assert.equal(record.autoProcess.state, "needs_review");
  assert.equal(record.autoProcess.errorCode ?? null, null);
  assert.ok(!record.status.failure && !record.status.modelJob);
  assert.equal(f.calls(), 0);
});

test("omitted picture-only slides survive parsing and require review", async (t) => {
  let f;
  const warning = "幻灯片图片未识别（第 2 张），请对照原件。";
  f = await setup(t, "SQLite", {
    parser: {
      async parse(...args) {
        const result = await f.api.createIntakeDocumentParser().parse(...args);
        return { ...result, warnings: [warning] };
      },
    },
  });
  const uploaded = await f.upload(true);
  await f.runAutomatic();
  const record = await f.repository.load(uploaded.intakeId);
  assert.equal(record.autoProcess.state, "needs_review");
  assert.ok(record.draft.value.warnings.includes(warning));
});
test("Office fallback branch notice requires review", async (t) => {
  let f;
  const warning = "兼容内容使用备用分支提取，原件显示可能不同，请对照原件。";
  f = await setup(t, "SQLite", {
    parser: {
      async parse(...args) {
        const result = await f.api.createIntakeDocumentParser().parse(...args);
        return { ...result, warnings: [warning] };
      },
    },
  });
  const uploaded = await f.upload(true);
  await f.runAutomatic();
  const record = await f.repository.load(uploaded.intakeId);
  assert.equal(record.autoProcess.state, "needs_review");
  assert.ok(record.draft.value.warnings.includes(warning));
});

test("uncertain Word numbering notice requires review", async (t) => {
  let f;
  const warning = "列表编号可能未完整，请对照原件。";
  f = await setup(t, "SQLite", {
    parser: {
      async parse(...args) {
        return {
          ...(await f.api.createIntakeDocumentParser().parse(...args)),
          warnings: [warning],
        };
      },
    },
  });
  const uploaded = await f.upload(true);
  await f.runAutomatic();
  const record = await f.repository.load(uploaded.intakeId);
  assert.equal(record.autoProcess.state, "needs_review");
  assert.ok(record.draft.value.warnings.includes(warning));
});
test("merged table coverage notice requires review", async (t) => {
  let f;
  const warning = "表格合并单元格关系可能未完整保留，请对照原件。";
  f = await setup(t, "SQLite", {
    parser: {
      async parse(...args) {
        return {
          ...(await f.api.createIntakeDocumentParser().parse(...args)),
          warnings: [warning],
        };
      },
    },
  });
  const uploaded = await f.upload(true);
  await f.runAutomatic();
  const record = await f.repository.load(uploaded.intakeId);
  assert.equal(record.autoProcess.state, "needs_review");
  assert.ok(record.draft.value.warnings.includes(warning));
});
test("uncertain PDF reading order requires review", async (t) => {
  let f;
  const warning = "PDF 页面阅读顺序可能与显示不同（第 1 页），请对照原件。";
  f = await setup(t, "SQLite", {
    parser: {
      async parse(...args) {
        return {
          ...(await f.api.createIntakeDocumentParser().parse(...args)),
          warnings: [warning],
        };
      },
    },
  });
  const uploaded = await f.upload(true);
  await f.runAutomatic();
  const record = await f.repository.load(uploaded.intakeId);
  assert.equal(record.autoProcess.state, "needs_review");
  assert.ok(record.draft.value.warnings.includes(warning));
});
test("uncertain slide reading order requires review", async (t) => {
  let f;
  const warning = "幻灯片阅读顺序可能与显示不同（第 2 张），请对照原件。";
  f = await setup(t, "SQLite", {
    parser: {
      async parse(...args) {
        return {
          ...(await f.api.createIntakeDocumentParser().parse(...args)),
          warnings: [warning],
        };
      },
    },
  });
  const uploaded = await f.upload(true);
  await f.runAutomatic();
  const record = await f.repository.load(uploaded.intakeId);
  assert.equal(record.autoProcess.state, "needs_review");
  assert.ok(record.draft.value.warnings.includes(warning));
});
test("notes omitted by the text budget require review", async (t) => {
  let f;
  const warning =
    "脚注、尾注或演讲者备注超出处理范围，未完整提取，请对照原件。";
  f = await setup(t, "SQLite", {
    parser: {
      async parse(...args) {
        return {
          ...(await f.api.createIntakeDocumentParser().parse(...args)),
          warnings: [warning],
        };
      },
    },
  });
  const uploaded = await f.upload(true);
  await f.runAutomatic();
  const record = await f.repository.load(uploaded.intakeId);
  assert.equal(record.autoProcess.state, "needs_review");
  assert.ok(record.draft.value.warnings.includes(warning));
});
test("unresolved note linkage requires review", async (t) => {
  let f;
  const warning = "脚注、尾注或演讲者备注可能未完整提取，请对照原件。";
  f = await setup(t, "SQLite", {
    parser: {
      async parse(...args) {
        return {
          ...(await f.api.createIntakeDocumentParser().parse(...args)),
          warnings: [warning],
        };
      },
    },
  });
  const uploaded = await f.upload(true);
  await f.runAutomatic();
  const record = await f.repository.load(uploaded.intakeId);
  assert.equal(record.autoProcess.state, "needs_review");
  assert.ok(record.draft.value.warnings.includes(warning));
});
test("static frame derived from animation requires review", async (t) => {
  let f;
  const warning = "动态图像仅使用静态默认画面，请对照原件。";
  f = await setup(t, "SQLite", {
    parser: {
      async parse(...args) {
        return {
          ...(await f.api.createIntakeDocumentParser().parse(...args)),
          warnings: [warning],
        };
      },
    },
  });
  const uploaded = await f.upload(true);
  await f.runAutomatic();
  const record = await f.repository.load(uploaded.intakeId);
  assert.equal(record.autoProcess.state, "needs_review");
  assert.ok(record.draft.value.warnings.includes(warning));
});

test("automatic intake with over 200 courses keeps selected course and requires review", async (t) => {
  let seen;
  const f = await setup(t, "SQLite", {
    classify: async (input) => {
      seen = input.courses;
      return trustedDraft(input);
    },
  });
  const uploaded = await f.upload(true);
  for (let i = 0; i < 201; i++) {
    const courseId = `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
    await f.run(
      "INSERT INTO course_catalog(course_id,payload) VALUES(?,?)",
      courseId,
      JSON.stringify({ ...COURSE, courseId }),
    );
  }
  await f.runAutomatic();
  const record = await f.repository.load(uploaded.intakeId);
  assert.equal(seen.length, 200);
  assert.ok(seen.some((course) => course.courseId === COURSE_ID));
  assert.equal(record.autoProcess.state, "needs_review");
  assert.ok(
    record.draft.value.warnings.some((warning) => /课程候选过多/.test(warning)),
  );
  assert.notEqual(record.status.state, "committed");
});

for (const runtime of ["SQLite", "D1"]) {
  test(`${runtime}: near-expiry primary does not start another scan or resend an unknown attempt`, async (t) => {
    const f = await setup(t, runtime);
    const migration = fs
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
    for (const statement of migration
      .split(";")
      .map((item) => item.trim())
      .filter(Boolean))
      await f.run(
        statement.replace("CREATE INDEX ", "CREATE INDEX IF NOT EXISTS "),
      );
    const prior = await f.upload(true, COURSE_ID, ALICE);
    const record = await f.repository.load(prior.intakeId);
    record.status.modelJob = {
      operationId: crypto.randomUUID(),
      state: "unknown",
      revision: record.status.revision,
      attempt: record.status.attempt,
    };
    await f.persist(record);
    const attempt = crypto.randomUUID();
    await f.DB.prepare(
      "INSERT INTO material_model_calls(attempt_id,intake_id,state,payload) VALUES(?,?,?,?)",
    )
      .bind(attempt, prior.intakeId, "unknown", "{}")
      .run();
    await f.DB.prepare(
      "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,state) VALUES(?,?,?,?,?,0,1000000,'unknown')",
    )
      .bind(attempt, "2026-11-04", `native:${ALICE}`, "upload", "a".repeat(64))
      .run();
    const next = await f.upload(true, COURSE_ID, BOB);
    const primary = await f.api.acquireAutomaticRunner(
      f.DB,
      new Date(Date.now() - 160000),
    );
    assert.ok(primary);
    const expiry = Date.parse(primary.until);
    assert.equal(f.api.secondaryHasWorkWindow(primary, expiry - 150000), true);
    assert.equal(f.api.secondaryHasWorkWindow(primary, expiry - 149999), false);
    assert.equal(
      await f.api.automaticRunnerHasWorkWindow(f.DB, primary.token),
      false,
    );
    try {
      assert.equal(
        await f.api.acquireAutomaticRunner(f.DB, new Date(), 1, primary),
        null,
      );
      const processed = await f.api.runAutomaticUploads(
        f.repository,
        f.direct,
        false,
      );
      assert.deepEqual(processed, [next.intakeId]);
      assert.equal(f.calls(), 1);
      assert.equal(
        (await f.repository.load(prior.intakeId)).status.modelJob.state,
        "unknown",
      );
    } finally {
      await f.api.releaseAutomaticRunner(f.DB, primary);
    }
    assert.equal(f.calls(), 1, "only the distinct upload was dispatched");
    assert.equal(
      (await f.repository.load(prior.intakeId)).status.modelJob.state,
      "unknown",
    );
    assert.equal(
      (await f.repository.load(next.intakeId)).status.state,
      "committed",
    );
    const usage = await f.DB.prepare(
      "SELECT state,reserved_cost_micros,charged_cost_micros FROM ai_daily_usage WHERE attempt_id=?",
    )
      .bind(attempt)
      .first();
    assert.deepEqual(
      { ...usage },
      {
        state: "unknown",
        reserved_cost_micros: 1000000,
        charged_cost_micros: null,
      },
    );
  });
  for (const [kind, secondActor] of [
    ["same account", ALICE],
    ["another account", BOB],
  ])
    test(`${runtime}: a later upload from ${kind} begins while the first scan is still running`, async (t) => {
      let release, firstStarted, secondStarted;
      const gate = new Promise((resolve) => (release = resolve));
      const first = new Promise((resolve) => (firstStarted = resolve));
      const second = new Promise((resolve) => (secondStarted = resolve));
      let calls = 0;
      const f = await setup(t, runtime, {
        async classify(input) {
          if (++calls === 1) firstStarted();
          if (calls === 2) secondStarted();
          await gate;
          return trustedDraft(input);
        },
      });
      const uploadedFirst = await f.upload(true, COURSE_ID, ALICE);
      const running = f.runAutomatic();
      let secondRun;
      try {
        await first;
        const uploadedSecond = await f.upload(true, COURSE_ID, secondActor);
        // Both calls wait on gate. Observe the second start before waiting
        // for completion, otherwise the test cannot reach release().
        secondRun = f.runAutomatic();
        await Promise.race([
          second,
          secondRun.then(() => {
            throw Error("second scan did not start");
          }),
          new Promise((_, reject) =>
            setTimeout(
              () => reject(Error("second scan remained queued")),
              6000,
            ).unref(),
          ),
        ]);
        assert.equal(calls, 2);
        assert.equal(
          (await f.repository.load(uploadedFirst.intakeId)).ownerId,
          ALICE,
        );
        assert.equal(
          (await f.repository.load(uploadedSecond.intakeId)).ownerId,
          secondActor,
        );
      } finally {
        release();
        await Promise.all([running, secondRun]);
      }
    });
  test(`${runtime}: a live task lease keeps a second worker from claiming the same upload`, async (t) => {
    let release, firstStarted;
    const gate = new Promise((resolve) => (release = resolve));
    const first = new Promise((resolve) => (firstStarted = resolve));
    const f = await setup(t, runtime, {
      async classify(input) {
        firstStarted();
        await gate;
        return trustedDraft(input);
      },
    });
    const uploaded = await f.upload(true);
    const running = f.api.runAutomaticUploads(f.repository, f.direct, false);
    try {
      await first;
      assert.equal(
        await f.api.acquireAutomaticTask(f.DB, uploaded.intakeId),
        null,
      );
      assert.equal(f.calls(), 1);
    } finally {
      release();
      await running;
    }
  });
  test(`${runtime}: existing manual uploads are durably accepted once and continue after the browser session closes`, async (t) => {
    const f = await setup(t, runtime);
    const staged = await f.stage(ALICE, textPdf(), "legacy-background.pdf");
    const before = await f.repository.load(staged.intakeId);
    before.autoProcess = null;
    await f.persist(before);
    const input = {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      intakeId: staged.intakeId,
      expectedRevision: staged.revision,
      autoProcess: { courseId: COURSE_ID, generateExercises: false },
    };
    const accepted = await f.call(ALICE, "/intake/enqueue", {
      method: "POST",
      input,
    });
    assert.equal(accepted.status, 200, await accepted.clone().text());
    const receipt = await accepted.json();
    assert.equal(receipt.state, "staged");
    assert.equal(f.calls(), 0);
    const queued = await f.repository.load(staged.intakeId);
    assert.deepEqual(queued.original, before.original);
    assert.equal(queued.autoProcess.authorizationRoute, "/intake/enqueue");
    assert.equal(queued.autoProcess.state, "queued");
    assert.equal(queued.autoProcess.uploadOperationId, input.operationId);
    const replay = await f.call(ALICE, "/intake/enqueue", {
      method: "POST",
      input,
    });
    assert.deepEqual(await replay.json(), receipt);
    await f.run("DELETE FROM auth_sessions WHERE user_id=?", ALICE);
    await f.runAutomatic();
    await f.runAutomatic();
    const result = await f.repository.load(staged.intakeId);
    assert.equal(result.status.state, "awaiting_confirmation");
    assert.equal(result.autoProcess.state, "needs_review");
    assert.equal(result.status.modelJob, undefined);
    assert.equal(f.calls(), 0);
    assert.deepEqual(result.original, before.original);
  });

  test(`${runtime}: background acceptance rejects UNKNOWN, retained drafts and foreign courses without replaying or changing evidence`, async (t) => {
    const f = await setup(t, runtime);
    const staged = await f.stage(ALICE, textPdf(), "guarded.pdf");
    const record = await f.repository.load(staged.intakeId);
    record.status.state = "awaiting_confirmation";
    record.status.modelJob = {
      operationId: crypto.randomUUID(),
      state: "unknown",
      revision: record.status.revision,
      attempt: record.status.attempt,
    };
    await f.persist(record);
    const input = {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      intakeId: staged.intakeId,
      expectedRevision: record.status.revision,
      autoProcess: { courseId: COURSE_ID, generateExercises: false },
    };
    const before = await f.repository.load(staged.intakeId);
    assert.equal(
      (await f.call(ALICE, "/intake/enqueue", { method: "POST", input }))
        .status,
      409,
    );
    assert.deepEqual(await f.repository.load(staged.intakeId), before);
    const retained = await f.stage(ALICE, textPdf(), "retained-draft.pdf");
    const drafted = await f.repository.load(retained.intakeId);
    drafted.status.state = "awaiting_confirmation";
    drafted.draft = { revision: drafted.status.revision, value: draft(false) };
    drafted.status.draft = structuredClone(drafted.draft);
    await f.persist(drafted);
    assert.equal(
      (
        await f.call(ALICE, "/intake/enqueue", {
          method: "POST",
          input: {
            ...input,
            operationId: crypto.randomUUID(),
            intakeId: retained.intakeId,
            expectedRevision: retained.revision,
          },
        })
      ).status,
      409,
    );
    assert.deepEqual(await f.repository.load(retained.intakeId), drafted);
    const other = await f.stage(ALICE, textPdf(), "course-check.pdf");
    assert.ok(
      (
        await f.call(ALICE, "/intake/enqueue", {
          method: "POST",
          input: {
            ...input,
            operationId: crypto.randomUUID(),
            intakeId: other.intakeId,
            expectedRevision: other.revision,
            autoProcess: {
              courseId: crypto.randomUUID(),
              generateExercises: false,
            },
          },
        })
      ).status >= 400,
    );
    assert.equal(
      (await f.repository.load(other.intakeId)).autoProcess,
      undefined,
    );
    assert.equal(f.calls(), 0);
  });
  test(`${runtime}: after leaving the page, opted uploads archive once with optional questions and no formal tasks`, async (t) => {
    const f = await setup(t, runtime),
      off = await f.upload(false),
      on = await f.upload(true);
    await f.stage(ALICE, textPdf(), "legacy.pdf");
    await f.run("DELETE FROM auth_sessions WHERE user_id=?", ALICE);
    assert.equal(f.calls(), 0);
    assert.deepEqual(
      await f.api.reconcileScheduledStage2(f.env, "30,50 14 * * *"),
      [],
    );
    assert.equal(f.calls(), 0);
    assert.equal((await f.runAutomatic(true)).length, 2);
    assert.equal(f.calls(), 0);
    await f.api.reconcileScheduledStage2(f.env, "* * * * *");
    await f.runAutomatic();
    await f.runAutomatic();
    assert.equal(f.calls(), 1);
    const a = await f.repository.load(off.intakeId),
      b = await f.repository.load(on.intakeId);
    assert.equal(a.status.state, "committed");
    assert.equal(a.autoProcess.state, "archived");
    assert.equal(a.status.modelJob, undefined);
    assert.equal(b.status.state, "committed");
    assert.ok(a.status.receipt.materialVersionId);
    assert.equal(a.draft.value.recallQuestions?.length ?? 0, 0);
    assert.equal(b.draft.value.recallQuestions.length, 1);
    assert.equal(a.draft.value.tasks.length, 0);
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) n FROM account_task_content",
        ).first()
      ).n,
      0,
    );
    assert.equal(
      (await f.DB.prepare("SELECT count(*) n FROM material_task_links").first())
        .n,
      0,
    );
    assert.equal(
      (await f.DB.prepare("SELECT count(*) n FROM material_versions").first())
        .n,
      2,
    );
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) n FROM material_upload_receipts WHERE committed_at IS NOT NULL",
        ).first()
      ).n,
      2,
    );
    assert.equal(
      (await f.repository.automaticCandidates(new Date())).length,
      0,
    );
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) n FROM material_intakes WHERE state='staged'",
        ).first()
      ).n,
      1,
    );
    assert.equal(f.api.automaticQueueItem(a).state, "archived");
    assert.equal(a.autoProcess.reviewRequired, false);
    assert.equal(f.jobs.length, 0);
  });

  test(`${runtime}: one staged follow-up advances one remaining upload and skips uncertain work`, async (t) => {
    let active = 0,
      peak = 0;
    const f = await setup(t, runtime, {
      classify: async (input) => {
        active++;
        peak = Math.max(peak, active);
        try {
          return await trustedDraft(input);
        } finally {
          active--;
        }
      },
    });
    const first = await f.upload(true),
      second = await f.upload(true),
      remaining = await f.upload(true);
    await f.api.reconcileScheduledStage2(
      f.env,
      "* * * * *",
      "automatic_upload",
    );
    assert.equal(
      (await f.repository.load(first.intakeId)).status.state,
      "committed",
    );
    assert.equal(
      (await f.repository.load(second.intakeId)).status.state,
      "committed",
    );
    assert.equal(
      (await f.repository.load(remaining.intakeId)).status.state,
      "committed",
    );
    assert.equal(f.calls(), 3);
    assert.ok(peak <= 24);
    for (const candidate of [
      {
        status: {
          state: "awaiting_confirmation",
          modelJob: { state: "unknown" },
        },
        autoProcess: { state: "unknown" },
      },
      {
        status: { state: "staged", modelJob: { state: "unknown" } },
        autoProcess: { state: "queued" },
      },
    ]) {
      const repo = {
        automaticCandidates: async () => [candidate],
        db: {
          prepare(sql) {
            if (/^\s*(?:insert|update|delete|replace)/i.test(sql))
              throw Error("must not acquire lease");
            return f.repository.db.prepare(sql);
          },
        },
      };
      assert.deepEqual(
        await f.api.runAutomaticUploads(repo, {}, false, true),
        [],
      );
    }
    const third = await f.upload(false);
    const snapshot = await f.repository.load(third.intakeId);
    f.repository.automaticCandidates = async () => {
      const changed = structuredClone(snapshot);
      changed.status.modelJob = {
        operationId: crypto.randomUUID(),
        state: "unknown",
        revision: changed.status.revision,
        attempt: changed.status.attempt,
      };
      await f.persist(changed);
      return [snapshot];
    };
    assert.deepEqual(
      await f.api.runAutomaticUploads(f.repository, f.direct, false, true),
      [third.intakeId],
    );
    assert.equal(
      (await f.repository.load(third.intakeId)).status.modelJob.state,
      "unknown",
    );
    assert.equal(f.calls(), 3);
  });

  test(`${runtime}: extracted tasks wait for explicit user confirmation and never auto-create tasks`, async (t) => {
    const f = await setup(t, runtime, {
      classify: (input) => trustedDraft(input, { tasks: true }),
    });
    const uploaded = await f.upload(true);
    await f.runAutomatic();
    const record = await f.repository.load(uploaded.intakeId);
    assert.equal(record.status.state, "awaiting_confirmation");
    assert.equal(record.status.modelJob.state, "complete");
    assert.equal(record.autoProcess.state, "needs_review");
    assert.equal(record.autoProcess.errorCode, null);
    assert.deepEqual(
      f.api.automaticQueueItem(record, new Date(), COURSE).reviewReasons,
      ["TASK_SELECTION"],
    );
    assert.equal(record.autoProcess.lease, null);
    assert.equal(record.draft.value.tasks.length, 1);
    assert.equal(record.draft.value.recallQuestions.length, 1);
    assert.equal(f.calls(), 1);
    for (const table of [
      "account_task_content",
      "material_task_links",
      "material_versions",
    ])
      assert.equal(
        (await f.DB.prepare(`SELECT count(*) n FROM ${table}`).first()).n,
        0,
      );
    assert.deepEqual(await f.runAutomatic(), []);
    assert.deepEqual(await f.repository.load(uploaded.intakeId), record);
    assert.equal(f.calls(), 1);
    const input = f.confirmation(record.status);
    const response = await f.call(ALICE, "/intake/confirm", {
      method: "POST",
      input,
    });
    assert.equal(response.status, 200);
    const receipt = await response.json();
    assert.equal(receipt.saved, true);
    assert.equal(
      (await f.repository.load(uploaded.intakeId)).status.state,
      "committed",
    );
    assert.equal(
      f.api.automaticQueueItem(await f.repository.load(uploaded.intakeId))
        .state,
      "archived",
    );
    for (const table of [
      "account_task_content",
      "material_task_links",
      "material_versions",
    ])
      assert.equal(
        (await f.DB.prepare(`SELECT count(*) n FROM ${table}`).first()).n,
        1,
      );
    const repeated = await f.call(ALICE, "/intake/confirm", {
      method: "POST",
      input,
    });
    assert.equal(repeated.status, 200);
    assert.deepEqual(await repeated.json(), receipt);
    assert.deepEqual(await f.runAutomatic(), []);
    assert.equal(f.calls(), 1);
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) n FROM account_task_content",
        ).first()
      ).n,
      1,
    );
  });

  if (runtime === "SQLite")
    test("synthetic two-file elapsed time against serial execution", async (t) => {
      const f = await setup(t, runtime, {
        async classify(input) {
          await new Promise((resolve) => setTimeout(resolve, 300));
          return trustedDraft(input);
        },
      });
      const warmup = await f.upload(true);
      await f.runAutomatic();
      const first = await f.upload(true);
      const second = await f.upload(true);
      const startSerial = performance.now();
      await f.api.runAutomaticUploads(f.repository, f.direct, false, true);
      await f.api.runAutomaticUploads(f.repository, f.direct, false, true);
      const serialMs = performance.now() - startSerial;
      const third = await f.upload(true);
      const fourth = await f.upload(true);
      const startParallel = performance.now();
      await f.runAutomatic();
      const parallelMs = performance.now() - startParallel;
      for (const entry of [warmup, first, second, third, fourth])
        assert.equal(
          (await f.repository.load(entry.intakeId)).status.state,
          "committed",
        );
      assert.equal(f.calls(), 5);
      t.diagnostic(
        `serial ${Math.round(serialMs)} ms; parallel ${Math.round(parallelMs)} ms; synthetic 300 ms provider latency`,
      );
    });

  if (runtime === "SQLite")
    test("synthetic four-file queue timing at one and two scan slots", async (t) => {
      const f = await setup(t, runtime, {
        async classify(input) {
          await new Promise((resolve) => setTimeout(resolve, 300));
          return trustedDraft(input);
        },
      });
      const warm = await f.upload(true, COURSE_ID, ALICE);
      await f.runAutomatic();
      const serial = await Promise.all([
        f.upload(true, COURSE_ID, ALICE),
        f.upload(true, COURSE_ID, BOB),
        f.upload(true, COURSE_ID, ALICE),
        f.upload(true, COURSE_ID, BOB),
      ]);
      const serialStart = performance.now();
      for (let i = 0; i < 4; i++)
        await f.api.runAutomaticUploads(f.repository, f.direct, false, true);
      const serialMs = performance.now() - serialStart;
      const parallel = await Promise.all([
        f.upload(true, COURSE_ID, ALICE),
        f.upload(true, COURSE_ID, BOB),
        f.upload(true, COURSE_ID, ALICE),
        f.upload(true, COURSE_ID, BOB),
      ]);
      const parallelStart = performance.now();
      for (let i = 0; i < 2; i++) await f.runAutomatic();
      const parallelMs = performance.now() - parallelStart;
      for (const entry of [warm, ...serial, ...parallel])
        assert.equal(
          (await f.repository.load(entry.intakeId)).status.state,
          "committed",
        );
      assert.equal(f.calls(), 9, "slot count must not add provider attempts");
      t.diagnostic(
        `4 files; one slot ${Math.round(serialMs)} ms; two slots ${Math.round(parallelMs)} ms; synthetic 300 ms provider`,
      );
    });

  test(`${runtime}: three files recognize concurrently and each archives once`, async (t) => {
    let release, allStarted;
    const gate = new Promise((resolve) => (release = resolve));
    const ready = new Promise((resolve) => (allStarted = resolve));
    let active = 0,
      maximum = 0,
      started = 0;
    const f = await setup(t, runtime, {
      async classify(input) {
        active++;
        maximum = Math.max(maximum, active);
        if (++started === 3) allStarted();
        await gate;
        try {
          return await trustedDraft(input);
        } finally {
          active--;
        }
      },
    });
    const entries = [
      await f.upload(true),
      await f.upload(true),
      await f.upload(true),
    ];
    const running = f.runAutomatic();
    try {
      await Promise.race([
        ready,
        new Promise((_, reject) =>
          setTimeout(
            () => reject(new Error("three recognizers did not start")),
            15000,
          ).unref(),
        ),
      ]);
      assert.equal(f.calls(), 3);
    } finally {
      release();
    }
    await running;
    for (let i = 0; i < 4; i++) await f.runAutomatic();
    const records = await Promise.all(
      entries.map((entry) => f.repository.load(entry.intakeId)),
    );
    assert.equal(maximum, 3);
    assert.equal(f.calls(), 3);
    assert.ok(records.every((record) => record.status.state === "committed"));
    assert.equal(
      new Set(records.map((record) => record.status.receipt.materialVersionId))
        .size,
      3,
    );
    assert.equal(
      (await f.DB.prepare("SELECT count(*) n FROM material_versions").first())
        .n,
      3,
    );
  });

  test(`${runtime}: an expired second slot cannot commit or resend while the first finishes`, async (t) => {
    let release, bothStarted;
    const gate = new Promise((resolve) => (release = resolve));
    const ready = new Promise((resolve) => (bothStarted = resolve));
    let started = 0;
    const f = await setup(t, runtime, {
      async classify(input) {
        if (++started === 2) bothStarted();
        await gate;
        return trustedDraft(input);
      },
    });
    const entries = [await f.upload(true), await f.upload(true)];
    const running = f.runAutomatic();
    let affected;
    try {
      await Promise.race([
        ready,
        new Promise((_, reject) =>
          setTimeout(
            () => reject(new Error("two recognizers did not start")),
            15000,
          ).unref(),
        ),
      ]);
      const records = await Promise.all(
        entries.map((entry) => f.repository.load(entry.intakeId)),
      );
      affected = records.find((record) => record.autoProcess?.lease?.token);
      assert.ok(affected);
      const key = `automatic-upload-task:v1:${affected.status.intakeId}`;
      const row = await f.DB.prepare(
        "SELECT payload FROM workbench_snapshot WHERE id=?",
      )
        .bind(key)
        .first();
      const lease = JSON.parse(row.payload);
      lease.until = new Date(Date.now() - 1000).toISOString();
      await f.run(
        "UPDATE workbench_snapshot SET payload=? WHERE id=?",
        JSON.stringify(lease),
        key,
      );
    } finally {
      release();
    }
    await running;
    const lost = await f.repository.load(affected.status.intakeId);
    assert.notEqual(lost.status.state, "committed");
    assert.equal(
      f.api.automaticQueueItem(lost, new Date(Date.now() + 180000)).state,
      "unknown",
    );
    await f.runAutomatic();
    assert.equal(f.calls(), 2);
    assert.equal(
      (await f.DB.prepare("SELECT count(*) n FROM material_versions").first())
        .n,
      1,
    );
  });

  test(`${runtime}: parallel uploads remain isolated across two accounts`, async (t) => {
    let release, bothStarted;
    const gate = new Promise((resolve) => (release = resolve));
    const ready = new Promise((resolve) => (bothStarted = resolve));
    let started = 0;
    const f = await setup(t, runtime, {
      async classify(input) {
        if (++started === 2) bothStarted();
        await gate;
        return trustedDraft(input);
      },
    });
    const [a, b] = await Promise.all([
      f.upload(true, COURSE_ID, ALICE),
      f.upload(true, COURSE_ID, BOB),
    ]);
    const running = f.runAutomatic();
    try {
      await Promise.race([
        ready,
        new Promise((_, reject) =>
          setTimeout(
            () => reject(new Error("two recognizers did not start")),
            15000,
          ).unref(),
        ),
      ]);
    } finally {
      release();
    }
    await running;
    await f.runAutomatic();
    assert.equal(f.calls(), 2);
    assert.equal((await f.repository.load(a.intakeId)).ownerId, ALICE);
    assert.equal((await f.repository.load(b.intakeId)).ownerId, BOB);
    const aliceItems = (await (await f.call(ALICE, "/intake/queue")).json())
      .items;
    const bobItems = (await (await f.call(BOB, "/intake/queue")).json()).items;
    assert.ok(aliceItems.some((item) => item.intakeId === a.intakeId));
    assert.ok(!aliceItems.some((item) => item.intakeId === b.intakeId));
    assert.ok(bobItems.some((item) => item.intakeId === b.intakeId));
    assert.ok(!bobItems.some((item) => item.intakeId === a.intakeId));
  });

  test(`${runtime}: scheduler selects only a single scan with matching reported failure`, async (t) => {
    const f = await setup(t, runtime);
    const a = await f.upload(false, COURSE_ID, ALICE),
      b = await f.upload(false, COURSE_ID, BOB);
    const ra = await f.repository.load(a.intakeId),
      rb = await f.repository.load(b.intakeId);
    for (const record of [ra, rb]) {
      record.status.state = "awaiting_confirmation";
      record.status.modelJob = {
        operationId: crypto.randomUUID(),
        state: "unknown",
        revision: record.status.revision,
        attempt: record.status.attempt,
      };
      record.autoProcess.state = "unknown";
      record.autoProcess.lease = null;
      await f.persist(record);
    }
    const attempt = crypto.randomUUID();
    const slot = {
      ownerId: ALICE,
      intakeId: a.intakeId,
      operationId: ra.status.modelJob.operationId,
      attemptId: attempt,
      token: crypto.randomUUID(),
      state: "unknown",
    };
    const unknown = {
      ownerId: BOB,
      intakeId: b.intakeId,
      operationId: rb.status.modelJob.operationId,
      attemptId: crypto.randomUUID(),
      token: crypto.randomUUID(),
      state: "unknown",
    };
    await f.run(
      "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)",
      "stage2-budget:scan-batch-slots-v1",
      JSON.stringify({
        schemaVersion: "scan-batch-slots-v1",
        slots: [slot, unknown],
      }),
    );
    await f.run(
      "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)",
      `stage2-budget:execution.${ALICE}.${slot.operationId}`,
      JSON.stringify({
        state: "unknown",
        attemptId: attempt,
        result: { billing: "reported" },
      }),
    );
    await f.run(
      "INSERT INTO material_model_calls(attempt_id,intake_id,state,payload) VALUES(?,?,?,?)",
      attempt,
      a.intakeId,
      "pending",
      "{}",
    );
    await f.run(
      "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)",
      `stage2-budget:execution.${BOB}.${unknown.operationId}`,
      JSON.stringify({
        state: "unknown",
        attemptId: unknown.attemptId,
        result: { billing: "unknown" },
      }),
    );
    await f.run(
      "INSERT INTO material_model_calls(attempt_id,intake_id,state,payload) VALUES(?,?,?,?)",
      unknown.attemptId,
      b.intakeId,
      "pending",
      "{}",
    );
    const seen = [];
    let rebound;
    const service = {
      async rebindLargePdfOriginal(_authority, record) {
        rebound = structuredClone(record);
        return rebound;
      },
      async recoverAutomaticSingleFailure(_authority, record) {
        assert.equal(record, rebound, "recovery uses the reauthorized record");
        seen.push([record.ownerId, record.status.intakeId]);
      },
    };
    await f.api.runAutomaticUploads(f.repository, service, false);
    assert.deepEqual(seen, [[ALICE, a.intakeId]]);
    assert.equal(
      (await f.repository.load(b.intakeId)).autoProcess.state,
      "unknown",
    );
    assert.equal(f.calls(), 0);
  });

  test(`${runtime}: uncertain legacy work remains untouched while another account scans`, async (t) => {
    let release, bothStarted;
    const gate = new Promise((resolve) => (release = resolve));
    const ready = new Promise((resolve) => (bothStarted = resolve));
    let started = 0;
    const f = await setup(t, runtime, {
      async classify(input) {
        if (++started === 2) bothStarted();
        await gate;
        return trustedDraft(input);
      },
    });
    const legacy = await f.upload(true, COURSE_ID, ALICE);
    const prior = await f.repository.load(legacy.intakeId);
    prior.status.modelJob = {
      operationId: crypto.randomUUID(),
      state: "unknown",
      revision: prior.status.revision,
      attempt: prior.status.attempt,
    };
    await f.persist(prior);
    const attempt = crypto.randomUUID();
    await f.DB.prepare(
      "INSERT INTO material_model_calls(attempt_id,intake_id,state,payload) VALUES(?,?,?,?)",
    )
      .bind(attempt, legacy.intakeId, "unknown", "{}")
      .run();
    const [first, second] = await Promise.all([
      f.upload(true, COURSE_ID, BOB),
      f.upload(true, COURSE_ID, BOB),
    ]);
    const running = f.runAutomatic();
    try {
      await Promise.race([
        ready,
        new Promise((_, reject) =>
          setTimeout(
            () => reject(Error("two scans did not start")),
            15000,
          ).unref(),
        ),
      ]);
      assert.equal(f.calls(), 2);
    } finally {
      release();
    }
    await running;
    for (let i = 0; i < 4; i++) await f.runAutomatic();
    assert.equal(f.calls(), 2, "unknown legacy work was never resent");
    assert.equal(
      (await f.repository.load(legacy.intakeId)).status.modelJob.state,
      "unknown",
    );
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT state FROM material_model_calls WHERE attempt_id=?",
        )
          .bind(attempt)
          .first()
      ).state,
      "unknown",
    );
    for (const entry of [first, second]) {
      const record = await f.repository.load(entry.intakeId);
      assert.equal(record.ownerId, BOB);
      assert.equal(record.status.state, "committed");
    }
  });

  test(`${runtime}: cancelling one parallel upload does not cancel the other`, async (t) => {
    let release, bothStarted;
    const gate = new Promise((resolve) => (release = resolve));
    const ready = new Promise((resolve) => (bothStarted = resolve));
    let started = 0;
    const f = await setup(t, runtime, {
      async classify(input) {
        if (++started === 2) bothStarted();
        await gate;
        return trustedDraft(input);
      },
    });
    const a = await f.upload(true),
      b = await f.upload(true);
    const running = f.runAutomatic();
    try {
      await Promise.race([
        ready,
        new Promise((_, reject) =>
          setTimeout(
            () => reject(new Error("two recognizers did not start")),
            15000,
          ).unref(),
        ),
      ]);
      const current = await f.repository.load(a.intakeId);
      const cancelled = await f.call(ALICE, "/intake/cancel", {
        method: "POST",
        input: {
          contractVersion: "unnc-stage2-v1",
          operationId: crypto.randomUUID(),
          intakeId: a.intakeId,
          expectedRevision: current.status.revision,
        },
      });
      assert.equal(cancelled.status, 200);
    } finally {
      release();
    }
    await running;
    await f.runAutomatic();
    assert.equal(
      (await f.repository.load(a.intakeId)).status.state,
      "cancelled",
    );
    assert.equal(
      (await f.repository.load(b.intakeId)).status.state,
      "committed",
    );
    assert.equal(f.calls(), 2);
    assert.equal(
      (await f.DB.prepare("SELECT count(*) n FROM material_versions").first())
        .n,
      1,
    );
  });

  test(`${runtime}: legacy primary does not block per-task work for other uploads`, async (t) => {
    const f = await setup(t, runtime);
    await f.upload(true, COURSE_ID, ALICE);
    const legacy = await f.api.acquireAutomaticRunner(f.DB);
    assert.ok(legacy);
    try {
      const processed = await f.api.runAutomaticUploads(
        f.repository,
        f.direct,
        false,
      );
      assert.equal(processed.length, 1);
      assert.equal(f.calls(), 1);
      assert.equal(
        await f.api.acquireAutomaticRunner(f.DB, new Date(), 1),
        null,
      );
      const wrong = { ...legacy, token: crypto.randomUUID() };
      assert.equal(
        await f.api.acquireAutomaticRunner(f.DB, new Date(), 1, wrong),
        null,
      );
    } finally {
      await f.api.releaseAutomaticRunner(f.DB, legacy);
    }
  });

  test(`${runtime}: secondary authorization fails if its primary is replaced`, async (t) => {
    const f = await setup(t, runtime);
    const primary = await f.api.acquireAutomaticRunner(f.DB);
    assert.ok(primary);
    const secondary = await f.api.acquireAutomaticRunner(
      f.DB,
      new Date(),
      1,
      primary,
    );
    assert.ok(secondary);
    assert.equal(secondary.until, primary.until);
    assert.equal(
      (await f.api.automaticRunnerChecks(f.DB, secondary.token)).length,
      2,
    );
    const replacement = { ...primary, token: crypto.randomUUID() };
    await f.DB.prepare(
      "UPDATE workbench_snapshot SET payload=? WHERE id=? AND payload=?",
    )
      .bind(
        JSON.stringify(replacement),
        "automatic-upload-runner:v1",
        JSON.stringify(primary),
      )
      .run();
    await assert.rejects(f.api.automaticRunnerChecks(f.DB, secondary.token));
    await f.api.releaseAutomaticRunner(f.DB, secondary);
    await f.api.releaseAutomaticRunner(f.DB, replacement);
  });

  test(`${runtime}: a non-expiring v1 lease blocks legacy reacquisition until explicit release`, async (t) => {
    const f = await setup(t, runtime, { syntheticParallelEnabled: false });
    const primary = await f.api.acquireAutomaticRunner(f.DB);
    assert.ok(primary);
    const held = { ...primary, until: "9999-12-31T23:59:59.999Z" };
    const changed = await f.DB.prepare(
      "UPDATE workbench_snapshot SET payload=? WHERE id=? AND payload=?",
    )
      .bind(
        JSON.stringify(held),
        "automatic-upload-runner:v1",
        JSON.stringify(primary),
      )
      .run();
    assert.equal(changed.meta.changes, 1);
    assert.equal(
      await f.api.acquireAutomaticRunner(f.DB, new Date(Date.now() + 86400000)),
      null,
    );
    await f.api.releaseAutomaticRunner(f.DB, held);
    const next = await f.api.acquireAutomaticRunner(f.DB);
    assert.ok(next);
    await f.api.releaseAutomaticRunner(f.DB, next);
  });

  test(`${runtime}: acquiring the unused v1 key does not interrupt in-flight task work`, async (t) => {
    let release, markBoth;
    const both = new Promise((resolve) => (markBoth = resolve));
    const paused = new Promise((resolve) => (release = resolve));
    let started = 0;
    const f = await setup(t, runtime, {
      async classify(input) {
        if (++started === 2) markBoth();
        await paused;
        return trustedDraft(input);
      },
    });
    const uploads = await Promise.all([
      f.upload(true, COURSE_ID, ALICE),
      f.upload(true, COURSE_ID, BOB),
    ]);
    const running = f.runAutomatic();
    let successor;
    try {
      await Promise.race([
        both,
        new Promise((_, reject) =>
          setTimeout(
            () => reject(Error("providers not started")),
            15000,
          ).unref(),
        ),
      ]);
      successor = await f.api.acquireAutomaticRunner(f.DB);
      assert.ok(
        successor,
        "the unused v1 runner key stays independent of in-flight task leases",
      );
      assert.equal(f.calls(), 2);
      assert.equal(
        await f.api.acquireAutomaticTask(f.DB, uploads[0].intakeId),
        null,
        "a live task lease still owns its intake",
      );
    } finally {
      release();
    }
    await running;
    for (const upload of uploads)
      assert.equal(
        (await f.repository.load(upload.intakeId)).status.state,
        "committed",
      );
    if (successor) await f.api.releaseAutomaticRunner(f.DB, successor);
  });

  test(`${runtime}: one sweep starts three distinct files without waiting for expiry`, async (t) => {
    let release, thirdReady;
    const gate = new Promise((resolve) => (release = resolve));
    const three = new Promise((resolve) => (thirdReady = resolve));
    const attempts = [];
    const f = await setup(t, runtime, {
      async classify(input) {
        attempts.push(input.intakeId);
        if (attempts.length === 3) thirdReady();
        await gate;
        return trustedDraft(input);
      },
    });
    await Promise.all([
      f.upload(true, COURSE_ID, ALICE),
      f.upload(true, COURSE_ID, BOB),
      f.upload(true, COURSE_ID, ALICE),
    ]);
    const first = f.runAutomatic();
    try {
      await Promise.race([
        three,
        new Promise((_, reject) =>
          setTimeout(
            () => reject(Error("provider start not reached")),
            15000,
          ).unref(),
        ),
      ]);
      assert.equal(attempts.length, 3);
      assert.equal(new Set(attempts).size, 3, "no job was dispatched twice");
    } finally {
      release();
    }
    await first;
    assert.equal(f.calls(), 3);
  });

  test(`${runtime}: one sweep starts five distinct in-flight files`, async (t) => {
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    const attempts = [];
    const f = await setup(t, runtime, {
      async classify(input) {
        attempts.push(input.intakeId);
        await gate;
        return trustedDraft(input);
      },
    });
    const entries = await Promise.all([
      f.upload(true, COURSE_ID, ALICE),
      f.upload(true, COURSE_ID, BOB),
      f.upload(true, COURSE_ID, ALICE),
      f.upload(true, COURSE_ID, BOB),
      f.upload(true, COURSE_ID, ALICE),
    ]);
    const running = f.runAutomatic();
    try {
      const deadline = Date.now() + 15000;
      while (attempts.length < 5) {
        if (Date.now() >= deadline)
          throw Error(`only ${attempts.length} of 5 requests started`);
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.equal(
        new Set(attempts).size,
        5,
        "each in-flight request belongs to a different intake",
      );
      assert.equal(f.calls(), 5);
    } finally {
      release();
      await running;
    }
    for (const [index, entry] of entries.entries()) {
      const record = await f.repository.load(entry.intakeId);
      assert.equal(record.ownerId, index % 2 ? BOB : ALICE);
    }
    assert.equal(f.calls(), 5, "the test did not resend an operation");
  });

  test(`${runtime}: candidate selection rotates across owners instead of draining one account`, async (t) => {
    const f = await setup(t, runtime);
    const alice = [];
    for (let i = 0; i < 3; i++)
      alice.push(await f.upload(false, COURSE_ID, ALICE));
    const bob = await f.upload(false, COURSE_ID, BOB);
    const selected = await f.repository.automaticCandidates(
      new Date(),
      2,
      false,
    );
    const ids = selected.map((record) => record.status.intakeId);
    assert.equal(selected.length, 2);
    assert.ok(ids.includes(alice[0].intakeId));
    assert.ok(ids.includes(bob.intakeId));
    assert.equal(ids.includes(alice[1].intakeId), false);
  });

  test(`${runtime}: concurrent scoped uploads reserve capacity for another owner`, async (t) => {
    const f = await setup(t, runtime);
    const alice = [];
    for (let i = 0; i < 7; i++)
      alice.push(await f.upload(false, COURSE_ID, ALICE));
    const bob = await f.upload(false, COURSE_ID, BOB);
    const claims = await Promise.all(
      alice.map((upload) => f.api.acquireAutomaticTask(f.DB, upload.intakeId)),
    );
    assert.equal(claims.filter(Boolean).length, 6);
    assert.ok(await f.api.acquireAutomaticTask(f.DB, bob.intakeId));
    const blocked = alice[claims.indexOf(null)];
    assert.equal((await f.repository.load(blocked.intakeId)).ownerId, ALICE);
    await f.DB.prepare(
      "UPDATE workbench_snapshot SET payload=json_set(payload,'$.until',?) WHERE id=?",
    )
      .bind(
        new Date(Date.now() - 5000).toISOString(),
        "automatic-upload-task:v1:" + alice[claims.findIndex(Boolean)].intakeId,
      )
      .run();
    assert.ok(await f.api.acquireAutomaticTask(f.DB, blocked.intakeId));
  });

  test(`${runtime}: the 25th live task lease is refused`, async (t) => {
    const f = await setup(t, runtime);
    const until = new Date(Date.now() + 300000).toISOString();
    for (let i = 0; i < 24; i++) {
      const intakeId = crypto.randomUUID();
      await f.DB.prepare(
        "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)",
      )
        .bind(
          `automatic-upload-task:v1:${intakeId}`,
          JSON.stringify({
            schemaVersion: "automatic-upload-runner-v1",
            token: crypto.randomUUID(),
            until,
          }),
        )
        .run();
    }
    assert.equal(
      await f.api.acquireAutomaticTask(f.DB, crypto.randomUUID()),
      null,
    );
  });

  test(`${runtime}: runner return after timeout is not proof provider work ended`, async (t) => {
    let releaseProvider,
      markStarted,
      providerEnded = false;
    const pending = new Promise((resolve) => (releaseProvider = resolve));
    const started = new Promise((resolve) => (markStarted = resolve));
    const f = await setup(t, runtime, {
      parseTimeoutMs: 2000,
      async classify(input) {
        markStarted();
        await pending; // deliberately ignores the abort signal
        providerEnded = true;
        return trustedDraft(input);
      },
    });
    const upload = await f.upload(true);
    const work = f.runAutomatic();
    try {
      await Promise.race([
        started,
        new Promise((_, reject) =>
          setTimeout(
            () => reject(Error("provider not started")),
            15000,
          ).unref(),
        ),
      ]);
      await work;
      assert.equal(
        providerEnded,
        false,
        "the worker returned while the provider promise remained pending",
      );
      assert.notEqual(
        (await f.repository.load(upload.intakeId)).status.state,
        "committed",
      );
    } finally {
      releaseProvider();
    }
    for (let i = 0; i < 100 && !providerEnded; i++)
      await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(providerEnded, true);
    assert.equal(f.calls(), 1);
  });

  test(`${runtime}: cohort keeps legacy-compatible primary until its secondary finishes`, async (t) => {
    let releaseSecond, markSecond;
    const secondStarted = new Promise((resolve) => (markSecond = resolve));
    const waitSecond = new Promise((resolve) => (releaseSecond = resolve));
    let started = 0;
    const f = await setup(t, runtime, {
      async classify(input) {
        if (++started === 2) {
          markSecond();
          await waitSecond;
        }
        return trustedDraft(input);
      },
    });
    const uploads = await Promise.all([
      f.upload(true, COURSE_ID, ALICE),
      f.upload(true, COURSE_ID, BOB),
    ]);
    const running = f.runAutomatic();
    try {
      await Promise.race([
        secondStarted,
        new Promise((_, reject) =>
          setTimeout(
            () => reject(Error("secondary not started")),
            15000,
          ).unref(),
        ),
      ]);
      assert.equal(
        await f.api.acquireAutomaticTask(f.DB, uploads[0].intakeId),
        null,
      );
      assert.equal(
        await f.api.acquireAutomaticTask(f.DB, uploads[1].intakeId),
        null,
      );
      assert.equal(f.calls(), 2);
    } finally {
      releaseSecond();
    }
    await running;
    for (const upload of uploads)
      assert.equal(
        (await f.repository.load(upload.intakeId)).status.state,
        "committed",
      );
    assert.ok(
      await f.api.acquireAutomaticTask(f.DB, uploads[0].intakeId),
      "task lease is released after both tasks finish",
    );
  });

  test(`${runtime}: legacy primary lease blocks the new secondary slot before cutover`, async (t) => {
    const f = await setup(t, runtime, { syntheticParallelEnabled: false });
    // The old runner writes exactly this v1 primary lease. It cannot write a
    // new-version execution registration, so a primary lease is not proof
    // that slot 1 belongs to the same generation of code.
    assert.equal(
      await f.api.acquireAutomaticRunner(f.DB, new Date(), 1),
      null,
      "an empty registry is not proof of cutover",
    );
    const oldPrimary = await f.api.acquireAutomaticRunner(f.DB);
    assert.ok(oldPrimary);
    try {
      const newSecondary = await f.api.acquireAutomaticRunner(
        f.DB,
        new Date(),
        1,
      );
      assert.equal(
        newSecondary,
        null,
        "legacy work must fence the second slot",
      );
    } finally {
      await f.api.releaseAutomaticRunner(f.DB, oldPrimary);
    }
  });

  test(`${runtime}: unregistered legacy model calls cannot open parallel cutover`, async (t) => {
    const f = await setup(t, runtime, { syntheticParallelEnabled: false });
    const upload = await f.upload(true);
    const attempts = [crypto.randomUUID(), crypto.randomUUID()];
    for (const [index, state] of ["pending", "unknown"].entries()) {
      await f.DB.prepare(
        "INSERT INTO material_model_calls(attempt_id,intake_id,state,payload) VALUES(?,?,?,?)",
      )
        .bind(attempts[index], upload.intakeId, state, "{}")
        .run();
    }
    // Legacy question execution may have no v1 runner lease at all. A missing
    // execution registration does not mean its provider work has completed.
    const lease = await f.DB.prepare(
      "SELECT payload FROM workbench_snapshot WHERE id=?",
    )
      .bind("automatic-upload-runner:v1")
      .first();
    assert.equal(lease, null);
    assert.equal(await f.api.acquireAutomaticRunner(f.DB, new Date(), 1), null);
    const calls = await f.DB.prepare(
      "SELECT state FROM material_model_calls WHERE attempt_id IN (?,?) ORDER BY state",
    )
      .bind(...attempts)
      .all();
    assert.deepEqual(
      calls.results.map((row) => row.state),
      ["pending", "unknown"],
    );
  });

  test(`${runtime}: pre-ledger legacy reservation cannot authorize cutover`, async (t) => {
    const f = await setup(t, runtime, { syntheticParallelEnabled: false });
    const upload = await f.upload(true, COURSE_ID, ALICE);
    const migration = fs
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
    for (const statement of migration
      .split(";")
      .map((item) => item.trim())
      .filter(Boolean))
      await f.run(
        statement.replace("CREATE INDEX ", "CREATE INDEX IF NOT EXISTS "),
      );
    const attempt = crypto.randomUUID();
    await f.DB.prepare(
      "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,state) VALUES(?,?,?,?,?,0,1000000,'reserved')",
    )
      .bind(attempt, "2026-11-04", `native:${ALICE}`, "upload", "a".repeat(64))
      .run();
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) n FROM material_model_calls WHERE intake_id=?",
        )
          .bind(upload.intakeId)
          .first()
      ).n,
      0,
    );
    assert.equal(await f.api.acquireAutomaticRunner(f.DB, new Date(), 1), null);
    // Simulate the pre-existing worker reaching its delayed audit write after
    // the empty-ledger observation; the reservation must stay conservative.
    await f.DB.prepare(
      "INSERT INTO material_model_calls(attempt_id,intake_id,state,payload) VALUES(?,?,?,?)",
    )
      .bind(attempt, upload.intakeId, "pending", "{}")
      .run();
    assert.equal(await f.api.acquireAutomaticRunner(f.DB, new Date(), 1), null);
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT state FROM ai_daily_usage WHERE attempt_id=?",
        )
          .bind(attempt)
          .first()
      ).state,
      "reserved",
    );
    assert.equal(f.calls(), 0);
  });

  test(`${runtime}: an already selected worker can start after an empty ledger observation`, async (t) => {
    const f = await setup(t, runtime, { syntheticParallelEnabled: false });
    const uploaded = await f.upload(true, COURSE_ID, ALICE);
    const original = f.repository.compareAutomatic.bind(f.repository);
    let signalSelected, releaseWorker;
    const selected = new Promise((resolve) => (signalSelected = resolve));
    const paused = new Promise((resolve) => (releaseWorker = resolve));
    let first = true;
    f.repository.compareAutomatic = async (...args) => {
      if (first) {
        first = false;
        signalSelected();
        await paused;
      }
      return original(...args);
    };
    const oldWork = f.api.runAutomaticUploads(f.repository, f.direct, false);
    try {
      await selected;
      assert.equal(
        (
          await f.DB.prepare(
            "SELECT count(*) AS n FROM material_model_calls",
          ).first()
        ).n,
        0,
      );
      assert.equal(f.calls(), 0);
      assert.equal(
        await f.api.acquireAutomaticRunner(f.DB, new Date(), 1),
        null,
      );
    } finally {
      releaseWorker();
    }
    await oldWork;
    assert.equal(
      f.calls(),
      1,
      "the previously selected worker continued after the observation",
    );
    assert.equal(
      (await f.repository.load(uploaded.intakeId)).status.state,
      "committed",
    );
  });

  test(`${runtime}: competing cohorts claim the same intake only once`, async (t) => {
    const f = await setup(t, runtime);
    const upload = await f.upload(true);
    let arrived = 0,
      wins = 0;
    const original = f.repository.compareAutomatic.bind(f.repository);
    f.repository.compareAutomatic = async (...args) => {
      arrived++;
      const won = await original(...args);
      if (won) wins++;
      return won;
    };
    await Promise.all([
      f.api.runAutomaticUploads(f.repository, f.direct, false),
      f.api.runAutomaticUploads(f.repository, f.direct, false),
    ]);
    assert.ok(arrived >= 1);
    assert.ok(wins >= 1);
    assert.equal(f.calls(), 1, "only one provider send is allowed");
    assert.equal(
      (await f.repository.load(upload.intakeId)).status.state,
      "committed",
    );
  });

  test(`${runtime}: one global runner wins and expired runner cannot save or resend a model result`, async (t) => {
    let release, started;
    const waiting = new Promise((r) => (started = r)),
      gate = new Promise((r) => (release = r));
    const f = await setup(t, runtime, {
      async classify(input) {
        started();
        await gate;
        return syntheticProvider.classify(input);
      },
    });
    const s = await f.upload(true);
    const running = f.runAutomatic();
    await waiting;
    assert.deepEqual(await f.runAutomatic(), []);
    assert.equal(f.calls(), 1);
    const row = await f.DB.prepare(
      "SELECT payload FROM workbench_snapshot WHERE id=?",
    )
      .bind(`automatic-upload-task:v1:${s.intakeId}`)
      .first();
    const lease = JSON.parse(row.payload);
    lease.until = new Date(Date.now() - 1000).toISOString();
    await f.run(
      "UPDATE workbench_snapshot SET payload=? WHERE id=?",
      JSON.stringify(lease),
      `automatic-upload-task:v1:${s.intakeId}`,
    );
    release();
    await running;
    const r = await f.repository.load(s.intakeId);
    assert.notEqual(r.status.state, "committed");
    assert.equal(r.draft, null);
    assert.equal(
      f.api.automaticQueueItem(r, new Date(Date.now() + 180000)).state,
      "unknown",
    );
    await f.runAutomatic();
    assert.equal(f.calls(), 1);
    assert.equal(
      (await f.DB.prepare("SELECT count(*) n FROM material_versions").first())
        .n,
      0,
    );
  });

  test(`${runtime}: stale per-intake authority cannot parse after token rotation without status revision change`, async (t) => {
    const f = await setup(t, runtime),
      s = await f.upload(true);
    const runner = await f.api.acquireAutomaticRunner(f.DB);
    const previous = await f.repository.load(s.intakeId);
    const now = new Date();
    const bounded = f.api.automaticClaim(previous, now, false, runner.until);
    assert.equal(bounded.autoProcess.lease.until, runner.until);
    assert.equal(f.api.automaticClaim(previous, now, false, "invalid"), null);
    assert.equal(
      f.api.automaticClaim(previous, now, false, now.toISOString()),
      null,
    );
    const claimed = f.api.automaticClaim(previous, now);
    claimed.autoProcess.lease.runnerToken = runner.token;
    assert.equal(await f.repository.compareAutomatic(previous, claimed), true);
    const authority = await f.api.authorizeAutomaticIntake(
      f.repository,
      claimed,
    );
    const rotated = structuredClone(claimed);
    rotated.autoProcess.lease.token = crypto.randomUUID();
    assert.equal(await f.repository.compareAutomatic(claimed, rotated), true);
    await assert.rejects(f.direct.parseAutomatic(authority, claimed));
    assert.deepEqual(await f.repository.load(s.intakeId), rotated);
    assert.equal(f.calls(), 0);
    await f.api.releaseAutomaticRunner(f.DB, runner);
  });

  test(`${runtime}: crash after persisted parser/model failure projects failed without any retry`, async (t) => {
    const f = await setup(t, runtime),
      s = await f.upload(true),
      r = await f.repository.load(s.intakeId);
    r.status.state = "failed";
    r.status.failure = { code: "UNAVAILABLE", retryable: true };
    r.autoProcess.state = "processing";
    await f.persist(r);
    assert.equal(f.api.automaticQueueItem(r).state, "failed");
    assert.deepEqual(await f.runAutomatic(), []);
    assert.equal(f.calls(), 0);
    r.status.state = "awaiting_confirmation";
    r.status.modelJob = { state: "failed" };
    await f.persist(r);
    assert.equal(f.api.automaticQueueItem(r).state, "failed");
    await f.runAutomatic();
    assert.equal(f.calls(), 0);
  });

  test(`${runtime}: every parser CAS rejects a mid-parse token rotation`, async (t) => {
    let f, rotated;
    f = await setup(t, runtime, {
      parser: {
        async parse(...args) {
          const [summary] = await f.repository.automaticPage(ALICE, null, 1);
          const record = await f.repository.load(summary.status.intakeId);
          rotated = structuredClone(record);
          rotated.autoProcess.lease.token = crypto.randomUUID();
          assert.equal(
            await f.repository.compareAutomatic(record, rotated),
            true,
          );
          return f.api.createIntakeDocumentParser().parse(...args);
        },
      },
    });
    const s = await f.upload(true);
    await f.runAutomatic();
    assert.deepEqual(await f.repository.load(s.intakeId), rotated);
    assert.equal(rotated.status.state, "parsing");
    assert.equal(rotated.pages.length, 0);
    assert.equal(f.calls(), 0);
  });

  test(`${runtime}: explicit cancellation during recognition prevents later archive`, async (t) => {
    let release, started;
    const waiting = new Promise((r) => (started = r)),
      gate = new Promise((r) => (release = r));
    const f = await setup(t, runtime, {
      async classify(input) {
        started();
        await gate;
        return syntheticProvider.classify(input);
      },
    });
    const s = await f.upload(true),
      running = f.runAutomatic();
    await waiting;
    const current = await f.repository.load(s.intakeId);
    const cancel = await f.call(ALICE, "/intake/cancel", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        intakeId: s.intakeId,
        expectedRevision: current.status.revision,
      },
    });
    assert.equal(cancel.status, 200);
    release();
    await running;
    const cancelled = await f.repository.load(s.intakeId);
    assert.equal(cancelled.status.state, "cancelled");
    assert.equal(cancelled.draft, null);
    assert.equal(f.api.automaticQueueItem(cancelled).state, "cancelled");
    await f.runAutomatic();
    assert.equal(f.calls(), 1);
    assert.equal(
      (await f.DB.prepare("SELECT count(*) n FROM material_versions").first())
        .n,
      0,
    );
  });

  test(`${runtime}: authority changed after archive preparation rolls back the joint receipt/version/task batch`, async (t) => {
    let f;
    f = await setup(t, runtime, {
      async beforeArchive() {
        await f.run(
          "INSERT INTO account_grant_state(user_id,revision) VALUES(?,'late-archive')",
          ALICE,
        );
      },
    });
    const s = await f.upload(true);
    await f.runAutomatic();
    const r = await f.repository.load(s.intakeId);
    assert.equal(f.calls(), 1);
    assert.equal(f.archivePreparations(), 1);
    assert.notEqual(r.status.state, "committed");
    assert.ok(r.draft);
    assert.equal(
      (await f.DB.prepare("SELECT count(*) n FROM material_versions").first())
        .n,
      0,
    );
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) n FROM material_upload_receipts WHERE committed_at IS NOT NULL",
        ).first()
      ).n,
      0,
    );
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) n FROM account_access_operations WHERE route LIKE '%task-gate'",
        ).first()
      ).n,
      0,
    );
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) n FROM account_task_content",
        ).first()
      ).n,
      0,
    );
    await f.runAutomatic();
    assert.equal(f.calls(), 1);
  });

  test(`${runtime}: maintenance prevents runner and intake claims before any work`, async (t) => {
    const f = await setup(t, runtime),
      s = await f.upload(true);
    const before = await f.repository.load(s.intakeId);
    await f.run(
      "INSERT INTO task_sync_state(id,payload) VALUES('site:maintenance',?)",
      JSON.stringify({
        enabled: true,
        message: "网站正在升级",
        estimatedRestoreAt: "稍后",
        retryAfter: 60,
      }),
    );
    await assert.rejects(f.runAutomatic());
    assert.deepEqual(await f.repository.load(s.intakeId), before);
    assert.equal(
      (
        await f.DB.prepare(
          "SELECT count(*) n FROM workbench_snapshot WHERE id='automatic-upload-runner:v1'",
        ).first()
      ).n,
      0,
    );
    assert.equal(f.calls(), 0);
  });

  test(`${runtime}: maintenance closing after concurrent reads still prevents the claim`, async (t) => {
    const f = await setup(t, runtime),
      staged = await f.upload(true);
    f.api.bindSiteMaintenance(f.DB);
    const before = await f.repository.load(staged.intakeId);
    const compare = f.repository.compareAutomatic.bind(f.repository);
    let closed = false;
    f.repository.compareAutomatic = async (...args) => {
      if (!closed) {
        closed = true;
        await f.run(
          "INSERT INTO task_sync_state(id,payload) VALUES('site:maintenance',?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",
          JSON.stringify({
            enabled: true,
            message: "维护中",
            estimatedRestoreAt: "稍后",
            retryAfter: 60,
          }),
        );
      }
      return compare(...args);
    };
    await f.api.runAutomaticUploads(f.repository, f.direct, false);
    assert.equal(closed, true);
    assert.deepEqual(await f.repository.load(staged.intakeId), before);
    assert.equal(f.calls(), 0);
  });

  for (const variant of [
    "low",
    "medium",
    "warning",
    "medium-notes",
    "course",
    "year",
    "term",
  ]) {
    test(`${runtime}: ${variant} uncertainty preserves a review draft without automatic archive or retry`, async (t) => {
      const otherId = "88888888-8888-4888-8888-888888888888";
      const f = await setup(t, runtime, {
        async classify(input) {
          const value = await trustedDraft(input),
            c = value.classification;
          if (variant === "low" || variant === "medium") c.confidence = variant;
          if (variant === "warning")
            value.warnings = ["Classification needs checking"];
          if (variant === "medium-notes") {
            c.confidence = "medium";
            c.academicYear = null;
            c.term = null;
            value.warnings = ["原文没有待办或截止日期", "原文未明确学年、学期"];
          }
          if (variant === "course") c.courseId = otherId;
          if (variant === "year") {
            c.courseId = null;
            c.academicYear = "2027-2028";
          }
          if (variant === "term") {
            c.courseId = null;
            c.term = "semester_2";
          }
          return value;
        },
      });
      if (variant === "course")
        await f.run(
          "INSERT INTO course_catalog VALUES(?,?)",
          otherId,
          JSON.stringify({
            ...COURSE,
            courseId: otherId,
            name: "Other course",
            code: "OTHER",
          }),
        );
      const s = await f.upload(true);
      await f.runAutomatic();
      const record = await f.repository.load(s.intakeId);
      assert.equal(record.status.state, "awaiting_confirmation");
      assert.equal(record.status.modelJob.state, "complete");
      assert.equal(record.autoProcess.state, "needs_review");
      assert.equal(record.autoProcess.errorCode, null);
      const expectedReasons = {
        low: ["CONFIDENCE_LOW"],
        medium: ["CONFIDENCE_MEDIUM"],
        warning: ["MODEL_NOTES"],
        "medium-notes": ["CONFIDENCE_MEDIUM", "MODEL_NOTES"],
        course: ["COURSE_CONFLICT"],
        year: ["YEAR_CONFLICT"],
        term: ["TERM_CONFLICT"],
      }[variant];
      assert.deepEqual(
        f.api.automaticQueueItem(record, new Date(), COURSE).reviewReasons,
        expectedReasons,
      );
      assert.ok(record.draft);
      assert.equal(record.draft.value.recallQuestions.length, 1);
      const queueResponse = await f.call(ALICE, "/intake/queue");
      assert.equal(queueResponse.status, 200);
      const queueItem = (await queueResponse.json()).items.find(
        (item) => item.intakeId === s.intakeId,
      );
      assert.deepEqual(queueItem.reviewReasons, expectedReasons);
      assert.equal(
        queueItem.reviewWarningCount,
        undefined,
        "old strict clients keep the original representation",
      );
      const summary = await (
        await f.call(ALICE, "/intake/queue", {
          headers: { "X-Workbench-Queue-Summary": "counts-v1" },
        })
      ).json();
      assert.equal(
        summary.items.find((item) => item.intakeId === s.intakeId)
          .reviewWarningCount,
        record.draft.value.warnings.length,
      );
      if (variant === "warning") {
        const unsupported = await (
          await f.call(ALICE, "/intake/queue", {
            headers: { "X-Workbench-Queue-Summary": "unknown-format" },
          })
        ).json();
        assert.equal(
          unsupported.items.find((item) => item.intakeId === s.intakeId)
            .reviewWarningCount,
          undefined,
        );
      }
      assert.equal(queueItem.errorCode, null);
      // Legacy records are corrected only in the read projection.
      const legacy = structuredClone(record);
      legacy.autoProcess.errorCode = "INVALID_INPUT";
      const projected = f.api.automaticQueueItem(legacy, new Date(), COURSE);
      assert.deepEqual(projected.reviewReasons, expectedReasons);
      assert.equal(projected.errorCode, null);
      assert.equal(legacy.autoProcess.errorCode, "INVALID_INPUT");
      assert.equal(record.autoProcess.lease, null);
      assert.equal(f.calls(), 1);
      assert.equal(
        (await f.repository.automaticCandidates(new Date())).length,
        0,
      );
      assert.equal(f.api.automaticClaim(record, new Date()), null);
      assert.deepEqual(await f.runAutomatic(), []);
      assert.deepEqual(await f.repository.load(s.intakeId), record);
      assert.equal(f.calls(), 1);
      for (const sql of [
        "SELECT count(*) n FROM material_versions",
        "SELECT count(*) n FROM material_upload_receipts WHERE committed_at IS NOT NULL",
        "SELECT count(*) n FROM account_task_content",
        "SELECT count(*) n FROM material_task_links",
        "SELECT count(*) n FROM material_intake_operations WHERE route='/intake/confirm'",
      ])
        assert.equal((await f.DB.prepare(sql).first()).n, 0);
      if (variant === "low" || variant === "medium-notes") {
        const input = { ...f.confirmation(record.status), tasks: [] };
        if (variant === "medium-notes") {
          input.classification = {
            ...input.classification,
            academicYear: COURSE.academicYear,
            term: COURSE.term,
          };
        }
        const beforeDraft = structuredClone(record.draft);
        const response = await f.call(ALICE, "/intake/confirm", {
          method: "POST",
          input,
        });
        assert.equal(response.status, 200);
        assert.equal(f.calls(), 1);
        assert.equal(
          (await f.repository.load(s.intakeId)).status.state,
          "committed",
        );
        assert.deepEqual(
          (await f.repository.load(s.intakeId)).draft,
          beforeDraft,
        );
        const replay = await f.call(ALICE, "/intake/confirm", {
          method: "POST",
          input,
        });
        assert.equal(replay.status, 200);
        assert.deepEqual(await replay.json(), await response.json());
        assert.equal(f.calls(), 1);
      }
    });
  }

  test(`${runtime}: an explicit selected course fills null model course metadata without weakening review checks`, async (t) => {
    const f = await setup(t, runtime, {
      async classify(input) {
        const value = await trustedDraft(input);
        value.classification.courseId = null;
        value.classification.academicYear = null;
        value.classification.term = null;
        return value;
      },
    });
    const s = await f.upload(true);
    await f.runAutomatic();
    const record = await f.repository.load(s.intakeId);
    assert.equal(record.status.state, "committed");
    assert.equal(f.calls(), 1);
    const version = await f.repository.version(
      record.status.receipt.materialVersionId,
    );
    assert.equal(version.version.courseId, COURSE_ID);
    assert.equal(record.draft.value.classification.courseId, null); // preserve original model provenance
    assert.deepEqual(await f.runAutomatic(), []);
    assert.equal(f.calls(), 1);
  });
}

test("an automatically archived upload without exercises can generate them later", async (t) => {
  const f = await setup(t, "SQLite");
  const uploaded = await f.upload(false);
  await f.runAutomatic();
  const record = await f.repository.load(uploaded.intakeId);
  assert.equal(record.status.state, "committed");
  assert.equal(record.autoProcess.generateExercises, false);
  assert.equal(record.status.modelJob, undefined);
  assert.equal(f.calls(), 0);
  assert.ok(record.status.receipt.materialVersionId);
  assert.equal(record.autoProcess.state, "archived");
  assert.equal(record.draft.value.recallQuestions?.length ?? 0, 0);
  const before = f.calls();
  const response = await f.call(ALICE, "/materials/regenerate-questions", {
    method: "POST",
    headers: { "X-Workbench-Question-Status": "question-status-v3" },
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      materialVersionId: record.status.receipt.materialVersionId,
    },
  });
  assert.equal(response.status, 200, await response.clone().text());
  const status = await response.json();
  assert.equal(status.modelJob.state, "complete", JSON.stringify(status));
  assert.ok(status.draft.value.recallQuestions.length);
  assert.equal(f.calls(), before + 1);
});

test("archived original-only queue items show later question generation", async (t) => {
  const f = await setup(t, "SQLite");
  const uploaded = await f.upload(false, true);
  await f.runAutomatic();
  const ready = await f.repository.load(uploaded.intakeId);
  assert.equal(ready.autoProcess.state, "needs_review");
  assert.equal(ready.status.state, "awaiting_confirmation");
  assert.equal(f.calls(), 0);
  const confirmed = await f.call(ALICE, "/intake/confirm", {
    method: "POST",
    input: f.confirmation(ready.status),
  });
  assert.equal(confirmed.status, 200, await confirmed.clone().text());
  const committed = await f.repository.load(uploaded.intakeId);
  const queuedRecord = structuredClone(committed);
  queuedRecord.status.modelJob = {
    operationId: crypto.randomUUID(),
    state: "queued",
    intent: "recall_questions",
    revision: queuedRecord.status.revision,
    attempt: queuedRecord.status.attempt,
  };
  const waitingItem = f.api.automaticQueueItem(queuedRecord);
  assert.equal(waitingItem.state, "archived");
  assert.equal(waitingItem.questionGeneration?.state, "queued");
  const generated = await f.call(ALICE, "/materials/regenerate-questions", {
    method: "POST",
    headers: { "X-Workbench-Question-Status": "question-status-v3" },
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      materialVersionId: committed.status.receipt.materialVersionId,
    },
  });
  assert.equal(generated.status, 200, await generated.clone().text());
  const done = await f.repository.load(uploaded.intakeId);
  const doneItem = f.api.automaticQueueItem(done);
  assert.equal(doneItem.state, "archived");
  assert.equal(doneItem.questionGeneration?.state, "complete");
  assert.equal(
    doneItem.questionGeneration?.questionCount,
    done.draft.value.recallQuestions.length,
  );
});

for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: an eight-page continuation writes independent artifacts concurrently and commits them in page order`, async (t) => {
    const f = await setup(t, runtime, {
      parser: {
        async parse() {
          return {
            mediaType: "application/pdf",
            sourceUnit: "page",
            pages: Array.from({ length: 16 }, (_, index) => ({
              page: index + 1,
              unit: "page",
              text: "",
            })),
          };
        },
      },
    });
    const png = Uint8Array.from(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC",
        "base64",
      ),
    );
    const form = new FormData();
    for (const [key, value] of Object.entries({
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      filename: "synthetic.pdf",
      processingMode: "automatic",
      courseId: COURSE_ID,
      generateExercises: "false",
      visualContinuation: "true",
    }))
      form.set(key, value);
    form.set("file", new Blob([textPdf()]), "synthetic.pdf");
    for (let page = 1; page <= 8; page++)
      form.set(`image${page}`, new Blob([png]), `page-${page}.png`);
    const uploadResponse = await f.call(ALICE, "/intake/upload", {
      method: "POST",
      form,
    });
    assert.equal(uploadResponse.status, 200);
    const upload = await uploadResponse.json();
    await f.runAutomatic();
    const record = await f.repository.load(upload.intakeId);
    assert.equal(record.status.state, "awaiting_confirmation");
    if (record.visualPreparation?.state !== "collecting") {
      assert.equal(record.visualPreparation?.state ?? "unneeded", "unneeded");
      assert.equal(record.status.modelJob, undefined);
      assert.equal(f.calls(), 0);
      return;
    }
    let enter, release, rejectObserved;
    const entered = new Promise((resolve) => {
      enter = resolve;
    });
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const failed = new Promise((resolve) => {
      rejectObserved = resolve;
    });
    const originalPut = f.storage.put.bind(f.storage);
    let active = 0,
      maxActive = 0;
    f.storage.put = async (key, bytes) => {
      if (!key.includes("/continuation/")) return originalPut(key, bytes);
      if (key.includes("/9-")) {
        rejectObserved();
        throw new Error("SYNTHETIC_STORAGE_FAILURE");
      }
      active++;
      maxActive = Math.max(maxActive, active);
      if (active >= 2) enter();
      try {
        await gate;
        return await originalPut(key, bytes);
      } finally {
        active--;
      }
    };
    const batch = new FormData();
    for (const [key, value] of Object.entries({
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      intakeId: upload.intakeId,
      expectedRevision: record.status.revision,
      firstPage: "9",
    }))
      batch.set(key, value);
    for (let page = 9; page <= 16; page++)
      batch.set(`image${page - 8}`, new Blob([png]), `page-${page}.png`);
    const request = f.call(ALICE, "/intake/visual-batch", {
      method: "POST",
      form: batch,
    });
    let timer, result;
    try {
      await Promise.race([
        entered,
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("artifact writes remained serial")),
            15000,
          );
        }),
      ]);
      assert.ok(maxActive >= 2);
      await failed;
      assert.equal(
        await Promise.race([
          request.then(() => true),
          new Promise((resolve) => setTimeout(() => resolve(false), 30)),
        ]),
        false,
        "a failed page must not return while other writes remain in flight",
      );
    } finally {
      clearTimeout(timer);
      release();
      result = await request;
    }
    assert.notEqual(result.status, 200);
    assert.equal(
      (await f.repository.load(upload.intakeId)).visualPreparation.images
        .length,
      0,
    );
    f.storage.put = originalPut;
    const retried = await f.call(ALICE, "/intake/visual-batch", {
      method: "POST",
      form: batch,
    });
    assert.equal(retried.status, 200, await retried.clone().text());
    const saved = await f.repository.load(upload.intakeId);
    assert.equal(saved.visualPreparation.state, "ready");
    assert.deepEqual(
      saved.visualPreparation.images.map((image) => image.page),
      [9, 10, 11, 12, 13, 14, 15, 16],
    );
    for (const image of saved.visualPreparation.images)
      assert.deepEqual(await f.storage.get(image.privateRef), png);
  });

for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: visual continuation waits after parsing until all page batches are staged`, async (t) => {
    const f = await setup(t, runtime, {
      parser: {
        async parse() {
          return {
            mediaType: "application/pdf",
            sourceUnit: "page",
            pages: Array.from({ length: 9 }, (_, index) => ({
              page: index + 1,
              unit: "page",
              text: "",
            })),
          };
        },
      },
    });
    const png = Uint8Array.from(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC",
        "base64",
      ),
    );
    const form = new FormData();
    form.set("contractVersion", "unnc-stage2-v1");
    form.set("operationId", crypto.randomUUID());
    form.set("filename", "synthetic.pdf");
    form.set("file", new Blob([textPdf()]), "synthetic.pdf");
    form.set("processingMode", "automatic");
    form.set("courseId", COURSE_ID);
    form.set("generateExercises", "false");
    form.set("visualContinuation", "true");
    for (let page = 1; page <= 8; page++)
      form.set(`image${page}`, new Blob([png]), `page-${page}.png`);
    const response = await f.call(ALICE, "/intake/upload", {
      method: "POST",
      form,
    });
    assert.equal(response.status, 200, await response.clone().text());
    const upload = await response.json();
    await f.runAutomatic();
    const record = await f.repository.load(upload.intakeId);
    assert.equal(record.status.state, "awaiting_confirmation");
    if (record.visualPreparation?.state !== "collecting") {
      assert.equal(record.visualPreparation?.state ?? "unneeded", "unneeded");
      assert.equal(record.status.modelJob, undefined);
      assert.equal(f.calls(), 0);
      return;
    }
    assert.equal(record.status.modelJob.state, "queued");
    assert.equal(f.calls(), 0);
    assert.deepEqual(await f.runAutomatic(), []);
    const beforeProgress = await f.call(
      ALICE,
      `/intake/visual-progress?intakeId=${upload.intakeId}`,
    );
    assert.equal(beforeProgress.status, 200);
    assert.equal((await beforeProgress.json()).stagedThrough, 8);
    const otherProgress = await f.call(
      "22222222-2222-4222-8222-222222222222",
      `/intake/visual-progress?intakeId=${upload.intakeId}`,
    );
    assert.notEqual(otherProgress.status, 200);
    const operationId = crypto.randomUUID();
    const batch = () => {
      const body = new FormData();
      body.set("contractVersion", "unnc-stage2-v1");
      body.set("operationId", operationId);
      body.set("intakeId", upload.intakeId);
      body.set("expectedRevision", record.status.revision);
      body.set("firstPage", "9");
      body.set("image1", new Blob([png]), "page-9.png");
      return body;
    };
    const foreign = await f.call(
      "22222222-2222-4222-8222-222222222222",
      "/intake/visual-batch",
      { method: "POST", form: batch() },
    );
    assert.notEqual(foreign.status, 200);
    const [accepted, simultaneous] = await Promise.all([
      f.call(ALICE, "/intake/visual-batch", { method: "POST", form: batch() }),
      f.call(ALICE, "/intake/visual-batch", { method: "POST", form: batch() }),
    ]);
    assert.equal(accepted.status, 200, await accepted.clone().text());
    assert.equal(simultaneous.status, 200, await simultaneous.clone().text());
    const status = await accepted.json();
    assert.deepEqual(await simultaneous.json(), status);
    const staged = await f.repository.load(upload.intakeId);
    assert.equal(staged.visualPreparation.state, "ready");
    assert.equal(
      (
        await (
          await f.call(
            ALICE,
            `/intake/visual-progress?intakeId=${upload.intakeId}`,
          )
        ).json()
      ).stagedThrough,
      9,
    );
    assert.equal(staged.visualPreparation.images[0].page, 9);
    assert.deepEqual(
      await f.storage.get(staged.visualPreparation.images[0].privateRef),
      png,
    );
    assert.equal(staged.status.modelJob.revision, status.revision);
    const replay = await f.call(ALICE, "/intake/visual-batch", {
      method: "POST",
      form: batch(),
    });
    assert.equal(replay.status, 200);
    assert.deepEqual(await replay.json(), status);
    const changed = batch();
    changed.set("firstPage", "10");
    const conflict = await f.call(ALICE, "/intake/visual-batch", {
      method: "POST",
      form: changed,
    });
    assert.notEqual(conflict.status, 200);
    const usage = await f.repository.usage(
      ALICE,
      staged.uploadedAt.slice(0, 10),
    );
    assert.equal(usage.bytes, textPdf().length + png.length * 9);
    const currentDay = staged.uploadedAt.slice(0, 10);
    staged.uploadedAt = new Date(
      Date.parse(staged.uploadedAt) - 86400000,
    ).toISOString();
    await f.persist(staged);
    const rollover = await f.repository.usage(ALICE, currentDay);
    assert.equal(rollover.bytes, png.length);
    staged.visualBatches = {
      version: 1,
      batches: [{ state: "complete" }, { state: "pending" }],
    };
    staged.status.modelJob.state = "failed";
    staged.status.failure = { code: "UNAVAILABLE", retryable: false };
    staged.autoProcess.state = "failed";
    await f.persist(staged);
    const restart = await f.call(ALICE, "/intake/draft", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        intakeId: upload.intakeId,
        expectedRevision: staged.status.revision,
      },
    });
    assert.notEqual(restart.status, 200);
    assert.equal(f.calls(), 0);
  });

for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: completed text releases the collection lease without a hand-cleared payload`, async (t) => {
    const f = await setup(t, runtime, {
      parser: {
        async parse() {
          return {
            mediaType: "application/pdf",
            sourceUnit: "page",
            pages: Array.from({ length: 450 }, (_, index) => ({
              page: index + 1,
              unit: "page",
              text: `Synthetic page ${index + 1}`,
            })),
          };
        },
      },
    });
    const png = Uint8Array.from(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC",
        "base64",
      ),
    );
    const form = new FormData();
    form.set("contractVersion", "unnc-stage2-v1");
    form.set("operationId", crypto.randomUUID());
    form.set("filename", "synthetic-450.pdf");
    form.set("file", new Blob([textPdf()]), "synthetic-450.pdf");
    form.set("processingMode", "automatic");
    form.set("courseId", COURSE_ID);
    form.set("generateExercises", "true");
    form.set("visualContinuation", "true");
    for (let page = 1; page <= 8; page++)
      form.set(`image${page}`, new Blob([png]), `page-${page}.png`);
    const response = await f.call(ALICE, "/intake/upload", {
      method: "POST",
      form,
    });
    assert.equal(response.status, 200, await response.clone().text());
    const upload = await response.json();
    await f.runAutomatic();
    const record = await f.repository.load(upload.intakeId);
    assert.equal(record.pages.length, 450);
    assert.equal(record.status.state, "awaiting_confirmation");
    assert.equal(record.visualPreparation.state, "collecting");
    assert.equal(record.status.modelJob.state, "queued");
    assert.equal(record.autoProcess.lease, null);
    assert.equal(record.autoProcess.state, "queued");
    assert.equal(f.calls(), 0);
    const item = f.api.automaticQueueItem(record);
    assert.equal(item.stage, "parse");
    assert.equal(item.parseProgress, undefined);
    assert.deepEqual(item.visualProgress, {
      preparedPages: 8,
      totalPages: 450,
    });
    const progress = await f.call(
      ALICE,
      `/intake/visual-progress?intakeId=${upload.intakeId}`,
    );
    assert.equal(progress.status, 200, await progress.clone().text());
    const progressBody = await progress.json();
    assert.equal(progressBody.state, "collecting");
    assert.equal(progressBody.parsedPages, 450);
    assert.equal(progressBody.stagedThrough, 8);
    const batch = new FormData();
    batch.set("contractVersion", "unnc-stage2-v1");
    batch.set("operationId", crypto.randomUUID());
    batch.set("intakeId", upload.intakeId);
    batch.set("expectedRevision", record.status.revision);
    batch.set("firstPage", "9");
    for (let page = 1; page <= 8; page++)
      batch.set(`image${page}`, new Blob([png]), `page-${page + 8}.png`);
    const staged = await f.call(ALICE, "/intake/visual-batch", {
      method: "POST",
      form: batch,
    });
    assert.equal(staged.status, 200, await staged.clone().text());
    const afterBatch = await f.repository.load(upload.intakeId);
    assert.equal(afterBatch.pages.length, 450);
    assert.equal(afterBatch.autoProcess.lease, null);
    assert.equal(afterBatch.visualPreparation.images.length, 8);
    const drafted = await f.call(ALICE, "/intake/draft", {
      method: "POST",
      input: {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        intakeId: upload.intakeId,
        expectedRevision: afterBatch.status.revision,
      },
    });
    assert.equal(drafted.status, 503);
    assert.deepEqual(await f.runAutomatic(), []);
    const again = await f.repository.load(upload.intakeId);
    assert.equal(again.pages.length, 450);
    assert.equal(again.autoProcess.lease, null);
    assert.equal(again.status.modelJob.state, "queued");
    assert.equal(f.calls(), 0);
  });

for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: a 256-page checkpoint continues to 450 without clearing the lease by hand`, async (t) => {
    const box = {};
    let calls = 0;
    const f = await setup(t, runtime, {
      parser: {
        async parse(_bytes, _filename, options) {
          const window = options.pageRange;
          calls += 1;
          if (calls === 33) {
            const saved = await box.repository.load(box.id);
            box.at256 =
              saved?.pages.length === 256 &&
              saved.textParse?.totalPages === 450 &&
              saved.autoProcess?.lease !== null;
            throw new box.IntakeError(
              "UNAVAILABLE",
              503,
              true,
              "parser_timeout",
            );
          }
          const last = Math.min(window.last, 450);
          return {
            mediaType: "application/pdf",
            sourceUnit: "page",
            pageCount: 450,
            pages: Array.from(
              { length: last - window.first + 1 },
              (_, index) => ({
                page: window.first + index,
                unit: "page",
                text: `Synthetic page ${window.first + index}`,
              }),
            ),
          };
        },
      },
    });
    box.repository = f.repository;
    box.IntakeError = f.api.IntakeError;
    const png = Uint8Array.from(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC",
        "base64",
      ),
    );
    const form = new FormData();
    form.set("contractVersion", "unnc-stage2-v1");
    form.set("operationId", crypto.randomUUID());
    form.set("filename", "synthetic-450-checkpoint.pdf");
    form.set("file", new Blob([textPdf()]), "synthetic-450-checkpoint.pdf");
    form.set("processingMode", "automatic");
    form.set("courseId", COURSE_ID);
    form.set("generateExercises", "true");
    form.set("visualContinuation", "true");
    for (let page = 1; page <= 8; page++)
      form.set(`image${page}`, new Blob([png]), `page-${page}.png`);
    const response = await f.call(ALICE, "/intake/upload", {
      method: "POST",
      form,
    });
    assert.equal(response.status, 200, await response.clone().text());
    const upload = await response.json();
    box.id = upload.intakeId;
    await f.runAutomatic();
    assert.equal(box.at256, true);
    const record = await f.repository.load(upload.intakeId);
    assert.equal(record.pages.length, 450);
    assert.equal(record.status.state, "awaiting_confirmation");
    assert.equal(record.visualPreparation.state, "collecting");
    assert.equal(record.autoProcess.lease, null);
    assert.equal(record.status.modelJob.state, "queued");
    assert.equal(f.calls(), 0);
  });

for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: explicit review intent prevents automatic archival even for a high-confidence draft`, async (t) => {
    const f = await setup(t, runtime);
    const uploaded = await f.upload(true, true);
    await f.runAutomatic();
    const record = await f.repository.load(uploaded.intakeId);
    assert.equal(record.status.state, "awaiting_confirmation");
    assert.equal(record.status.modelJob.state, "complete");
    assert.equal(record.autoProcess.state, "needs_review");
    assert.equal(record.autoProcess.reviewBeforeArchive, true);
    assert.equal(
      (await f.DB.prepare("SELECT count(*) n FROM material_versions").first())
        .n,
      0,
    );
  });

test("SQLite: changed course preferences after upload require review before automatic archive", async (t) => {
  let courseId;
  const f = await setup(t, "SQLite", {
    classify: async (input) => {
      const value = await trustedDraft(input);
      value.classification.courseId = courseId;
      value.classification.academicYear = "2026-2027";
      value.classification.term = "other";
      return value;
    },
  });
  const created = await f.call(ALICE, "/courses", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      name: "Before",
      academicYear: "2026-2027",
      term: "other",
    },
  });
  assert.equal(created.status, 200, await created.clone().text());
  courseId = (await created.json()).course.courseId;
  const uploaded = await f.upload(true, courseId);
  const edited = await f.call(ALICE, "/course-preferences", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      courseId,
      expectedRevision: null,
      name: "After",
      code: "",
      academicYear: "2026-2027",
      term: "other",
      hidden: false,
    },
  });
  assert.equal(edited.status, 200, await edited.clone().text());
  await f.runAutomatic();
  const record = await f.repository.load(uploaded.intakeId);
  assert.equal(record.status.state, "awaiting_confirmation");
  assert.equal(record.autoProcess.state, "needs_review");
  assert.deepEqual(record.autoProcess.reviewReasons, [
    "COURSE_DETAILS_CHANGED",
  ]);
  const queue = await (await f.call(ALICE, "/intake/queue")).json();
  assert(
    queue.items
      .find((item) => item.intakeId === uploaded.intakeId)
      .reviewReasons.includes("COURSE_DETAILS_CHANGED"),
  );
  assert.equal(
    (await f.DB.prepare("SELECT count(*) n FROM material_versions").first()).n,
    0,
  );
});

test("SQLite: course preference changes during automatic archive roll back the joint commit", async (t) => {
  let f,
    courseId,
    edited = false;
  f = await setup(t, "SQLite", {
    classify: async (input) => {
      const value = await trustedDraft(input);
      value.classification.courseId = courseId;
      value.classification.academicYear = "2026-2027";
      value.classification.term = "other";
      return value;
    },
    beforeArchive: async () => {
      if (edited) return;
      edited = true;
      const response = await f.call(ALICE, "/course-preferences", {
        method: "POST",
        input: {
          contractVersion: "unnc-stage2-v1",
          operationId: crypto.randomUUID(),
          courseId,
          expectedRevision: null,
          name: "Changed during archive",
          code: "",
          academicYear: "2026-2027",
          term: "other",
          hidden: false,
        },
      });
      assert.equal(response.status, 200, await response.clone().text());
    },
  });
  const created = await f.call(ALICE, "/courses", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      name: "Before",
      academicYear: "2026-2027",
      term: "other",
    },
  });
  assert.equal(created.status, 200);
  courseId = (await created.json()).course.courseId;
  const uploaded = await f.upload(true, courseId);
  await f.runAutomatic();
  const record = await f.repository.load(uploaded.intakeId);
  assert.equal(edited, true);
  assert.notEqual(record.status.state, "committed");
  assert.equal(record.autoProcess.state, "needs_review");
  assert.equal(
    (await f.DB.prepare("SELECT count(*) n FROM material_versions").first()).n,
    0,
  );
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT count(*) n FROM material_upload_receipts WHERE committed_at IS NOT NULL",
      ).first()
    ).n,
    0,
  );
});

for (const runtime of ["SQLite", "D1"]) {
  test(`${runtime}: a failed second lease claim cannot strand siblings or block a later upload`, async (t) => {
    const f = await setup(t, runtime);
    const entries = [
      await f.upload(false, true, ALICE),
      await f.upload(false, true, BOB),
      await f.upload(false, true, ALICE),
    ];
    const prepare = f.DB.prepare.bind(f.DB);
    let inserts = 0;
    f.DB.prepare = (sql) => {
      if (
        sql.startsWith(
          "INSERT INTO workbench_snapshot(id,payload) SELECT ?,? WHERE",
        ) &&
        ++inserts === 2
      )
        throw Error("SYNTHETIC_SECOND_CLAIM");
      return prepare(sql);
    };
    await assert.rejects(f.runAutomatic(), /SYNTHETIC_SECOND_CLAIM/);
    assert.equal(inserts, 3);
    assert.equal(
      (
        await prepare(
          "SELECT count(*) n FROM workbench_snapshot WHERE id LIKE 'automatic-upload-task:v1:%'",
        ).first()
      ).n,
      0,
    );
    const states = await Promise.all(
      entries.map(
        async ({ intakeId }) =>
          (await f.repository.load(intakeId)).autoProcess.state,
      ),
    );
    assert.deepEqual(states.sort(), ["needs_review", "needs_review", "queued"]);
    assert.equal((await f.runAutomatic(true)).length, 1);
    assert.equal(f.calls(), 0);
  });
}

test("upload watchdog wakes only runnable work and reclaims expired storage even on notification failure", async (t) => {
  const f = await setup(t, "SQLite");
  const tick = () => f.api.reconcileScheduledStage2(f.env, "*/5 * * * *");
  let wakes = 0;
  const scheduler = {
    idFromName: (key) => key,
    get: () => ({
      async scheduleAutomaticUploads() {
        if (++wakes === 1) throw Error("SYNTHETIC_NOTIFICATION_FAILURE");
      },
    }),
  };
  f.env.ROUTINE_FIRE = scheduler;
  await tick();
  assert.equal(wakes, 0);
  delete f.env.ROUTINE_FIRE;
  const expired = await f.upload(false);
  const record = await f.repository.load(expired.intakeId);
  record.status.retentionUntil = new Date(Date.now() - 60000).toISOString();
  await f.run(
    "UPDATE material_intakes SET retention_until=?,payload=? WHERE intake_id=?",
    record.status.retentionUntil,
    JSON.stringify(record),
    expired.intakeId,
  );
  const active = await f.upload(false, COURSE_ID, BOB);
  f.env.ROUTINE_FIRE = scheduler;
  await assert.rejects(tick(), /SYNTHETIC_NOTIFICATION_FAILURE/);
  assert.equal(
    (await f.repository.load(expired.intakeId)).status.state,
    "reclaimed",
  );
  await tick();
  assert.equal(wakes, 2);
  await f.run(
    "INSERT INTO task_sync_state(id,payload) VALUES('site:maintenance',?)",
    JSON.stringify({
      enabled: true,
      message: "网站正在升级",
      estimatedRestoreAt: "稍后",
      retryAfter: 60,
    }),
  );
  await tick();
  assert.equal(wakes, 2);
  assert.equal(
    (await f.repository.load(active.intakeId)).status.state,
    "staged",
  );
  assert.equal(f.calls(), 0);
});

test("four accounts reach 24 overlapping recognitions through actual upload routes, task leases and durable slots", async (t) => {
  const owners = [ALICE, BOB, crypto.randomUUID(), crypto.randomUUID()];
  const byId = new Map(),
    entered = new Set();
  let release, ready;
  const gate = new Promise((r) => (release = r)),
    all = new Promise((r) => (ready = r));
  const f = await setup(t, "SQLite", {
    syntheticParallelEnabled: false,
    async classify(input) {
      const id = {
        ownerId: byId.get(input.intakeId),
        intakeId: input.intakeId,
        operationId: input.operationId,
        attemptId: crypto.randomUUID(),
      };
      await f.api.withDurableScanBatchSlot(store, id, false, async () => {
        const transport = f.api.createProductionDeepSeekTransport(
          { GRADER_API_KEY: "synthetic" },
          {
            async fetch(url, init) {
              assert.equal(url, "https://api.deepseek.com/chat/completions");
              assert.equal(init.method, "POST");
              entered.add(input.intakeId);
              if (entered.size === 24) ready();
              await gate;
              return new Response("{}");
            },
          },
        );
        const body = {
          model: "deepseek-flash",
          thinking: { type: "disabled" },
          messages: [
            { role: "system", content: "Synthetic test" },
            {
              role: "user",
              content: JSON.stringify({
                source: "synthetic",
                originalSha256: "a".repeat(64),
                upstreamOcrCaptureSha256: null,
              }),
            },
          ],
          max_tokens: 32,
          stream: false,
          response_format: { type: "json_object" },
        };
        const result = await transport(
          JSON.stringify(body),
          new AbortController().signal,
        );
        assert.equal(result.status, 200);
        return { capture: { responseSha256: "a".repeat(64) } };
      });
      return trustedDraft(input);
    },
  });
  const store = new f.api.D1BudgetStateStore(f.DB);
  for (const sql of stage3SchemaPlan("0012-ai-daily-usage.sql").statements)
    await f.run(sql);
  await f.run(
    "INSERT INTO task_sync_state VALUES('site:maintenance',?)",
    JSON.stringify({ enabled: true }),
  );
  await f.api.installDispatchFence(f.DB);
  await f.run("DELETE FROM task_sync_state WHERE id='site:maintenance'");
  for (const [n, id] of owners.entries()) {
    if (n < 2) continue;
    const name = "synthetic" + n,
      token = "v2." + String(n + 1).repeat(64);
    await f.run(
      "INSERT INTO auth_users(id,username,password_hash,role,created_at,student_email) VALUES(?,?,'SYNTHETIC_ONLY','user',?,?)",
      id,
      name,
      Date.now(),
      name + "@example.invalid",
    );
    await f.run("INSERT INTO account_profiles VALUES(?,?)", id, name);
    await f.run(
      "INSERT INTO auth_sessions VALUES(?,?,'user',?,?,?)",
      await f.api.tokenHash(token),
      id,
      Date.now(),
      Date.now(),
      Date.now() + 3600000,
    );
    f.tokens.set(id, token);
  }
  await Promise.all(
    Array.from({ length: 24 }, async (_, i) => {
      const owner = owners[i % 4],
        upload = await f.upload(true, COURSE_ID, owner);
      byId.set(upload.intakeId, owner);
    }),
  );
  const candidates = await f.runAutomatic(true);
  assert.equal(candidates.length, 24);
  const running = Promise.all(
    candidates.map((id) => f.instance.automaticCandidate(byId.get(id), id)),
  );
  let timer;
  try {
    await Promise.race([
      all,
      running,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(Error("started " + entered.size)),
          30000,
        );
      }),
    ]);
    assert.equal(entered.size, 24);
    assert.equal(
      JSON.parse(
        await store.read(f.api.DURABLE_SCAN_BATCH_SLOTS_KEY),
      ).slots.filter((s) => s?.state === "held").length,
      24,
    );
  } finally {
    clearTimeout(timer);
    release();
    await running;
  }
  assert.equal(f.calls(), 24);
  for (const [id, owner] of byId) {
    const record = await f.repository.load(id);
    assert.equal(record.ownerId, owner);
    assert.equal(record.status.state, "committed");
  }
});

test("full recognition capacity queues a file until a worker releases capacity", async (t) => {
  const f = await setup(t, "SQLite");
  const store = new f.api.D1BudgetStateStore(f.DB),
    key = f.api.DURABLE_SCAN_BATCH_SLOTS_KEY;
  const slots = Array.from({ length: 24 }, () => ({
    ownerId: BOB,
    intakeId: crypto.randomUUID(),
    attemptId: crypto.randomUUID(),
    operationId: crypto.randomUUID(),
    token: crypto.randomUUID(),
    state: "held",
  }));
  const raw = JSON.stringify({ schemaVersion: key, slots });
  await store.compareAndSwap(key, null, raw);
  const { intakeId } = await f.upload(true);
  await f.runAutomatic();
  const waiting = await f.repository.load(intakeId);
  assert.equal(waiting.autoProcess.state, "queued");
  assert.equal(f.calls(), 0);
  slots[0].state = "failed";
  await store.compareAndSwap(
    key,
    raw,
    JSON.stringify({ schemaVersion: key, slots }),
  );
  await f.runAutomatic();
  assert.equal((await f.repository.load(intakeId)).status.state, "committed");
  assert.equal(f.calls(), 1);
});

test("losing the final slot after admission keeps the same queued operation", async (t) => {
  let first = true;
  const f = await setup(t, "SQLite", {
    async classify(input) {
      if (first) {
        first = false;
        throw new f.api.ModelNotSentError(
          "UNAVAILABLE",
          503,
          true,
          "model_slots_busy",
        );
      }
      return trustedDraft(input);
    },
  });
  const { intakeId } = await f.upload(true);
  await f.runAutomatic();
  const waiting = await f.repository.load(intakeId);
  assert.equal(waiting.autoProcess.state, "queued");
  assert.equal(waiting.status.modelJob.state, "queued");
  assert.equal(waiting.status.failure, null);
  assert.equal(f.calls(), 1);
  await f.runAutomatic();
  const done = await f.repository.load(intakeId);
  assert.equal(done.status.state, "committed");
  assert.equal(
    done.status.modelJob.operationId,
    waiting.status.modelJob.operationId,
  );
  assert.equal(f.calls(), 2);
});
