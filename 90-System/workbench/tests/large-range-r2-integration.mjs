import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Miniflare, NoOpLog } from "miniflare";
import { officeSample } from "./fixtures/stage2-dataset.mjs";
import {
  R2LargeUploadStorage,
  isolatedLargeOriginalKey,
} from "../cloud/intake/large-upload-storage.ts";
import { verifiedLargeRangeSource } from "../cloud/intake/verified-large-range-source.ts";
import { inspectLargeOfficeRanges } from "../cloud/intake/large-range-office.ts";
import { withLargeRangeOfficeParser } from "../cloud/intake/large-range-office-parser.ts";
import { extractLargePdfRangeText } from "../cloud/intake/large-range-pdf.ts";
import { syntheticPdf } from "./fixtures/synthetic-large-pdf.mjs";

test("verified original cache reuses only the same owner, bytes and current immutable version", async () => {
  let bytes = Buffer.alloc(1024 * 1024, 42),
    version = "v1",
    gets = 0,
    heads = 0;
  const bucket = {
    async head() {
      heads++;
      return { size: bytes.length, version };
    },
    async get(_key, options) {
      gets++;
      const data = options?.range
        ? bytes.subarray(
            options.range.offset,
            options.range.offset + options.range.length,
          )
        : bytes;
      return {
        size: bytes.length,
        version,
        body: new ReadableStream({
          start(c) {
            c.enqueue(data);
            c.close();
          },
        }),
      };
    },
  };
  const original = {
    ownerId: randomUUID(),
    originalId: randomUUID(),
    byteLength: bytes.length,
    serverSha256: createHash("sha256").update(bytes).digest("hex"),
    isolated: true,
  };
  const storage = new R2LargeUploadStorage(bucket);
  assert.ok(await storage.verifyOriginal(original));
  assert.ok(await storage.verifyOriginal(original));
  assert.equal(gets, 1);
  assert.equal(heads, 1);
  version = "v2";
  assert.ok(await storage.verifyOriginal(original));
  assert.equal(gets, 2);
  const oldProof = await storage.verifyOriginal(original);
  version = "v3";
  bytes = Buffer.alloc(bytes.length, 43);
  assert.equal(await storage.verifyOriginal(original), null);
  await assert.rejects(storage.readOriginalRange(original, oldProof, 0, 2));
  assert.equal(
    await storage.verifyOriginal({ ...original, ownerId: randomUUID() }),
    null,
  );
  const fresh = new R2LargeUploadStorage(bucket);
  assert.equal(await fresh.verifyOriginal(original), null);
});

test("range Office candidate uses immutable owner-bound R2 proof and rejects substitution", async (t) => {
  const mf = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('synthetic')}}",
    compatibilityDate: "2026-05-15",
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    r2Buckets: ["ORIGINALS"],
    r2Persist: false,
    outboundService: () => {
      throw Error("network forbidden");
    },
  });
  t.after(() => mf.dispose());
  const bucket = await mf.getR2Bucket("ORIGINALS"),
    storage = new R2LargeUploadStorage(bucket),
    bytes = officeSample("docx");
  const original = {
    ownerId: randomUUID(),
    originalId: randomUUID(),
    byteLength: bytes.length,
    serverSha256: createHash("sha256").update(bytes).digest("hex"),
    isolated: true,
  };
  const key = isolatedLargeOriginalKey(original.ownerId, original.originalId);
  await bucket.put(key, bytes);
  const proof = await storage.verifyOriginal(original);
  assert.ok(proof);
  const source = verifiedLargeRangeSource(
    storage,
    original,
    proof,
    new AbortController().signal,
  );
  const result = await inspectLargeOfficeRanges(
    source,
    "fixture.docx",
    new AbortController().signal,
  );
  assert.equal(result.fullIntegrityVerificationRequired, true);
  const parser = withLargeRangeOfficeParser({
    async parse() {
      throw Error("unexpected whole-file parse");
    },
  });
  const parsedOffice = await parser.parseRange(source, "fixture.docx", {
    signal: new AbortController().signal,
    allowEmptyPdf: false,
  });
  assert.equal(parsedOffice.sourceUnit, "document");
  assert.ok(parsedOffice.pages[0].text.length > 0);
  const other = { ...original, ownerId: randomUUID() };
  const wrongOwner = verifiedLargeRangeSource(
    storage,
    other,
    proof,
    new AbortController().signal,
  );
  await assert.rejects(
    inspectLargeOfficeRanges(
      wrongOwner,
      "fixture.docx",
      new AbortController().signal,
    ),
  );
  await bucket.put(key, bytes);
  await assert.rejects(
    inspectLargeOfficeRanges(
      source,
      "fixture.docx",
      new AbortController().signal,
    ),
  );
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r2-range-pdf-"));
  try {
    const file = path.join(dir, "sample.pdf"),
      hash = syntheticPdf(file, 1_000_000);
    const pdf = {
      ownerId: original.ownerId,
      originalId: randomUUID(),
      byteLength: 1_000_000,
      serverSha256: hash,
      isolated: true,
    };
    await bucket.put(
      isolatedLargeOriginalKey(pdf.ownerId, pdf.originalId),
      fs.readFileSync(file),
    );
    const pdfProof = await storage.verifyOriginal(pdf);
    assert.ok(pdfProof);
    const pdfSource = verifiedLargeRangeSource(
      storage,
      pdf,
      pdfProof,
      new AbortController().signal,
    );
    const extracted = await extractLargePdfRangeText(
      pdfSource,
      "fixture.pdf",
      new AbortController().signal,
    );
    assert.match(extracted.document.pages[0].text, /Large synthetic sample/);
    assert.equal(extracted.visualVerificationRequired, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
