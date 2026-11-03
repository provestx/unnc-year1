import test from "node:test";
import assert from "node:assert/strict";
import { stage2Api } from "./fixtures/stage2-api.mjs";

test("internal health checks exercise all actual container ready routes without enabling uploads", async (t) => {
  const api = await stage2Api(t, { additionalExports: 'export {probeLargeUploadContainers} from "./cloud/production-large-upload.ts";' });
  const calls = [];
  const namespace = { idFromName(name) { return name; }, get(name) { return { async fetch(request) {
    calls.push([name, new URL(request.url).pathname, request.method]); return new Response("ready");
  } }; } };
  const env = { LARGE_PDF_CONTAINER: namespace, LARGE_OFFICE_CONTAINER: namespace, LARGE_IMAGE_CONTAINER: namespace };
  assert.equal(await api.probeLargeUploadContainers(env), true);
  assert.deepEqual(calls, [["large-pdf-parser-v1", "/ready", "GET"], ["large-office-parser-v1", "/ready", "GET"], ["large-image-parser-v1", "/ready", "GET"]]);
  await assert.rejects(api.probeLargeUploadContainers({ ...env, LARGE_IMAGE_CONTAINER: undefined }), /health unavailable/);
  const failing = { ...namespace, get() { return { async fetch() { return new Response("unavailable", { status: 503 }); } }; } };
  await assert.rejects(api.probeLargeUploadContainers({ ...env, LARGE_OFFICE_CONTAINER: failing }), /health unavailable/);
});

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
  assert.throws(() => api.configuredLargeUpload({ LARGE_UPLOADS_ENABLED: "true", LARGE_OFFICE_UPLOADS_ENABLED: "true", MATERIAL_ORIGINALS: bucket, LARGE_PDF_CONTAINER: namespace }), /Large Office binding unavailable/);
  const office = api.configuredLargeUpload({ LARGE_UPLOADS_ENABLED: "true", LARGE_OFFICE_UPLOADS_ENABLED: "true", MATERIAL_ORIGINALS: bucket, LARGE_PDF_CONTAINER: namespace, LARGE_OFFICE_CONTAINER: namespace });
  assert.equal(await (await office.largeOfficeParser.fetch(new Request("https://large-office.internal/parse"))).text(), "ok");
  assert.ok(calls.includes("large-office-parser-v1"));
  assert.equal(configured.largeImageParser, undefined);
  assert.throws(() => api.configuredLargeUpload({ LARGE_UPLOADS_ENABLED: "true", LARGE_IMAGE_UPLOADS_ENABLED: "true", MATERIAL_ORIGINALS: bucket, LARGE_PDF_CONTAINER: namespace }), /Large image binding unavailable/);
  const images = api.configuredLargeUpload({ LARGE_UPLOADS_ENABLED: "true", LARGE_IMAGE_UPLOADS_ENABLED: "true", MATERIAL_ORIGINALS: bucket, LARGE_PDF_CONTAINER: namespace, LARGE_IMAGE_CONTAINER: namespace });
  assert.equal(await (await images.largeImageParser.fetch(new Request("https://large-image.internal/parse"))).text(), "ok");
  assert.ok(calls.includes("large-image-parser-v1"));
});

test("configured production refuses incomplete large upload format bindings", async (t) => {
  const api = await stage2Api(t, {
    additionalExports: 'export {ensureConfiguredProductionRuntime} from "./cloud/production-assembly.ts";',
  });
  let databaseCalls = 0, containerCalls = 0;
  const env = {
    DB: { prepare() { databaseCalls++; throw Error("unexpected database access"); } },
    MATERIAL_ORIGINALS: {}, MATERIAL_CLEAN: {},
    ACCOUNTS_ENABLED: "true", STAGE2_ACCESS_ENABLED: "true",
    LARGE_UPLOADS_ENABLED: "true",
    LARGE_PDF_CONTAINER: {
      idFromName() { containerCalls++; throw Error("unexpected container access"); },
      get() { containerCalls++; throw Error("unexpected container access"); },
    },
  };
  await assert.rejects(api.ensureConfiguredProductionRuntime(env), /format bindings unavailable/);
  assert.equal(databaseCalls, 0);
  assert.equal(containerCalls, 0);
});
