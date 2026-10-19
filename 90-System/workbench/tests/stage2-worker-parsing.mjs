// Real PDF.js/Office parser inside bounded workerd. Synthetic data only here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startParserWorker } from "./fixtures/stage2-workerd.mjs";
import {
  textPdf,
  officeSample,
  screenshotPng,
} from "./fixtures/stage2-dataset.mjs";
import { zipSync, strToU8, unzipSync } from "fflate";
import {
  passivePdf,
  passivePdfCases,
  passwordPdf,
} from "./fixtures/pdf-passive-samples.mjs";

function officeFlags(input, extra) {
  const bytes = Uint8Array.from(input);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i + 46 < bytes.length; i++) {
    if (view.getUint32(i, true) !== 0x02014b50) continue;
    const local = view.getUint32(i + 42, true);
    view.setUint16(i + 8, view.getUint16(i + 8, true) | extra, true);
    view.setUint16(local + 6, view.getUint16(local + 6, true) | extra, true);
  }
  return bytes;
}

test("workerd accepts standard DEFLATE compression flags used by Office, while encryption/reserved flags stay rejected", async (t) => {
  const w = await startParserWorker(t);
  for (const flags of [2, 4, 6])
    assert.equal(
      (await w.parse(officeFlags(officeSample(), flags), "compression.docx"))
        .status,
      200,
    );
  for (const flags of [1, 16, 64, 4096])
    assert.equal(
      (await w.parse(officeFlags(officeSample(), flags), "unsupported.docx"))
        .status,
      422,
    );
});

test("workerd resolves root-relative OOXML parts without network, filesystem escape or external actions", async (t) => {
  const w = await startParserWorker(t);
  for (const kind of ["pptx", "docx"]) {
    const parts = unzipSync(officeSample(kind));
    for (const name of Object.keys(parts).filter((name) =>
      name.endsWith(".rels"),
    )) {
      let xml = new TextDecoder().decode(parts[name]);
      xml = xml.replace(
        /Target="([^"]+)"/g,
        (_, target) =>
          `Target="/${name === "_rels/.rels" ? target : "ppt/" + target}"`,
      );
      parts[name] = strToU8(xml);
    }
    parts["docProps/core.xml"] = strToU8(
      '<Properties xmlns="urn:synthetic-metadata"/>',
    );
    parts["_rels/.rels"] = strToU8(
      new TextDecoder()
        .decode(parts["_rels/.rels"])
        .replace(
          "</Relationships>",
          '<Relationship Id="properties" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="/docProps/core.xml"/></Relationships>',
        ),
    );
    const safe = await w.parse(zipSync(parts), `rooted.${kind}`);
    assert.equal(safe.status, 200, JSON.stringify(safe));
    assert.equal(safe.value.unitCount, 1);
    assert.equal(safe.value.textChars, 41);
  }
  const parts = unzipSync(officeSample("pptx"));
  const key = "ppt/_rels/presentation.xml.rels";
  const xml = new TextDecoder().decode(parts[key]);
  for (const target of [
    "//external.invalid/slide.xml",
    "/../ppt/slides/slide1.xml",
    "/ppt/../../ppt/slides/slide1.xml",
    "/ppt/%2e%2e/slides/slide1.xml",
  ]) {
    const result = await w.parse(
      zipSync({
        ...parts,
        [key]: strToU8(
          xml.replace('Target="slides/slide1.xml"', `Target="${target}"`),
        ),
      }),
      "blocked.pptx",
    );
    assert.equal(result.status, 422);
    assert.equal(result.value.code, "UNSAFE_OUTPUT");
  }
  const external = xml.replace(
    'Target="slides/slide1.xml"',
    'Target="/ppt/slides/slide1.xml" TargetMode="External"',
  );
  assert.equal(
    (
      await w.parse(
        zipSync({ ...parts, [key]: strToU8(external) }),
        "external.pptx",
      )
    ).value.code,
    "UNSAFE_OUTPUT",
  );
  assert.equal(w.metrics().resourceFailure, null);
});

test("unread Office metadata can reuse a namespace prefix; extracted main-part namespace shadowing still fails", async (t) => {
  const w = await startParserWorker(t);
  const parts = unzipSync(officeSample("pptx"));
  parts["customXml/item1.xml"] = strToU8(
    '<?mso-contentType?><p:properties xmlns:p="http://schemas.microsoft.com/office/2006/metadata/properties"><p:property>SYNTHETIC_METADATA_NOT_EXTRACTED</p:property></p:properties><?mso-contentType synthetic="inert"?>',
  );
  const safe = await w.parse(zipSync(parts), "metadata.pptx");
  assert.equal(safe.status, 200);
  assert.equal(safe.value.textChars, 41);
  const stylesheet = {
    ...parts,
    "customXml/item1.xml": strToU8(
      '<?xml-stylesheet href="https://synthetic.invalid/no-fetch"?><properties/>',
    ),
  };
  assert.equal(
    (await w.parse(zipSync(stylesheet), "stylesheet.pptx")).status,
    422,
  );
  const wrong = unzipSync(officeSample("pptx"));
  wrong["ppt/slides/slide1.xml"] = strToU8(
    new TextDecoder()
      .decode(wrong["ppt/slides/slide1.xml"])
      .replace(
        "http://schemas.openxmlformats.org/drawingml/2006/main",
        "https://synthetic.invalid/shadow",
      ),
  );
  assert.equal((await w.parse(zipSync(wrong), "shadow.pptx")).status, 422);
});

test("bounded workerd runs actual PDF/PPTX/DOCX parsers and refuses OCR without a real approved service", async (t) => {
  const w = await startParserWorker(t);
  for (const [filename, bytes, unit] of [
    ["synthetic.pdf", textPdf(), "page"],
    ["synthetic.pptx", officeSample("pptx"), "slide"],
    ["synthetic.docx", officeSample("docx"), "document"],
  ]) {
    const result = await w.parse(bytes, filename);
    assert.equal(result.status, 200, JSON.stringify(result));
    assert.equal(result.value.sourceUnit, unit);
    assert.equal(result.value.unitCount, 1);
    assert.ok(result.value.textChars > 0);
    assert.equal(result.value.cleanliness, "unverified");
    assert.equal("text" in result.value, false);
  }
  const screenshot = await w.parse(screenshotPng(), "synthetic.png");
  assert.equal(screenshot.status, 503);
  assert.equal(screenshot.value.code, "MODEL_DISABLED");
  assert.equal(w.metrics().resourceFailure, null);
  assert.ok(w.metrics().peakRssBytes < 256 * 1024 * 1024);
});

test("workerd enforces byte/text/page/ZIP limits, unsafe content denial and recovery after a refused input", async (t) => {
  const w = await startParserWorker(t);
  const cases = [
    [new Uint8Array(20 * 1024 * 1024 + 1), "large.pdf", {}, 413],
    [textPdf(), "bounded.pdf", { maxTextChars: 8 }, 413],
    [textPdf(), "bounded.pdf", { maxPages: 2001 }, 422],
    [officeSample(), "bounded.docx", { maxZipExpandedBytes: 64 }, 413],
    [
      zipSync({ "word/document.xml": strToU8("x".repeat(1024 * 1024)) }),
      "bomb.docx",
      {},
      413,
    ],
  ];
  for (const [bytes, name, limits, status] of cases) {
    const result = await w.parse(bytes, name, limits);
    assert.equal(result.status, status, JSON.stringify({ name, result }));
    assert.ok(["INVALID_INPUT", "UNSAFE_OUTPUT"].includes(result.value.code));
  }
  const recovered = await w.parse(textPdf(), "safe.pdf");
  assert.equal(recovered.status, 200);
  assert.equal(w.metrics().resourceFailure, null);
});

test("workerd passively reads PDF actions, attachments, forms and textbook examples without execution or outbound reads", async (t) => {
  const w = await startParserWorker(t);
  for (const [name, options] of passivePdfCases) {
    const result = await w.parse(passivePdf(options), name);
    assert.equal(result.status, 200, JSON.stringify({ name, result }));
    assert.ok(result.value.textChars > 0);
    assert.equal(result.value.executionMarker, false);
    assert.equal(result.value.outboundRequests, 0);
  }
  const locked = await w.parse(passwordPdf, "locked.pdf");
  assert.equal(locked.status, 422);
  assert.equal(locked.value.code, "PDF_PASSWORD_REQUIRED");
});

test("local process watchdog terminates an over-budget process and keeps the next worker independent", async (t) => {
  const w = await startParserWorker(t);
  w.restrictRss(1);
  await new Promise((resolve) =>
    w.child.exitCode !== null || w.child.signalCode !== null
      ? resolve()
      : w.child.once("exit", resolve),
  );
  assert.equal(w.metrics().resourceFailure, "RSS_LIMIT");
  const replacement = await startParserWorker(t);
  assert.equal((await replacement.parse(textPdf(), "fresh.pdf")).status, 200);
});
