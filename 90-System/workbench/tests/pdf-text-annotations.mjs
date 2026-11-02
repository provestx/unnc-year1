import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { startParserWorker } from "./fixtures/stage2-workerd.mjs";
const app = path.resolve(import.meta.dirname, ".."),
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-annotations-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  entryPoints: [path.join(app, "lib/intake/parsing.ts")],
  outfile: path.join(temp, "parser.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  external: ["pdfjs-dist/legacy/build/pdf.mjs"],
});
const { createIntakeDocumentParser } = await import(
  pathToFileURL(path.join(temp, "parser.mjs"))
);
const pdfjs = await import(
  pathToFileURL(require.resolve("pdfjs-dist/legacy/build/pdf.mjs"))
);
function annotatedPdf() {
  const content = "BT /F1 12 Tf 40 700 Td (Lecture body text.) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R /Annots [6 0 R 7 0 R 8 0 R] >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Annot /Subtype /Text /Rect [10 10 30 30] /Contents (Synthetic marginal comment.) >>",
    "<< /Type /Annot /Subtype /Ink /Rect [10 10 80 80] /InkList [[10 10 40 40 70 50]] >>",
    "<< /Type /Annot /Subtype /Link /Rect [10 10 30 30] /A << /S /URI /URI (https://example.invalid/never-fetch) >> >>",
  ];
  let pdf = "%PDF-1.7\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const start = pdf.length;
  pdf +=
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
    offsets
      .slice(1)
      .map((value) => `${String(value).padStart(10, "0")} 00000 n \n`)
      .join("");
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}
test("PDF comments are separated from lecture text and ink is disclosed", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw Error("unexpected network");
  });
  const parser = createIntakeDocumentParser({
    loadPdfJs: async () => pdfjs,
    extractPdfAnnotations: true,
  });
  const parsed = await parser.parse(annotatedPdf(), "synthetic.pdf");
  assert.equal(parsed.pages[0].text, "Lecture body text.");
  assert.deepEqual(parsed.pdfAnnotations.entries, [
    { page: 1, text: "Synthetic marginal comment." },
  ]);
  assert.deepEqual(parsed.pdfAnnotations.handwritingPages, [1]);
  assert.equal(parsed.pdfAnnotations.partial, false);
  assert.equal(fetch.mock.calls.length, 0);
});
test("production worker parser extracts labelled comments without network access", async (t) => {
  const worker = await startParserWorker(t, { includeAnnotations: true });
  const result = await worker.parse(annotatedPdf(), "synthetic.pdf");
  assert.equal(result.status, 200);
  assert.equal(result.value.outboundRequests, 0);
  assert.equal(result.value.executionMarker, false);
  assert.deepEqual(result.value.pdfAnnotations.entries, [
    { page: 1, text: "Synthetic marginal comment." },
  ]);
  assert.deepEqual(result.value.pdfAnnotations.handwritingPages, [1]);
});
