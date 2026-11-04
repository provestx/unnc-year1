import { IntakeError } from "../../lib/intake/errors";
import { bytesHash, requestHash } from "../../lib/intake/primitives";
import type { IntakeRecord } from "./ports";
import {
  largeOriginalIsolation,
  R2LargeUploadStorage,
} from "./large-upload-storage";
import { withLargePdfParser } from "./large-pdf-parser";

// Re-render only a verified owner-bound original and require exact persisted
// image hashes before a model request can be prepared or recovered.
export async function resolveLargePdfVisual(
  record: IntakeRecord,
  bucket: R2Bucket,
  fetcher: { fetch(request: Request): Promise<Response> },
  signal: AbortSignal,
) {
  const denied = () => {
    throw new IntakeError("FORBIDDEN", 403);
  };
  const document = record.status.document,
    metadata = record.images;
  if (
    record.derivedLargePdfVisual !== true ||
    document?.mediaType !== "application/pdf" ||
    document.sourceUnit !== "page" ||
    !Array.isArray(metadata) ||
    metadata.length !== document.visualPageCount ||
    metadata.length !== document.unitCount ||
    metadata.length < 1 ||
    metadata.length > 8 ||
    record.pages.length !== metadata.length ||
    record.original.ownerId !== record.ownerId
  )
    return denied();
  const isolated = largeOriginalIsolation(record.original);
  const expectedKey = `original/${isolated.isolated ? "large/" : ""}${record.ownerId}/${record.original.originalId}`;
  if (record.original.privateStorageKey !== expectedKey) return denied();
  if (record.byteLength <= 20 * 1024 * 1024 && !isolated.isolated)
    return denied();
  const large = new R2LargeUploadStorage(bucket),
    original = {
      ownerId: record.ownerId,
      originalId: record.original.originalId,
      byteLength: record.byteLength,
      serverSha256: record.original.serverSha256,
      ...isolated,
    };
  const proof = await large.verifyOriginal(original, signal);
  if (!proof) return denied();
  const source = {
    byteLength: original.byteLength,
    serverSha256: original.serverSha256,
    read: (offset: number, length: number) =>
      large.readOriginalRange(original, proof, offset, length, signal),
  };
  const parser = withLargePdfParser(
    {
      async parse() {
        throw new IntakeError("UNAVAILABLE", 503);
      },
    },
    fetcher,
  );
  const rendered = await parser.parseRange!(source, record.filename, {
    signal,
    allowEmptyPdf: true,
  });
  if (
    !rendered.derivedVisualPages ||
    rendered.derivedVisualPages.length !== metadata.length ||
    rendered.pages.length !== record.pages.length ||
    rendered.pages.some(
      (page, index) =>
        page.page !== record.pages[index].page || page.text.trim(),
    )
  )
    return denied();
  const images = await Promise.all(
    rendered.derivedVisualPages.map(async (page, index) => {
      const expected = metadata[index];
      if (
        !expected ||
        page.page !== index + 1 ||
        page.mediaType !== expected.mediaType ||
        page.bytes.length !== expected.byteLength ||
        (await bytesHash(page.bytes)) !== expected.sha256
      )
        return denied();
      return { bytes: page.bytes, mediaType: page.mediaType };
    }),
  );
  return { images, imagesSha256: await requestHash(metadata) };
}
