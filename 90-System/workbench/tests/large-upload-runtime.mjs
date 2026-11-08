import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { Miniflare, NoOpLog } from "miniflare";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
import {
  COURSE,
  COURSE_ID,
  textPdf,
  officeSample,
} from "./fixtures/stage2-dataset.mjs";
import { unzipSync, zipSync } from "fflate";
import { stage2Api } from "./fixtures/stage2-api.mjs";

test("large-upload runtime dispatches writes through its installed guard", async (t) => {
  let active = false,
    admissions = 0,
    finishes = 0,
    starts = 0,
    loseWrite = false;
  const bucket = {
    async createMultipartUpload() {
      assert.equal(active, true);
      starts++;
      if (loseWrite) throw Error("synthetic uncertain R2 write");
      return { uploadId: "synthetic-upload" };
    },
  };
  const guard = {
    async admitWriter() {
      assert.equal(active, false);
      active = true;
      admissions++;
      return {};
    },
    async checkWriter() {
      assert.equal(active, true);
    },
    async finishWriter() {
      assert.equal(active, true);
      active = false;
      finishes++;
    },
  };
  const api = await stage2Api(t, {
    additionalExports:
      'export {createGuardedLargeUploadDispatch} from "./cloud/intake/large-upload-writer-guard.ts";',
  });
  const f = await runtimeFixture(t, {
    runtime: "SQLite",
    api,
    beforeRuntime: ({ DB }) =>
      DB.exec(
        fs.readFileSync(
          new URL(
            "../cloud/migrations/stage2-drafts/0024-large-upload.sql",
            import.meta.url,
          ),
          "utf8",
        ),
      ),
    extendModules(ports, options, { api: assembly, DB }) {
      return assembly.createStage2Modules(DB, ports, {
        ...options,
        largeUploads: true,
        largeUploadBucket: bucket,
        largeUploadGuard: {
          createDispatch(dependencies) {
            return api.createGuardedLargeUploadDispatch({
              ...dependencies,
              guard,
              async admission() {
                return {
                  writerId: "synthetic",
                  requestId: crypto.randomUUID(),
                  resources: [
                    { role: "source-database" },
                    { role: "source-originals" },
                  ],
                  epoch: {},
                };
              },
            });
          },
        },
      });
    },
  });
  const input = {
    contractVersion: "unnc-stage2-v1",
    operationId: crypto.randomUUID(),
    filename: "synthetic.pdf",
    byteLength: 3,
    originalSha256: "a".repeat(64),
    courseId: COURSE_ID,
    generateExercises: false,
    reviewBeforeArchive: true,
  };
  const response = await f.call(ALICE, "/intake/large-start", {
    method: "POST",
    input,
  });
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal((await response.json()).state, "uploading");
  assert.equal(admissions, 1);
  assert.equal(finishes, 1);
  assert.equal(starts, 1);
  assert.equal(active, false);
  const invalid = await f.call(ALICE, "/intake/large-start", {
    method: "POST",
    input: {
      ...input,
      operationId: crypto.randomUUID(),
      filename: "invalid.exe",
    },
  });
  assert.notEqual(invalid.status, 200);
  assert.equal(admissions, 2);
  assert.equal(finishes, 2);
  assert.equal(starts, 1);
  assert.equal(active, false);
  const incompletePublish = await f.call(ALICE, "/intake/large-publish", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: input.operationId,
    },
  });
  assert.notEqual(incompletePublish.status, 200);
  assert.equal(admissions, 3);
  assert.equal(finishes, 3);
  assert.equal(starts, 1);
  assert.equal(active, false);
  loseWrite = true;
  const uncertain = await f.call(ALICE, "/intake/large-start", {
    method: "POST",
    input: { ...input, operationId: crypto.randomUUID() },
  });
  assert.notEqual(uncertain.status, 200);
  assert.equal(admissions, 4);
  assert.equal(finishes, 3);
  assert.equal(starts, 2);
  assert.equal(active, true);
});

test("large staging route enforces real account and private course checks", async (t) => {
  let starts = 0,
    writes = 0;
  const bucket = {
    async createMultipartUpload() {
      starts++;
      return { uploadId: "synthetic-upload-id" };
    },
    resumeMultipartUpload() {
      return {
        async uploadPart() {
          writes++;
          return { partNumber: 1, etag: "synthetic" };
        },
      };
    },
  };
  const f = await runtimeFixture(t, {
    runtime: "SQLite",
    beforeRuntime: async ({ DB, run }) => {
      await DB.exec(
        fs.readFileSync(
          new URL(
            "../cloud/migrations/stage2-drafts/0024-large-upload.sql",
            import.meta.url,
          ),
          "utf8",
        ),
      );
      const placeholder = {
        courseId: COURSE_ID,
        academicYear: "2000-2001",
        term: "other",
        name: "Private course",
        code: "PRIVATE",
        aliases: [],
      };
      await run(
        "UPDATE course_catalog SET payload=? WHERE course_id=?",
        JSON.stringify(placeholder),
        COURSE_ID,
      );
      await run(
        "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)",
        "private-course:" + COURSE_ID,
        JSON.stringify({
          courseId: COURSE_ID,
          ownerId: ALICE,
          requestHash: "a".repeat(64),
          course: COURSE,
        }),
      );
    },
    extendModules(ports, options, { api, DB }) {
      return api.createStage2Modules(DB, ports, {
        ...options,
        largeUploads: true,
        largeUploadBucket: bucket,
      });
    },
  });
  const input = {
    contractVersion: "unnc-stage2-v1",
    operationId: crypto.randomUUID(),
    filename: "synthetic.pdf",
    byteLength: 3,
    originalSha256: "a".repeat(64),
    courseId: COURSE_ID,
    generateExercises: false,
    reviewBeforeArchive: true,
  };
  const denied = await f.call(BOB, "/intake/large-start", {
    method: "POST",
    input,
  });
  assert.notEqual(denied.status, 200);
  assert.equal(starts, 0);
  const accepted = await f.call(ALICE, "/intake/large-start", {
    method: "POST",
    input,
  });
  assert.equal(accepted.status, 200, await accepted.clone().text());
  assert.equal((await accepted.json()).state, "uploading");
  assert.equal(starts, 1);
  const foreign = await f.call(
    BOB,
    "/intake/large-status?operationId=" + input.operationId,
  );
  assert.equal(foreign.status, 404);
  await f.run(
    "UPDATE workbench_snapshot SET payload=? WHERE id=?",
    JSON.stringify({
      courseId: COURSE_ID,
      ownerId: BOB,
      requestHash: "a".repeat(64),
      course: COURSE,
    }),
    "private-course:" + COURSE_ID,
  );
  const bytes = Uint8Array.of(1, 2, 3);
  const partHash = Buffer.from(
    await crypto.subtle.digest("SHA-256", bytes),
  ).toString("hex");
  const revoked = await f.call(ALICE, "/intake/large-part", {
    method: "POST",
    form: bytes,
    headers: {
      "Content-Type": "application/octet-stream",
      "X-Upload-Operation": input.operationId,
      "X-Upload-Part-Number": "1",
      "X-Upload-Part-Sha256": partHash,
    },
  });
  assert.notEqual(revoked.status, 200);
  assert.equal(writes, 0);
});

test("two accounts stage 90 MB files concurrently through authenticated routes and local R2", async (t) => {
  const mf = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('synthetic')}}",
    compatibilityDate: "2026-05-15",
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    r2Buckets: ["ORIGINALS"],
    r2Persist: false,
    outboundService: () => {
      throw Error("external requests forbidden");
    },
  });
  t.after(() => mf.dispose());
  const bucket = await mf.getR2Bucket("ORIGINALS");
  const api = await stage2Api(t, {
    additionalExports:
      'export {stageLargeUpload} from "./lib/intake/large-upload-client.ts";',
  });
  const f = await runtimeFixture(t, {
    runtime: "SQLite",
    api,
    beforeRuntime: ({ DB }) =>
      DB.exec(
        fs.readFileSync(
          new URL(
            "../cloud/migrations/stage2-drafts/0024-large-upload.sql",
            import.meta.url,
          ),
          "utf8",
        ),
      ),
    extendModules(ports, options, { api: assembly, DB }) {
      return assembly.createStage2Modules(DB, ports, {
        ...options,
        largeUploads: true,
        largeUploadBucket: bucket,
      });
    },
  });
  const part = new Uint8Array(5 * 1024 * 1024).fill(31),
    bytes = 90_000_000,
    chunks = [];
  for (let offset = 0; offset < bytes; offset += part.length)
    chunks.push(part.subarray(0, Math.min(part.length, bytes - offset)));
  const file = new File(chunks, "synthetic.pdf", { type: "application/pdf" });
  const arrivals = new Set();
  let releaseParts;
  const bothAtFirstPart = new Promise((resolve) => (releaseParts = resolve));
  t.after(() => releaseParts());
  const actorFetch = (actor) => async (url, init) => {
    const headers = { ...init.headers };
    delete headers["X-Workbench-CSRF"];
    // A browser/network edge supplies this header for fixed-length binary
    // bodies; Node's in-process Request fixture does not add it by itself.
    if (init.body instanceof ArrayBuffer)
      headers["Content-Length"] = String(init.body.byteLength);
    if (String(url).endsWith("/large-part") && !arrivals.has(actor)) {
      arrivals.add(actor);
      if (arrivals.size === 2) releaseParts();
      await Promise.race([
        bothAtFirstPart,
        new Promise((_, reject) =>
          setTimeout(
            () => reject(Error("both accounts did not reach upload")),
            30000,
          ).unref(),
        ),
      ]);
    }
    const request = await f.request(actor, String(url), {
      method: init.method,
      form: init.body,
      headers,
    });
    return api.cloudRequest(request, f.env);
  };
  const progress = await Promise.all(
    [ALICE, BOB].map((actor) =>
      api.stageLargeUpload(file, {
        operationId: crypto.randomUUID(),
        courseId: COURSE_ID,
        generateExercises: false,
        reviewBeforeArchive: true,
        csrfToken: "fixture",
        signal: new AbortController().signal,
        fetch: actorFetch(actor),
      }),
    ),
  );
  assert.equal(arrivals.size, 2);
  assert.notEqual(progress[0].operationId, progress[1].operationId);
  for (const result of progress) {
    assert.equal(result.state, "verified");
    assert.equal(result.byteLength, bytes);
    assert.equal(result.completedParts, 18);
  }
  for (const [actor, result] of [
    [ALICE, progress[0]],
    [BOB, progress[1]],
  ]) {
    const own = await f.call(
      actor,
      "/intake/large-status?operationId=" + result.operationId,
    );
    assert.equal(own.status, 200);
  }
  const crossAccount = await f.call(
    BOB,
    "/intake/large-status?operationId=" + progress[0].operationId,
  );
  assert.notEqual(crossAccount.status, 200);
});

test("verified staged PDF publishes once and preserves the owner and operation", async (t) => {
  const mf = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('synthetic')}}",
    compatibilityDate: "2026-05-15",
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    r2Buckets: ["ORIGINALS"],
    r2Persist: false,
    outboundService: () => {
      throw Error("external requests forbidden");
    },
  });
  t.after(() => mf.dispose());
  const r2 = await mf.getR2Bucket("ORIGINALS");
  let guarded = false,
    admissions = 0,
    completions = 0,
    failPut = false;
  const guard = {
    async admitWriter() {
      assert.equal(guarded, false);
      guarded = true;
      admissions++;
      return {};
    },
    async checkWriter() {
      assert.equal(guarded, true);
    },
    async finishWriter() {
      assert.equal(guarded, true);
      guarded = false;
      completions++;
    },
  };
  // This small fixture crosses the Node-to-Miniflare proxy, which does not
  // preserve FixedLengthStream metadata. Production streaming is tested in
  // a Worker separately; buffer only this synthetic fixture at the proxy.
  const bucket = {
    get: (...args) => r2.get(...args),
    createMultipartUpload: (...args) => r2.createMultipartUpload(...args),
    resumeMultipartUpload: (...args) => r2.resumeMultipartUpload(...args),
    put: async (key, stream, options) => {
      assert.equal(guarded, true);
      if (failPut) throw Error("synthetic uncertain publish");
      return r2.put(key, await new Response(stream).arrayBuffer(), options);
    },
  };
  const api = await stage2Api(t, {
    additionalExports:
      'export {stageLargeUpload} from "./lib/intake/large-upload-client.ts"; export {createGuardedLargeUploadDispatch} from "./cloud/intake/large-upload-writer-guard.ts"; export {createIntakeClient, validatedIntakeStatus} from "./lib/intake/client.ts"; export {validatedStatus} from "./lib/intake/status.ts";',
  });
  const f = await runtimeFixture(t, {
    runtime: "SQLite",
    api,
    beforeRuntime: ({ DB }) =>
      DB.exec(
        fs.readFileSync(
          new URL(
            "../cloud/migrations/stage2-drafts/0024-large-upload.sql",
            import.meta.url,
          ),
          "utf8",
        ),
      ),
    extendModules(ports, options, { api: assembly, DB }) {
      return assembly.createStage2Modules(DB, ports, {
        ...options,
        largeUploads: true,
        largeUploadBucket: bucket,
        isolatedLargeOriginals: true,
        largeUploadGuard: {
          createDispatch(dependencies) {
            return api.createGuardedLargeUploadDispatch({
              ...dependencies,
              guard,
              async admission() {
                return {
                  writerId: "synthetic",
                  requestId: crypto.randomUUID(),
                  resources: [
                    { role: "source-database" },
                    { role: "source-originals" },
                  ],
                  epoch: {},
                };
              },
            });
          },
        },
      });
    },
  });
  const file = new File([textPdf()], "synthetic.pdf", {
    type: "application/pdf",
  });
  const operationId = crypto.randomUUID(),
    originalFetch = globalThis.fetch,
    originalFixed = globalThis.FixedLengthStream;
  globalThis.FixedLengthStream = class extends TransformStream {
    constructor() {
      super();
    }
  };
  try {
    globalThis.fetch = async (url, init) => {
      const headers = { ...init.headers };
      delete headers["X-Workbench-CSRF"];
      return api.cloudRequest(
        await f.request(ALICE, String(url), {
          method: init.method,
          form: init.body,
          headers,
        }),
        f.env,
      );
    };
    const progress = await api.stageLargeUpload(file, {
      operationId,
      courseId: COURSE_ID,
      generateExercises: false,
      reviewBeforeArchive: true,
      csrfToken: "fixture",
      signal: new AbortController().signal,
    });
    assert.equal(progress.state, "verified");
    const input = { contractVersion: "unnc-stage2-v1", operationId };
    const foreign = await f.call(BOB, "/intake/large-publish", {
      method: "POST",
      input,
    });
    assert.equal(foreign.status, 404);
    const client = api.createIntakeClient({
      accountId: ALICE,
      csrfToken: "fixture",
      fetch: async (url, init) => {
        const headers = Object.fromEntries(new Headers(init.headers));
        delete headers["x-workbench-csrf"];
        return api.cloudRequest(
          await f.request(ALICE, String(url), {
            method: init.method,
            form: init.body,
            headers,
          }),
          f.env,
        );
      },
    });
    const status = await client.publishLarge(operationId);
    assert.equal(status.state, "staged");
    const isolatedObjects = await r2.list({
      prefix: `original/large/${ALICE}/`,
    });
    assert.equal(isolatedObjects.objects.length, 1);
    const again = await f.call(ALICE, "/intake/large-publish", {
      method: "POST",
      input,
    });
    assert.equal(again.status, 200, await again.clone().text());
    assert.equal((await again.json()).intakeId, status.intakeId);
    const rows = await f.DB.prepare(
      "SELECT payload FROM material_intakes WHERE owner_id=?",
    )
      .bind(ALICE)
      .all();
    assert.equal(rows.results.length, 1);
    assert.equal(guarded, false);
    assert.equal(admissions, completions);
    assert.equal(
      JSON.parse(rows.results[0].payload).original.serverSha256,
      progress.originalSha256,
    );
    // Isolated database fixture: exercise status validation at the exact size
    // boundary without fabricating a 100 MB original or claiming it parses.
    await f.run(
      "UPDATE material_intakes SET payload=json_set(payload,'$.byteLength',100000000) WHERE owner_id=?",
      ALICE,
    );
    assert.equal(
      (await client.status(status.intakeId)).intakeId,
      status.intakeId,
    );
    const foreignStatus = await f.call(
      BOB,
      "/intake/status?intakeId=" + status.intakeId,
    );
    assert.equal(foreignStatus.status, 404);
    const receipt = {
      receiptId: crypto.randomUUID(),
      intakeId: status.intakeId,
      accountId: ALICE,
      serverSha256: progress.originalSha256,
      byteLength: 100_000_000,
      originalId: crypto.randomUUID(),
      verifiedAt: new Date().toISOString(),
      materialVersionId: null,
      committedAt: null,
    };
    assert.equal(
      api.validatedStatus({ ...status, receipt }, ALICE).receipt.byteLength,
      100_000_000,
    );
    assert.equal(
      api.validatedIntakeStatus({ ...status, receipt }, status.intakeId, ALICE)
        .receipt.byteLength,
      100_000_000,
    );
    assert.throws(() =>
      api.validatedStatus(
        { ...status, receipt: { ...receipt, byteLength: 100_000_001 } },
        ALICE,
      ),
    );
    await f.run(
      "UPDATE material_intakes SET payload=json_set(payload,'$.byteLength',?) WHERE owner_id=?",
      file.size,
      ALICE,
    );
    const pendingOperation = crypto.randomUUID();
    const pending = await api.stageLargeUpload(file, {
      operationId: pendingOperation,
      courseId: COURSE_ID,
      generateExercises: false,
      reviewBeforeArchive: true,
      csrfToken: "fixture",
      signal: new AbortController().signal,
    });
    assert.equal(pending.state, "verified");
    failPut = true;
    await assert.rejects(client.publishLarge(pendingOperation));
    assert.equal(guarded, true);
    assert.equal(admissions, completions + 1);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.FixedLengthStream = originalFixed;
  }
});

for (const kind of ["pdf", "docx", "pptx"])
  test(`isolated ${kind} original uses the verified bounded parser`, async (t) => {
    const mf = new Miniflare({
      modules: true,
      script: "export default {fetch(){return new Response('synthetic')}}",
      compatibilityDate: "2026-05-15",
      host: "127.0.0.1",
      port: 0,
      inspectorPort: 0,
      cf: false,
      log: new NoOpLog(),
      r2Buckets: ["ORIGINALS"],
      r2Persist: false,
      outboundService: () => {
        throw Error("external requests forbidden");
      },
    });
    t.after(() => mf.dispose());
    const r2 = await mf.getR2Bucket("ORIGINALS");
    const bucket = {
      get: (...args) => r2.get(...args),
      createMultipartUpload: (...args) => r2.createMultipartUpload(...args),
      resumeMultipartUpload: (...args) => r2.resumeMultipartUpload(...args),
      // Buffer only the synthetic Node-to-Miniflare bridge, not Worker code.
      put: async (key, stream, options) =>
        r2.put(key, await new Response(stream).arrayBuffer(), options),
    };
    let calls = 0;
    const parser = {
      async parse() {
        throw Error("whole-file parser must not run");
      },
      async parseRange(source, filename, options) {
        calls++;
        assert.equal(filename, "synthetic.pdf");
        assert.equal(options.signal.aborted, false);
        assert.equal(source.byteLength, 20 * 1024 * 1024);
        assert.deepEqual(
          await source.read(0, 4),
          Uint8Array.of(42, 42, 42, 42),
        );
        assert.deepEqual(
          await source.read(source.byteLength - 3, 3),
          Uint8Array.of(42, 42, 42),
        );
        await assert.rejects(source.read(0, 1024 * 1024 + 1));
        return {
          mediaType: "application/pdf",
          sourceUnit: "page",
          pages: [{ page: 1, text: "synthetic bounded reader result" }],
        };
      },
    };
    const api = await stage2Api(t, {
      additionalExports:
        'export {stageLargeUpload} from "./lib/intake/large-upload-client.ts"; export {createGuardedLargeUploadDispatch} from "./cloud/intake/large-upload-writer-guard.ts";',
    });
    const f = await runtimeFixture(t, {
      runtime: "SQLite",
      api,
      parser,
      beforeRuntime: ({ DB }) =>
        DB.exec(
          fs.readFileSync(
            new URL(
              "../cloud/migrations/stage2-drafts/0024-large-upload.sql",
              import.meta.url,
            ),
            "utf8",
          ),
        ),
      extendModules(ports, options, { api: assembly, DB }) {
        return assembly.createStage2Modules(DB, ports, {
          ...options,
          largeUploads: true,
          ...(kind !== "pdf" ? { largeOfficeRangeParser: true } : {}),
          largeUploadBucket: bucket,
          isolatedLargeOriginals: true,
          largeUploadGuard: {
            createDispatch(dependencies) {
              return api.createGuardedLargeUploadDispatch({
                ...dependencies,
                guard: {
                  async admitWriter() {
                    return {};
                  },
                  async checkWriter() {},
                  async finishWriter() {},
                },
                async admission() {
                  return {
                    writerId: "synthetic",
                    requestId: crypto.randomUUID(),
                    resources: [
                      { role: "source-database" },
                      { role: "source-originals" },
                    ],
                    epoch: {},
                  };
                },
              });
            },
          },
        });
      },
    });
    let bytes, name, type;
    if (kind === "pdf") {
      bytes = new Uint8Array(20 * 1024 * 1024).fill(42);
      name = "synthetic.pdf";
      type = "application/pdf";
    } else {
      const parts = unzipSync(officeSample(kind));
      parts[`${kind === "docx" ? "word" : "ppt"}/media/synthetic.jpg`] =
        new Uint8Array(21 * 1024 * 1024).fill(42);
      bytes = zipSync(parts, { level: 0 });
      name = `synthetic.${kind}`;
      type =
        kind === "docx"
          ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
          : "application/vnd.openxmlformats-officedocument.presentationml.presentation";
    }
    const file = new File([bytes], name, { type });
    const operationId = crypto.randomUUID(),
      originalFetch = globalThis.fetch,
      oldFixed = globalThis.FixedLengthStream;
    globalThis.FixedLengthStream = class extends TransformStream {
      constructor() {
        super();
      }
    };
    try {
      globalThis.fetch = async (url, init) => {
        const headers = { ...init.headers };
        delete headers["X-Workbench-CSRF"];
        return api.cloudRequest(
          await f.request(ALICE, String(url), {
            method: init.method,
            form: init.body,
            headers,
          }),
          f.env,
        );
      };
      const staged = await api.stageLargeUpload(file, {
        operationId,
        courseId: COURSE_ID,
        generateExercises: false,
        reviewBeforeArchive: true,
        csrfToken: "fixture",
        signal: new AbortController().signal,
      });
      assert.equal(staged.state, "verified");
      const published = await f.call(ALICE, "/intake/large-publish", {
        method: "POST",
        input: { contractVersion: "unnc-stage2-v1", operationId },
      });
      assert.equal(published.status, 200, await published.clone().text());
      const { intakeId } = await published.json();
      const foreign = await f.call(BOB, "/intake/status?intakeId=" + intakeId);
      assert.ok([403, 404].includes(foreign.status));
      assert.equal(f.jobs.length, 1);
      await f.instance.process(f.jobs.shift());
      const response = await f.call(
        ALICE,
        "/intake/status?intakeId=" + intakeId,
      );
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal((await response.json()).state, "awaiting_confirmation");
      assert.equal(calls, kind === "pdf" ? 1 : 0);
    } finally {
      globalThis.fetch = originalFetch;
      globalThis.FixedLengthStream = oldFixed;
    }
  });
