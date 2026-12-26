// Isolated integration, not a live Browser Run or deployed Worker test.
import test from "node:test";
import assert from "node:assert/strict";
import fs, { openAsBlob } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { Miniflare, NoOpLog } from "miniflare";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import {
  runtimeFixture,
  ALICE,
  BOB,
} from "./fixtures/stage2-runtime-fixture.mjs";
import { COURSE_ID } from "./fixtures/stage2-dataset.mjs";
import { syntheticPdf } from "./fixtures/synthetic-large-pdf.mjs";

test("90 MB range upload preserves the original and waits for confirmation", (t) =>
  rangeUpload(t, false));
test("100 MB legacy upload resumes and refuses exercise generation without reviewed vision", (t) =>
  rangeUpload(t, true));

async function rangeUpload(t, legacy) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "range-e2e-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, "synthetic.pdf");
  const size = legacy ? 100_000_000 : 90_000_000;
  const originalSha256 = syntheticPdf(filePath, size);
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
      throw Error("network forbidden");
    },
  });
  t.after(() => mf.dispose());
  const r2 = await mf.getR2Bucket("ORIGINALS");
  const bucket = {
    get: (...args) => r2.get(...args),
    head: (...args) => r2.head(...args),
    createMultipartUpload: (...args) => r2.createMultipartUpload(...args),
    resumeMultipartUpload: (...args) => r2.resumeMultipartUpload(...args),
    // Node-to-Miniflare synthetic bridge buffers; Worker promotion streams.
    put: async (key, stream, options) =>
      r2.put(key, await new Response(stream).arrayBuffer(), options),
  };
  const api = await stage2Api(t, {
    additionalExports:
      'export {stageLargeUpload} from "./lib/intake/large-upload-client.ts"; export {configuredLargeUpload} from "./cloud/production-large-upload.ts"; export {D1LargeUploadRepository} from "./cloud/intake/large-upload-repository.ts";',
  });
  const renderer = {
    async render() {
      throw Error("unreviewed provider must not request visual rendering");
    },
  };
  const range = api.configuredLargeUpload(
    {
      LARGE_UPLOADS_ENABLED: "true",
      LARGE_OFFICE_UPLOADS_ENABLED: "true",
      LARGE_IMAGE_UPLOADS_ENABLED: "true",
      LARGE_RANGE_UPLOADS_ENABLED: "true",
      MATERIAL_ORIGINALS: bucket,
    },
    { bucket, pdfRenderer: renderer, imageRenderer: renderer },
  );
  assert.equal(range.kind, "range");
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
        ...range,
        isolatedLargeOriginals: true,
      });
    },
  });
  const file = new File([await openAsBlob(filePath)], "课程资料.PDF", {
    type: "application/octet-stream",
  });
  const oldFixed = globalThis.FixedLengthStream;
  globalThis.FixedLengthStream = class extends TransformStream {
    constructor() {
      super();
    }
  };
  try {
    const actorFetch = async (url, init) => {
      const headers = { ...init.headers };
      delete headers["X-Workbench-CSRF"];
      if (init.body instanceof ArrayBuffer)
        headers["Content-Length"] = String(init.body.byteLength);
      return api.cloudRequest(
        await f.request(ALICE, String(url), {
          method: init.method,
          form: init.body,
          headers,
        }),
        f.env,
      );
    };
    const operationId = crypto.randomUUID();
    const input = {
      operationId,
      courseId: COURSE_ID,
      generateExercises: legacy,
      reviewBeforeArchive: true,
    };
    if (legacy) {
      const upload = {
        ...input,
        byteLength: size,
        filename: file.name,
        originalSha256,
      };
      const refused = await f.call(ALICE, "/intake/large-start", {
        method: "POST",
        input: { contractVersion: "unnc-stage2-v1", ...upload },
      });
      assert.equal(refused.status, 413);
      // Recreate a pre-limit reservation only. The client must still prove
      // the original operation and write all parts via the authenticated API.
      const repo = new api.D1LargeUploadRepository(
        f.DB,
        async (owner, course) => [
          {
            sql: "SELECT ?=? AND ?=?",
            bindings: [owner, ALICE, course, COURSE_ID],
          },
        ],
      );
      const starting = await repo.create({
        ownerId: ALICE,
        ...upload,
        requestHash: await api.requestHash({
          domain: "large-intake-upload-v1",
          ownerId: ALICE,
          ...upload,
        }),
      });
      const session = await range.largeOriginalStorage.begin({
        ownerId: ALICE,
        operationId,
        attemptId: starting.attemptId,
        byteLength: size,
        originalSha256,
      });
      await repo.started(starting, session.uploadId);
    }
    const staged = await api.stageLargeUpload(file, {
      ...input,
      resumeExisting: legacy,
      fetch: actorFetch,
      csrfToken: "fixture",
      signal: new AbortController().signal,
    });
    assert.equal(staged.byteLength, size);
    assert.equal(staged.originalSha256, originalSha256);
    assert.equal(staged.completedParts, legacy ? 20 : 18);
    assert.equal(staged.state, "verified");
    const published = await f.call(ALICE, "/intake/large-publish", {
      method: "POST",
      input: { contractVersion: "unnc-stage2-v1", operationId },
    });
    assert.equal(published.status, 200, await published.clone().text());
    const { intakeId } = await published.json();
    const lateFinish = (actor) =>
      f.call(actor, "/intake/large-finish", {
        method: "POST",
        input: { contractVersion: "unnc-stage2-v1", operationId },
      });
    assert.equal((await lateFinish(BOB)).status, 404);
    const replay = await lateFinish(ALICE);
    assert.equal(replay.status, 200);
    assert.equal((await replay.json()).state, "published");
    assert.equal(f.jobs.length, 1);
    await f.instance.process(f.jobs.shift());
    const status = await f.call(ALICE, "/intake/status?intakeId=" + intakeId);
    const ready = await status.json();
    if (legacy) {
      assert.equal(ready.state, "failed", JSON.stringify(ready));
      assert.equal(ready.failure.code, "UNAVAILABLE");
    } else {
      assert.equal(ready.state, "awaiting_confirmation", JSON.stringify(ready));
      assert.equal(ready.receipt.serverSha256, originalSha256);
      assert.equal(ready.document.unitCount, 1);
    }
    const row = await f.DB.prepare(
      "SELECT payload FROM material_intakes WHERE owner_id=?",
    )
      .bind(ALICE)
      .first();
    const record = JSON.parse(row.payload);
    assert.equal(
      (await f.call(BOB, "/intake/status?intakeId=" + intakeId)).status,
      404,
    );
    const original = await r2.get(record.original.privateStorageKey);
    assert.ok(original);
    const hash = createHash("sha256"),
      reader = original.body.getReader();
    let count = 0;
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      count += part.value.length;
      hash.update(part.value);
    }
    assert.equal(count, size);
    assert.equal(hash.digest("hex"), staged.originalSha256);
  } finally {
    globalThis.FixedLengthStream = oldFixed;
  }
}
