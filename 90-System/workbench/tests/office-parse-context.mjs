// Test-only instrumentation counts actual work; production has no metrics API.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { officeSample } from "./fixtures/stage2-dataset.mjs";
import { unzipSync, zipSync, strToU8 } from "fflate";
const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "office-context-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const entry = path.join(app, "lib/intake/parsing.ts");
await build({
  entryPoints: [entry],
  outfile: path.join(temp, "parser.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  external: ["pdfjs-dist/legacy/build/pdf.mjs"],
  plugins: [
    {
      name: "count-office-work",
      setup(b) {
        b.onLoad({ filter: /parsing\.ts$/ }, (args) => {
          if (args.path !== entry) return;
          let source = fs.readFileSync(args.path, "utf8");
          for (const [name, counter, anchor] of [
            ["unzipOffice", "unzip", "  const view = new DataView("],
            ["parseXml", "xml", "  const source = utf8.decode(bytes)"],
            [
              "relationships",
              "relationships",
              '  if (root.name !== "Relationships"',
            ],
          ]) {
            const start = source.indexOf(`function ${name}(`),
              insertion = source.indexOf(anchor, start);
            assert.ok(start >= 0 && insertion > start, `instrument ${name}`);
            source =
              source.slice(0, insertion) +
              `  __officeWork.${counter}++;\n` +
              source.slice(insertion);
          }
          return {
            contents:
              "export const __officeWork={unzip:0,xml:0,relationships:0};\n" +
              source,
            loader: "ts",
          };
        });
      },
    },
  ],
});
const parser = await import(pathToFileURL(path.join(temp, "parser.mjs")));
const reset = () =>
  Object.assign(parser.__officeWork, { unzip: 0, xml: 0, relationships: 0 });
const counts = () => ({ ...parser.__officeWork });
function parts(kind = "pptx", text = "Synthetic context A") {
  const value = unzipSync(officeSample(kind));
  const key = kind === "pptx" ? "ppt/slides/slide1.xml" : "word/document.xml";
  value[key] = strToU8(
    new TextDecoder()
      .decode(value[key])
      .replace(/(<(?:a|w):t>)[\s\S]*?(<\/(?:a|w):t>)/, `$1${text}$2`),
  );
  if (kind === "pptx") {
    value["ppt/slides/slide2.xml"] = strToU8(
      new TextDecoder().decode(value[key]).replace(text, text + " second"),
    );
    value["ppt/presentation.xml"] = strToU8(
      new TextDecoder()
        .decode(value["ppt/presentation.xml"])
        .replace(
          "</p:sldIdLst>",
          '<p:sldId id="101" r:id="second"/></p:sldIdLst>',
        ),
    );
    value["ppt/_rels/presentation.xml.rels"] = strToU8(
      new TextDecoder()
        .decode(value["ppt/_rels/presentation.xml.rels"])
        .replace(
          "</Relationships>",
          '<Relationship Id="second" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/></Relationships>',
        ),
    );
  }
  return value;
}
for (const [kind, expected] of [
  ["pptx", { unzip: 1, xml: 6, relationships: 2 }],
  ["docx", { unzip: 1, xml: 3, relationships: 1 }],
])
  test(`${kind}: quantify one parse invocation`, async () => {
    reset();
    const result = await parser.parseDocument(
      zipSync(parts(kind)),
      `same.${kind}`,
    );
    assert.equal(result.pages.length, kind === "pptx" ? 2 : 1);
    assert.deepEqual(counts(), expected);
    console.log(JSON.stringify({ kind, counts: counts() }));
  });

test("inspection and every parse call validate independently, including equal filenames and part names", async () => {
  const first = zipSync(parts("pptx", "First account document"));
  const secondParts = parts("pptx", "Second account document");
  const rel = "ppt/_rels/presentation.xml.rels";
  secondParts[rel] = strToU8(
    new TextDecoder()
      .decode(secondParts[rel])
      .replace("slides/slide1.xml", "slides/temporary.xml")
      .replace("slides/slide2.xml", "slides/slide1.xml")
      .replace("slides/temporary.xml", "slides/slide2.xml"),
  );
  reset();
  parser.inspectDocument(first, "same.pptx");
  assert.deepEqual(counts(), { unzip: 1, xml: 6, relationships: 2 });
  const [a, b] = await Promise.all([
    parser.parseDocument(first, "same.pptx"),
    parser.parseDocument(zipSync(secondParts), "same.pptx"),
  ]);
  assert.deepEqual(
    a.pages.map((p) => p.text),
    ["First account document", "First account document second"],
  );
  assert.deepEqual(
    b.pages.map((p) => p.text),
    ["Second account document second", "Second account document"],
  );
  assert.deepEqual(counts(), { unzip: 3, xml: 18, relationships: 6 });
});

test("a later invalid file and unused active part cannot reuse previous validation", async () => {
  const valid = parts();
  await parser.parseDocument(zipSync(valid), "same.pptx");
  const rel = "ppt/_rels/presentation.xml.rels";
  const invalid = {
    ...valid,
    [rel]: strToU8(
      new TextDecoder()
        .decode(valid[rel])
        .replace(
          'Target="slides/slide1.xml"',
          'Target="//outside.invalid/slide.xml" TargetMode="External"',
        ),
    ),
  };
  for (const { value, code } of [
    // The external required slide is ignored, so the package lacks its required
    // internal slide. It remains rejected without resolving that URL.
    { value: invalid, code: "INVALID_INPUT" },
    {
      value: {
        ...valid,
        "docProps/unused.xml": strToU8(
          '<w:instrText xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">INCLUDETEXT</w:instrText>',
        ),
      },
      code: "UNSAFE_OUTPUT",
    },
  ]) {
    await assert.rejects(parser.parseDocument(zipSync(value), "same.pptx"), {
      code,
    });
  }
  reset();
  const restored = await parser.parseDocument(
    zipSync(parts("docx", "Independent after rejection")),
    "same.docx",
  );
  assert.equal(restored.pages[0].text, "Independent after rejection");
  assert.deepEqual(counts(), { unzip: 1, xml: 3, relationships: 1 });
});

test("tree retention limits fall back to parsing without rejecting otherwise valid documents", async () => {
  for (const padding of [
    "<!--" + "x".repeat(270000) + "-->",
    "<w:p/>".repeat(4200),
  ]) {
    const value = parts("docx", "Unchanged large document");
    const key = "word/document.xml";
    value[key] = strToU8(
      new TextDecoder()
        .decode(value[key])
        .replace("</w:body>", padding + "</w:body>"),
    );
    reset();
    // Stored ZIP avoids a compression-ratio rejection unrelated to the cache.
    const output = await parser.parseDocument(
      zipSync(value, { level: 0 }),
      "large.docx",
    );
    assert.equal(output.pages[0].text, "Unchanged large document");
    assert.deepEqual(counts(), { unzip: 1, xml: 4, relationships: 1 });
  }
});
