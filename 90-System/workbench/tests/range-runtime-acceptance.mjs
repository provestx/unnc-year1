import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("browser-generated 100 MB fixture is a mixed two-page PDF", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "range-runtime-pdf-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const req = createRequire(path.resolve("package.json"));
  const { build } = createRequire(req.resolve("wrangler/package.json"))(
    "esbuild",
  );
  const file = path.join(dir, "entry.mjs");
  await build({
    entryPoints: ["lib/intake/range-runtime-acceptance.ts"],
    outfile: file,
    bundle: true,
    platform: "node",
    format: "esm",
  });
  const { syntheticMixedPdf } = await import(pathToFileURL(file));
  const source = syntheticMixedPdf();
  assert.equal(source.size, 100_000_000);
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({
    data: new Uint8Array(await source.arrayBuffer()),
    disableFontFace: true,
  });
  const document = await task.promise;
  assert.equal(document.numPages, 2);
  assert.match(
    (await (await document.getPage(1)).getTextContent()).items
      .map((item) => item.str ?? "")
      .join(" "),
    /Synthetic source text/,
  );
  assert.ok(
    (await (await document.getPage(2)).getOperatorList()).fnArray.includes(
      pdfjs.OPS.paintImageXObject,
    ),
  );
  await task.destroy();
});
