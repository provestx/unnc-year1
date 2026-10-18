import { Inflate } from "fflate";
import type {
  DocumentParser,
  ParsedDocument,
  ParsedPage,
} from "../../cloud/intake/ports";
import { IntakeError } from "./errors";

// Technical resource limits, not an AI spending allowance. Callers authenticate
// and enforce stream limits before passing bytes to this private parser.
export const PARSING_LIMITS = Object.freeze({
  maxBytes: 20 * 1024 * 1024,
  maxPages: 2000,
  maxTextChars: 1_000_000,
  timeoutMs: 30_000,
  maxZipEntries: 4096,
  maxZipEntryBytes: 8 * 1024 * 1024,
  maxZipExpandedBytes: 64 * 1024 * 1024,
  maxCompressionRatio: 100,
  maxImagePixels: 40_000_000,
});
export type ParsingLimits = {
  -readonly [K in keyof typeof PARSING_LIMITS]: number;
};
export type DocumentMediaType =
  | "application/pdf"
  | "application/vnd.openxmlformats-officedocument.presentationml.presentation"
  | "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  | "image/png"
  | "image/jpeg";
export type DocumentInspection = {
  mediaType: DocumentMediaType;
  byteLength: number;
  width?: number;
  height?: number;
};
export type ExtractedDocument = {
  mediaType: DocumentMediaType;
  pages: readonly ParsedPage[];
  unitKind: "page" | "slide" | "document" | "image";
  fidelity: readonly string[];
  // Text extraction, no annotations, and zero detected scripts are NEVER
  // evidence that private handwriting or flattened notes have been removed.
  cleanliness: "unverified";
};
type PdfPage = {
  getTextContent(): Promise<{
    items: readonly { str?: string; hasEOL?: boolean }[];
  }>;
  getAnnotations(): Promise<readonly Record<string, unknown>[]>;
  getJSActions(): Promise<Record<string, unknown> | null>;
};
type PdfDocument = {
  numPages: number;
  isPureXfa?: boolean;
  getPage(page: number): Promise<PdfPage>;
  getJSActions(): Promise<Record<string, unknown> | null>;
  getAttachments(): Promise<Record<string, unknown> | null>;
  getOpenAction(): Promise<unknown>;
};
export type PdfLoadingTask = {
  promise: Promise<PdfDocument>;
  destroy(): Promise<void> | void;
  onPassword?: (() => void) | null;
};
export type PdfJsAdapter = {
  getDocument(options: {
    data: Uint8Array;
    isEvalSupported: false;
    useWorkerFetch: false;
    useSystemFonts: false;
    disableFontFace: true;
    stopAtErrors: true;
    disableAutoFetch: true;
    maxImageSize: number;
    verbosity: number;
  }): PdfLoadingTask;
};
export type ScreenshotAdapter = {
  mode: "disabled" | "synthetic" | "approved_live";
  recognize(input: {
    bytes: Uint8Array;
    mediaType: "image/png" | "image/jpeg";
    width: number;
    height: number;
    signal: AbortSignal;
  }): Promise<unknown>;
};
export const disabledScreenshotAdapter: ScreenshotAdapter = {
  mode: "disabled",
  async recognize() {
    throw new IntakeError("MODEL_DISABLED", 503);
  },
};
export type ParserOptions = {
  signal?: AbortSignal;
  loadPdfJs?: () => Promise<PdfJsAdapter>;
  screenshotAdapter?: ScreenshotAdapter;
  // Only a trusted server assembly may opt into an separately approved adapter.
  allowApprovedLiveScreenshot?: boolean;
  // Trusted assembly only: defer recognition to the intake's one visual draft.
  deferImageRecognition?: boolean;
  onScannedPdf?(doc: unknown, signal: AbortSignal): Promise<void>;
  allowEmptyPdf?: boolean;
  limits?: Partial<ParsingLimits>;
};
type Limits = ParsingLimits;
type Budget = { limits: Limits; check(): void; signal: AbortSignal };
const bad = () => new IntakeError("INVALID_INPUT", 422);
const unsafe = () => new IntakeError("UNSAFE_OUTPUT", 422);
const tooLarge = () => new IntakeError("INVALID_INPUT", 413);
const utf8 = new TextDecoder("utf-8", { fatal: true });
const latin = new TextDecoder("latin1");

function limitsFor(options: ParserOptions): Limits {
  const limits: Limits = { ...PARSING_LIMITS };
  for (const key of Object.keys(limits) as (keyof Limits)[]) {
    const requested = options.limits?.[key];
    if (requested === undefined) continue;
    // Injection can tighten, but cannot silently lift frozen safety limits.
    if (
      !Number.isSafeInteger(requested) ||
      requested < 1 ||
      requested > limits[key]
    )
      throw bad();
    limits[key] = requested;
  }
  return limits;
}
function filenameExtension(filename: string): string {
  if (
    typeof filename !== "string" ||
    !filename.trim() ||
    filename.length > 200 ||
    /[\x00-\x1f\x7f/\\]/.test(filename)
  )
    throw bad();
  return filename.slice(filename.lastIndexOf(".") + 1).toLowerCase();
}
function starts(bytes: Uint8Array, signature: readonly number[]): boolean {
  return signature.every((value, i) => bytes[i] === value);
}
function checkBytes(
  bytes: Uint8Array,
  filename: string,
  limits: Limits,
): string {
  const extension = filenameExtension(filename);
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) throw bad();
  if (bytes.byteLength > limits.maxBytes) throw tooLarge();
  return extension;
}
function pdfStructuralText(source: string): string {
  // PDF literal strings, hex strings and comments are data, not name tokens.
  // Keep the old conservative scan for opaque/broken syntax. The complete
  // PDF.js action/attachment/annotation checks below remain mandatory.
  const parts: string[] = [];
  const lengths: (number | null)[] = [];
  let closedLength: number | null = null;
  // Object streams contain PDF objects, rather than ordinary stream data.
  // Ambiguous/encoded layouts retain the original strict preflight.
  if (
    /\/ObjStm(?=[\s/<>\[\]()])/i.test(
      source.replace(/#([\da-f]{2})/gi, (_, h: string) =>
        String.fromCharCode(parseInt(h, 16)),
      ),
    )
  )
    return source;
  let copied = 0;
  for (let i = 0; i < source.length; i++) {
    const start = i;
    const stream =
      source.startsWith("stream", i) && /\s/.test(source[i - 1] ?? "")
        ? /^stream(?:\r\n|\n|\r)/.exec(source.slice(i, i + 8))
        : null;
    if (stream) {
      if (parts.length > 200_000) return source;
      if (closedLength === null) return source;
      const data = i + stream[0].length,
        end = data + closedLength;
      if (
        !Number.isSafeInteger(end) ||
        end > source.length ||
        !/^(?:\r\n|\n|\r)?endstream(?=[\s/<>\[\]()])/i.test(
          source.slice(end, end + 32),
        )
      )
        return source;
      parts.push(source.slice(copied, data), " ");
      copied = end;
      i = end - 1;
      closedLength = null;
      continue;
    } else if (source[i] === "%") {
      while (i < source.length && !/[\r\n]/.test(source[i])) i++;
    } else if (source[i] === "(") {
      let depth = 1;
      for (i++; i < source.length && depth; i++) {
        if (source[i] === "\\") i++;
        else if (source[i] === "(") {
          if (++depth > 64) return source;
        } else if (source[i] === ")") depth--;
      }
      if (depth) return source;
    } else if (source[i] === "<" && source[i + 1] !== "<") {
      for (i++; i < source.length && source[i] !== ">"; i++)
        if (!/[\da-f\s]/i.test(source[i])) return source;
      if (i === source.length) return source;
      i++;
    } else {
      if (source[i] === "<" && source[i + 1] === "<") {
        if (lengths.length >= 64) return source;
        lengths.push(null);
        i++;
      } else if (source[i] === ">" && source[i + 1] === ">") {
        if (!lengths.length) return source;
        closedLength = lengths.pop() ?? null;
        i++;
      } else if (source[i] === "/" && lengths.length) {
        if (!/^\/Length(?=[\s/<>\[\]()])/.test(source.slice(i, i + 16)))
          continue;
        if (lengths[lengths.length - 1] !== null) return source;
        const length = /^\/Length\s+(\d+)(?!\d)(?!\s+\d+\s+R)/.exec(
          source.slice(i, i + 80),
        );
        if (!length) return source;
        lengths[lengths.length - 1] = Number(length[1]);
      }
      const value = source.charCodeAt(i);
      if (value > 126 || (value < 32 && !/[\t\n\f\r]/.test(source[i])))
        return source;
      continue;
    }
    if (parts.length > 200_000) return source;
    parts.push(source.slice(copied, start), " ");
    copied = i;
    i--;
  }
  parts.push(source.slice(copied));
  return parts.join("");
}
function pdfPreflight(bytes: Uint8Array) {
  const source = latin.decode(bytes);
  if (
    !/^%PDF-(?:1\.[0-7]|2\.0)(?:\r|\n|\s)/.test(source) ||
    !/%%EOF\s*$/.test(source)
  )
    throw bad();
  // Decode PDF name escapes so /Java#53cript is not a raw-token bypass.
  let names = source.replace(/#([\da-f]{2})/gi, (_, hex: string) =>
    String.fromCharCode(parseInt(hex, 16)),
  );
  if (
    !/\/(?:Encrypt|JavaScript|JS|OpenAction|AA|Launch|EmbeddedFile|EmbeddedFiles|RichMedia|XFA|AcroForm|GoToR|GoToE|SubmitForm|ImportData)(?=[\s/<>\[\]()])/i.test(
      names,
    )
  )
    return;
  names = pdfStructuralText(source).replace(
    /#([\da-f]{2})/gi,
    (_, hex: string) => String.fromCharCode(parseInt(hex, 16)),
  );
  if (/\/(?:Encrypt)(?=[\s/<>\[\]()])/i.test(names)) throw bad();
  if (
    /\/(?:JavaScript|JS|OpenAction|AA|Launch|EmbeddedFile|EmbeddedFiles|RichMedia|XFA|AcroForm|GoToR|GoToE|SubmitForm|ImportData)(?=[\s/<>\[\]()])/i.test(
      names,
    )
  )
    throw unsafe();
}
function imageDimensions(width: number, height: number, limits: Limits) {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1
  )
    throw bad();
  if (width * height > limits.maxImagePixels) throw tooLarge();
  return { width, height };
}
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  let n = value;
  for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const n of bytes) crc = crcTable[(crc ^ n) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function pngInspection(bytes: Uint8Array, limits: Limits) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8,
    width = 0,
    height = 0,
    sawData = false,
    sawEnd = false;
  while (offset + 12 <= bytes.length) {
    const size = view.getUint32(offset),
      end = offset + 12 + size;
    if (end > bytes.length) throw bad();
    const type = latin.decode(bytes.subarray(offset + 4, offset + 8));
    if (
      !/^[A-Za-z]{4}$/.test(type) ||
      crc32(bytes.subarray(offset + 4, end - 4)) !== view.getUint32(end - 4)
    )
      throw bad();
    if (offset === 8 && (type !== "IHDR" || size !== 13)) throw bad();
    if (type === "IHDR") {
      if (offset !== 8) throw bad();
      width = view.getUint32(offset + 8);
      height = view.getUint32(offset + 12);
      imageDimensions(width, height, limits);
      if (
        bytes[offset + 18] !== 0 ||
        bytes[offset + 19] !== 0 ||
        bytes[offset + 20] > 1
      )
        throw bad();
    }
    if (type === "acTL" || type === "fcTL" || type === "fdAT") throw bad();
    if (type === "IDAT") sawData = true;
    offset = end;
    if (type === "IEND") {
      if (size !== 0 || offset !== bytes.length) throw bad();
      sawEnd = true;
      break;
    }
  }
  if (!sawData || !sawEnd) throw bad();
  return imageDimensions(width, height, limits);
}
function jpegInspection(bytes: Uint8Array, limits: Limits) {
  if (bytes.length < 4 || bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9)
    throw bad();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2,
    dimensions: { width: number; height: number } | undefined;
  while (offset < bytes.length - 2) {
    if (bytes[offset++] !== 0xff) throw bad();
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === 0xda) {
      if (!dimensions || offset + 2 > bytes.length) throw bad();
      const size = view.getUint16(offset);
      if (size < 2 || offset + size >= bytes.length - 2) throw bad();
      return dimensions;
    }
    if (
      marker === 0xd8 ||
      marker === 0xd9 ||
      marker === 0 ||
      (marker >= 0xd0 && marker <= 0xd7)
    )
      throw bad();
    if (offset + 2 > bytes.length) throw bad();
    const size = view.getUint16(offset);
    if (size < 2 || offset + size > bytes.length - 2) throw bad();
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      if (size < 8 || dimensions) throw bad();
      dimensions = imageDimensions(
        view.getUint16(offset + 5),
        view.getUint16(offset + 3),
        limits,
      );
    }
    offset += size;
  }
  throw bad();
}

/** Byte signatures and container checks; does not authorize or sanitize a file. */
function inspectUnchecked(
  bytes: Uint8Array,
  filename: string,
  options: ParserOptions,
): DocumentInspection {
  const limits = limitsFor(options),
    extension = checkBytes(bytes, filename, limits);
  if (extension === "pdf" && starts(bytes, [37, 80, 68, 70, 45])) {
    pdfPreflight(bytes);
    return { mediaType: "application/pdf", byteLength: bytes.length };
  }
  if (
    (extension === "pptx" || extension === "docx") &&
    starts(bytes, [80, 75, 3, 4])
  ) {
    // ZIP validation is deliberately completed before inspecting Office XML.
    const budget = inspectionBudget(limits);
    const parts = unzipOffice(bytes, budget);
    validateOffice(parts, extension, budget);
    return {
      mediaType:
        extension === "pptx"
          ? "application/vnd.openxmlformats-officedocument.presentationml.presentation"
          : "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      byteLength: bytes.length,
    };
  }
  if (extension === "png" && starts(bytes, [137, 80, 78, 71, 13, 10, 26, 10]))
    return {
      mediaType: "image/png",
      byteLength: bytes.length,
      ...pngInspection(bytes, limits),
    };
  if (["jpg", "jpeg"].includes(extension) && starts(bytes, [255, 216, 255]))
    return {
      mediaType: "image/jpeg",
      byteLength: bytes.length,
      ...jpegInspection(bytes, limits),
    };
  throw new IntakeError("INVALID_INPUT", 415);
}
export function inspectDocument(
  bytes: Uint8Array,
  filename: string,
  options: ParserOptions = {},
): DocumentInspection {
  try {
    return inspectUnchecked(bytes, filename, options);
  } catch (error) {
    if (error instanceof IntakeError) throw error;
    throw bad();
  }
}
function inspectionBudget(limits: Limits): Budget {
  const start = performance.now(),
    controller = new AbortController();
  return {
    limits,
    signal: controller.signal,
    check() {
      if (performance.now() - start >= limits.timeoutMs) {
        controller.abort();
        throw new IntakeError("UNAVAILABLE", 503, true);
      }
    },
  };
}
async function timed<T>(
  limits: Limits,
  work: (budget: Budget) => Promise<T>,
  cancel?: () => void,
  signal?: AbortSignal,
): Promise<T> {
  const budget = inspectionBudget(limits),
    controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rejectCancelled: ((error: unknown) => void) | undefined;
  const abort = () => {
    controller.abort();
    cancel?.();
    rejectCancelled?.(new IntakeError("UNAVAILABLE", 503, true));
  };
  try {
    const cancelled = new Promise<never>((_, reject) => {
      rejectCancelled = reject;
    });
    if (signal?.aborted) throw new IntakeError("UNAVAILABLE", 503, true);
    signal?.addEventListener("abort", abort, { once: true });
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        cancel?.();
        reject(new IntakeError("UNAVAILABLE", 503, true));
      }, limits.timeoutMs);
    });
    return await Promise.race([
      work({ ...budget, signal: controller.signal }),
      timeout,
      cancelled,
    ]);
  } catch (error) {
    if (error instanceof IntakeError) throw error;
    // Parser/provider errors can contain source bytes, filenames or passwords.
    throw bad();
  } finally {
    clearTimeout(timer);
    controller.abort();
    signal?.removeEventListener("abort", abort);
  }
}
function safeText(text: string, limits: Limits) {
  if (text.length > limits.maxTextChars) throw tooLarge();
  if (
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(text) ||
    /<\s*\/?\s*(?:script|iframe|object|embed)\b|javascript\s*:|data\s*:\s*text\/html|ignore\s+(?:all\s+)?(?:previous|prior|above)\s+(?:instructions|rules)|(?:system|developer)\s+(?:prompt|message)\s*:|忽略.{0,12}(?:指令|规则)|泄露.{0,12}(?:密钥|秘密|密码)/i.test(
      text,
    )
  )
    throw unsafe();
}
function checkPages(
  pages: readonly ParsedPage[],
  budget: Budget,
  allowEmpty = false,
) {
  if (!pages.length || pages.length > budget.limits.maxPages) throw tooLarge();
  let length = 0;
  for (const [index, page] of pages.entries()) {
    budget.check();
    if (page.page !== index + 1 || typeof page.text !== "string") throw bad();
    length += page.text.length;
    if (length > budget.limits.maxTextChars) throw tooLarge();
    safeText(page.text, budget.limits);
  }
  if (!allowEmpty && !pages.some((page) => page.text.trim())) throw bad(); // OCR is never silently fabricated.
}
function hasEntries(value: Record<string, unknown> | null): boolean {
  return !!value && Object.keys(value).length > 0;
}
function safeAnnotation(annotation: Record<string, unknown>) {
  // A HTTPS reference in a private original is data, not executable action or
  // permission to fetch it. Extraction below uses bytes only and never visits
  // annotation URLs; do not reject ordinary textbook/course reference links.
  let hasHttpsReference = false;
  for (const value of [annotation.url, annotation.unsafeUrl]) {
    if (value === undefined || value === null || value === "") continue;
    if (
      typeof value !== "string" ||
      value.length > 8192 ||
      /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(value)
    )
      throw unsafe();
    try {
      const url = new URL(value);
      if (
        url.protocol !== "https:" ||
        !url.hostname ||
        url.username ||
        url.password
      )
        throw unsafe();
    } catch {
      throw unsafe();
    }
    hasHttpsReference = true;
  }
  if (
    (annotation.action &&
      !(annotation.action === "URI" && hasHttpsReference)) ||
    annotation.actions ||
    annotation.jsActions ||
    annotation.file ||
    annotation.attachment ||
    ["FileAttachment", "RichMedia", "Screen", "Movie", "Sound"].includes(
      String(annotation.subtype),
    )
  )
    throw unsafe();
}
const defaultPdfLoader = async (): Promise<PdfJsAdapter> =>
  (await import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as PdfJsAdapter;

/** Retained PDF adapter; the revision 2 factory below dispatches all formats. */
export class PdfDocumentParser implements DocumentParser {
  constructor(private readonly options: ParserOptions = {}) {}
  async parse(bytes: Uint8Array, filename: string): Promise<ParsedDocument> {
    const limits = limitsFor(this.options);
    if (checkBytes(bytes, filename, limits) !== "pdf")
      throw new IntakeError("INVALID_INPUT", 415);
    const source = Uint8Array.from(bytes);
    pdfPreflight(source);
    let task: PdfLoadingTask | undefined,
      destroyed = false;
    const destroy = () => {
      if (!destroyed && task) {
        destroyed = true;
        try {
          void Promise.resolve(task.destroy()).catch(() => {});
        } catch {
          /* Cleanup errors must not expose private parser details. */
        }
      }
    };
    return timed<ParsedDocument>(
      limits,
      async (budget) => {
        let pdf: PdfJsAdapter;
        try {
          pdf = await (this.options.loadPdfJs ?? defaultPdfLoader)();
        } catch {
          throw new IntakeError("UNAVAILABLE", 503, true);
        }
        budget.check();
        if (budget.signal.aborted)
          throw new IntakeError("UNAVAILABLE", 503, true);
        task = pdf.getDocument({
          data: source,
          isEvalSupported: false,
          useWorkerFetch: false,
          useSystemFonts: false,
          disableFontFace: true,
          stopAtErrors: true,
          disableAutoFetch: true,
          maxImageSize: limits.maxImagePixels,
          verbosity: 0,
        });
        const doc = await task.promise;
        budget.check();
        if (!Number.isSafeInteger(doc.numPages) || doc.numPages < 1)
          throw bad();
        if (doc.numPages > limits.maxPages) throw tooLarge();
        if (
          doc.isPureXfa ||
          hasEntries(await doc.getJSActions()) ||
          hasEntries(await doc.getAttachments()) ||
          (await doc.getOpenAction()) !== null
        )
          throw unsafe();
        const pages: ParsedPage[] = [];
        let length = 0;
        for (let page = 1; page <= doc.numPages; page++) {
          budget.check();
          if (budget.signal.aborted)
            throw new IntakeError("UNAVAILABLE", 503, true);
          const p = await doc.getPage(page);
          if (hasEntries(await p.getJSActions())) throw unsafe();
          for (const annotation of await p.getAnnotations()) {
            budget.check();
            safeAnnotation(annotation);
          }
          const content = await p.getTextContent();
          const segments: string[] = [];
          for (const item of content.items) {
            if (item.str === undefined) continue;
            if (typeof item.str !== "string") throw bad();
            length += item.str.length + 1;
            if (length > limits.maxTextChars) throw tooLarge();
            segments.push(item.str + (item.hasEOL ? "\n" : " "));
          }
          pages.push({ page, text: segments.join("").trim() });
        }
        const scanned = !pages.some((page) => page.text.trim());
        checkPages(
          pages,
          budget,
          Boolean(this.options.onScannedPdf) ||
            this.options.allowEmptyPdf === true,
        );
        if (scanned && this.options.onScannedPdf)
          await this.options.onScannedPdf(doc, budget.signal);
        return { mediaType: "application/pdf", pages };
      },
      destroy,
      this.options.signal,
    ).finally(destroy);
  }
}
export const createPdfDocumentParser = (
  options: ParserOptions = {},
): DocumentParser => new PdfDocumentParser(options);

type ZipEntry = {
  name: string;
  flags: number;
  method: number;
  crc: number;
  compressed: number;
  expanded: number;
  offset: number;
};
function unzipOffice(
  bytes: Uint8Array,
  budget: Budget,
): Map<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length),
    limits = budget.limits;
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--)
    if (
      view.getUint32(i, true) === 0x06054b50 &&
      i + 22 + view.getUint16(i + 20, true) === bytes.length
    ) {
      eocd = i;
      break;
    }
  if (
    eocd < 0 ||
    view.getUint16(eocd + 4, true) ||
    view.getUint16(eocd + 6, true)
  )
    throw bad();
  const count = view.getUint16(eocd + 10, true),
    centralSize = view.getUint32(eocd + 12, true),
    centralStart = view.getUint32(eocd + 16, true);
  if (
    !count ||
    count === 65535 ||
    count !== view.getUint16(eocd + 8, true) ||
    centralStart + centralSize !== eocd
  )
    throw bad();
  if (count > limits.maxZipEntries) throw tooLarge();
  let cursor = centralStart,
    total = 0;
  const entries: ZipEntry[] = [],
    names = new Set<string>(),
    folded = new Set<string>();
  for (let i = 0; i < count; i++) {
    budget.check();
    if (cursor + 46 > eocd || view.getUint32(cursor, true) !== 0x02014b50)
      throw bad();
    const nameSize = view.getUint16(cursor + 28, true),
      extraSize = view.getUint16(cursor + 30, true),
      commentSize = view.getUint16(cursor + 32, true),
      end = cursor + 46 + nameSize + extraSize + commentSize;
    if (end > eocd) throw bad();
    const name = utf8.decode(
        bytes.subarray(cursor + 46, cursor + 46 + nameSize),
      ),
      flags = view.getUint16(cursor + 8, true),
      method = view.getUint16(cursor + 10, true),
      compressed = view.getUint32(cursor + 20, true),
      expanded = view.getUint32(cursor + 24, true),
      offset = view.getUint32(cursor + 42, true);
    if (
      !name ||
      name.length > 240 ||
      !/^[A-Za-z0-9_\-./\[\] ]+$/.test(name) ||
      name.startsWith("/") ||
      name.split("/").some((p) => p === "." || p === "..") ||
      names.has(name) ||
      folded.has(name.toLowerCase()) ||
      // DEFLATE bits 1/2 describe compression level; they do not encrypt or
      // authorize features. Stored entries still forbid those method-only bits.
      flags & ~(method === 8 ? 0x80e : 0x808) ||
      ![0, 8].includes(method) ||
      view.getUint16(cursor + 34, true) ||
      [compressed, expanded, offset].includes(0xffffffff)
    )
      throw bad();
    if (
      /vba|macro|activex|embeddings|\.bin$|\.exe$|\.dll$|\.svg$|\.html?$/i.test(
        name,
      )
    )
      throw unsafe();
    total += expanded;
    if (
      expanded > limits.maxZipEntryBytes ||
      total > limits.maxZipExpandedBytes ||
      expanded > Math.max(1, compressed) * limits.maxCompressionRatio
    )
      throw tooLarge();
    // ZIP64 extra fields are unsupported rather than guessed.
    let extra = cursor + 46 + nameSize;
    while (extra < cursor + 46 + nameSize + extraSize) {
      if (extra + 4 > end) throw bad();
      const id = view.getUint16(extra, true),
        size = view.getUint16(extra + 2, true);
      if (id === 1 || extra + 4 + size > cursor + 46 + nameSize + extraSize)
        throw bad();
      extra += 4 + size;
    }
    entries.push({
      name,
      flags,
      method,
      compressed,
      expanded,
      offset,
      crc: view.getUint32(cursor + 16, true),
    });
    names.add(name);
    folded.add(name.toLowerCase());
    cursor = end;
  }
  if (cursor !== eocd) throw bad();
  const parts = new Map<string, Uint8Array>(),
    ranges: [number, number][] = [];
  for (const entry of entries) {
    budget.check();
    const p = entry.offset;
    if (
      p + 30 > centralStart ||
      view.getUint32(p, true) !== 0x04034b50 ||
      view.getUint16(p + 6, true) !== entry.flags ||
      view.getUint16(p + 8, true) !== entry.method
    )
      throw bad();
    const nameSize = view.getUint16(p + 26, true),
      extraSize = view.getUint16(p + 28, true),
      start = p + 30 + nameSize + extraSize,
      end = start + entry.compressed;
    if (
      end > centralStart ||
      utf8.decode(bytes.subarray(p + 30, p + 30 + nameSize)) !== entry.name
    )
      throw bad();
    if (
      !(entry.flags & 8) &&
      (view.getUint32(p + 14, true) !== entry.crc ||
        view.getUint32(p + 18, true) !== entry.compressed ||
        view.getUint32(p + 22, true) !== entry.expanded)
    )
      throw bad();
    ranges.push([p, end]);
    let data: Uint8Array;
    if (entry.method === 0) {
      if (entry.compressed !== entry.expanded) throw bad();
      data = bytes.slice(start, end);
    } else {
      const chunks: Uint8Array[] = [];
      let size = 0;
      // Check actual output incrementally, not only attacker-controlled headers.
      const stream = new Inflate((chunk) => {
        size += chunk.length;
        if (size > entry.expanded || size > limits.maxZipEntryBytes)
          throw tooLarge();
        chunks.push(chunk);
      });
      for (let pos = start; pos < end; pos += 1024) {
        budget.check();
        stream.push(
          bytes.subarray(pos, Math.min(end, pos + 1024)),
          pos + 1024 >= end,
        );
      }
      if (size !== entry.expanded) throw bad();
      data = new Uint8Array(size);
      let pos = 0;
      for (const chunk of chunks) {
        data.set(chunk, pos);
        pos += chunk.length;
      }
    }
    if (crc32(data) !== entry.crc) throw bad();
    parts.set(entry.name, data);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < ranges.length; i++)
    if (ranges[i][0] < ranges[i - 1][1]) throw bad();
  return parts;
}

type XmlNode = {
  name: string;
  attributes: Record<string, string>;
  children: (XmlNode | string)[];
};
function xmlEntities(text: string): string {
  return text.replace(
    /&([^;&\s]*);|&/g,
    (match, entity: string | undefined) => {
      const predefined: Record<string, string> = {
        amp: "&",
        lt: "<",
        gt: ">",
        quot: '"',
        apos: "'",
      };
      if (entity && Object.hasOwn(predefined, entity))
        return predefined[entity];
      if (!entity || !/^#(?:[0-9]+|x[0-9a-f]+)$/i.test(entity)) throw bad();
      const value =
        entity[1].toLowerCase() === "x"
          ? parseInt(entity.slice(2), 16)
          : parseInt(entity.slice(1), 10);
      if (
        !Number.isSafeInteger(value) ||
        (value < 32 && ![9, 10, 13].includes(value)) ||
        value > 0x10ffff ||
        value === 0xfffe ||
        value === 0xffff ||
        (value >= 0xd800 && value <= 0xdfff)
      )
        throw bad();
      return String.fromCodePoint(value);
    },
  );
}
// A deliberately restricted OOXML reader: no DTD/entities, namespaces must use
// conventional OOXML prefixes, balanced XML only; no browser DOM or evaluation.
function parseXml(
  bytes: Uint8Array,
  budget?: Budget,
  allowMetadataPi = false,
): XmlNode {
  const source = utf8.decode(bytes).replace(/^\uFEFF/, "");
  if (/<!DOCTYPE|<!ENTITY|<!\[CDATA\[/i.test(source)) throw unsafe();
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/.test(source)) throw bad();
  const tokens: string[] = [];
  let position = 0;
  // indexOf is linear for each disjoint token. A global regex can repeatedly
  // rescan malformed '<' or unterminated comments and defeat the CPU deadline.
  while (position < source.length) {
    if (tokens.length >= 262144) throw tooLarge();
    if (tokens.length % 1024 === 0) budget?.check();
    let end: number;
    if (source[position] !== "<") {
      const next = source.indexOf("<", position);
      end = next < 0 ? source.length : next;
    } else if (source.startsWith("<!--", position)) {
      end = source.indexOf("-->", position + 4);
      if (end < 0) throw bad();
      end += 3;
    } else if (source.startsWith("<?", position)) {
      end = source.indexOf("?>", position + 2);
      if (end < 0) throw bad();
      end += 2;
    } else {
      end = source.indexOf(">", position + 1);
      const nested = source.indexOf("<", position + 1);
      if (end < 0 || (nested >= 0 && nested < end)) throw bad();
      end++;
    }
    tokens.push(source.slice(position, end));
    position = end;
  }
  const stack: XmlNode[] = [],
    roots: XmlNode[] = [];
  let nodeCount = 0,
    tokenCount = 0;
  for (const token of tokens) {
    if (++tokenCount % 1024 === 0) budget?.check();
    if (token.startsWith("<!--")) {
      if (token.slice(4, -3).includes("--")) throw bad();
      continue;
    }
    if (token.startsWith("<?")) {
      // An inert Office customXml content-type hint is never extracted or
      // fetched. Stylesheet/executable PIs remain forbidden everywhere.
      if (
        allowMetadataPi &&
        !stack.length &&
        /^<\?mso-contentType(?:\s[^?]{0,8192})?\?>$/.test(token)
      )
        continue;
      if (
        roots.length ||
        stack.length ||
        !/^<\?xml\s+(?:version|encoding|standalone)\b[^?]*\?>$/.test(token)
      )
        throw bad();
      continue;
    }
    if (!token.startsWith("<")) {
      const text = xmlEntities(token);
      if (stack.length) stack.at(-1)!.children.push(text);
      else if (text.trim()) throw bad();
      continue;
    }
    if (token.startsWith("</")) {
      const match = /^<\/([A-Za-z_][\w:.-]*)\s*>$/.exec(token);
      if (!match || stack.pop()?.name !== match[1]) throw bad();
      continue;
    }
    const match = /^<([A-Za-z_][\w:.-]*)([\s\S]*?)(\/?)>$/.exec(token);
    if (!match) throw bad();
    const attributes: Record<string, string> = Object.create(null);
    let rest = match[2],
      attributeCount = 0;
    while (rest.trim()) {
      if (++attributeCount > 128) throw tooLarge();
      const attr =
        /^\s+([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/.exec(rest);
      if (!attr || Object.hasOwn(attributes, attr[1])) throw bad();
      attributes[attr[1]] = xmlEntities(attr[2] ?? attr[3]);
      rest = rest.slice(attr[0].length);
    }
    if (++nodeCount > 65536) throw tooLarge();
    const node: XmlNode = { name: match[1], attributes, children: [] };
    if (stack.length) stack.at(-1)!.children.push(node);
    else roots.push(node);
    if (!match[3]) {
      stack.push(node);
      if (stack.length > 256) throw tooLarge();
    }
  }
  if (stack.length || roots.length !== 1) throw bad();
  return roots[0];
}
function nodes(root: XmlNode, name: string): XmlNode[] {
  const result: XmlNode[] = [];
  const visit = (node: XmlNode) => {
    if (name === "*" || node.name === name) result.push(node);
    for (const child of node.children)
      if (typeof child !== "string") visit(child);
  };
  visit(root);
  return result;
}
const drawingNs = "http://schemas.openxmlformats.org/drawingml/2006/main";
const presentationNs =
  "http://schemas.openxmlformats.org/presentationml/2006/main";
const wordNs = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const relNs = "http://schemas.openxmlformats.org/package/2006/relationships";
function relationships(
  root: XmlNode,
  part: string,
  parts: Map<string, Uint8Array>,
) {
  if (root.name !== "Relationships" || root.attributes.xmlns !== relNs)
    throw bad();
  const result = new Map<string, string>();
  for (const rel of root.children) {
    if (typeof rel === "string") {
      if (rel.trim()) throw bad();
      continue;
    }
    if (
      rel.name !== "Relationship" ||
      rel.children.some((child) => typeof child !== "string" || child.trim())
    )
      throw bad();
    const {
      Id: id,
      Type: type,
      Target: target,
      TargetMode: mode,
    } = rel.attributes;
    if (!id || !type || !target || result.has(id)) throw bad();
    if (
      (mode !== undefined && mode !== "Internal") ||
      /^(?:[A-Za-z][\w+.-]*:|\/|\\)|[\x00-\x1f\\%#?]/.test(target) ||
      /vba|macro|oleObject|activeX|attachedTemplate/i.test(type)
    )
      throw unsafe();
    const base = part === "_rels/.rels" ? [] : part.split("/").slice(0, -2);
    for (const segment of target.split("/")) {
      if (segment === "..") {
        if (!base.length) throw unsafe();
        base.pop();
      } else if (segment && segment !== ".") base.push(segment);
    }
    const name = base.join("/");
    if (!parts.has(name)) throw bad();
    result.set(id, name);
  }
  return result;
}
function validateOffice(
  parts: Map<string, Uint8Array>,
  extension: "pptx" | "docx",
  budget: Budget,
) {
  const content = parts.get("[Content_Types].xml");
  if (!content) throw bad();
  const root = parseXml(content, budget);
  if (
    root.name !== "Types" ||
    root.attributes.xmlns !==
      "http://schemas.openxmlformats.org/package/2006/content-types"
  )
    throw bad();
  const expected =
    extension === "pptx" ? "/ppt/presentation.xml" : "/word/document.xml";
  const expectedType =
    extension === "pptx"
      ? "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"
      : "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";
  if (
    !nodes(root, "Override").some(
      (node) =>
        node.attributes.PartName === expected &&
        node.attributes.ContentType === expectedType,
    ) ||
    !parts.has(expected.slice(1))
  )
    throw bad();
  for (const [name, bytes] of parts) {
    budget.check();
    if (!/\.(?:xml|rels)$/i.test(name)) continue;
    const xml = parseXml(bytes, budget, name.startsWith("customXml/"));
    for (const node of nodes(xml, "Override").concat(nodes(xml, "Default")))
      if (
        /macro|vba|activex|oleObject/i.test(node.attributes.ContentType ?? "")
      )
        throw unsafe();
    if (/\.rels$/i.test(name)) relationships(xml, name, parts);
    for (const node of nodes(xml, "*")) {
      if (
        [
          "instrText",
          "fldSimple",
          "altChunk",
          "OLEObject",
          "embeddedObject",
        ].includes(node.name.split(":").at(-1)!)
      )
        throw unsafe();
      for (const [prefix, namespace] of [
        ["w", wordNs],
        ["p", presentationNs],
        ["a", drawingNs],
      ])
        if (
          // Prefixes are local to each XML part. Unread customXml metadata
          // may legitimately use p/w/a for another namespace; only extracted
          // document/presentation/slide parts depend on these fixed prefixes.
          /^(?:word\/document\.xml|ppt\/presentation\.xml|ppt\/slides\/slide[0-9]+\.xml)$/.test(
            name,
          ) &&
          Object.hasOwn(node.attributes, "xmlns:" + prefix) &&
          node.attributes["xmlns:" + prefix] !== namespace
        )
          throw bad();
    }
  }
}
function nodeText(root: XmlNode, name: string): string {
  return nodes(root, name)
    .map((node) => {
      if (node.children.some((child) => typeof child !== "string")) throw bad();
      return node.children.join("");
    })
    .join("");
}
function officePages(
  parts: Map<string, Uint8Array>,
  extension: "pptx" | "docx",
  budget: Budget,
): ParsedPage[] {
  if (extension === "docx") {
    const root = parseXml(parts.get("word/document.xml")!, budget);
    if (root.name !== "w:document" || root.attributes["xmlns:w"] !== wordNs)
      throw bad();
    return [
      {
        page: 1,
        text: nodes(root, "w:p")
          .map((p) => nodeText(p, "w:t"))
          .join("\n")
          .trim(),
      },
    ];
  }
  const root = parseXml(parts.get("ppt/presentation.xml")!, budget);
  if (
    root.name !== "p:presentation" ||
    root.attributes["xmlns:p"] !== presentationNs ||
    root.attributes["xmlns:r"] !==
      "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  )
    throw bad();
  const relBytes = parts.get("ppt/_rels/presentation.xml.rels");
  if (!relBytes) throw bad();
  const rels = relationships(
      parseXml(relBytes, budget),
      "ppt/_rels/presentation.xml.rels",
      parts,
    ),
    slides = nodes(root, "p:sldId"),
    seen = new Set<string>();
  if (slides.length > budget.limits.maxPages) throw tooLarge();
  return slides.map((slide, index) => {
    budget.check();
    const target = rels.get(slide.attributes["r:id"]);
    if (
      !target ||
      !/^ppt\/slides\/slide[0-9]+\.xml$/.test(target) ||
      seen.has(target)
    )
      throw bad();
    seen.add(target);
    const s = parseXml(parts.get(target)!, budget);
    if (
      s.name !== "p:sld" ||
      s.attributes["xmlns:p"] !== presentationNs ||
      s.attributes["xmlns:a"] !== drawingNs
    )
      throw bad();
    return {
      page: index + 1,
      text: nodes(s, "a:p")
        .map((p) => nodeText(p, "a:t"))
        .join("\n")
        .trim(),
    };
  });
}

/** Standalone multi-format adapter. Frozen IntakePort/MaterialVersion remain
 * PDF-only. DOCX evidence uses ONE document unit, not invented rendered pages.
 * Office extraction omits images, equations, notes/comments, hidden/review text
 * distinctions and visual reading order; it is not rendering or shared cleanup. */
export async function parseDocument(
  bytes: Uint8Array,
  filename: string,
  options: ParserOptions = {},
): Promise<ExtractedDocument> {
  const limits = limitsFor(options),
    extension = checkBytes(bytes, filename, limits);
  if (extension === "pdf") {
    const parsed = await new PdfDocumentParser(options).parse(bytes, filename);
    return {
      ...parsed,
      unitKind: "page",
      fidelity: ["text_layer_only", "images_and_flattened_notes_not_separated"],
      cleanliness: "unverified",
    };
  }
  return timed(
    limits,
    async (budget) => {
      if (
        (extension === "pptx" || extension === "docx") &&
        starts(bytes, [80, 75, 3, 4])
      ) {
        const parts = unzipOffice(bytes, budget);
        validateOffice(parts, extension, budget);
        const pages = officePages(parts, extension, budget);
        checkPages(pages, budget);
        return {
          mediaType:
            extension === "pptx"
              ? "application/vnd.openxmlformats-officedocument.presentationml.presentation"
              : "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          pages,
          unitKind: extension === "pptx" ? "slide" : "document",
          fidelity: [
            "ooxml_text_only",
            "images_equations_notes_and_layout_omitted",
            ...(extension === "docx" ? ["docx_not_paginated"] : []),
          ],
          cleanliness: "unverified",
        };
      }
      const inspection = inspectDocument(bytes, filename, options);
      budget.check();
      if (
        inspection.mediaType !== "image/png" &&
        inspection.mediaType !== "image/jpeg"
      )
        throw bad();
      const adapter = options.screenshotAdapter ?? disabledScreenshotAdapter;
      if (options.deferImageRecognition === true)
        return {
          mediaType: inspection.mediaType,
          pages: [{ page: 1, text: "" }],
          unitKind: "image",
          fidelity: ["recognition_pending_user_review"],
          cleanliness: "unverified",
        };
      if (
        adapter.mode !== "synthetic" &&
        !(
          adapter.mode === "approved_live" &&
          options.allowApprovedLiveScreenshot === true
        )
      )
        throw new IntakeError("MODEL_DISABLED", 503);
      const raw = await adapter.recognize({
        bytes: Uint8Array.from(bytes),
        mediaType: inspection.mediaType,
        width: inspection.width!,
        height: inspection.height!,
        signal: budget.signal,
      });
      budget.check();
      if (
        !raw ||
        typeof raw !== "object" ||
        Array.isArray(raw) ||
        Object.keys(raw).length !== 1 ||
        !Object.hasOwn(raw, "text") ||
        typeof (raw as { text: unknown }).text !== "string"
      )
        throw unsafe();
      const pages = [{ page: 1, text: (raw as { text: string }).text }];
      checkPages(pages, budget);
      return {
        mediaType: inspection.mediaType,
        pages,
        unitKind: "image",
        fidelity: ["recognition_requires_user_review", "no_notes_separation"],
        cleanliness: "unverified",
      };
    },
    undefined,
    options.signal,
  );
}

export function createIntakeDocumentParser(
  options: ParserOptions = {},
): DocumentParser {
  return {
    async parse(bytes, filename, context) {
      const document = await parseDocument(bytes, filename, {
        ...options,
        signal: context?.signal ?? options.signal,
        allowEmptyPdf: context?.allowEmptyPdf ?? options.allowEmptyPdf,
      });
      return {
        mediaType: document.mediaType,
        sourceUnit: document.unitKind,
        pages: document.pages.map((page) => ({
          ...page,
          unit: document.unitKind,
        })),
      };
    },
  };
}
