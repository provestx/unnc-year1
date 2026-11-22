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
      'export {R2LargeUploadStorage} from "./cloud/intake/large-upload-storage.ts";export {IntakeRepository} from "./cloud/intake/repository.ts";export {IntakeService} from "./cloud/intake/service.ts";export {IntakeError} from "./lib/intake/errors.ts";export {draftValidator} from "./lib/intake/validation.ts";export {runAutomaticUploads} from "./cloud/intake/automatic-runner.ts";export * from "./cloud/intake/automatic-processing.ts";export * from "./cloud/intake/automatic-runner-lease.ts";export * from "./cloud/access/automatic-intake-authority.ts";export {bindSiteMaintenance} from "./cloud/access/site-maintenance.ts";',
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
      "UPDATE material_intakes SET state=?,revision=?,payload=? WHERE intake_id=?",
      r.status.state,
      r.status.revision,
      JSON.stringify(r),
      r.status.intakeId,
    );
  async function upload() {
    const form = new FormData();
    form.set("contractVersion", "unnc-stage2-v1");
    form.set("operationId", crypto.randomUUID());
    form.set("filename", "山池.pdf");
    form.set("file", new Blob([textPdf()]), "山池.pdf");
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
  } = {},
) {
  const uploaded = await f.upload();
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

test("104 parsed pages save visual windows in bounded sessions and stay failed after a stop", async (t) => {
  const f = await setup(t, { parseTimeoutMs: 20000 });
  const { uploaded, service } = await seedCollectingScan(f, {
    state: "parsing",
    savedImages: 0,
    totalPages: 104,
  });
  f.control.browserSessions = 0;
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
    Math.ceil(progressing.largePdfPreparation.images.length / 2),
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

function actorPrincipal() {
  return {
    kind: "account",
    accountId: ALICE,
    dataOwner: ALICE,
    username: "Alice",
    role: "user",
    capabilities: ["own:uploads:write", "own:intake:confirm"],
    grantRevision: "one",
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
  const facts = await service.status(actorPrincipal(), uploaded.intakeId, true);
  assert.equal(facts.state, "parsing");
  assert.deepEqual(facts.visualProgress, {
    preparedPages: 2,
    totalPages: 8,
  });
  const moved = structuredClone(await f.repository.load(uploaded.intakeId));
  moved.status.revision = crypto.randomUUID();
  moved.touchedAt = new Date().toISOString();
  await f.persist(moved);
  const cancelled = await service.cancel(actorPrincipal(), {
    contractVersion: "unnc-stage2-v1",
    operationId: crypto.randomUUID(),
    intakeId: uploaded.intakeId,
    expectedRevision: staleRevision,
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
  const facts = await service.status(actorPrincipal(), uploaded.intakeId, true);
  assert.equal(facts.state, "failed");
  assert.deepEqual(facts.visualProgress, {
    preparedPages: 18,
    totalPages: 104,
  });
  const cancelled = await service.cancel(actorPrincipal(), {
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
      service.cancel(actorPrincipal(), {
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
  const cancelled = await service.cancel(actorPrincipal(), {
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
  const cancelled = await service.cancel(actorPrincipal(), {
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
  const resumed = await service.resume(actorPrincipal(), {
    contractVersion: "unnc-stage2-v1",
    operationId: crypto.randomUUID(),
    intakeId: uploaded.intakeId,
    expectedRevision: staleRevision,
  });
  assert.equal(resumed.state, "validating");
  await assert.rejects(
    () =>
      service.cancel(actorPrincipal(), {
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
    service.resume(actorPrincipal(), {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      intakeId: uploaded.intakeId,
      expectedRevision: staleRevision,
    }),
    service.cancel(actorPrincipal(), {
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

