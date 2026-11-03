import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { Miniflare, NoOpLog } from "miniflare";
import { runtimeFixture, ALICE, BOB } from "./fixtures/stage2-runtime-fixture.mjs";
import { COURSE, COURSE_ID } from "./fixtures/stage2-dataset.mjs";
import { stage2Api } from "./fixtures/stage2-api.mjs";

test("large staging route enforces real account and private course checks", async (t) => {
  let starts = 0, writes = 0;
  const bucket = { async createMultipartUpload() { starts++; return { uploadId: "synthetic-upload-id" }; }, resumeMultipartUpload() { return { async uploadPart() { writes++; return { partNumber: 1, etag: "synthetic" }; } }; } };
  const f = await runtimeFixture(t, {
    runtime: "SQLite",
    beforeRuntime: async ({ DB, run }) => {
      await DB.exec(fs.readFileSync(new URL("../cloud/migrations/stage2-drafts/0024-large-upload.sql", import.meta.url), "utf8"));
      const placeholder = { courseId: COURSE_ID, academicYear: "2000-2001", term: "other", name: "Private course", code: "PRIVATE", aliases: [] };
      await run("UPDATE course_catalog SET payload=? WHERE course_id=?", JSON.stringify(placeholder), COURSE_ID);
      await run("INSERT INTO workbench_snapshot(id,payload) VALUES(?,?)", "private-course:" + COURSE_ID, JSON.stringify({ courseId: COURSE_ID, ownerId: ALICE, requestHash: "a".repeat(64), course: COURSE }));
    },
    extendModules(ports, options, { api, DB }) {
      return api.createStage2Modules(DB, ports, { ...options, largeUploads: true, largeUploadBucket: bucket });
    },
  });
  const input = { contractVersion: "unnc-stage2-v1", operationId: crypto.randomUUID(), filename: "synthetic.pdf", byteLength: 3,
    originalSha256: "a".repeat(64), courseId: COURSE_ID, generateExercises: false, reviewBeforeArchive: true };
  const denied = await f.call(BOB, "/intake/large-start", { method: "POST", input });
  assert.notEqual(denied.status, 200);
  assert.equal(starts, 0);
  const accepted = await f.call(ALICE, "/intake/large-start", { method: "POST", input });
  assert.equal(accepted.status, 200, await accepted.clone().text());
  assert.equal((await accepted.json()).state, "uploading");
  assert.equal(starts, 1);
  const foreign = await f.call(BOB, "/intake/large-status?operationId=" + input.operationId);
  assert.equal(foreign.status, 404);
  await f.run("UPDATE workbench_snapshot SET payload=? WHERE id=?", JSON.stringify({ courseId: COURSE_ID, ownerId: BOB, requestHash: "a".repeat(64), course: COURSE }), "private-course:" + COURSE_ID);
  const bytes = Uint8Array.of(1, 2, 3);
  const partHash = Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("hex");
  const revoked = await f.call(ALICE, "/intake/large-part", { method: "POST", form: bytes, headers: { "Content-Type": "application/octet-stream", "X-Upload-Operation": input.operationId, "X-Upload-Part-Number": "1", "X-Upload-Part-Sha256": partHash } });
  assert.notEqual(revoked.status, 200);
  assert.equal(writes, 0);
});

test("100 MB synthetic file passes client, authenticated routes, D1 and local R2 staging", async (t) => {
  const mf = new Miniflare({ modules: true, script: "export default {fetch(){return new Response('synthetic')}}", compatibilityDate: "2026-05-15", host: "127.0.0.1", port: 0, inspectorPort: 0, cf: false, log: new NoOpLog(), r2Buckets: ["ORIGINALS"], r2Persist: false, outboundService: () => { throw Error("external requests forbidden"); } });
  t.after(() => mf.dispose());
  const bucket = await mf.getR2Bucket("ORIGINALS");
  const api = await stage2Api(t, { additionalExports: 'export {stageLargeUpload} from "./lib/intake/large-upload-client.ts";' });
  const f = await runtimeFixture(t, {
    runtime: "SQLite", api,
    beforeRuntime: ({ DB }) => DB.exec(fs.readFileSync(new URL("../cloud/migrations/stage2-drafts/0024-large-upload.sql", import.meta.url), "utf8")),
    extendModules(ports, options, { api: assembly, DB }) { return assembly.createStage2Modules(DB, ports, { ...options, largeUploads: true, largeUploadBucket: bucket }); },
  });
  const part = new Uint8Array(5 * 1024 * 1024).fill(31), bytes = 100_000_000, chunks = [];
  for (let offset = 0; offset < bytes; offset += part.length) chunks.push(part.subarray(0, Math.min(part.length, bytes - offset)));
  const file = new File(chunks, "synthetic.pdf", { type: "application/pdf" });
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url, init) => {
      const headers = { ...init.headers }; delete headers["X-Workbench-CSRF"];
      const request = await f.request(ALICE, String(url), { method: init.method, form: init.body, headers });
      return api.cloudRequest(request, f.env);
    };
    const progress = await api.stageLargeUpload(file, { operationId: crypto.randomUUID(), courseId: COURSE_ID, generateExercises: false, reviewBeforeArchive: true, csrfToken: "fixture", signal: new AbortController().signal });
    assert.equal(progress.state, "verified");
    assert.equal(progress.byteLength, bytes);
    assert.equal(progress.completedParts, 20);
  } finally { globalThis.fetch = originalFetch; }
});
