// Scanned large-PDF visual preparation: stall PARSER_TIMEOUT is terminal,
// launch/render 503s are retryable, and #435 single-page resume still works.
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

async function setup(t, { parseTimeoutMs = 120000 } = {}) {
  const api = await stage2Api(t, {
    additionalExports:
      'export {R2LargeUploadStorage} from "./cloud/intake/large-upload-storage.ts";export {IntakeRepository} from "./cloud/intake/repository.ts";export {IntakeService} from "./cloud/intake/service.ts";export {IntakeError} from "./lib/intake/errors.ts";export {draftValidator} from "./lib/intake/validation.ts";export {runAutomaticUploads} from "./cloud/intake/automatic-runner.ts";export * from "./cloud/intake/automatic-processing.ts";export * from "./cloud/intake/automatic-runner-lease.ts";export * from "./cloud/access/automatic-intake-authority.ts";export {createBrowserRunRangeRenderers} from "./cloud/intake/large-range-browser-run.ts";export {bindSiteMaintenance} from "./cloud/access/site-maintenance.ts";',
  });
  const jpeg = jpegBytes();
  const imageSha = createHash("sha256").update(jpeg).digest("hex");
  const pagesRendered = [];
  const control = {
    hangMs: 0,
    reject: false,
    renderer: null,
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
      if (control.reject)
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
        pageCount: 3,
        bytes: jpeg,
        sha256: imageSha,
        mediaType: "image/jpeg",
      };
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
  record.status.document = {
    mediaType: "application/pdf",
    sourceUnit: "page",
    unitCount: 3,
  };
  record.original.privateStorageKey = `original/large/${record.ownerId}/${record.original.originalId}`;
  record.pages = [1, 2, 3].map((page) => ({ page, text: "", unit: "page" }));
  record.textParse = {
    version: 1,
    originalSha256: sha,
    totalPages: 3,
    emptyPages: 3,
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

function launchFailingRenderer(
  f,
  message = "Unable to create new browser: code: 429",
) {
  return f.api.createBrowserRunRangeRenderers(
    {},
    async () => {
      throw new Error(message);
    },
    { pdfModule: new Uint8Array(1), pdfWorker: new Uint8Array(1) },
  ).pdf;
}

async function expireBackoff(f, intakeId) {
  await f.run(
    "UPDATE workbench_snapshot SET payload=json_set(payload,'$.until',?) WHERE id=?",
    new Date(Date.now() - 1000).toISOString(),
    `automatic-upload-backoff:v1:${intakeId}`,
  );
}

async function oneTransientFailure(t, makeError) {
  const f = await setup(t, { parseTimeoutMs: 2000 });
  const { uploaded, service } = await seedCollectingScan(f, {
    state: "parsing",
    savedImages: 1,
  });
  let thrown = 0;
  f.control.renderer = {
    async render(_reader, page) {
      if (thrown++ === 0) throw makeError(f);
      return {
        page,
        pageCount: 3,
        bytes: f.jpeg,
        sha256: f.imageSha,
        mediaType: "image/jpeg",
      };
    },
  };
  await f.api.runAutomaticUploads(f.repository, service, false);
  const after1 = await f.repository.load(uploaded.intakeId);
  const item1 = f.api.automaticQueueItem(after1);
  await f.run(
    "DELETE FROM workbench_snapshot WHERE id=?",
    `automatic-upload-backoff:v1:${uploaded.intakeId}`,
  );
  await f.api.runAutomaticUploads(f.repository, service, false);
  const after2 = await f.repository.load(uploaded.intakeId);
  return {
    afterFirst: {
      state: after1.status.state,
      failure: after1.status.failure,
      auto: item1.state,
      autoCode: after1.autoProcess?.errorCode,
      images: after1.largePdfPreparation?.images.length ?? null,
    },
    afterSecondSweep: {
      state: after2.status.state,
      auto: after2.autoProcess?.state,
      images: after2.largePdfPreparation?.images.length ?? null,
      pagesRendered: f.pagesRendered.length,
    },
  };
}

test("one transient render failure: retryable IntakeError is requeued and resumes automatically", async (t) => {
  const r = await oneTransientFailure(
    t,
    (f) => new f.api.IntakeError("UNAVAILABLE", 503, true),
  );
  assert.notEqual(r.afterSecondSweep.state, "failed");
  assert.ok(r.afterSecondSweep.images > 1);
});

test("one transient render failure: browser launch Error is wrapped as retryable and resumes", async (t) => {
  const f = await setup(t, { parseTimeoutMs: 2000 });
  const { uploaded, service } = await seedCollectingScan(f, {
    state: "parsing",
    savedImages: 1,
  });
  let launches = 0;
  f.control.renderer = f.api.createBrowserRunRangeRenderers(
    {},
    async () => {
      launches += 1;
      if (launches === 1)
        throw new Error("Unable to create new browser: code: 429");
      return {
        async close() {},
      };
    },
    { pdfModule: new Uint8Array(1), pdfWorker: new Uint8Array(1) },
  ).pdf;
  const originalRender = f.control.renderer.render.bind(f.control.renderer);
  f.control.renderer = {
    async render(reader, page, signal) {
      if (launches >= 1) {
        return {
          page,
          pageCount: 3,
          bytes: f.jpeg,
          sha256: f.imageSha,
          mediaType: "image/jpeg",
        };
      }
      return originalRender(reader, page, signal);
    },
  };
  await f.api.runAutomaticUploads(f.repository, service, false);
  const after1 = await f.repository.load(uploaded.intakeId);
  assert.notEqual(after1.status.state, "failed");
  await f.run(
    "DELETE FROM workbench_snapshot WHERE id=?",
    `automatic-upload-backoff:v1:${uploaded.intakeId}`,
  );
  f.control.renderer = {
    async render(_reader, page) {
      return {
        page,
        pageCount: 3,
        bytes: f.jpeg,
        sha256: f.imageSha,
        mediaType: "image/jpeg",
      };
    },
  };
  await f.api.runAutomaticUploads(f.repository, service, false);
  const after2 = await f.repository.load(uploaded.intakeId);
  assert.notEqual(after2.status.state, "failed");
  assert.ok((after2.largePdfPreparation?.images.length ?? 0) > 1);
});

async function persistentFailure(t, makeError, sweeps = 10) {
  const f = await setup(t, { parseTimeoutMs: 2000 });
  const { uploaded, service } = await seedCollectingScan(f, {
    state: "parsing",
    savedImages: 1,
  });
  f.control.renderer = {
    async render() {
      throw makeError(f);
    },
  };
  const trail = [];
  for (let i = 0; i < sweeps; i++) {
    await expireBackoff(f, uploaded.intakeId);
    const before = f.pagesRendered.length;
    await f.api.runAutomaticUploads(f.repository, service, false);
    const r = await f.repository.load(uploaded.intakeId);
    const stall = await f.DB.prepare(
      "SELECT json_extract(payload,'$.stalls') s FROM workbench_snapshot WHERE id=?",
    )
      .bind(`automatic-upload-backoff:v1:${uploaded.intakeId}`)
      .first();
    trail.push({
      state: r.status.state,
      auto: r.autoProcess?.state,
      code: r.autoProcess?.errorCode ?? "-",
      renders: f.pagesRendered.length - before,
      stalls: stall?.s ?? 0,
      terminal: f.api.terminalAutomaticParseFailure(r),
    });
  }
  return { trail, f, uploaded, service };
}

function assertStallThenTerminal(trail) {
  const timeoutAt = trail.findIndex((row) => row.code === "PARSER_TIMEOUT");
  assert.ok(timeoutAt >= 0, JSON.stringify(trail));
  assert.ok(timeoutAt <= 6);
  const after = trail.slice(timeoutAt + 1);
  assert.ok(after.length >= 3, "need several sweeps after the stall cap");
  for (const row of after) {
    assert.equal(row.state, "failed");
    assert.equal(row.auto, "failed");
    assert.equal(row.code, "PARSER_TIMEOUT");
    assert.equal(row.renders, 0);
    assert.equal(row.terminal, true);
  }
}

test("persistent render outage: retryable IntakeError reaches terminal PARSER_TIMEOUT and is not picked up again", async (t) => {
  const { trail } = await persistentFailure(
    t,
    (f) => new f.api.IntakeError("UNAVAILABLE", 503, true),
  );
  assertStallThenTerminal(trail);
});

test("persistent render outage: plain launch Error follows stall backoff then terminal PARSER_TIMEOUT", async (t) => {
  const f = await setup(t, { parseTimeoutMs: 2000 });
  const { uploaded, service } = await seedCollectingScan(f, {
    state: "parsing",
    savedImages: 1,
  });
  f.control.renderer = launchFailingRenderer(f);
  const trail = [];
  for (let i = 0; i < 10; i++) {
    await expireBackoff(f, uploaded.intakeId);
    const before = f.pagesRendered.length;
    await f.api.runAutomaticUploads(f.repository, service, false);
    const r = await f.repository.load(uploaded.intakeId);
    const stall = await f.DB.prepare(
      "SELECT json_extract(payload,'$.stalls') s FROM workbench_snapshot WHERE id=?",
    )
      .bind(`automatic-upload-backoff:v1:${uploaded.intakeId}`)
      .first();
    trail.push({
      state: r.status.state,
      auto: r.autoProcess?.state,
      code: r.autoProcess?.errorCode ?? "-",
      renders: f.pagesRendered.length - before,
      stalls: stall?.s ?? 0,
      terminal: f.api.terminalAutomaticParseFailure(r),
    });
  }
  assertStallThenTerminal(trail);
  const stopped = await f.repository.load(uploaded.intakeId);
  assert.equal(stopped.failureDiagnostic?.reason, "parser_engine");
  assert.match(
    describeIntakeFailure(
      stopped.failureDiagnostic.reason,
      f.api.automaticQueueItem(stopped).parseProgress,
    ),
    /页面渲染服务暂时不可用.*继续读取/,
  );
});

test("PARSER_TIMEOUT on a completed text / collecting-images scan is not auto-resumed for 10 more sweeps", async (t) => {
  const f = await setup(t, { parseTimeoutMs: 2000 });
  const { uploaded, service } = await seedCollectingScan(f, {
    state: "parsing",
    savedImages: 1,
  });
  f.control.renderer = {
    async render() {
      throw new f.api.IntakeError("UNAVAILABLE", 503, true);
    },
  };
  for (let i = 0; i < 6; i++) {
    await expireBackoff(f, uploaded.intakeId);
    await f.api.runAutomaticUploads(f.repository, service, false);
  }
  const stopped = await f.repository.load(uploaded.intakeId);
  assert.equal(stopped.status.state, "failed");
  assert.equal(stopped.autoProcess.errorCode, "PARSER_TIMEOUT");
  assert.equal(f.api.terminalAutomaticParseFailure(stopped), true);
  assert.equal(f.api.restartableFailedAutomatic(stopped), false);
  const item = f.api.automaticQueueItem(stopped);
  assert.match(
    describeIntakeFailure(item.failureDiagnostic, item.parseProgress),
    /文字已读完|继续读取/,
  );
  const rendersAtStop = f.pagesRendered.length;
  for (let i = 0; i < 10; i++) {
    await expireBackoff(f, uploaded.intakeId);
    const candidates = await f.repository.automaticCandidates(new Date(), 24);
    assert.equal(
      candidates.some((c) => c.status.intakeId === uploaded.intakeId),
      false,
      `sweep ${i + 1} must not reselect a PARSER_TIMEOUT scan`,
    );
    await f.api.runAutomaticUploads(f.repository, service, false);
    const latest = await f.repository.load(uploaded.intakeId);
    assert.equal(latest.status.state, "failed");
    assert.equal(latest.autoProcess.state, "failed");
    assert.equal(latest.autoProcess.errorCode, "PARSER_TIMEOUT");
    assert.equal(latest.largePdfPreparation.images.length, 1);
    assert.equal(f.pagesRendered.length, rendersAtStop);
  }
});
