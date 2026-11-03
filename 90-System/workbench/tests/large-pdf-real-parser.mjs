import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { createLargePdfServer } from "../services/large-pdf/server.mjs";
const app = path.resolve(import.meta.dirname, ".."), require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))("esbuild");
function syntheticPdf(file, target) {
  const content = "BT /F1 20 Tf 72 720 Td (Large synthetic sample) Tj ET\n";
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}endstream`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  let prefix = "%PDF-1.4\n", positions = [0];
  for (let i = 0; i < objects.length; i++) { positions.push(Buffer.byteLength(prefix)); prefix += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`; }
  positions.push(Buffer.byteLength(prefix));
  let count = 99_999_000, tail = "";
  for (let pass = 0; pass < 3; pass++) {
    const head = `${prefix}6 0 obj\n<< /Type /EmbeddedFile /Length ${count} >>\nstream\n`;
    const end = "\nendstream\nendobj\n", xref = Buffer.byteLength(head) + count + Buffer.byteLength(end);
    tail = `${end}xref\n0 7\n0000000000 65535 f \n${positions.slice(1).map((p) => `${String(p).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    const difference = target - (Buffer.byteLength(head) + count + Buffer.byteLength(tail));
    if (difference === 0) { prefix = head; break; }
    count += difference;
  }
  const fd = fs.openSync(file, "wx"), hash = createHash("sha256"), chunk = Buffer.alloc(1024 * 1024, 120);
  const write = (bytes) => { fs.writeSync(fd, bytes); hash.update(bytes); };
  try { write(Buffer.from(prefix)); for (let n = count; n > 0; n -= chunk.length) write(chunk.subarray(0, Math.min(n, chunk.length))); write(Buffer.from(tail)); }
  finally { fs.closeSync(fd); }
  assert.equal(fs.statSync(file).size, target);
  return hash.digest("hex");
}

test("real Poppler extracts a page from a streamed 100 MB synthetic PDF", async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "large-real-pdf-")); t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const pdf = path.join(temp, "source.pdf"), bytes = 100_000_000, sha = syntheticPdf(pdf, bytes);
  const output = path.join(temp, "parser.mjs");
  await build({ entryPoints: [path.join(app, "cloud/intake/large-pdf-parser.ts")], outfile: output, bundle: true, platform: "node", format: "esm" });
  const { withLargePdfParser } = await import(pathToFileURL(output));
  const server = createLargePdfServer(); await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const fd = fs.openSync(pdf, "r"); t.after(() => fs.closeSync(fd));
  const source = { byteLength: bytes, serverSha256: sha, async read(offset, length) {
    assert.ok(length <= 1024 * 1024); const out = Buffer.alloc(length); assert.equal(fs.readSync(fd, out, 0, length, offset), length); return new Uint8Array(out);
  } };
  const fetcher = { fetch: (request) => fetch(`http://127.0.0.1:${server.address().port}/parse`, { method: "POST", headers: request.headers, body: request.body, duplex: "half", signal: request.signal }) };
  const parser = withLargePdfParser({ async parse() { throw Error("wrong path"); } }, fetcher);
  const old = globalThis.FixedLengthStream; globalThis.FixedLengthStream = class extends TransformStream { constructor() { super(); } };
  try {
    const result = await parser.parseRange(source, "synthetic.pdf", { signal: new AbortController().signal, allowEmptyPdf: false });
    assert.equal(result.mediaType, "application/pdf"); assert.equal(result.pages.length, 1);
    assert.match(result.pages[0].text, /Large synthetic sample/);
    assert.ok(result.warnings.includes("PDF 批注未提取，请对照原件。"));
  } finally { globalThis.FixedLengthStream = old; }
});

test("synthetic 100 MB PDF reaches real Poppler through staged intake and bounded source reads", async (t) => {
  const { Miniflare, NoOpLog } = await import("miniflare");
  const { runtimeFixture, ALICE } = await import("./fixtures/stage2-runtime-fixture.mjs");
  const { COURSE_ID } = await import("./fixtures/stage2-dataset.mjs");
  const { stage2Api } = await import("./fixtures/stage2-api.mjs");
  const { openAsBlob } = await import("node:fs");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "large-real-intake-")); t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const pdf = path.join(temp, "source.pdf"); syntheticPdf(pdf, 100_000_000);
  const server = createLargePdfServer(); await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve)); t.after(() => new Promise((resolve) => server.close(resolve)));
  const mf = new Miniflare({ modules: true, script: "export default {fetch(){return new Response('synthetic')}}", compatibilityDate: "2026-05-15", host: "127.0.0.1", port: 0, inspectorPort: 0, cf: false, log: new NoOpLog(), r2Buckets: ["ORIGINALS"], r2Persist: false, outboundService: () => { throw Error("external requests forbidden"); } });
  t.after(() => mf.dispose());
  const r2 = await mf.getR2Bucket("ORIGINALS");
  const bucket = { get: (...args) => r2.get(...args), createMultipartUpload: (...args) => r2.createMultipartUpload(...args),
    resumeMultipartUpload: (...args) => r2.resumeMultipartUpload(...args),
    // Miniflare's Node proxy does not preserve FixedLengthStream metadata.
    // Only this local synthetic bridge buffers; real Worker promotion streams.
    put: async (key, stream, options) => r2.put(key, await new Response(stream).arrayBuffer(), options) };
  const nativeFetch = globalThis.fetch;
  const fetcher = { fetch: (request) => nativeFetch(`http://127.0.0.1:${server.address().port}/parse`, { method: "POST", headers: request.headers, body: request.body, duplex: "half", signal: request.signal }) };
  const api = await stage2Api(t, { additionalExports: 'export {stageLargeUpload} from "./lib/intake/large-upload-client.ts";' });
  const f = await runtimeFixture(t, { runtime: "SQLite", api,
    beforeRuntime: ({ DB }) => DB.exec(fs.readFileSync(new URL("../cloud/migrations/stage2-drafts/0024-large-upload.sql", import.meta.url), "utf8")),
    extendModules(ports, options, { api: assembly, DB }) { return assembly.createStage2Modules(DB, ports, { ...options, largeUploads: true, largeUploadBucket: bucket, largePdfParser: fetcher }); } });
  const file = new File([await openAsBlob(pdf)], "synthetic.pdf", { type: "application/pdf" });
  const operationId = crypto.randomUUID(), oldFixed = globalThis.FixedLengthStream;
  globalThis.FixedLengthStream = class extends TransformStream { constructor() { super(); } };
  try {
    globalThis.fetch = async (url, init) => { const headers = { ...init.headers }; delete headers["X-Workbench-CSRF"];
      return api.cloudRequest(await f.request(ALICE, String(url), { method: init.method, form: init.body, headers }), f.env); };
    const staged = await api.stageLargeUpload(file, { operationId, courseId: COURSE_ID, generateExercises: false, reviewBeforeArchive: true, csrfToken: "fixture", signal: new AbortController().signal });
    assert.equal(staged.state, "verified");
    const response = await f.call(ALICE, "/intake/large-publish", { method: "POST", input: { contractVersion: "unnc-stage2-v1", operationId } });
    assert.equal(response.status, 200, await response.clone().text());
    const { intakeId } = await response.json();
    assert.equal(f.jobs.length, 1); await f.instance.process(f.jobs.shift());
    const result = await f.call(ALICE, "/intake/status?intakeId=" + intakeId);
    assert.equal(result.status, 200, await result.clone().text());
    assert.equal((await result.json()).state, "awaiting_confirmation");
    const row = await f.DB.prepare("SELECT payload FROM material_intakes WHERE owner_id=?").bind(ALICE).first();
    assert.match(JSON.parse(row.payload).pages[0].text, /Large synthetic sample/);
  } finally { globalThis.fetch = nativeFetch; globalThis.FixedLengthStream = oldFixed; }
});
