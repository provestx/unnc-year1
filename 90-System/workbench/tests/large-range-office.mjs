import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Zip, ZipPassThrough, unzipSync, zipSync } from "fflate";
import { officeSample, SOURCE } from "./fixtures/stage2-dataset.mjs";
import { largeRangeApi } from "./fixtures/large-range-api.mjs";
const { inspectLargeOfficeRanges, parseDocument, parseLargeOfficeRanges } =
  await largeRangeApi();

test("range Office reads bounded single-disk ZIP64 and rejects forged locator", async () => {
  const original = Buffer.from(officeSample("docx")),
    eocd = original.length - 22;
  assert.equal(original.readUInt32LE(eocd), 0x06054b50);
  const directory = Buffer.alloc(56),
    locator = Buffer.alloc(20),
    end = Buffer.from(original.subarray(eocd));
  directory.writeUInt32LE(0x06064b50, 0);
  directory.writeBigUInt64LE(44n, 4);
  directory.writeUInt16LE(45, 12);
  directory.writeUInt16LE(45, 14);
  directory.writeBigUInt64LE(BigInt(original.readUInt16LE(eocd + 10)), 24);
  directory.writeBigUInt64LE(BigInt(original.readUInt16LE(eocd + 10)), 32);
  directory.writeBigUInt64LE(BigInt(original.readUInt32LE(eocd + 12)), 40);
  directory.writeBigUInt64LE(BigInt(original.readUInt32LE(eocd + 16)), 48);
  locator.writeUInt32LE(0x07064b50, 0);
  locator.writeBigUInt64LE(BigInt(eocd), 8);
  locator.writeUInt32LE(1, 16);
  end.writeUInt16LE(65535, 8);
  end.writeUInt16LE(65535, 10);
  end.writeUInt32LE(0xffffffff, 12);
  end.writeUInt32LE(0xffffffff, 16);
  const bytes = Buffer.concat([
    original.subarray(0, eocd),
    directory,
    locator,
    end,
  ]);
  const source = {
    byteLength: bytes.length,
    serverSha256: "a".repeat(64),
    async read(offset, length) {
      return bytes.subarray(offset, offset + length);
    },
  };
  const actual = await parseLargeOfficeRanges(
    source,
    "synthetic.docx",
    new AbortController().signal,
  );
  const expected = await parseDocument(original, "synthetic.docx");
  assert.deepEqual(actual.pages, expected.pages);
  bytes.writeUInt32LE(2, eocd + 56 + 16);
  await assert.rejects(
    parseLargeOfficeRanges(
      source,
      "synthetic.docx",
      new AbortController().signal,
    ),
  );
});

test("range Office verifies ZIP64 central entry sizes and offset", async () => {
  const original = Buffer.from(officeSample("docx")),
    eocd = original.length - 22,
    start = original.readUInt32LE(eocd + 16),
    records = [];
  let cursor = start,
    changed = false;
  while (cursor < eocd) {
    const n = original.readUInt16LE(cursor + 28),
      x = original.readUInt16LE(cursor + 30),
      c = original.readUInt16LE(cursor + 32),
      end = cursor + 46 + n + x + c;
    let record = Buffer.from(original.subarray(cursor, end));
    if (record.subarray(46, 46 + n).toString() === "word/document.xml") {
      const extra = Buffer.alloc(28);
      extra.writeUInt16LE(1, 0);
      extra.writeUInt16LE(24, 2);
      extra.writeBigUInt64LE(BigInt(record.readUInt32LE(24)), 4);
      extra.writeBigUInt64LE(BigInt(record.readUInt32LE(20)), 12);
      extra.writeBigUInt64LE(BigInt(record.readUInt32LE(42)), 20);
      record.writeUInt32LE(0xffffffff, 20);
      record.writeUInt32LE(0xffffffff, 24);
      record.writeUInt32LE(0xffffffff, 42);
      record.writeUInt16LE(x + 28, 30);
      record = Buffer.concat([
        record.subarray(0, 46 + n + x),
        extra,
        record.subarray(46 + n + x),
      ]);
      changed = true;
    }
    records.push(record);
    cursor = end;
  }
  assert.equal(changed, true);
  const tail = Buffer.from(original.subarray(eocd));
  tail.writeUInt32LE(original.readUInt32LE(eocd + 12) + 28, 12);
  const bytes = Buffer.concat([original.subarray(0, start), ...records, tail]);
  const source = {
    byteLength: bytes.length,
    serverSha256: "a".repeat(64),
    async read(offset, length) {
      return bytes.subarray(offset, offset + length);
    },
  };
  assert.deepEqual(
    (
      await parseLargeOfficeRanges(
        source,
        "x.docx",
        new AbortController().signal,
      )
    ).pages,
    (await parseDocument(original, "x.docx")).pages,
  );
  const nameAt = bytes.indexOf(Buffer.from("word/document.xml"), start);
  bytes.writeBigUInt64LE(999999n, nameAt + "word/document.xml".length + 4);
  await assert.rejects(
    parseLargeOfficeRanges(source, "x.docx", new AbortController().signal),
  );
});

test("range Office verifies ZIP64 local sizes even with a regular directory", async () => {
  const bytes = Buffer.from(
    "UEsDBBQAAAAIADBbYl2sbhJangAAANwAAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbF2PsQ7CMBBDf6XKitqrGBhQ24UdGPiBU3JtI5pLlBwF/p4EpA6Mlu1nubu9A6Xq5RZOvZpFwhEg6ZkcpsYH4uyMPjqULOMEAfUdJ4J92x5AexZiqaUw1NBdVorRGqquGOWMjnoFTx8NGK8fLiebTFPV6Vcry73CEBarUaxnWNn8bdZ+HK2mrV9oIXpNKVme3NJsjkPLu4KHoYPvqeEDUEsDBBQAAAAIADBbYl1LHr73hwAAAPAAAAALAAAAX3JlbHMvLnJlbHONzzsOAiEQBuCrEA6ws1pYGKCysTV7AQLDIy6PDBj19lJYrMbCcuaffH9GXHDVPZbcQqyNPdKam+Sh93oEaCZg0m0qFfNIXKGk+xjJQ9Xmqj3Cfp4PQFuDK7E12dlKTjvOlmfFf+TiXDR4KuaWMPcfBV8XQ9bksUt+L2TBvtfTYDkoAR8PqhdQSwMELQAAAAgAAAAhAN2ejMr//////////xEAFAB3b3JkL2RvY3VtZW50LnhtbAEAEACeAAAAAAAAAHsAAAAAAAAARc4xDsIwDAXQq1Q9AK4Q6hCF7GzMbCEJbaU6jmxXgdvTlIHlfdnWl2yriRQ2TFm7N65ZTL32s2oxABLmhF5OVFLeby9i9LqPPEEljoUpJJElT7jCeRhGQL/k3tlqnhQ/LUuDG+oet/t46YQ2DslC2zT5sBz+WvD/yH0BUEsBAhQDFAAAAAgAMFtiXaxuElqeAAAA3AAAABMAAAAAAAAAAAAAAIABAAAAAFtDb250ZW50X1R5cGVzXS54bWxQSwECFAMUAAAACAAwW2JdSx6+94cAAADwAAAACwAAAAAAAAAAAAAAgAHPAAAAX3JlbHMvLnJlbHNQSwECLQMtAAAACAAAACEA3Z6MynsAAACeAAAAEQAAAAAAAAAAAAAAgAF/AQAAd29yZC9kb2N1bWVudC54bWxQSwUGAAAAAAMAAwC5AAAAPQIAAAAA",
    "base64",
  );
  const source = {
    byteLength: bytes.length,
    serverSha256: "a".repeat(64),
    async read(offset, length) {
      return bytes.subarray(offset, offset + length);
    },
  };
  assert.equal(
    (
      await parseLargeOfficeRanges(
        source,
        "x.docx",
        new AbortController().signal,
      )
    ).pages[0].text,
    "ZIP64 source",
  );
  const nameAt = bytes.indexOf(Buffer.from("word/document.xml"));
  bytes[nameAt + "word/document.xml".length + 4] ^= 1;
  await assert.rejects(
    parseLargeOfficeRanges(source, "x.docx", new AbortController().signal),
  );
});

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
        let readBytes = 0,
          active = 0,
          peak = 0;
        const source = {
          byteLength: fs.statSync(file).size,
          serverSha256: "a".repeat(64),
          async read(offset, length) {
            assert.ok(length <= 1024 * 1024);
            peak = Math.max(peak, ++active);
            readBytes += length;
            const bytes = new Uint8Array(length);
            assert.equal(
              (await handle.read(bytes, 0, length, offset)).bytesRead,
              length,
            );
            active--;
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
        assert.ok(readBytes < 104_000_000);
        assert.equal(peak, 3);
        assert.equal(active, 0);
        const shortRead = {
          ...source,
          async read(offset, length) {
            const bytes = await source.read(offset, length);
            return offset === 1024 * 1024 ? bytes.subarray(1) : bytes;
          },
        };
        await assert.rejects(
          parseLargeOfficeRanges(
            shortRead,
            `source.${kind}`,
            new AbortController().signal,
          ),
          { code: "UNAVAILABLE" },
        );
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

test("many small PPTX images do not consume the retained XML budget and still require CRC validation", async () => {
  const parts = unzipSync(officeSample("pptx"));
  for (let i = 0; i < 22; i++) {
    parts[`ppt/media/image${i}.png`] = new Uint8Array(1024 * 1024).fill(i);
  }
  const bytes = Buffer.from(zipSync(parts, { level: 0 }));
  let reads = 0;
  const source = {
    byteLength: bytes.length,
    serverSha256: "a".repeat(64),
    async read(offset, length) {
      reads++;
      return bytes.subarray(offset, offset + length);
    },
  };
  const parse = () =>
    parseLargeOfficeRanges(source, "deck.pptx", new AbortController().signal);
  assert.match((await parse()).pages[0].text, new RegExp(SOURCE));
  assert.ok(reads < 40, `expected bounded read-ahead, got ${reads} reads`);
  const index = bytes.indexOf(Buffer.alloc(128, 21));
  assert.ok(index > 0);
  bytes[index] ^= 1;
  await assert.rejects(parse(), { code: "INVALID_INPUT" });
});
