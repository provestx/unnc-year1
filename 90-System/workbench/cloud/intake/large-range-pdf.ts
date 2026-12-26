import {
  PdfDocumentParser,
  markIsolatedLargePdfParserOptions,
  type PdfJsAdapter,
} from "../../lib/intake/parsing";
import { IntakeError } from "../../lib/intake/errors";
import type { DocumentParser, ParsedDocument } from "./ports";
import { boundedRangeRead } from "./range-read-pool";

type VerifiedRangeSource = Parameters<
  NonNullable<DocumentParser["parseRange"]>
>[0];

type RangeSession = {
  source: VerifiedRangeSource;
  signal: AbortSignal;
  parse(
    pageRange: { first: number; last: number } | undefined,
    signal: AbortSignal,
  ): Promise<ParsedDocument>;
  close(): void;
};

const sessions = new WeakMap<VerifiedRangeSource, RangeSession>();

function attachSession(source: VerifiedRangeSource, session: RangeSession) {
  sessions.set(source, session);
}

export function closeLargePdfRangeSession(source: VerifiedRangeSource) {
  sessions.get(source)?.close();
}

async function createRangeSession(
  source: VerifiedRangeSource,
  filename: string,
  signal: AbortSignal,
): Promise<RangeSession> {
  if (
    !/\.pdf$/i.test(filename) ||
    !/^[a-f0-9]{64}$/.test(source.serverSha256) ||
    !Number.isSafeInteger(source.byteLength) ||
    source.byteLength < 1 ||
    source.byteLength > 100_000_000 ||
    typeof source.read !== "function"
  )
    throw new IntakeError("INVALID_INPUT", 422);
  const localAbort = new AbortController(),
    combined = AbortSignal.any([signal, localAbort.signal]);
  const RANGE_CHUNK_BYTES = 65_536;
  const MAX_CACHED_RANGES = 32;
  const rangeCache = new Map<string, Uint8Array>();
  let reads = 0,
    transferred = 0;
  const read = async (begin: number, end: number) => {
    if (
      combined.aborted ||
      !Number.isSafeInteger(begin) ||
      !Number.isSafeInteger(end) ||
      begin < 0 ||
      end <= begin ||
      end > source.byteLength ||
      end - begin > 1024 * 1024
    )
      throw new IntakeError("UNAVAILABLE", 503, false);
    const cacheKey = `${begin}:${end}`;
    const cached = rangeCache.get(cacheKey);
    if (cached) {
      rangeCache.delete(cacheKey);
      rangeCache.set(cacheKey, cached);
      // PDF.js transfers the returned buffer to its worker. Never hand it
      // the cache entry or the header reused by later parse windows.
      return new Uint8Array(cached);
    }
    if (++reads > 4096 || (transferred += end - begin) > 512 * 1024 * 1024)
      throw new IntakeError("UNAVAILABLE", 503, false);
    const bytes = await boundedRangeRead(
      combined,
      async () => {
        const value = await source.read(begin, end - begin);
        if (!(value instanceof Uint8Array) || value.length !== end - begin)
          throw new IntakeError("UNAVAILABLE", 503, true);
        return value;
      },
      () => localAbort.abort(),
    );
    if (
      combined.aborted ||
      !(bytes instanceof Uint8Array) ||
      bytes.length !== end - begin
    )
      throw new IntakeError("UNAVAILABLE", 503, true);
    if (bytes.length <= RANGE_CHUNK_BYTES) {
      if (rangeCache.size >= MAX_CACHED_RANGES) {
        const oldest = rangeCache.keys().next().value;
        if (oldest !== undefined) rangeCache.delete(oldest);
      }
      rangeCache.set(cacheKey, new Uint8Array(bytes));
    }
    return bytes;
  };
  const prefix = await read(0, Math.min(65536, source.byteLength));
  // Some exporters prepend a UTF-8 BOM or blank lines. Within PDF.js's
  // initial header window accept only those bytes before the signature.
  // Keep every original byte and offset intact for PDF.js and the R2 proof.
  const header = new TextDecoder().decode(prefix.subarray(0, 1024));
  if (!/^[ \t\r\n\f]*%PDF-/.test(header))
    throw new IntakeError("INVALID_INPUT", 415);
  let pdfjs: typeof import("pdfjs-dist/legacy/build/pdf.mjs");
  try {
    // @ts-expect-error pdfjs worker is a side-effect module without declarations.
    await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
    pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  } catch {
    throw new IntakeError("UNAVAILABLE", 503, true, "parser_engine");
  }
  const range = new pdfjs.PDFDataRangeTransport(source.byteLength, null);
  let task: ReturnType<typeof pdfjs.getDocument> | undefined;
  let opened:
    Awaited<ReturnType<typeof pdfjs.getDocument>["promise"]> | undefined;
  let failRange: (error: IntakeError) => void = () => {};
  const rangeFailure = new Promise<never>((_, reject) => {
    failRange = reject;
  });
  range.requestDataRange = (begin: number, end: number) => {
    void (async () => {
      if (
        !Number.isSafeInteger(begin) ||
        !Number.isSafeInteger(end) ||
        begin < 0 ||
        end <= begin ||
        end > source.byteLength
      )
        throw new IntakeError("UNAVAILABLE", 503, false);
      if (end - begin <= 1024 * 1024) {
        range.onDataRange(begin, await read(begin, end));
        return;
      }
      for (let at = begin; at < end; at += 1024 * 1024) {
        const stop = Math.min(end, at + 1024 * 1024);
        range.onDataRange(at, await read(at, stop));
      }
    })().catch(() => {
      const cancelled = signal.aborted;
      localAbort.abort();
      failRange(
        new IntakeError(
          "UNAVAILABLE",
          503,
          true,
          cancelled ? undefined : "parser_range",
        ),
      );
      void task?.destroy().catch(() => {});
    });
  };
  const cancel = () => {
    void task?.destroy().catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  const adapter: PdfJsAdapter = {
    getDocument(options) {
      if (task && opened) {
        return {
          promise: Promise.resolve(opened),
          destroy: () => task!.destroy(),
        } as unknown as ReturnType<PdfJsAdapter["getDocument"]>;
      }
      const { data: _prefix, ...settings } = options;
      task = pdfjs.getDocument({
        ...settings,
        range,
        rangeChunkSize: RANGE_CHUNK_BYTES,
        disableStream: true,
      });
      const loading = task;
      return {
        promise: loading.promise.then((doc) => {
          opened = doc;
          return doc;
        }),
        destroy: () => loading.destroy(),
      } as unknown as ReturnType<PdfJsAdapter["getDocument"]>;
    },
  };
  let closed = false;
  const session: RangeSession = {
    source,
    signal,
    async parse(pageRange, parseSignal) {
      if (closed || combined.aborted)
        throw new IntakeError("UNAVAILABLE", 503, true);
      const options = {
        signal: parseSignal,
        allowEmptyPdf: true,
        retainPdfDocument: true,
        loadPdfJs: async () => adapter,
        ...(pageRange ? { pageRange } : {}),
      };
      markIsolatedLargePdfParserOptions(options);
      const parser = new PdfDocumentParser(options);
      return Promise.race([parser.parse(prefix, filename), rangeFailure]);
    },
    close() {
      if (closed) return;
      closed = true;
      rangeCache.clear();
      localAbort.abort();
      signal.removeEventListener("abort", cancel);
      void task?.destroy().catch(() => {});
      if (sessions.get(source) === session) sessions.delete(source);
    },
  };
  attachSession(source, session);
  return session;
}

export async function extractLargePdfRangeText(
  source: VerifiedRangeSource,
  filename: string,
  signal: AbortSignal,
  pageRange?: { first: number; last: number },
): Promise<{ document: ParsedDocument; visualVerificationRequired: true }> {
  const existing = sessions.get(source);
  if (
    existing &&
    (existing.signal !== signal || existing.signal.aborted || signal.aborted)
  )
    existing.close();
  const session =
    sessions.get(source) && !signal.aborted
      ? sessions.get(source)!
      : await createRangeSession(source, filename, signal);
  try {
    const document = await session.parse(pageRange, signal);
    if (signal.aborted) throw new IntakeError("UNAVAILABLE", 503, true);
    return { document, visualVerificationRequired: true };
  } catch (error) {
    if (!existing) session.close();
    throw error;
  }
}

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
        options.pageRange,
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
