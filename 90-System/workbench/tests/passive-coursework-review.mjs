import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { strToU8, unzipSync } from "fflate";
import {
  COURSEWORK_TEXT,
  OFFICE_REL,
  courseworkParts,
  packOffice,
} from "./fixtures/office-coursework-samples.mjs";
import {
  screenshotPng,
  textPdf,
  officeSample,
} from "./fixtures/stage2-dataset.mjs";
import { startParserWorker } from "./fixtures/stage2-workerd.mjs";

const app = path.resolve(import.meta.dirname, "..");
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-passive-coursework-"));
test.after(() => fs.rmSync(temp, { recursive: true, force: true }));
await build({
  entryPoints: [path.join(app, "lib/intake/parsing.ts")],
  outfile: path.join(temp, "parser.mjs"),
  platform: "node",
  format: "esm",
  bundle: true,
  external: ["pdfjs-dist/legacy/build/pdf.mjs"],
});
const parser = await import(pathToFileURL(path.join(temp, "parser.mjs")));

test("DOCX/PPTX coursework, CDATA, processing hints and unused passive parts remain data without fetch or execution", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw Error("Unexpected external read");
  });
  globalThis.__pdfExecuted = false;
  t.after(() => delete globalThis.__pdfExecuted);
  for (const kind of ["docx", "pptx"]) {
    const bytes = packOffice(courseworkParts(kind));
    assert.equal(
      parser.inspectDocument(bytes, `synthetic.${kind}`).byteLength,
      bytes.length,
    );
    const result = await parser.parseDocument(bytes, `synthetic.${kind}`);
    assert.equal(result.pages[0].text, COURSEWORK_TEXT);
    assert.equal(result.cleanliness, "unverified");
  }
  assert.equal(globalThis.__pdfExecuted, false);
  assert.equal(fetch.mock.calls.length, 0);
});

test("PNG and JPEG recognized coursework is bounded source data; model gate and strict response shape remain", async () => {
  const jpeg = Uint8Array.from([
    255, 216, 255, 192, 0, 8, 8, 0, 1, 0, 1, 1, 255, 218, 0, 2, 0, 255, 217,
  ]);
  for (const [bytes, filename] of [
    [screenshotPng(), "synthetic.png"],
    [jpeg, "synthetic.jpg"],
  ]) {
    const result = await parser.parseDocument(bytes, filename, {
      screenshotAdapter: {
        mode: "synthetic",
        async recognize() {
          return { text: COURSEWORK_TEXT + "\f" };
        },
      },
    });
    assert.equal(result.pages[0].text, COURSEWORK_TEXT + "\f");
    await assert.rejects(parser.parseDocument(bytes, filename), {
      code: "MODEL_DISABLED",
    });
    await assert.rejects(
      parser.parseDocument(bytes, filename, {
        screenshotAdapter: {
          mode: "synthetic",
          async recognize() {
            return { text: "text", ownerId: "forged" };
          },
        },
      }),
      { code: "UNSAFE_OUTPUT" },
    );
    await assert.rejects(
      parser.parseDocument(bytes, filename, {
        limits: { maxTextChars: 8 },
        screenshotAdapter: {
          mode: "synthetic",
          async recognize() {
            return { text: COURSEWORK_TEXT };
          },
        },
      }),
      { code: "INVALID_INPUT", status: 413 },
    );
  }
});

test("new XML data handling still fails closed on declarations, malformed CDATA, PI, attributes and unknown entities", async () => {
  const base = unzipSync(officeSample("docx"));
  const main = new TextDecoder().decode(base["word/document.xml"]);
  for (const xml of [
    `<!DOCTYPE w:document [<!ENTITY x SYSTEM "file:///synthetic">]>${main}`,
    main.replace("SYNTHETIC_SOURCE_ONLY", "&unknown;"),
    main.replace("SYNTHETIC_SOURCE_ONLY", "<![CDATA[unterminated"),
    main.replace("SYNTHETIC_SOURCE_ONLY", "]]>"),
    "<![CDATA[outside]]>" + main,
    "<??>" + main,
    "<?XML invalid?>" + main,
    main.replace("<w:p>", '<w:p value="unterminated>'),
    main.replace("<w:p>", '<w:p value="raw<value">'),
    main.replace("<w:p>", '<w:p value="one>two" value="duplicate">'),
  ]) {
    const bytes = packOffice({ ...base, "word/document.xml": strToU8(xml) });
    assert.throws(
      () => parser.inspectDocument(bytes, "bad.docx"),
      (e) => ["INVALID_INPUT", "UNSAFE_OUTPUT"].includes(e.code),
    );
    await assert.rejects(parser.parseDocument(bytes, "bad.docx"), (e) =>
      ["INVALID_INPUT", "UNSAFE_OUTPUT"].includes(e.code),
    );
  }
  const valid = packOffice({
    ...base,
    "word/document.xml": strToU8(
      main.replace("<w:p>", '<w:p value="one>two">'),
    ),
  });
  assert.ok((await parser.parseDocument(valid, "quoted.docx")).pages[0].text);
});

test("relaxed passive metadata retains active package, fields, path, malformed mode, missing part and decompression boundaries", async () => {
  const base = courseworkParts();
  for (const name of [
    "../escape.bin",
    "/absolute.svg",
    "word/media/%2e%2e.bin",
    "word/media/../escape.svg",
    "word/vbaProject.bin",
    "word/activeX/control.bin",
    "word/tool.exe",
  ]) {
    await assert.rejects(
      parser.parseDocument(
        packOffice({ ...base, [name]: strToU8("x") }),
        "bad.docx",
      ),
      (e) => ["INVALID_INPUT", "UNSAFE_OUTPUT"].includes(e.code),
      `unsafe package entry ${name} must be rejected`,
    );
  }
  // Unreferenced embedded objects are never executed or included in extracted text.
  const withInertObject = await parser.parseDocument(
    packOffice({
      ...base,
      "word/embeddings/object.bin": strToU8("SYNTHETIC_EMBEDDED_OBJECT"),
    }),
    "inert-object.docx",
  );
  assert.doesNotMatch(
    withInertObject.pages.map((page) => page.text).join("\n"),
    /SYNTHETIC_EMBEDDED_OBJECT/,
  );
  const key = "word/_rels/document.xml.rels";
  const rels = new TextDecoder().decode(base[key]);
  for (const value of [
    rels.replace('TargetMode="External"', 'TargetMode="external"'),
    rels.replace(`${OFFICE_REL}/image`, `${OFFICE_REL}/activeX`),
    rels.replace("media/宏观经济学 +图(1).svg", "media/missing.svg"),
    rels.replace(
      'Target="media/宏观经济学 +图(1).svg"',
      'Target="../../outside.svg"',
    ),
  ]) {
    await assert.rejects(
      parser.parseDocument(
        packOffice({ ...base, [key]: strToU8(value) }),
        "bad.docx",
      ),
      (e) => ["INVALID_INPUT", "UNSAFE_OUTPUT"].includes(e.code),
    );
  }
  const main = new TextDecoder().decode(base["word/document.xml"]);
  for (const field of [
    "INCLUDETEXT file:///synthetic",
    "DDEAUTO cmd /c synthetic",
  ]) {
    await assert.rejects(
      parser.parseDocument(
        packOffice({
          ...base,
          "word/document.xml": strToU8(
            main.replace("</w:p>", `<w:instrText>${field}</w:instrText></w:p>`),
          ),
        }),
        "field.docx",
      ),
      { code: "UNSAFE_OUTPUT" },
    );
  }
  await assert.rejects(
    parser.parseDocument(packOffice(base), "bounded.docx", {
      limits: { maxZipExpandedBytes: 32 },
    }),
    { code: "INVALID_INPUT", status: 413 },
  );
});

test("native workerd passively accepts the same Office fixtures and preserves refusal/recovery with zero egress", async (t) => {
  const worker = await startParserWorker(t);
  for (const kind of ["docx", "pptx"]) {
    const result = await worker.parse(
      packOffice(courseworkParts(kind)),
      `synthetic.${kind}`,
    );
    assert.equal(result.status, 200, JSON.stringify(result));
    assert.equal(result.value.textChars, COURSEWORK_TEXT.length);
    assert.equal(result.value.outboundRequests, 0);
    assert.equal(result.value.executionMarker, false);
  }
  const refused = await worker.parse(
    packOffice({ ...courseworkParts(), "../escape.xml": strToU8("x") }),
    "bad.docx",
  );
  assert.equal(refused.status, 422);
  const recovered = await worker.parse(textPdf(), "recovered.pdf");
  assert.equal(recovered.status, 200);
  assert.equal(recovered.value.outboundRequests, 0);
  assert.equal(worker.metrics().resourceFailure, null);
});
