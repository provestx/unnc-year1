import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "intake-batch-plan-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  entryPoints: [path.join(app, "lib/intake/batch-planning.ts")],
  outfile: path.join(temp, "plan.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const { planSourceBatches } = await import(
  pathToFileURL(path.join(temp, "plan.mjs"))
);
const wire = (slices) =>
  JSON.stringify({
    model: "synthetic",
    messages: [{ role: "user", content: JSON.stringify({ source: slices }) }],
  });

test("batches preserve every original unit and UTF-16 offset within the final encoded envelope", () => {
  const pages = [
    { page: 1, unit: "page", text: '中"\\\n😀'.repeat(60) },
    { page: 2, unit: "page", text: "" },
    { page: 3, unit: "page", text: "end" },
  ];
  const batches = planSourceBatches(
    pages,
    { maxCharacters: 95, maxEncodedBytes: 650, maxBatches: 100 },
    wire,
  );
  assert.ok(batches.length > 1);
  for (const batch of batches) {
    assert.ok(Buffer.byteLength(wire(batch)) <= 650);
    assert.ok(batch.reduce((sum, slice) => sum + slice.text.length, 0) <= 95);
    for (const slice of batch) {
      const original = pages.find((page) => page.page === slice.page);
      assert.equal(slice.text, original.text.slice(slice.start, slice.end));
      assert.ok(!/[\uD800-\uDBFF]$/.test(slice.text));
      assert.ok(!/^[\uDC00-\uDFFF]/.test(slice.text));
    }
  }
  for (const page of pages) {
    const parts = batches.flat().filter((slice) => slice.page === page.page);
    assert.equal(parts.map((slice) => slice.text).join(""), page.text);
    assert.equal(parts[0].start, 0);
    assert.equal(parts.at(-1).end, page.text.length);
    for (let i = 1; i < parts.length; i++)
      assert.equal(parts[i].start, parts[i - 1].end);
  }
});

test("planner rejects impossible envelopes and never splits an emoji or exceeds the batch cap", () => {
  const page = [{ page: 1, text: "😀😀" }];
  assert.throws(
    () =>
      planSourceBatches(
        page,
        { maxCharacters: 1, maxEncodedBytes: 1000, maxBatches: 8 },
        wire,
      ),
    { code: "INVALID_INPUT" },
  );
  assert.throws(
    () =>
      planSourceBatches(
        page,
        { maxCharacters: 2, maxEncodedBytes: 1000, maxBatches: 1 },
        wire,
      ),
    { code: "INVALID_INPUT" },
  );
  assert.throws(
    () =>
      planSourceBatches(
        page,
        { maxCharacters: 10, maxEncodedBytes: 1, maxBatches: 8 },
        wire,
      ),
    { code: "INVALID_INPUT" },
  );
});
test("many empty units are retained with bounded envelope fanout", () => {
  const pages = Array.from({ length: 200 }, (_, index) => ({
    page: index + 1,
    text: "",
  }));
  const batches = planSourceBatches(
    pages,
    { maxCharacters: 1000, maxEncodedBytes: 200000, maxBatches: 5 },
    wire,
  );
  assert.deepEqual(
    batches.map((batch) => batch.length),
    [128, 72],
  );
  assert.deepEqual(
    batches.flat().map((slice) => slice.page),
    pages.map((page) => page.page),
  );
});

test("whole pages that fit each require only one exact-envelope serialization", () => {
  const pages = Array.from({ length: 100 }, (_, index) => ({
    page: index + 1,
    unit: "page",
    text: 'Synthetic source 中 "quoted" 😀. '.repeat(6),
  }));
  let calls = 0;
  const serialize = (slices) => {
    calls++;
    return wire(slices);
  };
  const batches = planSourceBatches(
    pages,
    { maxCharacters: 160000, maxEncodedBytes: 256000, maxBatches: 100 },
    serialize,
  );
  assert.equal(calls, 100);
  assert.equal(batches.length, 1);
  assert.deepEqual(
    batches[0].map(({ page, unit, start, end, text }) => ({
      page,
      unit,
      start,
      end,
      text,
    })),
    pages.map(({ page, unit, text }) => ({
      page,
      unit,
      start: 0,
      end: text.length,
      text,
    })),
  );
  assert.ok(Buffer.byteLength(wire(batches[0])) <= 256000);
});
