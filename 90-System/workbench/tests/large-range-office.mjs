import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Zip, ZipPassThrough, unzipSync, zipSync } from "fflate";
import { officeSample, SOURCE } from "./fixtures/stage2-dataset.mjs";
import { inspectLargeOfficeRanges } from "../cloud/intake/large-range-office.ts";
import {
  parseDocument,
  parseLargeOfficeRanges,
} from "../lib/intake/parsing.ts";

for (const kind of ["docx", "pptx"]) {
  test(`range Office preflight indexes large ${kind} without claiming integrity`, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "office-ranges-"));
    const file = path.join(dir, "fixture.zip"),
      fd = fs.openSync(file, "wx");
    try {
      const zip = new Zip((error, bytes) => {
        if (error) throw error;
        fs.writeSync(fd, bytes);
      });
      for (const [name, bytes] of Object.entries(
        unzipSync(officeSample(kind)),
      )) {
        const item = new ZipPassThrough(name);
        zip.add(item);
        item.push(bytes, true);
      }
      const media = new ZipPassThrough(
        `${kind === "docx" ? "word" : "ppt"}/media/synthetic.jpg`,
      );
      zip.add(media);
      const chunk = new Uint8Array(1024 * 1024).fill(42);
      for (let left = 99_990_000; left > 0; left -= chunk.length)
        media.push(
          chunk.subarray(0, Math.min(left, chunk.length)),
          left <= chunk.length,
        );
      zip.end();
      fs.closeSync(fd);
      const handle = await fs.promises.open(file, "r");
      try {
        let readBytes = 0;
        const source = {
          byteLength: fs.statSync(file).size,
          serverSha256: "a".repeat(64),
          async read(offset, length) {
            readBytes += length;
            const bytes = new Uint8Array(length);
            assert.equal(
              (await handle.read(bytes, 0, length, offset)).bytesRead,
              length,
            );
            return bytes;
          },
        };
        const result = await inspectLargeOfficeRanges(
          source,
          `source.${kind}`,
          new AbortController().signal,
        );
        assert.equal(result.fullIntegrityVerificationRequired, true);
        assert.ok(
          result.entries.some(
            (entry) =>
              entry.name ===
              (kind === "docx" ? "word/document.xml" : "ppt/slides/slide1.xml"),
          ),
        );
        assert.ok(readBytes < 100_000);
        const parsed = await parseLargeOfficeRanges(
          source,
          `source.${kind}`,
          new AbortController().signal,
        );
        assert.match(parsed.pages[0].text, new RegExp(SOURCE));
        assert.equal(parsed.cleanliness, "unverified");
        assert.ok(readBytes > 99_000_000);
        const image = result.entries.find((entry) =>
          entry.name.endsWith("synthetic.jpg"),
        );
        const rawHeader = new Uint8Array(30);
        await handle.read(rawHeader, 0, rawHeader.length, image.offset);
        const view = new DataView(rawHeader.buffer);
        const dataStart =
          image.offset +
          30 +
          view.getUint16(26, true) +
          view.getUint16(28, true);
        const writer = await fs.promises.open(file, "r+");
        try {
          await writer.write(Uint8Array.of(43), 0, 1, dataStart);
        } finally {
          await writer.close();
        }
        await assert.rejects(
          parseLargeOfficeRanges(
            source,
            `source.${kind}`,
            new AbortController().signal,
          ),
        );
      } finally {
        await handle.close();
      }
    } finally {
      try {
        fs.closeSync(fd);
      } catch {}
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}
test("range Office preflight rejects active content, decompression bombs and cancellation", async () => {
  const source = (bytes) => ({
    byteLength: bytes.length,
    serverSha256: "a".repeat(64),
    read: async (offset, length) => bytes.subarray(offset, offset + length),
  });
  const active = unzipSync(officeSample("docx"));
  active["word/vbaProject.bin"] = new Uint8Array([1]);
  await assert.rejects(
    inspectLargeOfficeRanges(
      source(zipSync(active)),
      "x.docx",
      new AbortController().signal,
    ),
  );
  const bomb = unzipSync(officeSample("docx"));
  bomb["word/media/bomb.png"] = new Uint8Array(2 * 1024 * 1024);
  await assert.rejects(
    inspectLargeOfficeRanges(
      source(zipSync(bomb, { level: 9 })),
      "x.docx",
      new AbortController().signal,
    ),
  );
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(
    inspectLargeOfficeRanges(
      source(officeSample("docx")),
      "x.docx",
      abort.signal,
    ),
  );
});
test("range Office extraction agrees with the existing parser for ordinary valid inputs", async () => {
  for (const kind of ["docx", "pptx"]) {
    const bytes = officeSample(kind),
      source = {
        byteLength: bytes.length,
        serverSha256: "a".repeat(64),
        read: async (offset, length) => bytes.subarray(offset, offset + length),
      };
    const actual = await parseLargeOfficeRanges(
      source,
      `fixture.${kind}`,
      new AbortController().signal,
    );
    const expected = await parseDocument(bytes, `fixture.${kind}`);
    assert.deepEqual(actual, expected);
  }
});
