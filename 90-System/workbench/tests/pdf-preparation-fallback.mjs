import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-preparation-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents:
      'export {preparePdfUploadOrOriginal,selectPreparedPdfImages,fitPreparedPdfImages} from "./lib/intake/pdf-upload.ts"; export {IntakeClientError} from "./lib/intake/client.ts";',
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "pdf.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  external: [
    "pdfjs-dist/legacy/build/pdf.mjs",
    "pdfjs-dist/legacy/build/pdf.worker.mjs",
  ],
});
const {
  fitPreparedPdfImages,
  preparePdfUploadOrOriginal,
  selectPreparedPdfImages,
  IntakeClientError,
} = await import(pathToFileURL(path.join(temp, "pdf.mjs")));

test("unavailable browser PDF preparation falls back to the original and keeps that mode on retry", async () => {
  const file = new File(["synthetic"], "source.pdf");
  let calls = 0;
  const unavailable = async () => {
    calls++;
    throw new IntakeClientError("UNAVAILABLE", true, null, "pdf_preparation");
  };
  assert.deepEqual(await preparePdfUploadOrOriginal(file, false, unavailable), {
    images: [],
    originalOnly: true,
  });
  assert.deepEqual(await preparePdfUploadOrOriginal(file, true, unavailable), {
    images: [],
    originalOnly: true,
  });
  assert.equal(calls, 1);
  const limited = new IntakeClientError(
    "INVALID_INPUT",
    false,
    null,
    "pdf_resource_limit",
  );
  assert.deepEqual(
    await preparePdfUploadOrOriginal(file, false, async () => {
      throw limited;
    }),
    { images: [], originalOnly: true },
  );
  await assert.rejects(
    preparePdfUploadOrOriginal(
      new File(["x"], "source.docx"),
      false,
      async () => {
        throw limited;
      },
    ),
    (error) => error === limited,
  );
  const malformed = new IntakeClientError(
    "INVALID_INPUT",
    false,
    null,
    "pdf_read",
  );
  await assert.rejects(
    preparePdfUploadOrOriginal(file, false, async () => {
      throw malformed;
    }),
    (error) => error === malformed,
  );
});

test("derived images use bounded JPEG alternatives only when needed to fit the original", () => {
  const blob = (size, type) => new Blob([new Uint8Array(size)], { type });
  const pages = [
    { png: blob(400_000, "image/png"), jpeg: blob(100_000, "image/jpeg") },
    { png: blob(300_000, "image/png"), jpeg: blob(200_000, "image/jpeg") },
  ];
  const fits = selectPreparedPdfImages(20 * 1024 * 1024 - 1500, pages);
  assert.deepEqual(
    fits.map((file) => file.type),
    ["image/jpeg", "image/png"],
  );
  assert.ok(
    fits.reduce((sum, file) => sum + file.size, 0) <= 512 * 1024 + 1500,
  );
  assert.deepEqual(
    selectPreparedPdfImages(100, pages).map((file) => file.type),
    ["image/png", "image/png"],
  );
  assert.throws(
    () =>
      selectPreparedPdfImages(
        20 * 1024 * 1024 - 100,
        pages.map(({ png }) => ({ png, jpeg: null })),
      ),
    {
      code: "INVALID_INPUT",
    },
  );
});

test("archived OCR page images use a per-page budget and prefer JPEG", () => {
  const blob = (size, type) => new Blob([new Uint8Array(size)], { type });
  const page = [
    {
      png: blob(3_500_000, "image/png"),
      jpeg: blob(900_000, "image/jpeg"),
    },
  ];
  const chosen = selectPreparedPdfImages(143_000, page, 1, true, true);
  assert.equal(chosen.length, 1);
  assert.equal(chosen[0].type, "image/jpeg");
  assert.equal(chosen[0].size, 900_000);
  assert.throws(
    () =>
      selectPreparedPdfImages(
        143_000,
        [{ png: blob(5_000_000, "image/png"), jpeg: null }],
        1,
        true,
        true,
      ),
    { code: "INVALID_INPUT", status: 413 },
  );
});

test("separate continuation pages keep their own budget without enlarging the first upload", () => {
  const size = 20 * 1024 * 1024 - 1;
  const pages = [
    {
      png: new Blob([new Uint8Array(700000)], { type: "image/png" }),
      jpeg: null,
    },
  ];
  assert.throws(() => selectPreparedPdfImages(size, pages, 1), { status: 413 });
  assert.equal(selectPreparedPdfImages(size, pages, 9, true)[0].size, 700000);
  const tooLargeForPair = [
    {
      png: new Blob([new Uint8Array(3000000)], { type: "image/png" }),
      jpeg: null,
    },
  ];
  assert.throws(
    () => selectPreparedPdfImages(100000000, tooLargeForPair, 1, true, true),
    { status: 413 },
  );
});
test("90 MB PDF image preparation retains the existing combined byte boundary", () => {
  const available = Math.min(8 * 1024 * 1024, 100 * 1024 * 1024 - 90_000_000);
  const page = (size) =>
    [Math.floor(size / 2), Math.ceil(size / 2)].map((bytes) => ({
      png: new Blob([new Uint8Array(bytes)], { type: "image/png" }),
      jpeg: null,
    }));
  assert.equal(
    selectPreparedPdfImages(90_000_000, page(available), 1, true).reduce(
      (sum, file) => sum + file.size,
      0,
    ),
    available,
  );
  assert.throws(
    () => selectPreparedPdfImages(90_000_000, page(available + 1), 1, true),
    { code: "INVALID_INPUT" },
  );
});

test("large prepared pages retry at bounded smaller dimensions under the same byte limit", async () => {
  const calls = [];
  const blobs = (size) => [
    {
      png: new Blob([new Uint8Array(size)], { type: "image/png" }),
      jpeg: null,
    },
  ];
  const signal = new AbortController().signal;
  const files = await fitPreparedPdfImages(
    20 * 1024 * 1024 - 500,
    async (dimension) => {
      calls.push(dimension);
      return blobs(dimension === 1440 ? 600_000 : 400_000);
    },
    signal,
  );
  assert.deepEqual(calls, [1440, 1152]);
  assert.equal(files[0].size, 400_000);
  const later = await fitPreparedPdfImages(
    100,
    async () => blobs(100),
    signal,
    9,
  );
  assert.equal(later[0].name, "page-9.png");
  await assert.rejects(
    fitPreparedPdfImages(
      20 * 1024 * 1024 - 1,
      async () => blobs(512 * 1024 + 2),
      signal,
    ),
    { code: "INVALID_INPUT", status: 413 },
  );
});

test("exactly 20 MiB ordinary PDF has only a 512 KiB derived-image allowance", async () => {
  const size = 20 * 1024 * 1024,
    budget = 512 * 1024,
    signal = new AbortController().signal;
  const page = (bytes) => [
    {
      png: new Blob([new Uint8Array(bytes)], { type: "image/png" }),
      jpeg: null,
    },
  ];
  assert.equal(
    (await fitPreparedPdfImages(size, async () => page(budget), signal))[0]
      .size,
    budget,
  );
  await assert.rejects(
    fitPreparedPdfImages(size, async () => page(budget + 1), signal),
    { code: "INVALID_INPUT", status: 413 },
  );
  await assert.rejects(
    fitPreparedPdfImages(size + 1, async () => page(1), signal),
    { code: "INVALID_INPUT", status: 413 },
  );
  assert.equal(
    selectPreparedPdfImages(size - 1, page(budget + 1))[0].size,
    budget + 1,
  );
});

test("stored PDFs retain their historical 100 MB reading limit without increasing the ordinary or derived upload budget", async () => {
  const pages = [
    { png: new Blob(["page"], { type: "image/png" }), jpeg: null },
  ];
  const signal = new AbortController().signal;
  for (const size of [90_000_001, 100_000_000]) {
    assert.throws(() => selectPreparedPdfImages(size, pages), {
      code: "INVALID_INPUT",
    });
    const rendered = await fitPreparedPdfImages(
      size,
      async () => pages,
      signal,
      3,
      true,
      true,
    );
    assert.equal(rendered[0].name, "page-3.png");
    assert.equal(rendered[0].size, 4);
  }
  await assert.rejects(
    fitPreparedPdfImages(100_000_001, async () => pages, signal, 3, true, true),
    { code: "INVALID_INPUT" },
  );
});
