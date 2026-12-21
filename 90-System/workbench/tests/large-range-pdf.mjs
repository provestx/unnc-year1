import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  mixedPdfPages,
  syntheticPdf,
} from "./fixtures/synthetic-large-pdf.mjs";
import { largeRangeApi } from "./fixtures/large-range-api.mjs";
const { extractLargePdfRangeText, closeLargePdfRangeSession } =
  await largeRangeApi();

function syntheticLargeImagePdf(imageSize) {
  // A real scan contains a large image object, unlike a PDF padded by an
  // unrelated embedded file. PDF.js coalesces its missing chunks when it
  // scans the page content, exceeding the R2 reader's one-read limit.
  const image = "!".repeat(imageSize) + "~>";
  const content = "q 100 0 0 100 20 20 cm /Im0 Do Q\n";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${content.length} >>\nstream\n${content}endstream`,
    `<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter [/ASCII85Decode /DCTDecode] /Length ${image.length} >>\nstream\n${image}\nendstream`,
  ];
  let body = "%PDF-1.4\n";
  const offsets = [0];
  for (const [i, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(body));
    body += `${i + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = Buffer.byteLength(body);
  body += `xref\n0 6\n0000000000 65535 f \n${offsets
    .slice(1)
    .map((n) => `${String(n).padStart(10, "0")} 00000 n \n`)
    .join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, "ascii");
}

test("range PDF handles a multi-megabyte scanned page with bounded R2 reads", async () => {
  const pdf = syntheticLargeImagePdf(5 * 1024 * 1024);
  let reads = 0,
    maxRead = 0;
  const result = await extractLargePdfRangeText(
    {
      byteLength: pdf.length,
      serverSha256: "a".repeat(64),
      async read(offset, length) {
        reads++;
        maxRead = Math.max(maxRead, length);
        return new Uint8Array(pdf.subarray(offset, offset + length));
      },
    },
    "scan.pdf",
    new AbortController().signal,
  );
  assert.equal(result.document.pages.length, 1);
  assert.ok(reads > 3);
  assert.ok(maxRead <= 1024 * 1024);
  let failureReads = 0;
  await assert.rejects(
    extractLargePdfRangeText(
      {
        byteLength: pdf.length,
        serverSha256: "a".repeat(64),
        async read(offset, length) {
          if (++failureReads === 3) throw new Error("private storage details");
          return new Uint8Array(pdf.subarray(offset, offset + length));
        },
      },
      "scan.pdf",
      AbortSignal.timeout(5000),
    ),
    (error) =>
      error.code === "UNAVAILABLE" &&
      error.failureReason === "parser_range" &&
      !error.message.includes("private"),
  );
  const readsAtFailure = failureReads;
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(
    failureReads,
    readsAtFailure,
    "failure must cancel queued reads",
  );
});

test("scanned pages across 32 MiB use a shared bounded read pool", async () => {
  let active = 0,
    maxActive = 0,
    maxBytes = 0,
    totalReads = 0;
  const source = (pdf) => ({
    byteLength: pdf.length,
    serverSha256: "a".repeat(64),
    async read(offset, length) {
      active++;
      totalReads++;
      maxActive = Math.max(maxActive, active);
      maxBytes = Math.max(maxBytes, length);
      try {
        await new Promise((resolve) => setTimeout(resolve, 2));
        return new Uint8Array(pdf.subarray(offset, offset + length));
      } finally {
        active--;
      }
    },
  });
  const results = await Promise.all([
    extractLargePdfRangeText(
      source(syntheticLargeImagePdf(32 * 1024 * 1024)),
      "a.pdf",
      new AbortController().signal,
    ),
    extractLargePdfRangeText(
      source(syntheticLargeImagePdf(34 * 1024 * 1024)),
      "b.pdf",
      new AbortController().signal,
    ),
  ]);
  assert.deepEqual(
    results.map((result) => result.document.pages.length),
    [1, 1],
  );
  assert.ok(totalReads > 64);
  assert.ok(maxBytes <= 1024 * 1024);
  assert.ok(maxActive <= 4);
  assert.equal(active, 0);
});

test("external cancellation racing a failed range read is not classified as storage failure", async () => {
  const pdf = syntheticLargeImagePdf(5 * 1024 * 1024);
  const controller = new AbortController();
  let reads = 0;
  await assert.rejects(
    extractLargePdfRangeText(
      {
        byteLength: pdf.length,
        serverSha256: "a".repeat(64),
        async read(offset, length) {
          if (++reads === 3) {
            controller.abort();
            throw new Error("private storage details");
          }
          return new Uint8Array(pdf.subarray(offset, offset + length));
        },
      },
      "scan.pdf",
      controller.signal,
    ),
    (error) =>
      error.code === "UNAVAILABLE" &&
      error.failureReason === undefined &&
      !error.message.includes("private"),
  );
});

for (const scanned of [false, true]) {
  test(`range PDF candidate preserves ${scanned ? "scan incompleteness" : "text"} for 100 MB fixture`, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "large-range-pdf-"));
    const file = path.join(dir, "file.pdf");
    let f;
    try {
      const hash = syntheticPdf(file, 100_000_000, false, scanned);
      f = await fs.promises.open(file, "r");
      let bytesRead = 0;
      const result = await extractLargePdfRangeText(
        {
          byteLength: 100_000_000,
          serverSha256: hash,
          async read(offset, length) {
            bytesRead += length;
            const bytes = new Uint8Array(length);
            const value = await f.read(bytes, 0, length, offset);
            assert.equal(value.bytesRead, length);
            return bytes;
          },
        },
        "synthetic.pdf",
        new AbortController().signal,
      );
      assert.equal(result.visualVerificationRequired, true);
      assert.equal(result.document.pages.length, 1);
      if (scanned) assert.equal(result.document.pages[0].text, "");
      else
        assert.match(result.document.pages[0].text, /Large synthetic sample/);
      assert.ok(bytesRead < 2_000_000);
    } finally {
      await f?.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}
test("range PDF candidate rejects invalid sources and cancellation", async () => {
  const source = {
    byteLength: 20,
    serverSha256: "a".repeat(64),
    read: async () => new Uint8Array(1),
  };
  await assert.rejects(
    extractLargePdfRangeText(source, "x.pdf", new AbortController().signal),
  );
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(extractLargePdfRangeText(source, "x.pdf", abort.signal));
  await assert.rejects(
    extractLargePdfRangeText(
      { ...source, serverSha256: "invalid" },
      "x.pdf",
      new AbortController().signal,
    ),
  );
});

test("PDF.js transfer preserves the header across consecutive parse windows", async (t) => {
  const bytes = mixedPdfPages(9, 256 * 1024);
  let headerReads = 0;
  const source = {
    byteLength: bytes.length,
    serverSha256: "a".repeat(64),
    async read(offset, length) {
      if (offset === 0) headerReads++;
      return new Uint8Array(bytes.subarray(offset, offset + length));
    },
  };
  t.after(() => closeLargePdfRangeSession(source));
  const signal = new AbortController().signal;
  const parse = (first, last) =>
    extractLargePdfRangeText(source, "windows.pdf", signal, { first, last });
  assert.equal((await parse(1, 8)).document.pages.length, 8);
  const last = await parse(9, 9);
  assert.equal(last.document.pages.length, 1);
  assert.match(last.document.pages[0].text, /Synthetic source text/);
  assert.equal(headerReads, 1);
});
