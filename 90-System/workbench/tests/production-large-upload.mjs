import test from "node:test";
import assert from "node:assert/strict";
import { stage2Api } from "./fixtures/stage2-api.mjs";

test("production large uploads require explicit enablement and a private parser binding", async (t) => {
  const api = await stage2Api(t, {
    additionalExports:
      'export {configuredLargeUpload} from "./cloud/production-large-upload.ts";',
  });
  const bucket = {};
  let calls = 0;
  const parser = {
    async fetch() {
      calls++;
      throw Error("unexpected request");
    },
  };
  assert.equal(
    api.configuredLargeUpload({
      MATERIAL_ORIGINALS: bucket,
      LARGE_PDF_PARSER: parser,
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
        LARGE_PDF_PARSER: parser,
      }),
    /bindings unavailable/,
  );
  const configured = api.configuredLargeUpload({
    LARGE_UPLOADS_ENABLED: "true",
    MATERIAL_ORIGINALS: bucket,
    LARGE_PDF_PARSER: parser,
  });
  assert.equal(configured.largeUploads, true);
  assert.equal(configured.largeUploadBucket, bucket);
  assert.equal(configured.largePdfParser, parser);
  assert.ok(configured.largeOriginalStorage);
  assert.equal(calls, 0);
});
