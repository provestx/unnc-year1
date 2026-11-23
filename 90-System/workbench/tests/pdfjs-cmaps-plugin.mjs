import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { pdfjsCmapsPlugin } from "../build/pdfjs-cmaps-plugin.mjs";

const app = path.resolve(import.meta.dirname, "..");
const require = createRequire(path.join(app, "package.json"));
const licensePath = require.resolve("pdfjs-dist/cmaps/LICENSE");
const license = fs.readFileSync(licensePath, "utf8");

test("Worker cmap plugin inlines Adobe CMap LICENSE with packed UniGB bytes", async () => {
  const plugin = pdfjsCmapsPlugin();
  assert.equal(
    plugin.resolveId("./pdfjs-cmaps.ts"),
    "\0virtual:workbench-pdfjs-cmaps",
  );
  const source = plugin.load("\0virtual:workbench-pdfjs-cmaps");
  assert.match(source, /UniGB-UCS2-H/);
  assert.match(source, /Adobe-GB1-UCS2/);
  assert.equal(source.includes("http"), false);
  assert.match(source, /export const adobeCmapLicense=/);
  assert.match(source, /adobeCmapLicense\.charCodeAt/);
  assert.equal(source.includes("Adobe Systems Incorporated"), true);
  assert.equal(source.includes("Redistributions in binary form"), true);
  assert.equal(source.includes(JSON.stringify(license)), true);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "packed-cmaps-"));
  const file = path.join(dir, "packed-cmaps.mjs");
  fs.writeFileSync(file, source);
  const packed = await import(pathToFileURL(file).href);
  assert.equal(packed.adobeCmapLicense, license);
  const bytes = await packed.readPackedCMap("UniGB-UCS2-H");
  assert.ok(bytes instanceof Uint8Array);
  assert.ok(bytes.byteLength > 100);
  fs.rmSync(dir, { recursive: true, force: true });
});
