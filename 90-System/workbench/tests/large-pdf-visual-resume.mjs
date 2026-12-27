// Scanned large-PDF visual preparation: resume after a round failure and stop
// automatic work on non-retryable errors. Synthetic bytes only.
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createCanvas } from "@napi-rs/canvas";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import { runtimeFixture, ALICE } from "./fixtures/stage2-runtime-fixture.mjs";
import { COURSE_ID, textPdf } from "./fixtures/stage2-dataset.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";
import { describeIntakeFailure } from "../lib/intake/failure-diagnostic.ts";

function jpegBytes() {
  const canvas = createCanvas(16, 16);
  canvas.getContext("2d").fillRect(0, 0, 16, 16);
  return new Uint8Array(canvas.toBuffer("image/jpeg"));
}

async function setup(t, { parseTimeoutMs = 120000, renderer } = {}) {
  const api = await stage2Api(t, {
    additionalExports:
      'export {R2LargeUploadStorage} from "./cloud/intake/large-upload-storage.ts";export {IntakeRepository} from "./cloud/intake/repository.ts";export {IntakeService} from "./cloud/intake/service.ts";export {IntakeError} from "./lib/intake/errors.ts";export {draftValidator} from "./lib/intake/validation.ts";export {runAutomaticUploads} from "./cloud/intake/automatic-runner.ts";export * from "./cloud/intake/automatic-processing.ts";export * from "./cloud/intake/automatic-runner-lease.ts";export * from "./cloud/access/automatic-intake-authority.ts";export {bindSiteMaintenance} from "./cloud/access/site-maintenance.ts";export {createTextBatchState,advanceTextBatch} from "./cloud/intake/batch-state.ts";',
  });
  const jpeg = jpegBytes();
  const imageSha = createHash("sha256").update(jpeg).digest("hex");
  const pagesRendered = [];
  const control = {
    hangMs: 0,
    reject: false,
    rejectPage: 0,
    renderer: renderer ?? null,
    pageCount: 3,
    browserSessions: 0,
    fullReads: 0,
  };
  const defaultRenderer = {
    async render(reader, page, signal) {
      pagesRendered.push(page);
      if (control.hangMs) {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, control.hangMs);
          signal?.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(
              new api.IntakeError("UNAVAILABLE", 503, true, "parser_timeout"),
            );
          });
        });
      }
      if (control.reject || control.rejectPage === page)
        throw new api.IntakeError(
          "INVALID_INPUT",
          422,
          false,
          "parser_rejected",
        );
      if (control.renderer)
        return control.renderer.render(reader, page, signal);
      return {
        page,
        pageCount: control.pageCount,
        bytes: jpeg,
        sha256: imageSha,
        mediaType: "image/jpeg",
      };
    },
    async renderPages(reader, pages, signal, onRendered) {
      control.browserSessions += 1;
      if (control.renderer?.renderPages)
        return control.renderer.renderPages(
          reader,
          pages,
          signal,
          onRendered,
        );
      const collected = [];
      for (const page of pages) {
        const visual = await this.render(reader, page, signal);
        await onRendered?.(visual);
        collected.push(visual);
      }
      return collected;
    },
  };
  const f = await runtimeFixture(t, {
    largeUploadSchema: true,
    api,
    parseTimeoutMs,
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
  const persist = (r) =>
    f.run(
      "UPDATE material_intakes SET state=?,revision=?,attempt=?,payload=? WHERE intake_id=?",
      r.status.state,
      r.status.revision,
      r.status.attempt,
      JSON.stringify(r),
      r.status.intakeId,
    );
  async function upload(textOnly = false) {
    const form = new FormData();
    form.set("contractVersion", "unnc-stage2-v1");
    form.set("operationId", crypto.randomUUID());
    form.set("filename", "山池.pdf");
    form.set("file", new Blob([textPdf()]), "山池.pdf");
    form.set("processingMode", "automatic");
    form.set("courseId", COURSE_ID);
    if (!textOnly) form.set("generateExercises", "true");
    const response = await f.call(ALICE, "/intake/upload", {
      method: "POST",
      form,
    });
    assert.equal(response.status, 200);
    return response.json();
  }
  return {
    ...f,
    api,
    repository,
    persist,
    upload,
    jpeg,
    imageSha,
    pagesRendered,
    control,
    defaultRenderer,
    parseTimeoutMs,
  };
}

async function seedCollectingScan(
  f,
  {
    state = "parsing",
    savedImages = 0,
    failure = null,
    autoState = "queued",
    errorCode = null,
    totalPages = 3,
    compactOcr = false,
    textOnly = false,
  } = {},
) {
  const uploaded = await f.upload(textOnly);
  const record = await f.repository.load(uploaded.intakeId);
  const body = await f.storage.get(record.original.privateStorageKey);
  assert.ok(body);
  const sha = record.original.serverSha256;
  record.status.state = state;
  record.status.revision = crypto.randomUUID();
  record.status.receipt = null;
  record.status.draft = null;
  delete record.status.modelJob;
  record.draft = null;
  record.status.failure = failure;
  if (failure?.code === "INVALID_INPUT" && !record.failureDiagnostic)
    record.failureDiagnostic = {
      revision: record.status.revision,
      reason: "parser_rejected",
    };
  else if (!failure) delete record.failureDiagnostic;
  f.control.pageCount = totalPages;
  record.status.document = {
    mediaType: "application/pdf",
    sourceUnit: "page",
    unitCount: totalPages,
  };
  if (!textOnly)
    record.original.privateStorageKey = `original/large/${record.ownerId}/${record.original.originalId}`;
  record.pages = Array.from({ length: totalPages }, (_, index) => ({
    page: index + 1,
    text: "",
    unit: "page",
  }));
  record.textParse = {
    version: 1,
    originalSha256: sha,
    totalPages,
    emptyPages: totalPages,
  };
  record.workDeadline = null;
  record.largePdfPreparation = {
    ...(compactOcr ? { compactOcr: true } : {}),
    version: 1,
    originalSha256: sha,
    originalVersion: "fixture-v1",
    sourceHash: await f.api.requestHash(record.pages),
    state: "collecting",
    images: [],
  };
  for (let page = 1; page <= savedImages; page++) {
    const privateRef = `visual/${record.ownerId}/${record.status.intakeId}/continuation/${page}-${f.imageSha}`;
    await f.storage.put(privateRef, f.jpeg);
    record.largePdfPreparation.images.push({
      page,
      sha256: f.imageSha,
      byteLength: f.jpeg.length,
      mediaType: "image/jpeg",
      privateRef,
    });
  }
  if (record.autoProcess) {
    record.autoProcess.state = autoState;
    record.autoProcess.stage = "parse";
    record.autoProcess.errorCode = errorCode;
    record.autoProcess.lease = null;
  }
  await f.persist(record);
  const originalRow = await f.DB.prepare(
    "SELECT payload FROM material_originals WHERE original_id=?",
  )
    .bind(record.original.originalId)
    .first();
  const original = JSON.parse(originalRow.payload);
  original.original = record.original;
  await f.run(
    "UPDATE material_originals SET payload=? WHERE original_id=?",
    JSON.stringify(original),
    record.original.originalId,
  );
  const bucket = {
    async head() {
      return { size: body.length, version: "fixture-v1" };
    },
    async get(_key, options) {
      if (!options?.range) f.control.fullReads++;
      const bytes = options?.range
        ? body.subarray(
            options.range.offset,
            options.range.offset + options.range.length,
          )
        : body;
      return {
        size: body.length,
        version: "fixture-v1",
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
    largePdfRangeRenderer: f.defaultRenderer,
    provider: { mode: "synthetic", provider: "deepseek" },
    validator: f.api.draftValidator,
    tasks: {},
    autoDraft: true,
    requestDrivenIntake: true,
    parseTimeoutMs: f.parseTimeoutMs,
  });
  return { uploaded, record, service, sha, body };
}

function queueFailureCopy(item) {
  return item.failureDiagnostic
    ? describeIntakeFailure(item.failureDiagnostic, item.parseProgress)
    : item.errorCode;
}

test("failed collecting scan stays failed until the owner continues from the checkpoint", async (t) => {
  const f = await setup(t, { parseTimeoutMs: 2000 });
  const { uploaded, service } = await seedCollectingScan(f, {
    state: "failed",
    savedImages: 1,
    failure: { code: "UNAVAILABLE", retryable: true },
    autoState: "failed",
    errorCode: "UNAVAILABLE",
  });
  await f.api.runAutomaticUploads(f.repository, service, false);
  await f.api.runAutomaticUploads(f.repository, service, false);
  const stuck = await f.repository.load(uploaded.intakeId);
  assert.equal(stuck.status.state, "failed");
  assert.equal(stuck.largePdfPreparation.images.length, 1);
  assert.equal(f.pagesRendered.length, 0);
  assert.equal(
    (await f.repository.automaticCandidates(new Date(), 24)).some(
      (candidate) => candidate.status.intakeId === uploaded.intakeId,
    ),
    false,
  );
  const resumed = structuredClone(stuck);
  resumed.status.state = "validating";
  resumed.status.revision = crypto.randomUUID();
  resumed.status.failure = null;
  delete resumed.failureDiagnostic;
  resumed.workDeadline = null;
  resumed.autoProcess.state = "queued";
  resumed.autoProcess.errorCode = null;
  resumed.autoProcess.lease = null;
  await f.persist(resumed);
  await f.api.runAutomaticUploads(f.repository, service, false);
  const latest = await f.repository.load(uploaded.intakeId);
  assert.notEqual(latest.status.state, "failed");
  assert.ok(latest.largePdfPreparation.images.length > 1);
  assert.deepEqual(f.pagesRendered[0], 2);
});

test("process leaves collecting work idle when autoProcess is already failed", async (t) => {
  const f = await setup(t, { parseTimeoutMs: 2000 });
  const { record, service } = await seedCollectingScan(f, {
    state: "parsing",
    savedImages: 1,
    autoState: "failed",
    errorCode: "UNAVAILABLE",
  });
  const progressed = await service.process({
    intakeId: record.status.intakeId,
    revision: record.status.revision,
    attempt: record.status.attempt,
  });
  const latest = await f.repository.load(record.status.intakeId);
  assert.equal(progressed, false);
  assert.equal(latest.status.state, "parsing");
  assert.equal(latest.autoProcess.state, "failed");
  assert.equal(latest.largePdfPreparation.images.length, 1);
  assert.equal(f.pagesRendered.length, 0);
});

test("the second page of a browser window failing still keeps the first page checkpoint", async (t) => {
  const f = await setup(t, { parseTimeoutMs: 2000 });
  const { uploaded, service } = await seedCollectingScan(f, {
    state: "parsing",
    savedImages: 0,
    totalPages: 3,
  });
  f.control.rejectPage = 2;
  await f.api.runAutomaticUploads(f.repository, service, false);
  const latest = await f.repository.load(uploaded.intakeId);
  assert.equal(latest.largePdfPreparation.images.length, 1);
  assert.deepEqual(f.pagesRendered, [1, 2]);
  assert.equal(latest.status.state, "failed");
});

test("a single page render timeout keeps saved images and continues from the checkpoint", async (t) => {
  const f = await setup(t, { parseTimeoutMs: 250 });
  const { uploaded, service } = await seedCollectingScan(f, {
    state: "parsing",
    savedImages: 1,
  });
  f.control.hangMs = 2000;
  await f.api.runAutomaticUploads(f.repository, service, false);
  const paused = await f.repository.load(uploaded.intakeId);
  assert.equal(paused.status.state, "parsing");
  assert.equal(paused.largePdfPreparation.images.length, 1);
  assert.equal(paused.status.failure ?? null, null);
  assert.equal(paused.failureDiagnostic?.reason, "parser_engine");
  f.control.hangMs = 0;
  f.pagesRendered.length = 0;
  await f.run(
    "DELETE FROM workbench_snapshot WHERE id=?",
    `automatic-upload-backoff:v1:${uploaded.intakeId}`,
  );
  await f.api.runAutomaticUploads(f.repository, service, false);
  const resumed = await f.repository.load(uploaded.intakeId);
  assert.ok(resumed.largePdfPreparation.images.length > 1);
  assert.equal(f.pagesRendered[0], 2);
  assert.notEqual(resumed.status.state, "failed");
});

test("INVALID_INPUT during visual preparation stops automatic work and stays retryable from the checkpoint", async (t) => {
  const f = await setup(t, { parseTimeoutMs: 2000 });
  const { uploaded, service } = await seedCollectingScan(f, {
    state: "failed",
    savedImages: 1,
    failure: { code: "INVALID_INPUT", retryable: false },
    autoState: "processing",
    errorCode: "INVALID_INPUT",
  });
  await f.api.runAutomaticUploads(f.repository, service, false);
  await f.api.runAutomaticUploads(f.repository, service, false);
  const stopped = await f.repository.load(uploaded.intakeId);
  assert.equal(stopped.status.state, "failed");
  assert.equal(stopped.largePdfPreparation.images.length, 1);
  assert.equal(f.pagesRendered.length, 0);
  const item = f.api.automaticQueueItem(stopped);
  assert.equal(item.state, "failed");
  assert.match(
    queueFailureCopy(item),
    /无法读取|INVALID_INPUT|parser_rejected/,
  );
  assert.ok(
    item.parseProgress,
    "checkpoint remains so the queue can offer 继续读取",
  );
  const retried = structuredClone(stopped);
  retried.status.state = "validating";
  retried.status.revision = crypto.randomUUID();
  retried.status.failure = null;
  delete retried.failureDiagnostic;
  retried.workDeadline = null;
  retried.autoProcess.state = "queued";
  retried.autoProcess.errorCode = null;
  retried.autoProcess.lease = null;
  await f.persist(retried);
  await f.api.runAutomaticUploads(f.repository, service, false);
  const continued = await f.repository.load(uploaded.intakeId);
  assert.ok(continued.largePdfPreparation.images.length > 1);
  assert.notEqual(continued.status.state, "failed");
});

test("failed collecting stalls still accumulate until automatic work stops", async (t) => {
  const f = await setup(t, { parseTimeoutMs: 250 });
  const { uploaded, service } = await seedCollectingScan(f, {
    state: "failed",
    savedImages: 1,
    failure: { code: "UNAVAILABLE", retryable: true },
    autoState: "failed",
    errorCode: "UNAVAILABLE",
  });
  f.control.hangMs = 2000;
  await f.run(
    "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)",
    `automatic-upload-backoff:v1:${uploaded.intakeId}`,
    JSON.stringify({
      schemaVersion: "automatic-upload-backoff-v1",
      stalls: 5,
      until: new Date(Date.now() - 1000).toISOString(),
    }),
  );
  await f.api.runAutomaticUploads(f.repository, service, false);
  const latest = await f.repository.load(uploaded.intakeId);
  assert.equal(latest.largePdfPreparation.images.length, 1);
  const item = f.api.automaticQueueItem(latest);
  assert.equal(latest.status.state, "failed");
  assert.equal(item.state, "failed");
  assert.equal(latest.autoProcess.errorCode, "UNAVAILABLE");
  assert.equal(f.api.terminalAutomaticParseFailure(latest), true);
  f.pagesRendered.length = 0;
  await f.api.runAutomaticUploads(f.repository, service, false);
  const still = await f.repository.load(uploaded.intakeId);
  assert.equal(still.status.state, "failed");
  assert.equal(still.autoProcess.errorCode, "UNAVAILABLE");
  assert.equal(still.largePdfPreparation.images.length, 1);
  assert.equal(f.pagesRendered.length, 0);
  assert.equal(
    (await f.repository.automaticCandidates(new Date(), 24)).some(
      (candidate) => candidate.status.intakeId === uploaded.intakeId,
    ),
    false,
  );
});

test("dedicated OCR persists ordered text and review draft without model jobs or page objects", async (t) => {
  const f = await setup(t);
  const { uploaded, service, record } = await seedCollectingScan(f, {
    totalPages: 104, compactOcr: true,
  });
  record.largePdfPreparation.pageOcr = { engine: "tesseract-v1", through: 0 };
  await f.persist(record);
  const pages = [];
  f.defaultRenderer.readText = async (_source, numbers, _signal, save) => {
    for (const page of numbers) {
      pages.push(page);
      await save({page, pageCount:104, text:page === 7 ? "" : "中 文 " + page});
    }
  };
  for (let round = 0; round < 8 && pages.length < 104; round++)
    await f.api.runAutomaticUploads(f.repository, service, false);
  const ready = await f.repository.load(uploaded.intakeId);
  assert.equal(ready.status.state, "awaiting_confirmation", JSON.stringify(ready.status.failure));
  assert.equal(ready.autoProcess.state, "needs_review");
  assert.equal(ready.status.modelJob, undefined);
  assert.equal(ready.largePdfPreparation, undefined);
  assert.equal(ready.emptyPageCount, 1);
  assert.equal(ready.draft.value.recallQuestions, undefined);
  assert.equal(ready.pages[103].text, "中文 104");
  assert.deepEqual(pages, Array.from({length:104}, (_,i)=>i+1));
  assert.equal(f.pagesRendered.length, 0);
  assert.equal((await f.DB.prepare("SELECT count(*) n FROM material_model_calls").first()).n, 0);
});

test("dedicated OCR resumes after a browser error and rejects an out-of-order page", async (t) => {
  const f = await setup(t);
  const { uploaded, service, record } = await seedCollectingScan(f, {
    totalPages: 18, compactOcr: true,
  });
  record.largePdfPreparation.pageOcr = { engine: "tesseract-v1", through: 0 };
  await f.persist(record);
  const starts = [];
  f.defaultRenderer.readText = async (_source, numbers, _signal, save) => {
    starts.push(numbers[0]);
    for (const page of numbers) {
      if (page === 6 && starts.length === 1)
        throw new f.api.IntakeError("UNAVAILABLE", 503, true, "parser_timeout");
      await save({page: starts.length === 1 ? page : page + 1, pageCount:18, text:"text"});
    }
  };
  for (let i = 0; i < 3 && starts.length < 2; i++)
    await f.api.runAutomaticUploads(f.repository, service, false);
  const stopped = await f.repository.load(uploaded.intakeId);
  assert.deepEqual(starts,[1,5]);
  assert.equal(stopped.largePdfPreparation.pageOcr.through, 4);
  assert.equal(stopped.pages[4].text, "");
  assert.equal(stopped.status.state, "failed");
  assert.equal(stopped.status.modelJob, undefined);
  assert.equal(stopped.draft, null);
});

test("104 compact pages complete in seven sessions with no repeats", async (t) => {
  const f = await setup(t);
  const { uploaded, service } = await seedCollectingScan(f, {
    totalPages: 104,
    compactOcr: true,
  });
  for (let round = 0; round < 7 && f.pagesRendered.length < 104; round++)
    await f.api.runAutomaticUploads(f.repository, service, false);
  const saved = await f.repository.load(uploaded.intakeId);
  assert.equal(saved.largePdfPreparation.images.length, 104);
  assert.equal(saved.largePdfPreparation.state, "ready");
  assert.equal(f.control.browserSessions, 7);
  assert.deepEqual(f.pagesRendered, Array.from({ length: 104 }, (_, i) => i + 1));
  assert.equal(f.control.fullReads, 0);
});

test("compact OCR amortizes browser startup while checkpointing each page across a partial window", async (t) => {
  const f = await setup(t);
  const { uploaded, service } = await seedCollectingScan(f, {
    totalPages: 104,
    compactOcr: true,
  });
  const windows = [];
  const render = f.defaultRenderer.renderPages.bind(f.defaultRenderer);
  f.defaultRenderer.renderPages = async (reader, pages, signal, save, compact) => {
    assert.equal(compact, true);
    windows.push(pages);
    return render(reader, pages, signal, save);
  };
  f.control.rejectPage = 14;
  await f.api.runAutomaticUploads(f.repository, service, false);
  const stopped = await f.repository.load(uploaded.intakeId);
  assert.deepEqual(windows, [Array.from({ length: 16 }, (_, i) => i + 1)]);
  assert.equal(stopped.largePdfPreparation.images.length, 13);
  assert.equal(stopped.largePdfPreparation.compactOcr, true);
  assert.equal(stopped.status.state, "failed");
  assert.equal(f.control.fullReads, 0);
});

test("104 parsed pages save visual windows in bounded sessions and stay failed after a stop", async (t) => {
  const f = await setup(t, { parseTimeoutMs: 20000 });
  const { uploaded, service } = await seedCollectingScan(f, {
    state: "parsing",
    savedImages: 0,
    totalPages: 104,
  });
  f.control.browserSessions = 0;
  const load = f.repository.load.bind(f.repository);
  const reserve = f.repository.reserveLargePdfDerivedPage.bind(f.repository);
  let probes = 0;
  f.repository.reserveLargePdfDerivedPage = async (...args) => {
    f.repository.load = (...input) => {
      probes++;
      return load(...input);
    };
    try {
      return await reserve(...args);
    } finally {
      f.repository.load = load;
    }
  };
  for (let round = 0; round < 8; round++) {
    const current = await f.repository.load(uploaded.intakeId);
    if (
      current.status.state === "awaiting_confirmation" ||
      (current.largePdfPreparation?.images.length ?? 0) >= 8
    )
      break;
    await f.api.runAutomaticUploads(f.repository, service, false);
  }
  const progressing = await f.repository.load(uploaded.intakeId);
  assert.equal(progressing.pages.length, 104);
  assert.ok(progressing.largePdfPreparation.images.length >= 8);
  assert.equal(
    f.pagesRendered.length,
    progressing.largePdfPreparation.images.length,
  );
  assert.equal(
    f.control.browserSessions,
    Math.ceil(progressing.largePdfPreparation.images.length / 8),
  );
  assert.equal(f.control.fullReads, 0);
  assert.equal(
    probes,
    f.control.browserSessions,
    "only probe for lost receipts when opening a window",
  );
  const prepared = progressing.largePdfPreparation.images.length;
  const item = f.api.automaticQueueItem(progressing);
  assert.deepEqual(item.parseProgress, { parsedPages: 104, totalPages: 104 });
  assert.deepEqual(item.visualProgress, {
    preparedPages: prepared,
    totalPages: 104,
  });
  progressing.status.state = "failed";
  progressing.status.failure = { code: "UNAVAILABLE", retryable: true };
  progressing.status.revision = crypto.randomUUID();
  progressing.autoProcess.state = "failed";
  progressing.autoProcess.errorCode = "UNAVAILABLE";
  progressing.autoProcess.lease = null;
  progressing.workDeadline = null;
  await f.persist(progressing);
  const rendered = f.pagesRendered.length;
  await f.api.runAutomaticUploads(f.repository, service, false);
  await f.api.runAutomaticUploads(f.repository, service, false);
  const stopped = await f.repository.load(uploaded.intakeId);
  assert.equal(stopped.status.state, "failed");
  assert.equal(stopped.largePdfPreparation.images.length, prepared);
  assert.equal(f.pagesRendered.length, rendered);
  assert.equal(
    (await f.repository.automaticCandidates(new Date(), 24)).some(
      (candidate) => candidate.status.intakeId === uploaded.intakeId,
    ),
    false,
  );
});

function actorPrincipal(record) {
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

test("facts status with collecting images can cancel even after a checkpoint revision change", async (t) => {
  const f = await setup(t, { parseTimeoutMs: 2000 });
  const { uploaded, record, service } = await seedCollectingScan(f, {
    state: "parsing",
    savedImages: 2,
    autoState: "processing",
    totalPages: 8,
  });
  const staleRevision = record.status.revision;
  const facts = await service.status(actorPrincipal(record), uploaded.intakeId, true);
  assert.equal(facts.state, "parsing");
  assert.deepEqual(facts.visualProgress, {
    preparedPages: 2,
    totalPages: 8,
  });
  const moved = structuredClone(await f.repository.load(uploaded.intakeId));
  moved.status.revision = crypto.randomUUID();
  moved.touchedAt = new Date().toISOString();
  await f.persist(moved);
  await assert.rejects(
    () =>
      service.cancel(actorPrincipal(record), {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        intakeId: uploaded.intakeId,
        expectedRevision: staleRevision,
      }),
    (error) => error.code === "REVISION_CONFLICT" && error.status === 409,
  );
  const live = await f.repository.load(uploaded.intakeId);
  assert.equal(live.status.state, "parsing");
  const cancelled = await service.cancel(actorPrincipal(record), {
    contractVersion: "unnc-stage2-v1",
    operationId: crypto.randomUUID(),
    intakeId: uploaded.intakeId,
    expectedRevision: live.status.revision,
  });
  assert.equal(cancelled.state, "cancelled");
  const latest = await f.repository.load(uploaded.intakeId);
  assert.equal(latest.status.state, "cancelled");
  assert.equal(latest.autoProcess.errorCode, "CANCELLED");
  assert.equal(latest.autoProcess.lease, null);
  assert.ok(latest.autoProcess.revokedAt);
  assert.equal(latest.largePdfPreparation.images.length, 2);
  assert.equal(
    await service.process({
      intakeId: uploaded.intakeId,
      revision: moved.status.revision,
      attempt: moved.status.attempt,
    }),
    false,
  );
  assert.equal(
    (await f.repository.load(uploaded.intakeId)).status.state,
    "cancelled",
  );
  await f.api.runAutomaticUploads(f.repository, service, false);
  assert.equal(
    (await f.repository.load(uploaded.intakeId)).status.state,
    "cancelled",
  );
  assert.equal(f.pagesRendered.length, 0);
});

test("an unconfirmed failed parse with leftover modelJob unknown can be cancelled", async (t) => {
  const f = await setup(t, { parseTimeoutMs: 2000 });
  const { uploaded, record, service } = await seedCollectingScan(f, {
    state: "failed",
    savedImages: 18,
    failure: { code: "UNAVAILABLE", retryable: true },
    autoState: "failed",
    errorCode: "UNAVAILABLE",
    totalPages: 104,
  });
  record.status.modelJob = {
    operationId: crypto.randomUUID(),
    state: "unknown",
    revision: record.status.revision,
    attempt: record.status.attempt,
  };
  await f.persist(record);
  const item = f.api.automaticQueueItem(record);
  assert.equal(item.state, "unknown");
  const facts = await service.status(actorPrincipal(record), uploaded.intakeId, true);
  assert.equal(facts.state, "failed");
  assert.deepEqual(facts.visualProgress, {
    preparedPages: 18,
    totalPages: 104,
  });
  const cancelled = await service.cancel(actorPrincipal(record), {
    contractVersion: "unnc-stage2-v1",
    operationId: crypto.randomUUID(),
    intakeId: uploaded.intakeId,
    expectedRevision: record.status.revision,
  });
  assert.equal(cancelled.state, "cancelled");
  const stopped = await f.repository.load(uploaded.intakeId);
  assert.equal(stopped.status.state, "cancelled");
  assert.equal(stopped.largePdfPreparation.images.length, 18);
  await f.api.runAutomaticUploads(f.repository, service, false);
  assert.equal(
    (await f.repository.load(uploaded.intakeId)).status.state,
    "cancelled",
  );
});

test("stale cancel does not retract awaiting_confirmation after images finish", async (t) => {
  const f = await setup(t, { parseTimeoutMs: 2000 });
  const { uploaded, record, service } = await seedCollectingScan(f, {
    state: "parsing",
    savedImages: 2,
    autoState: "processing",
    totalPages: 8,
  });
  const staleRevision = record.status.revision;
  const finished = structuredClone(await f.repository.load(uploaded.intakeId));
  finished.status.state = "awaiting_confirmation";
  finished.status.revision = crypto.randomUUID();
  finished.autoProcess.state = "processing";
  finished.autoProcess.stage = "archive";
  finished.workDeadline = null;
  await f.persist(finished);
  await assert.rejects(
    () =>
      service.cancel(actorPrincipal(record), {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        intakeId: uploaded.intakeId,
        expectedRevision: staleRevision,
      }),
    (error) => error.code === "REVISION_CONFLICT" && error.status === 409,
  );
  const latest = await f.repository.load(uploaded.intakeId);
  assert.equal(latest.status.state, "awaiting_confirmation");
  assert.equal(latest.status.revision, finished.status.revision);
  const cancelled = await service.cancel(actorPrincipal(record), {
    contractVersion: "unnc-stage2-v1",
    operationId: crypto.randomUUID(),
    intakeId: uploaded.intakeId,
    expectedRevision: finished.status.revision,
  });
  assert.equal(cancelled.state, "cancelled");
  assert.equal(
    (await f.repository.load(uploaded.intakeId)).status.state,
    "cancelled",
  );
});

test("stale cancel of an UNSAFE_OUTPUT awaiting_confirmation row still removes it", async (t) => {
  const f = await setup(t, { parseTimeoutMs: 2000 });
  const { uploaded, record, service } = await seedCollectingScan(f, {
    state: "awaiting_confirmation",
    savedImages: 3,
    autoState: "processing",
    totalPages: 8,
  });
  const staleRevision = record.status.revision;
  const failed = structuredClone(await f.repository.load(uploaded.intakeId));
  failed.status.revision = crypto.randomUUID();
  failed.status.failure = { code: "UNSAFE_OUTPUT", retryable: false };
  failed.status.modelJob = {
    operationId: crypto.randomUUID(),
    state: "failed",
    revision: failed.status.revision,
    attempt: 1,
  };
  failed.draft = null;
  failed.status.draft = null;
  failed.workDeadline = null;
  await f.persist(failed);
  const cancelled = await service.cancel(actorPrincipal(record), {
    contractVersion: "unnc-stage2-v1",
    operationId: crypto.randomUUID(),
    intakeId: uploaded.intakeId,
    expectedRevision: staleRevision,
  });
  assert.equal(cancelled.state, "cancelled");
  assert.equal(
    (await f.repository.load(uploaded.intakeId)).status.state,
    "cancelled",
  );
});

test("stale cancel does not retract a post-confirm enqueue that reached validating", async (t) => {
  const f = await setup(t, { parseTimeoutMs: 2000 });
  const { uploaded, record, service } = await seedCollectingScan(f, {
    state: "failed",
    savedImages: 1,
    failure: { code: "UNAVAILABLE", retryable: true },
    autoState: "failed",
    errorCode: "UNAVAILABLE",
  });
  const staleRevision = record.status.revision;
  const resumed = await service.resume(actorPrincipal(record), {
    contractVersion: "unnc-stage2-v1",
    operationId: crypto.randomUUID(),
    intakeId: uploaded.intakeId,
    expectedRevision: staleRevision,
  });
  assert.equal(resumed.state, "validating");
  await assert.rejects(
    () =>
      service.cancel(actorPrincipal(record), {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        intakeId: uploaded.intakeId,
        expectedRevision: staleRevision,
      }),
    (error) => error.code === "REVISION_CONFLICT" && error.status === 409,
  );
  const latest = await f.repository.load(uploaded.intakeId);
  assert.equal(latest.status.state, "validating");
  assert.equal(latest.status.revision, resumed.revision);
});

test("enqueue and cancel race keeps the surviving attempt instead of cancelling the new parse", async (t) => {
  const f = await setup(t, { parseTimeoutMs: 2000 });
  const { uploaded, record, service } = await seedCollectingScan(f, {
    state: "failed",
    savedImages: 1,
    failure: { code: "UNAVAILABLE", retryable: true },
    autoState: "failed",
    errorCode: "UNAVAILABLE",
  });
  const staleRevision = record.status.revision;
  const [resumeResult, cancelResult] = await Promise.allSettled([
    service.resume(actorPrincipal(record), {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      intakeId: uploaded.intakeId,
      expectedRevision: staleRevision,
    }),
    service.cancel(actorPrincipal(record), {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      intakeId: uploaded.intakeId,
      expectedRevision: staleRevision,
    }),
  ]);
  const latest = await f.repository.load(uploaded.intakeId);
  assert.ok(
    latest.status.state === "cancelled" || latest.status.state === "validating",
  );
  if (latest.status.state === "validating") {
    assert.equal(resumeResult.status, "fulfilled");
    assert.equal(latest.status.revision, resumeResult.value.revision);
    if (cancelResult.status === "fulfilled")
      assert.equal(cancelResult.value.state, "validating");
    else assert.equal(cancelResult.reason.code, "REVISION_CONFLICT");
  } else {
    assert.equal(cancelResult.status, "fulfilled");
    assert.equal(cancelResult.value.state, "cancelled");
  }
});

test("450-page visual and largePdf collection block draft and report executable progress", async (t) => {
  const f = await setup(t, { parseTimeoutMs: 2000 });
  const { uploaded, record, service } = await seedCollectingScan(f, {
    state: "parsing",
    savedImages: 12,
    autoState: "processing",
    totalPages: 450,
  });
  record.pages = Array.from({ length: 256 }, (_, index) => ({
    page: index + 1,
    text: "layer",
    unit: "page",
  }));
  record.textParse.totalPages = 450;
  record.textParse.emptyPages = 0;
  record.largePdfPreparation.sourceHash = await f.api.requestHash(record.pages);
  record.autoProcess.lease = {
    token: crypto.randomUUID(),
    until: "2099-01-01T00:00:00.000Z",
  };
  await f.persist(record);
  const largeProgress = await service.visualProgress(
    actorPrincipal(record),
    uploaded.intakeId,
  );
  assert.equal(largeProgress.state, "parsing");
  assert.equal(largeProgress.parsedPages, 256);
  assert.equal(largeProgress.stagedThrough, 12);
  assert.equal(largeProgress.totalPages, 450);
  await assert.rejects(
    () =>
      service.draft(actorPrincipal(record), {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        intakeId: uploaded.intakeId,
        expectedRevision: record.status.revision,
      }),
    (error) => error.code === "UNAVAILABLE" && error.status === 503,
  );

  const visual = structuredClone(await f.repository.load(uploaded.intakeId));
  delete visual.largePdfPreparation;
  visual.visualPreparation = {
    version: 1,
    state: "collecting",
    uploadOperationId: visual.autoProcess.uploadOperationId,
    images: [],
  };
  visual.autoProcess.lease = null;
  visual.autoProcess.state = "queued";
  visual.status.state = "awaiting_confirmation";
  visual.status.modelJob = {
    operationId: crypto.randomUUID(),
    state: "queued",
    revision: visual.status.revision,
    attempt: visual.status.attempt,
  };
  await f.persist(visual);
  const ready = await service.visualProgress(
    actorPrincipal(record),
    uploaded.intakeId,
  );
  assert.equal(ready.state, "collecting");
  assert.equal(ready.parsedPages, 256);
  assert.equal(ready.stagedThrough, 8);
  await assert.rejects(
    () =>
      service.draft(actorPrincipal(record), {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        intakeId: uploaded.intakeId,
        expectedRevision: visual.status.revision,
      }),
    (error) => error.code === "UNAVAILABLE" && error.status === 503,
  );

  const leased = structuredClone(await f.repository.load(uploaded.intakeId));
  leased.status.state = "parsing";
  leased.autoProcess.state = "processing";
  leased.autoProcess.lease = {
    token: crypto.randomUUID(),
    until: "2099-01-01T00:00:00.000Z",
  };
  await f.persist(leased);
  const blocked = await service.visualProgress(
    actorPrincipal(record),
    uploaded.intakeId,
  );
  assert.equal(blocked.state, "parsing");
  await assert.rejects(
    () =>
      service.stageVisualContinuation(actorPrincipal(record), {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        intakeId: uploaded.intakeId,
        expectedRevision: leased.status.revision,
        firstPage: 9,
        images: [f.jpeg],
      }),
    (error) => error.code === "REVISION_CONFLICT" && error.status === 409,
  );
});

test("stale cancel cannot retract a new parsing attempt after enqueue", async (t) => {
  const f = await setup(t, { parseTimeoutMs: 2000 });
  const { uploaded, record, service } = await seedCollectingScan(f, {
    state: "failed",
    savedImages: 1,
    failure: { code: "UNAVAILABLE", retryable: true },
    autoState: "failed",
    errorCode: "UNAVAILABLE",
  });
  const staleRevision = record.status.revision;
  const accepted = await service.enqueue(actorPrincipal(record), {
    contractVersion: "unnc-stage2-v1",
    operationId: crypto.randomUUID(),
    intakeId: uploaded.intakeId,
    expectedRevision: staleRevision,
    autoProcess: { courseId: COURSE_ID, generateExercises: true },
  });
  assert.ok(["validating", "parsing", "staged"].includes(accepted.state));
  const live = await f.repository.load(uploaded.intakeId);
  live.status.state = "parsing";
  await f.persist(live);
  assert.equal((await f.repository.load(uploaded.intakeId)).status.state, "parsing");
  await assert.rejects(
    () =>
      service.cancel(actorPrincipal(record), {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        intakeId: uploaded.intakeId,
        expectedRevision: staleRevision,
      }),
    (error) => error.code === "REVISION_CONFLICT" && error.status === 409,
  );
  assert.equal(
    (await f.repository.load(uploaded.intakeId)).status.state,
    "parsing",
  );
  const cancelled = await service.cancel(actorPrincipal(record), {
    contractVersion: "unnc-stage2-v1",
    operationId: crypto.randomUUID(),
    intakeId: uploaded.intakeId,
    expectedRevision: live.status.revision,
  });
  assert.equal(cancelled.state, "cancelled");
});

test("continueAutomatic text batches capture unknown only and execute pending once", async (t) => {
  const f = await setup(t, { parseTimeoutMs: 2000 });
  const { uploaded, record } = await seedCollectingScan(f, {
    state: "awaiting_confirmation",
    savedImages: 0,
    autoState: "queued",
    totalPages: 2,
  });
  const pages = [
    { page: 1, unit: "page", text: "ab😀cd" },
    { page: 2, unit: "page", text: "" },
  ];
  const batches = [
    [{ page: 1, unit: "page", start: 0, end: 4, text: "ab😀" }],
    [
      { page: 1, unit: "page", start: 4, end: 6, text: "cd" },
      { page: 2, unit: "page", start: 0, end: 0, text: "" },
    ],
  ];
  const parentOperationId = crypto.randomUUID();
  let textBatches = await f.api.createTextBatchState({
    ownerId: ALICE,
    intakeId: uploaded.intakeId,
    parentOperationId,
    workingRevision: record.status.revision,
    originalSha256: record.original.serverSha256,
    pages,
    batches,
  });
  textBatches = (
    await f.api.advanceTextBatch(textBatches, pages, 0, { kind: "unknown" })
  ).state;
  record.pages = pages;
  record.textBatches = textBatches;
  delete record.largePdfPreparation;
  delete record.visualPreparation;
  record.status.modelJob = {
    operationId: parentOperationId,
    state: "queued",
    revision: record.status.revision,
    attempt: record.status.attempt,
  };
  record.autoProcess.state = "queued";
  record.autoProcess.stage = "recognize";
  record.workDeadline = null;
  await f.persist(record);
  const requestHash = "a".repeat(64);
  await f.run(
    "INSERT INTO material_intake_operations(actor_id,route,operation_id,request_hash,state,receipt,intake_id) VALUES(?,?,?,?,?,?,?)",
    ALICE,
    "/intake/draft",
    parentOperationId,
    requestHash,
    "complete",
    "{}",
    uploaded.intakeId,
  );
  const captured = [];
  const classified = [];
  const draftOf = (excerpt) => ({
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
      { prompt: "What supports learning?", sources: [{ page: 1, excerpt }] },
    ],
  });
  const outputs = new Map();
  const provider = {
    provider: "deepseek",
    mode: "synthetic",
    async classify(input) {
      classified.push(input.textBatch?.index);
      if (classified.length === 1) throw new Error("pending failed once");
      const value = draftOf("cd");
      outputs.set(input.operationId, value);
      return value;
    },
    async recoverCaptured(input) {
      captured.push(input.textBatch?.index);
      const previous = outputs.get(input.operationId);
      if (previous) return previous;
      const value = draftOf(input.textBatch?.index === 1 ? "cd" : "ab😀");
      outputs.set(input.operationId, value);
      return value;
    },
  };
  const service = new f.api.IntakeService({
    repository: f.repository,
    storage: f.storage,
    parser: f.api.createIntakeDocumentParser(),
    provider,
    validator: f.api.draftValidator,
    tasks: {},
    autoDraft: true,
    requestDrivenIntake: true,
    parseTimeoutMs: f.parseTimeoutMs,
  });
  const current = await f.repository.load(uploaded.intakeId);
  const runner = await f.api.acquireAutomaticRunner(f.DB);
  assert.ok(runner);
  const claimed = f.api.automaticClaim(
    current,
    new Date(),
    false,
    runner.until,
  );
  claimed.autoProcess.lease.runnerToken = runner.token;
  await f.persist(claimed);
  const authority = await f.api.authorizeAutomaticIntake(
    f.repository,
    claimed,
  );
  try {
    await service.continueAutomaticTextBatches(authority, claimed);
  } catch {
    /* pending classify is expected to fail closed once */
  }
  assert.ok(captured.includes(0));
  const afterFirst = await f.repository.load(uploaded.intakeId);
  assert.equal(afterFirst.textBatches.batches[0].state, "complete");
  if (afterFirst.textBatches.batches[1].state === "pending") {
    afterFirst.autoProcess.lease = null;
    afterFirst.autoProcess.state = "queued";
    if (afterFirst.status.modelJob)
      afterFirst.status.modelJob.state = "queued";
    const again = f.api.automaticClaim(
      afterFirst,
      new Date(),
      false,
      runner.until,
    );
    again.autoProcess.lease.runnerToken = runner.token;
    await f.persist(again);
    try {
      await service.continueAutomaticTextBatches(
        await f.api.authorizeAutomaticIntake(f.repository, again),
        again,
      );
    } catch {
      /* pending still fails closed */
    }
  }
  assert.deepEqual(classified, [1]);
  const afterFail = await f.repository.load(uploaded.intakeId);
  assert.equal(afterFail.textBatches.batches[0].state, "complete");
  assert.equal(afterFail.textBatches.batches[1].state, "unknown");
  const classifiedAfter = classified.length;
  const capturedAfter = captured.length;
  const resumed = await f.repository.load(uploaded.intakeId);
  if (resumed.status.modelJob?.state !== "queued") {
    resumed.status.modelJob = {
      ...resumed.status.modelJob,
      state: "queued",
      revision: resumed.status.revision,
    };
    resumed.autoProcess.state = "queued";
    resumed.autoProcess.lease = null;
    resumed.workDeadline = null;
    await f.persist(resumed);
  } else if (resumed.autoProcess.lease) {
    resumed.autoProcess.lease = null;
    resumed.autoProcess.state = "queued";
    await f.persist(resumed);
  }
  const claimedAgain = f.api.automaticClaim(
    await f.repository.load(uploaded.intakeId),
    new Date(),
    false,
    runner.until,
  );
  claimedAgain.autoProcess.lease.runnerToken = runner.token;
  await f.persist(claimedAgain);
  const authority2 = await f.api.authorizeAutomaticIntake(
    f.repository,
    claimedAgain,
  );
  await service.continueAutomaticTextBatches(authority2, claimedAgain);
  assert.equal(classified.length, classifiedAfter);
  assert.ok(captured.length > capturedAfter);
});

test("runner parks largePdf collecting the same as visual and continues after ready", async (t) => {
  const f = await setup(t, { parseTimeoutMs: 2000 });
  const { uploaded, record, service } = await seedCollectingScan(f, {
    state: "awaiting_confirmation",
    savedImages: 1,
    autoState: "queued",
  });
  assert.equal(f.api.incompleteVisualCollection(record), true);
  assert.equal(
    (await f.repository.automaticCandidates(new Date(), 24)).some(
      (candidate) => candidate.status.intakeId === uploaded.intakeId,
    ),
    false,
  );
  await assert.rejects(
    () =>
      service.draft(actorPrincipal(record), {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        intakeId: uploaded.intakeId,
        expectedRevision: record.status.revision,
      }),
    (error) => error.code === "UNAVAILABLE" && error.status === 503,
  );
  await f.api.runAutomaticUploads(f.repository, service, false);
  const parked = await f.repository.load(uploaded.intakeId);
  assert.equal(parked.status.state, "awaiting_confirmation");
  assert.equal(parked.autoProcess.state, "queued");
  assert.notEqual(parked.autoProcess.state, "needs_review");
  assert.notEqual(parked.status.state, "failed");
  assert.equal(parked.largePdfPreparation.state, "collecting");
  assert.equal(parked.draft, null);

  for (let page = 2; page <= 3; page++) {
    const privateRef = `visual/${parked.ownerId}/${parked.status.intakeId}/continuation/${page}-${f.imageSha}`;
    await f.storage.put(privateRef, f.jpeg);
    parked.largePdfPreparation.images.push({
      page,
      sha256: f.imageSha,
      byteLength: f.jpeg.length,
      mediaType: "image/jpeg",
      privateRef,
    });
  }
  parked.largePdfPreparation.state = "ready";
  parked.largePdfPreparation.sourceHash = await f.api.requestHash(parked.pages);
  parked.images = parked.largePdfPreparation.images
    .slice(0, 3)
    .map(({ sha256, byteLength, mediaType }) => ({
      sha256,
      byteLength,
      mediaType,
    }));
  parked.status.document = {
    mediaType: "application/pdf",
    sourceUnit: "page",
    unitCount: 3,
    visualPageCount: 3,
  };
  parked.status.modelJob = {
    operationId: crypto.randomUUID(),
    state: "queued",
    revision: parked.status.revision,
    attempt: parked.status.attempt,
  };
  parked.autoProcess.state = "queued";
  parked.autoProcess.lease = null;
  await f.persist(parked);
  assert.equal(f.api.incompleteVisualCollection(parked), false);
  assert.equal(
    (await f.repository.automaticCandidates(new Date(), 24)).some(
      (candidate) => candidate.status.intakeId === uploaded.intakeId,
    ),
    true,
  );
  await f.api.runAutomaticUploads(f.repository, service, false);
  const continued = await f.repository.load(uploaded.intakeId);
  assert.equal(continued.largePdfPreparation.state, "ready");
  assert.ok(
    continued.draft ||
      continued.status.modelJob?.state === "complete" ||
      continued.autoProcess.state === "needs_review" ||
      continued.status.modelJob?.state === "running" ||
      continued.autoProcess.state === "failed",
  );
  assert.ok(
    continued.autoProcess.state !== "queued" ||
      continued.status.modelJob?.state !== "queued",
  );
});

test("mid-parse visual handoff is reachable and does not declare collecting until POST can accept it", async (t) => {
  const f = await setup(t, { parseTimeoutMs: 120000 });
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
  form.set("generateExercises", "true");
  form.set("visualContinuation", "true");
  for (let page = 1; page <= 8; page++)
    form.set(`image${page}`, new Blob([png], { type: "image/png" }), `p${page}.png`);
  const uploadedResponse = await f.call(ALICE, "/intake/upload", {
    method: "POST",
    form,
  });
  assert.equal(uploadedResponse.status, 200, await uploadedResponse.clone().text());
  const uploaded = await uploadedResponse.json();
  let allowRest = false;
  const service = new f.api.IntakeService({
    repository: f.repository,
    storage: f.storage,
    parser: {
      async parse(_bytes, _filename, options) {
        const first = options?.pageRange?.first ?? 1;
        const last = options?.pageRange?.last ?? first;
        if (!allowRest && first > 256)
          throw new f.api.IntakeError("UNAVAILABLE", 503, true, "parser_timeout");
        const end = allowRest ? last : Math.min(last, 256);
        return {
          mediaType: "application/pdf",
          sourceUnit: "page",
          pageCount: 450,
          pages: Array.from({ length: end - first + 1 }, (_, index) => ({
            page: first + index,
            text: "layer",
            unit: "page",
          })),
        };
      },
    },
    provider: { mode: "synthetic", provider: "deepseek" },
    validator: f.api.draftValidator,
    tasks: {},
    autoDraft: true,
    requestDrivenIntake: true,
    parseTimeoutMs: 120000,
  });
  const runner = await f.api.acquireAutomaticRunner(f.DB);
  assert.ok(runner);
  const claimed = f.api.automaticClaim(
    await f.repository.load(uploaded.intakeId),
    new Date(),
    false,
    runner.until,
  );
  claimed.autoProcess.lease.runnerToken = runner.token;
  await f.persist(claimed);
  await service.parseAutomatic(
    await f.api.authorizeAutomaticIntake(f.repository, claimed),
    claimed,
  );
  const checkpoint = await f.repository.load(uploaded.intakeId);
  assert.equal(checkpoint.pages.length, 256);
  assert.equal(checkpoint.textParse.totalPages, 450);
  assert.equal(checkpoint.status.state, "parsing");
  assert.equal(checkpoint.status.modelJob, undefined);
  assert.equal(checkpoint.visualPreparation.state, "collecting");
  checkpoint.autoProcess.lease = null;
  checkpoint.autoProcess.state = "queued";
  checkpoint.workDeadline = null;
  await f.persist(checkpoint);
  const principal = actorPrincipal(checkpoint);
  const progress = await service.visualProgress(principal, uploaded.intakeId);
  assert.equal(progress.state, "parsing");
  assert.equal(progress.parsedPages, 256);
  assert.equal(progress.totalPages, 450);
  const beforePages = checkpoint.pages.length;
  await assert.rejects(
    () =>
      service.stageVisualContinuation(principal, {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        intakeId: uploaded.intakeId,
        expectedRevision: checkpoint.status.revision,
        firstPage: 9,
        images: Array.from({ length: 8 }, () => png),
      }),
    (error) => error.status === 409,
  );
  const held = await f.repository.load(uploaded.intakeId);
  assert.equal(held.pages.length, beforePages);
  assert.equal(held.status.state, "parsing");
  await assert.rejects(
    () =>
      service.draft(principal, {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        intakeId: uploaded.intakeId,
        expectedRevision: held.status.revision,
      }),
    (error) => error.code === "UNAVAILABLE",
  );
  allowRest = true;
  const again = f.api.automaticClaim(
    await f.repository.load(uploaded.intakeId),
    new Date(),
    false,
    runner.until,
  );
  again.autoProcess.lease.runnerToken = runner.token;
  await f.persist(again);
  await service.parseAutomatic(
    await f.api.authorizeAutomaticIntake(f.repository, again),
    again,
  );
  const parsed = await f.repository.load(uploaded.intakeId);
  assert.equal(parsed.pages.length, 450);
  assert.equal(parsed.status.modelJob?.state, "queued");
  parsed.autoProcess.lease = null;
  parsed.autoProcess.state = "queued";
  parsed.workDeadline = null;
  await f.persist(parsed);
  const ready = await service.visualProgress(principal, uploaded.intakeId);
  assert.equal(ready.state, "collecting");
  assert.equal(ready.parsedPages, 450);
  const staged = await service.stageVisualContinuation(principal, {
    contractVersion: "unnc-stage2-v1",
    operationId: crypto.randomUUID(),
    intakeId: uploaded.intakeId,
    expectedRevision: parsed.status.revision,
    firstPage: 9,
    images: Array.from({ length: 8 }, () => png),
  });
  assert.equal(staged.state, "awaiting_confirmation");
  const saved = await f.repository.load(uploaded.intakeId);
  assert.equal(saved.pages.length, 450);
  assert.equal(saved.visualPreparation.images.length, 8);
  assert.equal(saved.visualPreparation.state, "collecting");
  await assert.rejects(
    () =>
      service.draft(principal, {
        contractVersion: "unnc-stage2-v1",
        operationId: crypto.randomUUID(),
        intakeId: uploaded.intakeId,
        expectedRevision: saved.status.revision,
      }),
    (error) => error.code === "UNAVAILABLE",
  );
});


test("text extraction consent survives 96/112, reopens without local pages and never sends a model request", async (t) => {
  const f = await setup(t);
  const { uploaded, record, service } = await seedCollectingScan(f, {
    totalPages: 112,
    compactOcr: true,
    textOnly: true,
  });
  assert.equal(record.autoProcess.extractText, true);
  assert.equal(record.autoProcess.generateExercises, false);
  const missing = [21, 24, 41];
  record.largePdfPreparation.pageOcr = { engine: "tesseract-v1", through: 96 };
  for (const p of record.pages)
    if (p.page <= 96 && !missing.includes(p.page)) p.text = "retained";
  record.largePdfPreparation.sourceHash = await f.api.requestHash(record.pages);
  await f.persist(record);
  const headers = { "X-Workbench-Queue-Summary": "facts-v3" };
  const status = "/intake/status?intakeId=" + uploaded.intakeId;
  const read = async (route, headers) => {
    const response = await f.call(ALICE, route, { headers });
    assert.equal(response.status, 200);
    const json = await response.json();
    return json.items?.[0] ?? json;
  };
  for (const route of [status, "/intake/queue"]) {
    assert.equal(
      (await read(route, { "X-Workbench-Queue-Summary": "facts-v2" }))
        .textProgress,
      undefined,
    );
    const { textProgress: p } = await read(route, headers);
    assert.equal(p.phase, "ocr");
    assert.equal(p.totalPages, 112);
    assert.equal(p.recognizedPages, 96);
    assert.equal(p.needsLocalPages, false);
    assert.equal(p.missingPages, null);
  }
  const resumed = [];
  f.defaultRenderer.readText = async (_src, numbers, _signal, save) => {
    for (const page of numbers) {
      resumed.push(page);
      await save({ page, pageCount: 112, text: "ok" });
    }
  };
  await f.api.runAutomaticUploads(f.repository, service, false);
  assert.deepEqual(
    resumed,
    Array.from({ length: 16 }, (_, i) => i + 97),
  );
  for (const route of [status, "/intake/queue"]) {
    const { textProgress: p } = await read(route, headers);
    assert.equal(p.phase, "ready");
    assert.equal(p.complete, true);
    assert.equal(p.recognizedPages, 112);
    assert.deepEqual(p.missingPages, missing);
    assert.equal(p.classificationRequested, false);
  }
  assert.equal(f.pagesRendered.length, 0);
  assert.equal(
    (await f.DB.prepare("SELECT count(*) n FROM material_model_calls").first())
      .n,
    0,
  );
});

test("mixed PDF sends just the missing pages to OCR and retains native text", async (t) => {
  const f = await setup(t);
  const { uploaded, record, service } = await seedCollectingScan(f, {
    totalPages: 6,
    compactOcr: true,
    textOnly: true,
  });
  record.largePdfPreparation.pageOcr = { engine: "tesseract-v1", through: 0 };
  for (const p of record.pages)
    if (![2, 5].includes(p.page)) p.text = "native " + p.page;
  record.largePdfPreparation.sourceHash = await f.api.requestHash(record.pages);
  await f.persist(record);
  const seen = [];
  f.defaultRenderer.readText = async (_source, numbers, _signal, save) => {
    for (const page of numbers) {
      seen.push(page);
      await save({ page, pageCount: 6, text: "ocr " + page });
    }
  };
  await f.api.runAutomaticUploads(f.repository, service, false);
  const ready = await f.repository.load(uploaded.intakeId);
  assert.deepEqual(seen, [2, 5]);
  assert.deepEqual(
    ready.pages.map((p) => p.text),
    ["native 1", "ocr 2", "native 3", "native 4", "ocr 5", "native 6"],
  );
  assert.deepEqual(ready.finalTextPages.missing, []);
  assert.equal(ready.status.modelJob, undefined);
});
