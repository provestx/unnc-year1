import { PdfDocumentParser, type PdfJsAdapter } from "../../lib/intake/parsing";
import { IntakeError } from "../../lib/intake/errors";
import type { DocumentParser, ParsedDocument } from "./ports";

type VerifiedRangeSource = Parameters<
  NonNullable<DocumentParser["parseRange"]>
>[0];

// Candidate text extraction only. The caller must provide the existing
// owner-bound, immutable, hash-verified R2 reader. This result is not a visual
// proof and must not be routed into the normal automatic intake yet.
export async function extractLargePdfRangeText(
  source: VerifiedRangeSource,
  filename: string,
  signal: AbortSignal,
): Promise<{ document: ParsedDocument; visualVerificationRequired: true }> {
  if (
    !/\.pdf$/i.test(filename) ||
    !/^[a-f0-9]{64}$/.test(source.serverSha256) ||
    !Number.isSafeInteger(source.byteLength) ||
    source.byteLength < 1 ||
    source.byteLength > 100_000_000 ||
    typeof source.read !== "function"
  )
    throw new IntakeError("INVALID_INPUT", 422);
  let reads = 0,
    transferred = 0;
  const read = async (begin: number, end: number) => {
    if (
      signal.aborted ||
      !Number.isSafeInteger(begin) ||
      !Number.isSafeInteger(end) ||
      begin < 0 ||
      end <= begin ||
      end > source.byteLength ||
      end - begin > 1024 * 1024 ||
      ++reads > 4096 ||
      (transferred += end - begin) > 512 * 1024 * 1024
    )
      throw new IntakeError("UNAVAILABLE", 503, false);
    const bytes = await source.read(begin, end - begin);
    if (
      signal.aborted ||
      !(bytes instanceof Uint8Array) ||
      bytes.length !== end - begin
    )
      throw new IntakeError("UNAVAILABLE", 503, true);
    return bytes;
  };
  const prefix = await read(0, Math.min(65536, source.byteLength));
  if (new TextDecoder("ascii").decode(prefix.subarray(0, 5)) !== "%PDF-")
    throw new IntakeError("INVALID_INPUT", 415);
  // PDF.js' range transport does not authenticate the source; the caller's
  // immutable R2 proof is a prerequisite, not a client-provided hash.
  // @ts-expect-error pdfjs worker is a side-effect module without declarations.
  await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const range = new pdfjs.PDFDataRangeTransport(source.byteLength, null);
  let task: ReturnType<typeof pdfjs.getDocument> | undefined;
  let failRange: (error: IntakeError) => void = () => {};
  const rangeFailure = new Promise<never>((_, reject) => {
    failRange = reject;
  });
  range.requestDataRange = (begin: number, end: number) => {
    // PDF.js may coalesce adjacent missing chunks into a single request larger
    // than our authenticated R2 reader's 1 MiB per-read limit (for example,
    // a multi-megabyte scanned page). PDF.js requires one response for the
    // entire requested range, so assemble bounded storage reads into it.
    void (async () => {
      if (
        !Number.isSafeInteger(begin) ||
        !Number.isSafeInteger(end) ||
        begin < 0 ||
        end <= begin ||
        end > source.byteLength ||
        end - begin > 32 * 1024 * 1024
      )
        throw new IntakeError("UNAVAILABLE", 503, false);
      const result = new Uint8Array(end - begin);
      for (let offset = begin; offset < end; offset += 1024 * 1024) {
        const bytes = await read(offset, Math.min(end, offset + 1024 * 1024));
        result.set(bytes, offset - begin);
      }
      range.onDataRange(begin, result);
    })().catch(() => {
      failRange(new IntakeError("UNAVAILABLE", 503, true));
      void task?.destroy().catch(() => {});
    });
  };
  const cancel = () => {
    void task?.destroy().catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const adapter: PdfJsAdapter = {
      getDocument(options) {
        const { data: _prefix, ...settings } = options;
        task = pdfjs.getDocument({
          ...settings,
          range,
          rangeChunkSize: 65536,
          disableStream: true,
        });
        return task as unknown as ReturnType<PdfJsAdapter["getDocument"]>;
      },
    };
    const parser = new PdfDocumentParser({
      signal,
      allowEmptyPdf: true,
      loadPdfJs: async () => adapter,
    });
    const document = await Promise.race([
      parser.parse(prefix, filename),
      rangeFailure,
    ]);
    if (signal.aborted) throw new IntakeError("UNAVAILABLE", 503, true);
    return { document, visualVerificationRequired: true };
  } finally {
    signal.removeEventListener("abort", cancel);
    // PDF.js can leave destroy pending after a failed range response. Never
    // let cleanup prevent the bounded failure from returning to the queue.
    void task?.destroy().catch(() => {});
  }
}

// Only assemble alongside a trusted visual renderer. Text is not accepted as
// evidence that a PDF lacks diagrams, scans or other visual material.
export function withLargeRangePdfParser(base: DocumentParser): DocumentParser {
  return {
    parse: base.parse.bind(base),
    async parseRange(source, filename, options) {
      if (!/\.pdf$/i.test(filename)) {
        if (base.parseRange) return base.parseRange(source, filename, options);
        throw new IntakeError("INVALID_INPUT");
      }
      const result = await extractLargePdfRangeText(
        source,
        filename,
        options.signal,
      );
      if (result.visualVerificationRequired !== true)
        throw new IntakeError("UNAVAILABLE", 503);
      return {
        ...result.document,
        sourceUnit: "page",
        pages: result.document.pages.map((page) => ({
          ...page,
          unit: "page" as const,
        })),
      };
    },
  };
}
