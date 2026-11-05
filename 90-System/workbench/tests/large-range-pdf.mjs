import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { syntheticPdf } from "./fixtures/synthetic-large-pdf.mjs";
import { largeRangeApi } from "./fixtures/large-range-api.mjs";
const { extractLargePdfRangeText } = await largeRangeApi();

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
