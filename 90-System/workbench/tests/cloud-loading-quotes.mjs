import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import quotesPlugin, { parseQuotes } from "../build/quotes-plugin.mjs";

test("cloud builds retain the checked-in public quotes with an empty study root", (t) => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-quote-root-"));
  const before = process.env.STUDY_ROOT;
  t.after(() => {
    if (before === undefined) delete process.env.STUDY_ROOT;
    else process.env.STUDY_ROOT = before;
    fs.rmSync(empty, { recursive: true, force: true });
  });
  process.env.STUDY_ROOT = empty;
  // An unrelated private-root file must never replace public loading copy.
  fs.writeFileSync(path.join(empty, "金句.md"), "- SYNTHETIC_PRIVATE_MARKER\n");
  const expected = parseQuotes(
    fs.readFileSync(new URL("../../../金句.md", import.meta.url), "utf8"),
  );
  assert.ok(expected.length > 1, "The checked-in loading list is populated");
  const plugin = quotesPlugin();
  const watched = [];
  const output = plugin.load.call(
    { addWatchFile: (file) => watched.push(file) },
    plugin.resolveId("virtual:study-quotes"),
  );
  const actual = JSON.parse(
    output.slice("export default ".length).trim().slice(0, -1),
  );
  assert.deepEqual(actual, expected);
  assert.ok(!actual.includes("SYNTHETIC_PRIVATE_MARKER"));
  assert.equal(watched.length, 1);
  assert.notEqual(path.dirname(watched[0]), empty);
});
