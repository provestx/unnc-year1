import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { rangePdfAssetsPlugin } from "../build/range-pdf-assets-plugin.mjs";

test("build embeds the installed PDF engine with verified exact bytes", async (t) => {
  const plugin = rangePdfAssetsPlugin(),
    id = plugin.resolveId("virtual:workbench-range-pdf-assets");
  assert.ok(id);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-built-pdf-assets-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "engine.mjs");
  fs.writeFileSync(file, plugin.load(id));
  const { builtRangePdfAssets } = await import(pathToFileURL(file));
  const assets = builtRangePdfAssets(),
    require = createRequire(import.meta.url);
  for (const [key, name] of [
    ["pdfModule", "pdfjs-dist/legacy/build/pdf.mjs"],
    ["pdfWorker", "pdfjs-dist/legacy/build/pdf.worker.mjs"],
  ]) {
    const original = fs.readFileSync(require.resolve(name));
    assert.deepEqual(Buffer.from(assets[key]), original);
    assert.equal(
      assets[key + "Sha256"],
      createHash("sha256").update(original).digest("hex"),
    );
  }
});
