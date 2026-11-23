// Official ThinkPython + synthetic operator-list kinds. Production pdf.js only.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import { kindedPdf } from "./fixtures/pdf-page-kinds.mjs";

const app = path.resolve(import.meta.dirname, "..");
const fixturePdf = path.join(app, "tests/fixtures/e2e-thinkpython2-244p.pdf");
const expectedSha =
  "6033000bac3f9268ad75ee041bf8e5d9a3bc8a33bb156399cbd014918cb59f94";

test(
  "ThinkPython page 2 vacuum does not mixed-render; scan/stroke/light image still mixed",
  { timeout: 180_000 },
  async (t) => {
    const api = await stage2Api(t);
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const loadPdfJs = async () => pdfjs;
    const bytes = fs.readFileSync(fixturePdf);
    assert.equal(bytes.length, 907689);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), expectedSha);
    let mixed = 0;
    const parsed = await api
      .createPdfDocumentParser({
        loadPdfJs,
        onMixedPdf: async () => {
          mixed += 1;
        },
        onScannedPdf: async () => {
          throw new Error("ThinkPython must not take the scanned hook");
        },
      })
      .parse(new Uint8Array(bytes), "thinkpython2.pdf");
    assert.equal(mixed, 0);
    assert.equal(parsed.pages.length, 244);
    assert.equal(parsed.pages.filter((page) => page.text.trim()).length, 243);
    assert.equal(parsed.pages[1].page, 2);
    assert.equal(parsed.pages[1].text, "");
    assert.equal(parsed.visualEmptyPages, undefined);
    const chars = parsed.pages.reduce((n, page) => n + page.text.length, 0);
    assert.equal(chars, 447616);

    async function mixedCalls(kinds) {
      let calls = 0;
      const result = await api
        .createPdfDocumentParser({
          loadPdfJs,
          onMixedPdf: async () => {
            calls += 1;
          },
        })
        .parse(kindedPdf(kinds), "kinded.pdf");
      return { calls, result };
    }
    const vacuumInsert = await mixedCalls(["text", "vacuum", "text"]);
    assert.equal(vacuumInsert.calls, 0);
    assert.equal(vacuumInsert.result.pages[1].text, "");
    const scanInsert = await mixedCalls(["text", "image", "text"]);
    assert.equal(scanInsert.calls, 1);
    assert.deepEqual(scanInsert.result.visualEmptyPages, [2]);
    const stroke = await mixedCalls(["text", "stroke", "text"]);
    assert.equal(stroke.calls, 1);
    const light = await mixedCalls(["text", "image"]);
    assert.equal(light.calls, 1);
    const majorityText = await mixedCalls([
      "text",
      "text",
      "text",
      "text",
      "text",
      "text",
      "text",
      "image",
    ]);
    assert.equal(majorityText.calls, 1);
  },
);
