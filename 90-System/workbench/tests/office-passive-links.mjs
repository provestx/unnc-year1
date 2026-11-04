// Synthetic boundary tests; original-file acceptance is recorded separately.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { zipSync, unzipSync, strToU8 } from "fflate";
import { officeSample } from "./fixtures/stage2-dataset.mjs";
import { startParserWorker } from "./fixtures/stage2-workerd.mjs";

const app = path.resolve(import.meta.dirname, ".."),
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "office-passive-links-")),
  require = createRequire(path.join(app, "package.json")),
  { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  );
test.after(() => fs.rmSync(temp, { recursive: true, force: true }));
await build({
  entryPoints: [path.join(app, "lib/intake/parsing.ts")],
  outfile: path.join(temp, "parser.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  external: ["pdfjs-dist/legacy/build/pdf.mjs"],
});
const parser = await import(pathToFileURL(path.join(temp, "parser.mjs")));
const relNs = "http://schemas.openxmlformats.org/package/2006/relationships",
  officeRelNs =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
  strictRelNs = "http://purl.oclc.org/ooxml/officeDocument/relationships";
const escape = (value) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
function linked(
  kind,
  target,
  {
    type = officeRelNs + "/hyperlink",
    mode = "External",
    id = "passive",
    extra = "",
  } = {},
) {
  const parts = unzipSync(officeSample(kind));
  const part = kind === "pptx" ? "ppt/slides/slide1.xml" : "word/document.xml";
  const relPart =
    kind === "pptx"
      ? "ppt/slides/_rels/slide1.xml.rels"
      : "word/_rels/document.xml.rels";
  let xml = new TextDecoder().decode(parts[part]);
  // Real hyperlink markup points at the ignored relationship. Its visible
  // text is unchanged; no relationship target becomes extracted text or HTML.
  if (kind === "pptx")
    xml = xml.replace(
      "<a:r>",
      `<a:r><a:rPr><a:hlinkClick xmlns:r="${officeRelNs}" r:id="passive"/></a:rPr>`,
    );
  else
    xml = xml
      .replace(
        "<w:r>",
        `<w:hyperlink xmlns:r="${officeRelNs}" r:id="passive"><w:r>`,
      )
      .replace("</w:r>", "</w:r></w:hyperlink>");
  parts[part] = strToU8(xml);
  parts[relPart] = strToU8(
    `<Relationships xmlns="${relNs}"><Relationship Id="${id}" Type="${type}"${target === undefined ? "" : ` Target="${escape(target)}"`}${mode == null ? "" : ` TargetMode="${mode}"`}/>${extra}</Relationships>`,
  );
  return zipSync(parts);
}

test("PPTX/DOCX hyperlinks are opaque passive metadata: schemes, empty targets and local anchors never fetch or execute", async (t) => {
  const network = t.mock.method(globalThis, "fetch", async () => {
    throw Error("Unexpected Office link egress");
  });
  globalThis.__officeLinkExecuted = false;
  t.after(() => {
    delete globalThis.__officeLinkExecuted;
  });
  for (const kind of ["pptx", "docx"]) {
    const baseline = await parser.parseDocument(
      officeSample(kind),
      "base." + kind,
    );
    for (const target of [
      "https://passive.invalid/LINK_TARGET?x=1&y=2#section",
      "http://passive.invalid/LINK_TARGET",
      "mailto:synthetic@example.invalid?subject=LINK_TARGET",
      "ftp://passive.invalid/LINK_TARGET",
      "tel:+000000000",
      "urn:synthetic:LINK_TARGET",
      "javascript:globalThis.__officeLinkExecuted=true",
      "data:text/html,<script>globalThis.__officeLinkExecuted=true</script>",
      "file:///LINK_TARGET",
      "\\\\passive.invalid\\LINK_TARGET",
      "//passive.invalid/LINK_TARGET",
      "../LINK_TARGET#bookmark",
      "#bookmark",
      "",
      undefined,
    ]) {
      const bytes = linked(kind, target);
      assert.equal(
        parser.inspectDocument(bytes, "linked." + kind).mediaType,
        baseline.mediaType,
      );
      const parsed = await parser.parseDocument(bytes, "linked." + kind);
      assert.deepEqual(parsed.pages, baseline.pages, `${kind}: ${target}`);
      assert.doesNotMatch(
        JSON.stringify(parsed.pages),
        /LINK_TARGET|__officeLinkExecuted/,
      );
    }
    for (const options of [
      { mode: "Internal" },
      { mode: null },
      { type: strictRelNs + "/hyperlink" },
    ])
      assert.deepEqual(
        (
          await parser.parseDocument(
            linked(kind, "#bookmark", options),
            "anchor." + kind,
          )
        ).pages,
        baseline.pages,
      );
    const anchor = unzipSync(linked(kind, "#bookmark"));
    const part =
      kind === "pptx" ? "ppt/slides/slide1.xml" : "word/document.xml";
    delete anchor[
      kind === "pptx"
        ? "ppt/slides/_rels/slide1.xml.rels"
        : "word/_rels/document.xml.rels"
    ];
    anchor[part] = strToU8(
      new TextDecoder()
        .decode(anchor[part])
        .replace(
          'r:id="passive"',
          kind === "pptx"
            ? 'action="ppaction://hlinksldjump"'
            : 'w:anchor="bookmark"',
        ),
    );
    assert.deepEqual(
      (await parser.parseDocument(zipSync(anchor), "local-anchor." + kind))
        .pages,
      baseline.pages,
    );
  }
  assert.equal(network.mock.calls.length, 0);
  assert.equal(globalThis.__officeLinkExecuted, false);
});

test("ignored external references never replace required internal parts; active types and duplicate IDs remain denied", async (t) => {
  const network = t.mock.method(globalThis, "fetch", async () => {
    throw Error("Unexpected passive-resource request");
  });
  for (const kind of ["pptx", "docx"]) {
    const baseline = await parser.parseDocument(
      officeSample(kind),
      "base." + kind,
    );
    for (const type of [
      officeRelNs + "/image",
      officeRelNs + "/slide",
      "https://spoof.invalid/hyperlink",
    ])
      assert.deepEqual(
        (
          await parser.parseDocument(
            linked(kind, "https://passive.invalid/resource", { type }),
            "passive." + kind,
          )
        ).pages,
        baseline.pages,
      );
  }
  for (const kind of ["pptx", "docx"]) {
    const baseline = await parser.parseDocument(
      officeSample(kind),
      "base." + kind,
    );
    const omitted = await parser.parseDocument(
      linked(kind, "https://passive.invalid/resource", {
        type: officeRelNs + "/oleObject",
      }),
      "ole." + kind,
    );
    assert.deepEqual(omitted.pages, baseline.pages);
    assert.ok(omitted.warnings.includes("嵌入对象未提取，请对照原件。"));
    for (const type of ["attachedTemplate", "activeX"])
      await assert.rejects(
        parser.parseDocument(
          linked(kind, "https://passive.invalid/resource", {
            type: officeRelNs + "/" + type,
          }),
          "resource." + kind,
        ),
        { code: "UNSAFE_OUTPUT" },
      );
  }
  for (const duplicateType of ["hyperlink", "image"])
    await assert.rejects(
      parser.parseDocument(
        linked("docx", "", {
          extra: `<Relationship Id="passive" Type="${officeRelNs}/${duplicateType}" Target="document.xml"/>`,
        }),
        "duplicate.docx",
      ),
      { code: "INVALID_INPUT" },
    );
  await assert.rejects(
    parser.parseDocument(linked("docx", "", { id: "" }), "missing-id.docx"),
    { code: "INVALID_INPUT" },
  );
  const parts = unzipSync(officeSample("pptx"));
  const rel = "ppt/_rels/presentation.xml.rels";
  parts[rel] = strToU8(
    new TextDecoder()
      .decode(parts[rel])
      .replace(officeRelNs + "/slide", officeRelNs + "/hyperlink"),
  );
  await assert.rejects(
    parser.parseDocument(zipSync(parts), "spoof-slide.pptx"),
    { code: "INVALID_INPUT" },
  );
  assert.equal(network.mock.calls.length, 0);
});

test("an external Word settings template is ignored without network access", async (t) => {
  const network = t.mock.method(globalThis, "fetch", async () => {
    throw Error("unexpected external template fetch");
  });
  const parts = unzipSync(officeSample("docx"));
  parts["word/settings.xml"] = strToU8(
    `<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${officeRelNs}"><w:attachedTemplate r:id="template"/></w:settings>`,
  );
  parts["word/_rels/document.xml.rels"] = strToU8(
    `<Relationships xmlns="${relNs}"><Relationship Id="settings" Type="${officeRelNs}/settings" Target="settings.xml"/></Relationships>`,
  );
  parts["[Content_Types].xml"] = strToU8(
    new TextDecoder()
      .decode(parts["[Content_Types].xml"])
      .replace(
        "</Types>",
        '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/></Types>',
      ),
  );
  parts["word/_rels/settings.xml.rels"] = strToU8(
    `<Relationships xmlns="${relNs}"><Relationship Id="template" Type="${officeRelNs}/attachedTemplate" Target="https://private.invalid/template.dotx" TargetMode="External"/></Relationships>`,
  );
  const expected = await parser.parseDocument(
    officeSample("docx"),
    "base.docx",
  );
  const actual = await parser.parseDocument(zipSync(parts), "template.docx");
  assert.deepEqual(actual.pages, expected.pages);
  parts["word/_rels/settings.xml.rels"] = strToU8(
    `<Relationships xmlns="${relNs}"><Relationship Id="template" Type="${officeRelNs}/attachedTemplate" Target="template.dotx"/></Relationships>`,
  );
  await assert.rejects(parser.parseDocument(zipSync(parts), "template.docx"), {
    code: "UNSAFE_OUTPUT",
  });
  assert.equal(network.mock.calls.length, 0);
});

test("equivalent OOXML prefixes preserve extracted text and namespace checks", async () => {
  for (const kind of ["docx", "pptx"]) {
    const bytes = officeSample(kind);
    const baseline = await parser.parseDocument(bytes, `base.${kind}`);
    const parts = unzipSync(bytes);
    const decoder = new TextDecoder();
    parts["[Content_Types].xml"] = strToU8(
      decoder
        .decode(parts["[Content_Types].xml"])
        .replace("<Types xmlns=", "<t:Types xmlns:t=")
        .replaceAll("<Override ", "<t:Override ")
        .replaceAll("<Default ", "<t:Default ")
        .replace("</Types>", "</t:Types>"),
    );
    for (const name of Object.keys(parts)) {
      if (name.endsWith(".rels")) {
        const xml = decoder
          .decode(parts[name])
          .replace("<Relationships xmlns=", "<r:Relationships xmlns:r=")
          .replaceAll("<Relationship ", "<r:Relationship ")
          .replace("</Relationships>", "</r:Relationships>");
        parts[name] = strToU8(xml);
      } else if (
        name === "word/document.xml" ||
        name === "ppt/presentation.xml" ||
        /^ppt\/slides\/slide\d+\.xml$/.test(name)
      ) {
        const xml = decoder
          .decode(parts[name])
          .replace(/(<\/?|\s)w:/g, "$1z:")
          .replaceAll("xmlns:w=", "xmlns:z=")
          .replace(/(<\/?|\s)p:/g, "$1s:")
          .replaceAll("xmlns:p=", "xmlns:s=")
          .replace(/(<\/?|\s)a:/g, "$1d:")
          .replaceAll("xmlns:a=", "xmlns:d=")
          .replace(/(<\/?|\s)r:/g, "$1q:")
          .replaceAll("xmlns:r=", "xmlns:q=");
        parts[name] = strToU8(xml);
      }
    }
    assert.deepEqual(
      (await parser.parseDocument(zipSync(parts), `prefix.${kind}`)).pages,
      baseline.pages,
    );
    const main = kind === "docx" ? "word/document.xml" : "ppt/presentation.xml";
    const text = decoder.decode(parts[main]);
    const valid =
      kind === "docx"
        ? "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
        : "http://schemas.openxmlformats.org/presentationml/2006/main";
    parts[main] = strToU8(
      text.replace(valid, "https://spoof.invalid/namespace"),
    );
    await assert.rejects(
      parser.parseDocument(zipSync(parts), `spoof.${kind}`),
      { code: "INVALID_INPUT" },
    );
  }
});

test("Strict OOXML namespaces retain text extraction and active-field denial", async () => {
  const mapping = [
    [
      "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
      "http://purl.oclc.org/ooxml/wordprocessingml/main",
    ],
    [
      "http://schemas.openxmlformats.org/presentationml/2006/main",
      "http://purl.oclc.org/ooxml/presentationml/main",
    ],
    [
      "http://schemas.openxmlformats.org/drawingml/2006/main",
      "http://purl.oclc.org/ooxml/drawingml/main",
    ],
    [
      "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
      "http://purl.oclc.org/ooxml/officeDocument/relationships",
    ],
  ];
  for (const kind of ["docx", "pptx"]) {
    const bytes = officeSample(kind);
    const expected = await parser.parseDocument(bytes, `base.${kind}`);
    const parts = unzipSync(bytes);
    const decoder = new TextDecoder();
    for (const name of Object.keys(parts).filter((name) =>
      /\.(xml|rels)$/.test(name),
    )) {
      let xml = decoder.decode(parts[name]);
      for (const [from, to] of mapping) xml = xml.replaceAll(from, to);
      parts[name] = strToU8(xml);
    }
    assert.deepEqual(
      (await parser.parseDocument(zipSync(parts), `strict.${kind}`)).pages,
      expected.pages,
    );
    if (kind === "docx") {
      const xml = decoder.decode(parts["word/document.xml"]);
      parts["word/document.xml"] = strToU8(
        xml.replace(
          "<w:p>",
          "<w:p><w:instrText>INCLUDETEXT file:///secret</w:instrText>",
        ),
      );
      await assert.rejects(
        parser.parseDocument(zipSync(parts), "strict.docx"),
        { code: "UNSAFE_OUTPUT" },
      );
    }
  }
});

test("native workerd ignores passive Office resources with no outbound access and recovers after active-resource refusal", async (t) => {
  const worker = await startParserWorker(t);
  for (const kind of ["pptx", "docx"]) {
    const baseline = await worker.parse(officeSample(kind), "base." + kind);
    assert.equal(baseline.status, 200);
    for (const target of [
      "https://passive.invalid/LINK_TARGET",
      "mailto:synthetic@example.invalid",
      "#bookmark",
      "",
      "javascript:globalThis.__pdfExecuted=true",
    ]) {
      const result = await worker.parse(linked(kind, target), "linked." + kind);
      assert.equal(result.status, 200, JSON.stringify(result));
      assert.equal(result.value.textChars, baseline.value.textChars);
      assert.equal(result.value.outboundRequests, 0);
      assert.equal(result.value.executionMarker, false);
    }
    const resource = await worker.parse(
      linked(kind, "https://passive.invalid/resource", {
        type: officeRelNs + "/image",
      }),
      "resource." + kind,
    );
    assert.equal(resource.status, 200);
    assert.equal(resource.value.textChars, baseline.value.textChars);
    assert.equal(resource.value.outboundRequests, 0);
    assert.equal(resource.value.executionMarker, false);
    const active = await worker.parse(
      linked(kind, "https://passive.invalid/resource", {
        type: officeRelNs + "/attachedTemplate",
      }),
      "active." + kind,
    );
    assert.equal(active.status, 422);
    assert.equal(
      (await worker.parse(linked(kind, ""), "recovered." + kind)).status,
      200,
    );
  }
  assert.equal(worker.metrics().resourceFailure, null);
});
