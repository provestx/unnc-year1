import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { unzipSync, zipSync } from "fflate";
import { officeSample, SOURCE } from "./fixtures/stage2-dataset.mjs";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "large-office-candidate-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  entryPoints: [path.join(app, "lib/intake/parsing.ts")],
  outfile: path.join(temp, "parser.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const { parseDocument, parseLargeOfficeForContainer } = await import(
  pathToFileURL(path.join(temp, "parser.mjs"))
);

for (const kind of ["docx", "pptx"])
  test(`isolated Office candidate bounds and extracts synthetic large ${kind}`, async () => {
    const target = process.env.LARGE_OFFICE_TEST_BYTES
      ? Number(process.env.LARGE_OFFICE_TEST_BYTES)
      : 25_000_000;
    assert.ok(
      Number.isSafeInteger(target) &&
        target > 20 * 1024 * 1024 &&
        target <= 100_000_000,
    );
    const parts = unzipSync(officeSample(kind)),
      prefix = kind === "docx" ? "word" : "ppt";
    const chunk = new Uint8Array(Math.min(target, 19_000_000)).fill(31);
    let lastName = "";
    for (let n = 0, left = target - 10_000; left > 0; n++) {
      const length = Math.min(left, chunk.length);
      lastName = `${prefix}/media/synthetic-${n}.jpg`;
      parts[lastName] = chunk.subarray(0, length);
      left -= length;
    }
    let archive = zipSync(parts, { level: 0 });
    const lastSize = parts[lastName].length + target - archive.length;
    assert.ok(lastSize > 0 && lastSize <= 20 * 1024 * 1024);
    parts[lastName] = new Uint8Array(lastSize).fill(31);
    archive = zipSync(parts, { level: 0 });
    assert.equal(archive.length, target);
    await assert.rejects(parseDocument(archive, `synthetic.${kind}`), {
      code: "INVALID_INPUT",
      status: 413,
    });
    await assert.rejects(
      parseDocument(archive, `synthetic.${kind}`, {
        limits: { maxBytes: 100_000_000 },
      }),
      { code: "INVALID_INPUT" },
    );
    const parsed = await parseLargeOfficeForContainer(
      archive,
      `synthetic.${kind}`,
    );
    assert.equal(parsed.unitKind, kind === "docx" ? "document" : "slide");
    assert.ok(parsed.pages[0].text.includes(SOURCE));
    await assert.rejects(
      parseLargeOfficeForContainer(archive, "synthetic.pdf"),
      { code: "INVALID_INPUT" },
    );
  });

test("isolated Office candidate rejects active content and compressed expansion attacks", async () => {
  const macro = unzipSync(officeSample("docx"));
  macro["word/vbaProject.bin"] = new Uint8Array([1]);
  await assert.rejects(
    parseLargeOfficeForContainer(zipSync(macro), "synthetic.docx"),
  );
  const bomb = unzipSync(officeSample("docx"));
  bomb["word/media/bomb.png"] = new Uint8Array(2 * 1024 * 1024);
  await assert.rejects(
    parseLargeOfficeForContainer(zipSync(bomb, { level: 9 }), "synthetic.docx"),
  );
  await assert.rejects(
    parseLargeOfficeForContainer(new Uint8Array(100_000_001), "synthetic.docx"),
    { code: "INVALID_INPUT" },
  );
});

test("isolated Office parser bounds and discards one large passive media entry", async () => {
  const target = process.env.LARGE_OFFICE_TEST_BYTES
    ? Number(process.env.LARGE_OFFICE_TEST_BYTES)
    : 25_000_000;
  assert.ok(
    Number.isSafeInteger(target) &&
      target > 20 * 1024 * 1024 &&
      target <= 100_000_000,
  );
  const entries = unzipSync(officeSample("docx"));
  entries["word/media/synthetic.jpg"] = new Uint8Array(target - 10_000).fill(
    31,
  );
  let archive = zipSync(entries, { level: 0 });
  entries["word/media/synthetic.jpg"] = new Uint8Array(
    entries["word/media/synthetic.jpg"].length + target - archive.length,
  ).fill(31);
  archive = zipSync(entries, { level: 0 });
  assert.equal(archive.length, target);
  const parsed = await parseLargeOfficeForContainer(archive, "synthetic.docx");
  assert.ok(parsed.pages[0].text.includes(SOURCE));
  await assert.rejects(parseDocument(archive, "synthetic.docx"), {
    code: "INVALID_INPUT",
    status: 413,
  });
});
