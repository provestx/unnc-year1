import test from "node:test";
import assert from "node:assert/strict";
import { stage2Api } from "./fixtures/stage2-api.mjs";

test("production large uploads require explicit enablement and a private parser binding", async (t) => {
  const api = await stage2Api(t, {
    additionalExports:
      'export {configuredLargeUpload} from "./cloud/production-large-upload.ts";',
  });
  const bucket = {};
  const calls = [];
  const namespace = {
    idFromName(name) {
      calls.push(name);
      return "id";
    },
    get(id) {
      calls.push(id);
      return {
        async fetch(request) {
          calls.push(request.url);
          return new Response("ok");
        },
      };
    },
  };
  assert.equal(
    api.configuredLargeUpload({
      MATERIAL_ORIGINALS: bucket,
      LARGE_PDF_CONTAINER: namespace,
    }),
    undefined,
  );
  assert.throws(
    () =>
      api.configuredLargeUpload({
        LARGE_UPLOADS_ENABLED: "true",
        MATERIAL_ORIGINALS: bucket,
      }),
    /bindings unavailable/,
  );
  assert.throws(
    () =>
      api.configuredLargeUpload({
        LARGE_UPLOADS_ENABLED: "true",
        LARGE_PDF_CONTAINER: namespace,
      }),
    /bindings unavailable/,
  );
  const configured = api.configuredLargeUpload({
    LARGE_UPLOADS_ENABLED: "true",
    MATERIAL_ORIGINALS: bucket,
    LARGE_PDF_CONTAINER: namespace,
  });
  assert.equal(configured.largeUploads, true);
  assert.equal(configured.largeUploadBucket, bucket);
  assert.ok(configured.largeOriginalStorage);
  assert.deepEqual(calls, []);
  assert.equal(
    await (
      await configured.largePdfParser.fetch(
        new Request("https://large-pdf.internal/parse"),
      )
    ).text(),
    "ok",
  );
  assert.deepEqual(calls, [
    "large-pdf-parser-v1",
    "id",
    "https://large-pdf.internal/parse",
  ]);
  assert.equal(configured.largeOfficeParser, undefined);
  assert.throws(
    () =>
      api.configuredLargeUpload({
        LARGE_UPLOADS_ENABLED: "true",
        LARGE_OFFICE_UPLOADS_ENABLED: "true",
        MATERIAL_ORIGINALS: bucket,
        LARGE_PDF_CONTAINER: namespace,
      }),
    /Large Office binding unavailable/,
  );
  const office = api.configuredLargeUpload({
    LARGE_UPLOADS_ENABLED: "true",
    LARGE_OFFICE_UPLOADS_ENABLED: "true",
    MATERIAL_ORIGINALS: bucket,
    LARGE_PDF_CONTAINER: namespace,
    LARGE_OFFICE_CONTAINER: namespace,
  });
  assert.equal(
    await (
      await office.largeOfficeParser.fetch(
        new Request("https://large-office.internal/parse"),
      )
    ).text(),
    "ok",
  );
  assert.ok(calls.includes("large-office-parser-v1"));
  assert.equal(configured.largeImageParser, undefined);
  assert.throws(
    () =>
      api.configuredLargeUpload({
        LARGE_UPLOADS_ENABLED: "true",
        LARGE_IMAGE_UPLOADS_ENABLED: "true",
        MATERIAL_ORIGINALS: bucket,
        LARGE_PDF_CONTAINER: namespace,
      }),
    /Large image binding unavailable/,
  );
  const images = api.configuredLargeUpload({
    LARGE_UPLOADS_ENABLED: "true",
    LARGE_IMAGE_UPLOADS_ENABLED: "true",
    MATERIAL_ORIGINALS: bucket,
    LARGE_PDF_CONTAINER: namespace,
    LARGE_IMAGE_CONTAINER: namespace,
  });
  assert.equal(
    await (
      await images.largeImageParser.fetch(
        new Request("https://large-image.internal/parse"),
      )
    ).text(),
    "ok",
  );
  assert.ok(calls.includes("large-image-parser-v1"));
});

test("configured production refuses incomplete large upload format bindings", async (t) => {
  const api = await stage2Api(t, {
    additionalExports:
      'export {ensureConfiguredProductionRuntime} from "./cloud/production-assembly.ts";',
  });
  let databaseCalls = 0,
    containerCalls = 0;
  const env = {
    DB: {
      prepare() {
        databaseCalls++;
        throw Error("unexpected database access");
      },
    },
    MATERIAL_ORIGINALS: {},
    MATERIAL_CLEAN: {},
    ACCOUNTS_ENABLED: "true",
    STAGE2_ACCESS_ENABLED: "true",
    LARGE_UPLOADS_ENABLED: "true",
    LARGE_PDF_CONTAINER: {
      idFromName() {
        containerCalls++;
        throw Error("unexpected container access");
      },
      get() {
        containerCalls++;
        throw Error("unexpected container access");
      },
    },
  };
  await assert.rejects(
    api.ensureConfiguredProductionRuntime(env),
    /format bindings unavailable/,
  );
  assert.equal(databaseCalls, 0);
  assert.equal(containerCalls, 0);
});

test("range assembly requires the identical bucket, renderers and installed writer guard", async (t) => {
  const api = await stage2Api(t, {
    additionalExports:
      'export {configuredLargeUpload} from "./cloud/production-large-upload.ts";',
  });
  const bucket = {},
    pdfRenderer = { async render() {} },
    imageRenderer = { async render() {} },
    writerGuard = { createDispatch() {} };
  const env = {
    LARGE_UPLOADS_ENABLED: "true",
    LARGE_RANGE_UPLOADS_ENABLED: "true",
    LARGE_OFFICE_UPLOADS_ENABLED: "true",
    LARGE_IMAGE_UPLOADS_ENABLED: "true",
    MATERIAL_ORIGINALS: bucket,
  };
  assert.throws(
    () => api.configuredLargeUpload(env),
    /Range upload infrastructure unavailable/,
  );
  assert.throws(
    () =>
      api.configuredLargeUpload(env, {
        bucket: {},
        pdfRenderer,
        imageRenderer,
        writerGuard,
      }),
    /Range upload infrastructure unavailable/,
  );
  assert.throws(
    () =>
      api.configuredLargeUpload(env, { bucket, pdfRenderer, imageRenderer }),
    /Range upload infrastructure unavailable/,
  );
  const value = api.configuredLargeUpload(env, {
    bucket,
    pdfRenderer,
    imageRenderer,
    writerGuard,
  });
  assert.equal(value.kind, "range");
  assert.equal(value.largePdfRangeRenderer, pdfRenderer);
  assert.equal(value.largeImageRangeRenderer, imageRenderer);
  assert.equal(value.largeUploadGuard, writerGuard);
  assert.equal(value.largeOfficeRangeParser, true);
  assert.equal(value.largePdfParser, undefined);
  assert.throws(
    () =>
      api.configuredLargeUpload(
        { ...env, LARGE_IMAGE_UPLOADS_ENABLED: "false" },
        { bucket, pdfRenderer, imageRenderer, writerGuard },
      ),
    /Range upload infrastructure unavailable/,
  );
});

test("range infrastructure verifies engine assets and builds only a guarded dispatch", async (t) => {
  const api = await stage2Api(t, {
    additionalExports:
      'export {createProductionRangeInfrastructure} from "./cloud/production-range-infrastructure.ts";export {configuredLargeUpload} from "./cloud/production-large-upload.ts";',
  });
  const module = Uint8Array.of(1, 2),
    worker = Uint8Array.of(3, 4),
    hash = (value) => api.bytesHash(value);
  const bucket = {},
    guard = {
      async admitWriter() {},
      async checkWriter() {},
      async finishWriter() {},
    };
  let browserContexts = 0;
  const input = {
    bucket,
    browserBinding: {},
    async launch() {
      return {
        async newContext() {
          browserContexts++;
          throw Error("synthetic stop");
        },
        async close() {},
      };
    },
    guard,
    async admission() {
      throw Error("unexpected admission");
    },
    pdfAssets: {
      pdfModule: module,
      pdfWorker: worker,
      pdfModuleSha256: await hash(module),
      pdfWorkerSha256: await hash(worker),
    },
  };
  await assert.rejects(
    api.createProductionRangeInfrastructure({
      ...input,
      pdfAssets: { ...input.pdfAssets, pdfWorkerSha256: "0".repeat(64) },
    }),
    /integrity failure/,
  );
  await assert.rejects(
    api.createProductionRangeInfrastructure({ ...input, guard: {} }),
    /infrastructure unavailable/,
  );
  const infrastructure = await api.createProductionRangeInfrastructure(input);
  module[0] = 99;
  await assert.rejects(
    infrastructure.pdfRenderer.render(
      {
        byteLength: 1,
        serverSha256: "a".repeat(64),
        async read() {
          return Uint8Array.of(1);
        },
      },
      1,
      new AbortController().signal,
    ),
  );
  assert.equal(
    browserContexts,
    1,
    "mutating caller bytes cannot change the already verified engine snapshot",
  );
  const value = api.configuredLargeUpload(
    {
      LARGE_UPLOADS_ENABLED: "true",
      LARGE_RANGE_UPLOADS_ENABLED: "true",
      LARGE_OFFICE_UPLOADS_ENABLED: "true",
      LARGE_IMAGE_UPLOADS_ENABLED: "true",
      MATERIAL_ORIGINALS: bucket,
    },
    infrastructure,
  );
  assert.equal(value.kind, "range");
  assert.equal(typeof value.largeUploadGuard.createDispatch, "function");
  assert.throws(
    () =>
      value.largeUploadGuard.createDispatch({
        bucket: {},
        beforeWrite() {},
        service() {},
      }),
    /bucket changed/,
  );
});
