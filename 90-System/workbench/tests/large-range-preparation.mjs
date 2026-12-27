import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createCanvas } from "@napi-rs/canvas";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import { mixedPdfPages } from "./fixtures/synthetic-large-pdf.mjs";

test("range PDF visual preparation commits bounded pages against the verified original", async (t) => {
  const api = await stage2Api(t, {
    additionalExports:
      'export {IntakeService} from "./cloud/intake/service.ts";export {IntakeRepository} from "./cloud/intake/repository.ts";export {R2LargeUploadStorage} from "./cloud/intake/large-upload-storage.ts";export {extractLargePdfRangeText} from "./cloud/intake/large-range-pdf.ts";',
  });
  const f = await runtimeFixture(t, { api, largeUploadSchema: true }),
    uploaded = await f.upload(ALICE),
    body = mixedPdfPages(3);
  const sha = createHash("sha256").update(body).digest("hex");
  const source = {
    byteLength: body.length,
    serverSha256: sha,
    async read(offset, length) {
      return body.subarray(offset, offset + length);
    },
  };
  const extracted = await api.extractLargePdfRangeText(
    source,
    "mixed.pdf",
    new AbortController().signal,
  );
  const row = await f.DB.prepare(
      "SELECT payload FROM material_intakes WHERE intake_id=?",
    )
      .bind(uploaded.intakeId)
      .first(),
    record = JSON.parse(row.payload);
  record.status.state = "parsing";
  record.status.revision = crypto.randomUUID();
  record.status.receipt = null;
  record.status.draft = null;
  delete record.status.modelJob;
  record.draft = null;
  delete record.autoProcess;
  record.status.document = {
    mediaType: "application/pdf",
    sourceUnit: "page",
    unitCount: 3,
  };
  record.filename = "mixed.pdf";
  record.byteLength = body.length;
  record.original.serverSha256 = sha;
  record.original.privateStorageKey = `original/large/${record.ownerId}/${record.original.originalId}`;
  record.pages = extracted.document.pages.map((page) => ({
    ...page,
    unit: "page",
  }));
  record.workDeadline = null;
  record.largePdfPreparation = {
    version: 1,
    originalSha256: sha,
    originalVersion: "fixture-v1",
    sourceHash: await api.requestHash(record.pages),
    state: "collecting",
    images: [],
  };
  await f.run(
    "UPDATE material_intakes SET state=?,revision=?,payload=? WHERE intake_id=?",
    "parsing",
    record.status.revision,
    JSON.stringify(record),
    uploaded.intakeId,
  );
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
  const canvas = createCanvas(16, 16);
  canvas.getContext("2d").fillRect(0, 0, 16, 16);
  const jpeg = new Uint8Array(canvas.toBuffer("image/jpeg")),
    imageSha = createHash("sha256").update(jpeg).digest("hex"),
    pages = [];
  const renderer = {
    async render(reader, page, signal) {
      assert.equal(signal.aborted, false);
      assert.equal(reader.serverSha256, sha);
      assert.deepEqual(
        await reader.read(0, 4),
        Uint8Array.from(body.subarray(0, 4)),
      );
      pages.push(page);
      return {
        page,
        pageCount: 3,
        bytes: jpeg,
        sha256: imageSha,
        mediaType: "image/jpeg",
      };
    },
  };
  const repository = new api.IntakeRepository(f.DB, { largeUploads: true }),
    service = new api.IntakeService({
      repository,
      storage: f.storage,
      parser: api.createIntakeDocumentParser(),
      largeOriginalStorage: new api.R2LargeUploadStorage(bucket),
      largePdfRangeRenderer: renderer,
      provider: { mode: "synthetic", provider: "deepseek" },
      validator: {},
      tasks: {},
      autoDraft: true,
      requestDrivenIntake: true,
    });
  const principal = (id) => ({
    kind: "account",
    accountId: id,
    dataOwner: id,
    username: "Synthetic",
    role: "user",
    capabilities: ["own:uploads:write"],
    grantRevision: "fixture",
  });
  const request = (revision) => ({
    contractVersion: "unnc-stage2-v1",
    operationId: crypto.randomUUID(),
    intakeId: uploaded.intakeId,
    expectedRevision: revision,
  });
  await assert.rejects(
    service.draft(principal(BOB), request(record.status.revision)),
  );
  const firstRequest = request(record.status.revision);
  const first = await service.draft(principal(ALICE), firstRequest);
  assert.deepEqual(first.manualPdfPreparation, { ready: true });
  assert.deepEqual(await service.draft(principal(ALICE), firstRequest), first);
  assert.deepEqual(pages, [1, 2]);
  const pending = await repository.load(uploaded.intakeId);
  assert.equal(pending.status.state, "parsing");
  assert.equal(pending.largePdfPreparation.images.length, 2);
  await assert.rejects(
    service.draft(principal(ALICE), {
      ...firstRequest,
      expectedRevision: pending.status.revision,
    }),
    (error) => error.code === "IDEMPOTENCY_CONFLICT",
  );
  await assert.rejects(
    service.draft(principal(ALICE), request(record.status.revision)),
  );
  await service.draft(principal(ALICE), request(pending.status.revision));
  const ready = await repository.load(uploaded.intakeId);
  assert.equal(ready.status.state, "awaiting_confirmation");
  assert.equal(ready.largePdfPreparation.state, "ready");
  assert.equal(ready.largePdfPreparation.images.length, 3);
  assert.deepEqual(pages, [1, 2, 3]);
});
