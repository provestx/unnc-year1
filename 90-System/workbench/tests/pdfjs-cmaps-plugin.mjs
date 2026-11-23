import test from "node:test";
import assert from "node:assert/strict";
import { pdfjsCmapsPlugin } from "../build/pdfjs-cmaps-plugin.mjs";

test("Worker cmap plugin packs UniGB without fetching an origin", () => {
  const plugin = pdfjsCmapsPlugin();
  assert.equal(
    plugin.resolveId("./pdfjs-cmaps.ts"),
    "\0virtual:workbench-pdfjs-cmaps",
  );
  const source = plugin.load("\0virtual:workbench-pdfjs-cmaps");
  assert.match(source, /UniGB-UCS2-H/);
  assert.match(source, /Adobe-GB1-UCS2/);
  assert.equal(source.includes("http"), false);
});
