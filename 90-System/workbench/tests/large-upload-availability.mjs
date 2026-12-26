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

test("large retry checks the saved operation before sending bytes and stops on stagnant receipts", async (t) => {
  const api = await stage2Api(t, {
    additionalExports:
      'export {stageLargeUpload,hashLargeUploadFile} from "./lib/intake/large-upload-client.ts";',
  });
  const file = new File([new Uint8Array(5 * 1024 * 1024 + 1)], "Lecture.PDF", {
    type: "application/octet-stream",
  });
  const signal = new AbortController().signal;
  const operationId = crypto.randomUUID(),
    courseId = crypto.randomUUID();
  const settings = {
    operationId,
    courseId,
    generateExercises: false,
    reviewBeforeArchive: false,
  };
  const record = {
    ...settings,
    contractVersion: "unnc-stage2-v1",
    revision: crypto.randomUUID(),
    state: "uploading",
    filename: file.name,
    byteLength: file.size,
    originalSha256: await api.hashLargeUploadFile(file, signal),
    completedParts: 1,
    totalParts: 2,
  };
  const calls = [];
  const upload = (makeResponse) =>
    api.stageLargeUpload(file, {
      ...settings,
      signal,
      csrfToken: "synthetic",
      restartRestored: true,
      fetch: async (path, init) => {
        const step = path.split("/").at(-1).split("?")[0];
        calls.push([step, init.method, init.headers["X-Upload-Part-Number"]]);
        assert.ok(calls.length <= 5, "unbounded replay");
        return makeResponse(step, init);
      },
    });
  const done = await upload((step, init) => {
    if (step === "large-status") return Response.json(record);
    if (step === "large-part") {
      assert.equal(init.headers["X-Upload-Operation"], operationId);
      assert.equal(init.body.byteLength, 1);
      return Response.json({ ...record, completedParts: 2 });
    }
    assert.equal(step, "large-finish");
    return Response.json({ ...record, completedParts: 2, state: "verified" });
  });
  assert.equal(done.state, "verified");
  assert.deepEqual(calls, [
    ["large-status", "GET", undefined],
    ["large-part", "POST", "2"],
    ["large-finish", "POST", undefined],
  ]);
  calls.length = 0;
  const stalled = await upload(() => Response.json(record));
  assert.equal(stalled.completedParts, 1);
  assert.deepEqual(
    calls.map((c) => c[0]),
    ["large-status", "large-part", "large-status"],
  );
  for (const patch of [
    { originalSha256: "d".repeat(64) },
    { courseId: crypto.randomUUID() },
    { state: "verified" },
    { filename: "other.pdf" },
  ]) {
    calls.length = 0;
    await assert.rejects(
      upload(() => Response.json({ ...record, ...patch })),
      { code: "INVALID_RESPONSE" },
    );
    assert.deepEqual(
      calls.map((c) => c[0]),
      ["large-status"],
    );
  }
  calls.length = 0;
  await assert.rejects(
    upload(() => new Response(null, { status: 403 })),
    { status: 403 },
  );
  assert.deepEqual(
    calls.map((c) => c[0]),
    ["large-status"],
  );
  calls.length = 0;
  assert.equal(
    (
      await upload((step) =>
        step === "large-status"
          ? new Response(null, { status: 404 })
          : Response.json({ ...record, state: "published", completedParts: 2 }),
      )
    ).state,
    "published",
  );
  assert.deepEqual(
    calls.map((c) => c[0]),
    ["large-status", "large-start"],
  );
});
