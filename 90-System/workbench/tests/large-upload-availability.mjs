import { test } from "node:test";
import assert from "node:assert/strict";
import { runtimeFixture, ALICE } from "./fixtures/stage2-runtime-fixture.mjs";
import { stage2Api } from "./fixtures/stage2-api.mjs";

test("format availability follows installed server adapters and is account-bound", async (t) => {
  const api = await stage2Api(t, {
    additionalExports:
      'export {requireLargeUploadAvailability} from "./lib/intake/large-upload-availability.ts";',
  });
  const parser = {
    async fetch() {
      throw Error("not invoked");
    },
  };
  const f = await runtimeFixture(t, {
    runtime: "SQLite",
    api,
    extendModules(ports, options, { api: assembly, DB }) {
      return assembly.createStage2Modules(DB, ports, {
        ...options,
        largeUploads: true,
        largeUploadBucket: {},
        largePdfParser: parser,
        largeOfficeParser: parser,
        largeImageParser: parser,
      });
    },
  });
  const response = await f.call(ALICE, "/model-status");
  assert.equal(response.status, 200);
  const status = await response.json();
  assert.equal(status.accountId, ALICE);
  assert.deepEqual(status.largeUploadFormats, {
    pdf: true,
    office: true,
    image: true,
  });
  const signal = new AbortController().signal;
  for (const name of [
    "synthetic.pdf",
    "synthetic.docx",
    "synthetic.pptx",
    "synthetic.png",
    "synthetic.jpg",
    "synthetic.jpeg",
  ]) {
    const file = new File(["synthetic"], name);
    await api.requireLargeUploadAvailability(file, ALICE, signal, async () =>
      Response.json(status),
    );
    const disabled = structuredClone(status);
    disabled.largeUploadFormats = { pdf: false, office: false, image: false };
    await assert.rejects(
      api.requireLargeUploadAvailability(file, ALICE, signal, async () =>
        Response.json(disabled),
      ),
    );
    await assert.rejects(
      api.requireLargeUploadAvailability(
        file,
        "other-account",
        signal,
        async () => Response.json(status),
      ),
    );
  }
  await assert.rejects(
    api.requireLargeUploadAvailability(
      new File(["x"], "x.pdf"),
      ALICE,
      signal,
      async () =>
        Response.json({
          ...status,
          largeUploadFormats: { pdf: "true", office: true, image: true },
        }),
    ),
  );
  await assert.rejects(
    api.requireLargeUploadAvailability(
      new File(["x"], "x.pdf"),
      ALICE,
      signal,
      async () => new Response("unavailable", { status: 503 }),
    ),
  );
});

test("unconfigured runtime reports every format disabled", async (t) => {
  const f = await runtimeFixture(t, { runtime: "SQLite" });
  const response = await f.call(ALICE, "/model-status");
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).largeUploadFormats, {
    pdf: false,
    office: false,
    image: false,
  });
});
test("partially configured parsers report each format independently", async (t) => {
  const api = await stage2Api(t);
  const parser = {
    async fetch() {
      throw Error("not invoked");
    },
  };
  const f = await runtimeFixture(t, {
    runtime: "SQLite",
    api,
    extendModules(ports, options, { api: assembly, DB }) {
      return assembly.createStage2Modules(DB, ports, {
        ...options,
        largeUploads: true,
        largeUploadBucket: {},
        largePdfParser: parser,
      });
    },
  });
  const response = await f.call(ALICE, "/model-status");
  assert.deepEqual((await response.json()).largeUploadFormats, {
    pdf: true,
    office: false,
    image: false,
  });
});
