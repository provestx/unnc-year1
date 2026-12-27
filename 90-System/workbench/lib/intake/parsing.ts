import { Inflate } from "fflate";
import type {
  DocumentParser,
  ParsedDocument,
  ParsedPage,
  PdfAnnotations,
} from "../../cloud/intake/ports";
import { IntakeError } from "./errors";
import { adobeCmapLicense, readPackedCMap } from "./pdfjs-cmaps";
import { readValidatedLargeOfficeParts } from "../../cloud/intake/large-range-office";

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
  defaultImageDerived?: boolean;
};
export type ExtractedDocument = {
  mediaType: DocumentMediaType;
  pages: readonly ParsedPage[];
  unitKind: "page" | "slide" | "document" | "image";
  fidelity: readonly string[];
  warnings?: readonly string[];
  pdfAnnotations?: PdfAnnotations;
  visualEmptyPages?: readonly number[];
  // Text extraction, no annotations, and zero detected scripts are NEVER
  // evidence that private handwriting or flattened notes have been removed.
  cleanliness: "unverified";
  pageCount?: number;
};
type PdfPage = {
  rotate?: number;
  getAnnotations?(options: { intent: "display" }): Promise<unknown>;
  getOperatorList?(): Promise<{ fnArray?: unknown }>;
  streamTextContent(): ReadableStream<{
    items: readonly PdfTextItem[];
  }>;
};
// pdf.js OPS that never draw marks, images or glyphs. Any other fn, including
// constructPath/stroke/fill/showText/paint*, is visual or uncertain.
const PDF_VACUUM_OPS = new Set([
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 28, 31, 32, 33, 34, 35, 36, 37, 38, 39,
  40, 41, 42, 43, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 67, 68, 69,
  70, 71, 72, 73, 92, 93,
]);
export async function pdfEmptyPageNeedsVisual(page: PdfPage): Promise<boolean> {
  if (typeof page.getOperatorList !== "function") return true;
  try {
    const list = await page.getOperatorList();
    if (!list || !Array.isArray(list.fnArray)) return true;
    return list.fnArray.some(
      (fn) => typeof fn !== "number" || !PDF_VACUUM_OPS.has(fn),
    );
  } catch {
    return true;
  }
}
type PdfTextItem = {
  str?: string;
  hasEOL?: boolean;
  transform?: readonly number[];
  width?: number;
  height?: number;
  dir?: string;
};
function pdfTextSeparator(previous: PdfTextItem, current: PdfTextItem): string {
  if (previous.hasEOL) return "\n";
  if (/\s$/u.test(previous.str ?? "") || /^\s/u.test(current.str ?? ""))
    return "";
  const a = previous.transform,
    b = current.transform;
  if (
    a?.length === 6 &&
    b?.length === 6 &&
    [
      a[0],
      a[1],
      a[2],
      a[3],
      a[4],
      a[5],
      b[0],
      b[1],
      b[2],
      b[3],
      b[4],
      b[5],
      previous.width,
      previous.height,
    ].every((n) => typeof n === "number" && Number.isFinite(n)) &&
    (!previous.dir || previous.dir === "ltr") &&
    (!current.dir || current.dir === "ltr") &&
    Math.abs(a[1]) < 0.01 &&
    Math.abs(a[2]) < 0.01 &&
    Math.abs(b[1]) < 0.01 &&
    Math.abs(b[2]) < 0.01 &&
    a[0] > 0 &&
    b[0] > 0 &&
    previous.width! >= 0 &&
    previous.height! > 0 &&
    Math.abs(a[5] - b[5]) <= previous.height! * 0.15
  ) {
    const gap = b[4] - (a[4] + previous.width!);
    if (gap >= -previous.height! * 0.2 && gap <= previous.height! * 0.15)
      return "";
  }
  return " ";
}
// A narrow, unambiguous case: one horizontal text item per vertically
// separated line, aligned to the same left edge. Leave columns, inline runs,
// rotation and uncertain geometry in their original extraction order.
function reorderedSingleColumn(items: readonly PdfTextItem[]): string | null {
  if (items.length < 2 || items.length > 1000) return null;
  if (
    items.some(
      (item) =>
        !item.str?.trim() ||
        (item.dir && item.dir !== "ltr") ||
        !item.transform ||
        item.transform.length !== 6 ||
        !item.transform.every(Number.isFinite) ||
        Math.abs(item.transform[1]) >= 0.01 ||
        Math.abs(item.transform[2]) >= 0.01 ||
        item.transform[0] <= 0 ||
        item.transform[3] <= 0 ||
        !Number.isFinite(item.height) ||
        item.height! <= 0,
    )
  )
    return null;
  const height = Math.max(...items.map((item) => item.height!));
  const xs = items.map((item) => item.transform![4]);
  if (Math.max(...xs) - Math.min(...xs) > Math.min(3, height * 0.25))
    return null;
  const ordered = [...items].sort((a, b) => b.transform![5] - a.transform![5]);
  for (let i = 1; i < ordered.length; i++)
    if (
      ordered[i - 1].transform![5] - ordered[i].transform![5] <=
      height * 0.75
    )
      return null;
  if (ordered.every((item, index) => item === items[index])) return null;
  return ordered.map((item) => item.str!).join("\n");
}
function hasUncertainPdfOrder(items: readonly PdfTextItem[]): boolean {
  if (
    items.length < 2 ||
    items.length > 1000 ||
    items.some(
      (item) =>
        !item.transform ||
        item.transform.length !== 6 ||
        !item.transform.every(Number.isFinite) ||
        !Number.isFinite(item.height) ||
        item.height! <= 0,
    )
  )
    return false;
  return items.some(
    (item, index) =>
      index > 0 &&
      item.transform![5] - items[index - 1].transform![5] >
        Math.max(item.height!, items[index - 1].height!) * 0.75,
  );
}
type PdfDocument = {
  numPages: number;
  getPage(page: number): Promise<PdfPage>;
};
export type PdfLoadingTask = {
  promise: Promise<PdfDocument>;
  destroy(): Promise<void> | void;
  onPassword?: (() => void) | null;
};
class PackedBinaryDataFactory {
  constructor(options: {
    cMapUrl?: string | null;
    standardFontDataUrl?: string | null;
    wasmUrl?: string | null;
  }) {
    this.cMapUrl = options.cMapUrl ?? "packed://cmaps/";
  }
  readonly cMapUrl: string;
  async fetch(spec: { kind: string; filename: string }) {
    if (spec.kind !== "cMapUrl" || !this.cMapUrl)
      throw new Error(
        `Ensure that the \`${spec.kind}\` API parameter is provided.`,
      );
    if (
      !adobeCmapLicense.includes("Adobe Systems Incorporated") ||
      !adobeCmapLicense.includes("Redistributions in binary form") ||
      !/^[A-Za-z0-9._-]+\.bcmap$/.test(spec.filename)
    )
      throw new IntakeError("UNAVAILABLE", 503, true, "parser_engine");
    return readPackedCMap(spec.filename.replace(/\.bcmap$/, ""));
  }
}

export type PdfJsAdapter = {
  getDocument(options: {
    data?: Uint8Array;
    isEvalSupported: false;
    enableXfa: false;
    useWorkerFetch: false;
    useSystemFonts: false;
    disableFontFace: true;
    stopAtErrors: true;
    disableAutoFetch: true;
    useWasm: false;
    cMapPacked: true;
    cMapUrl: string;
    BinaryDataFactory: typeof PackedBinaryDataFactory;
    maxImageSize: number;
    verbosity: number;
  }): PdfLoadingTask;
};

function pdfJsOpenSettings(limits: Limits, data?: Uint8Array) {
  return {
    ...(data ? { data } : {}),
    isEvalSupported: false as const,
    enableXfa: false as const,
    useWorkerFetch: false as const,
    useSystemFonts: false as const,
    disableFontFace: true as const,
    stopAtErrors: true as const,
    disableAutoFetch: true as const,
    useWasm: false as const,
    cMapPacked: true as const,
    cMapUrl: "packed://cmaps/",
    BinaryDataFactory: PackedBinaryDataFactory,
    maxImageSize: limits.maxImagePixels,
    verbosity: 0,
  };
}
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
  onAnyPdf?(doc: unknown, signal: AbortSignal): Promise<void>;
  onScannedPdf?(doc: unknown, signal: AbortSignal): Promise<void>;
  onMixedPdf?(doc: unknown, signal: AbortSignal): Promise<void>;
  // Private client preparation may select a later bounded page range.
  mixedPdfProbeRange?: { start: number; end: number };
  pageRange?: { first: number; last: number };
  allowEmptyPdf?: boolean;
  extractPdfAnnotations?: boolean;
  // Range sessions keep one PDF.js document across page windows.
  retainPdfDocument?: boolean;
  limits?: Partial<ParsingLimits>;
};
type Limits = ParsingLimits;
type Budget = { limits: Limits; check(): void; signal: AbortSignal };
// Only the isolated Office entrypoint below receives this fixed budget. Normal
// caller-supplied options can still only tighten PARSING_LIMITS.
const isolatedOfficeOptions = new WeakSet<object>();
const isolatedImageOptions = new WeakSet<object>();
const isolatedLargePdfOptions = new WeakSet<object>();
export function markIsolatedLargePdfParserOptions(options: ParserOptions) {
  isolatedLargePdfOptions.add(options);
}
const bad = () => new IntakeError("INVALID_INPUT", 422);
const unsafe = () => new IntakeError("UNSAFE_OUTPUT", 422);
const tooLarge = () => new IntakeError("INVALID_INPUT", 413);
const utf8 = new TextDecoder("utf-8", { fatal: true });
const latin = new TextDecoder("latin1");

function limitsFor(options: ParserOptions): Limits {
  const limits: Limits = isolatedOfficeOptions.has(options)
    ? {
        ...PARSING_LIMITS,
        maxBytes: 100_000_000,
        maxZipExpandedBytes: 256 * 1024 * 1024,
      }
    : isolatedImageOptions.has(options)
      ? { ...PARSING_LIMITS, maxBytes: 100_000_000 }
      : isolatedLargePdfOptions.has(options)
        ? {
            ...PARSING_LIMITS,
            maxBytes: 100_000_000,
            timeoutMs: 120_000,
          }
        : { ...PARSING_LIMITS };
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
function crc32Update(crc: number, bytes: Uint8Array): number {
  for (const n of bytes) crc = crcTable[(crc ^ n) & 255] ^ (crc >>> 8);
  return crc;
}
function crc32(bytes: Uint8Array): number {
  return (crc32Update(0xffffffff, bytes) ^ 0xffffffff) >>> 0;
}
// These package images are never interpreted by the text parser. Large ones
// can be checked incrementally without retaining their decompressed bytes.
function passiveOfficeImage(name: string): boolean {
  return /^(?:word|ppt)\/media\/[^/]+\.(?:png|jpe?g)$/i.test(name);
}
function passiveOfficeImageLimit(limits: Limits): number {
  // The private container hashes and discards passive image entries without
  // retaining decompressed image bytes. Ordinary callers keep the old cap.
  return limits.maxBytes === 100_000_000 ? 100_000_000 : 20 * 1024 * 1024;
}
function decodePackagePath(value: string): string | null {
  // Never reinterpret encoded traversal, delimiters or another escape.
  if (/%(?:00|0[0-9a-f]|1[0-9a-f]|25|2e|2f|3a|3f|23|5c|7f)/i.test(value))
    return null;
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}
function pngInspection(bytes: Uint8Array, limits: Limits, checksum = crc32) {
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
      checksum(bytes.subarray(offset + 4, end - 4)) !== view.getUint32(end - 4)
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
// Derive the PNG default image without decoding pixels or trusting client
// screenshots. Original bytes are retained separately and remain the source.
function deriveAnimatedPngStillBounded(
  bytes: Uint8Array,
  maxBytes: number,
  checksum = crc32,
): Uint8Array | null {
  if (
    bytes.length < 8 ||
    bytes.length > maxBytes ||
    !starts(bytes, [137, 80, 78, 71, 13, 10, 26, 10])
  )
    return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const kept: Uint8Array[] = [bytes.subarray(0, 8)];
  let offset = 8,
    chunks = 0,
    seenControl = false,
    seenIdat = false,
    idatEnded = false,
    seenFrame = false,
    ended = false;
  let declaredFrames = 0,
    frames = 0,
    sequence = 0,
    width = 0,
    height = 0;
  let frameHasData = false,
    frameUsesIdat = false;
  while (offset + 12 <= bytes.length) {
    if (++chunks > 4096) throw tooLarge();
    const size = view.getUint32(offset),
      end = offset + 12 + size;
    if (end > bytes.length || end < offset) throw bad();
    const type = latin.decode(bytes.subarray(offset + 4, offset + 8));
    if (
      !/^[A-Za-z]{4}$/.test(type) ||
      checksum(bytes.subarray(offset + 4, end - 4)) !== view.getUint32(end - 4)
    )
      throw bad();
    if (seenIdat && type !== "IDAT") idatEnded = true;
    if (type === "IHDR") {
      if (offset !== 8 || size !== 13) throw bad();
      width = view.getUint32(offset + 8);
      height = view.getUint32(offset + 12);
    }
    if (type === "acTL") {
      if (
        seenControl ||
        seenIdat ||
        size !== 8 ||
        view.getUint32(offset + 8) < 1 ||
        view.getUint32(offset + 8) > 4096
      )
        throw bad();
      seenControl = true;
      declaredFrames = view.getUint32(offset + 8);
    } else if (type === "fcTL") {
      if (!seenControl || size !== 26 || (seenFrame && !frameHasData))
        throw bad();
      const frameWidth = view.getUint32(offset + 12),
        frameHeight = view.getUint32(offset + 16),
        x = view.getUint32(offset + 20),
        y = view.getUint32(offset + 24);
      if (
        view.getUint32(offset + 8) !== sequence++ ||
        !frameWidth ||
        !frameHeight ||
        x + frameWidth > width ||
        y + frameHeight > height ||
        (!seenIdat &&
          (x || y || frameWidth !== width || frameHeight !== height))
      )
        throw bad();
      frames++;
      seenFrame = true;
      frameHasData = false;
      frameUsesIdat = !seenIdat;
    } else if (type === "fdAT") {
      if (
        !seenControl ||
        !seenIdat ||
        !seenFrame ||
        frameUsesIdat ||
        size < 4 ||
        view.getUint32(offset + 8) !== sequence++
      )
        throw bad();
      frameHasData = true;
    } else {
      if (type === "IDAT") {
        if (idatEnded) throw bad();
        seenIdat = true;
        if (seenFrame) frameHasData = true;
      }
      kept.push(bytes.subarray(offset, end));
    }
    offset = end;
    if (type === "IEND") {
      if (size || offset !== bytes.length) throw bad();
      ended = true;
      break;
    }
  }
  if (!seenControl) return null;
  if (
    !ended ||
    !seenIdat ||
    !seenFrame ||
    !frameHasData ||
    frames !== declaredFrames
  )
    throw bad();
  const result = new Uint8Array(
    kept.reduce((sum, chunk) => sum + chunk.length, 0),
  );
  let position = 0;
  for (const chunk of kept) {
    result.set(chunk, position);
    position += chunk.length;
  }
  pngInspection(result, PARSING_LIMITS, checksum);
  return result;
}
export function deriveAnimatedPngStill(bytes: Uint8Array): Uint8Array | null {
  return deriveAnimatedPngStillBounded(bytes, 8 * 1024 * 1024);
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
// Return only the first complete JPEG when the remainder is a bounded ISO-BMFF
// video. Marker lengths and entropy byte-stuffing prevent mistaking embedded
// metadata bytes for the JPEG end marker. No video data is decoded or sent.
function deriveMotionJpegStillBounded(
  bytes: Uint8Array,
  maxBytes: number,
): Uint8Array | null {
  if (
    bytes.length < 4 ||
    bytes.length > maxBytes ||
    !starts(bytes, [255, 216, 255])
  )
    return null;
  let position = 2,
    scanning = false,
    end = -1,
    steps = 0;
  while (position < bytes.length) {
    if (++steps > bytes.length) throw bad();
    if (scanning && bytes[position] !== 255) {
      const next = bytes.indexOf(255, position);
      if (next < 0) return null;
      position = next;
      continue;
    }
    if (bytes[position] !== 255) return null;
    const markerStart = position;
    while (position < bytes.length && bytes[position] === 255) position++;
    if (position >= bytes.length) return null;
    const marker = bytes[position++];
    if (scanning && marker === 0) continue;
    if (scanning && (marker === 1 || (marker >= 0xd0 && marker <= 0xd7)))
      continue;
    if (marker === 0xd9) {
      end = position;
      break;
    }
    if (
      marker === 0xd8 ||
      marker === 0 ||
      marker === 1 ||
      (marker >= 0xd0 && marker <= 0xd7)
    )
      return null;
    if (position + 2 > bytes.length) return null;
    const length = bytes[position] * 256 + bytes[position + 1];
    if (length < 2 || position + length > bytes.length) return null;
    position += length;
    scanning = marker === 0xda;
    if (markerStart >= position) return null;
  }
  if (end < 0 || end === bytes.length) return null;
  let tail = -1;
  for (
    let candidate = end;
    candidate <= Math.min(end + 64, bytes.length - 8);
    candidate++
  ) {
    if (candidate > end && bytes[candidate - 1] !== 0) break;
    if (latin.decode(bytes.subarray(candidate + 4, candidate + 8)) === "ftyp") {
      tail = candidate;
      break;
    }
  }
  if (tail < 0) return null;
  let boxes = 0,
    first = true;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  while (tail < bytes.length) {
    if (++boxes > 4096 || tail + 8 > bytes.length) throw bad();
    let size = view.getUint32(tail),
      header = 8;
    const type = latin.decode(bytes.subarray(tail + 4, tail + 8));
    if (first && type !== "ftyp") throw bad();
    if (size === 1) {
      if (tail + 16 > bytes.length) throw bad();
      const extended = view.getBigUint64(tail + 8);
      if (extended > BigInt(Number.MAX_SAFE_INTEGER)) throw tooLarge();
      size = Number(extended);
      header = 16;
    } else if (size === 0) size = bytes.length - tail;
    if (
      size < header ||
      (first && size < header + 8) ||
      tail + size > bytes.length
    )
      throw bad();
    first = false;
    tail += size;
  }
  if (first || tail !== bytes.length) throw bad();
  const still = bytes.slice(0, end);
  jpegInspection(still, PARSING_LIMITS);
  return still;
}
export function deriveMotionJpegStill(bytes: Uint8Array): Uint8Array | null {
  return deriveMotionJpegStillBounded(bytes, 8 * 1024 * 1024);
}

/** Byte signatures and container checks; does not authorize or sanitize a file. */
function inspectUnchecked(
  bytes: Uint8Array,
  filename: string,
  options: ParserOptions,
): DocumentInspection {
  const limits = limitsFor(options),
    extension = checkBytes(bytes, filename, limits);
  if (extension === "pdf") {
    // PDF.js is authoritative for PDF readability; a header/EOF scan cannot
    // distinguish recoverable PDFs from unreadable bytes or authorize a source.
    return { mediaType: "application/pdf", byteLength: bytes.length };
  }
  if (
    (extension === "pptx" || extension === "docx") &&
    starts(bytes, [80, 75, 3, 4])
  ) {
    // ZIP validation is deliberately completed before inspecting Office XML.
    const budget = inspectionBudget(limits);
    const parts = unzipOffice(bytes, budget);
    validateOffice(officeContext(parts, budget, false), extension, budget);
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
export function inspectOriginalDocument(
  bytes: Uint8Array,
  filename: string,
  options: ParserOptions = {},
): DocumentInspection {
  if (/\.jpe?g$/i.test(filename)) {
    checkBytes(bytes, filename, limitsFor(options));
    const still = deriveMotionJpegStill(bytes);
    if (still)
      return {
        ...inspectDocument(still, filename, options),
        byteLength: bytes.length,
        defaultImageDerived: true,
      };
  }
  try {
    return inspectDocument(bytes, filename, options);
  } catch (error) {
    if (!/\.png$/i.test(filename)) throw error;
    checkBytes(bytes, filename, limitsFor(options));
    const still = deriveAnimatedPngStill(bytes);
    if (!still) throw error;
    const inspection = inspectDocument(still, filename, options);
    return {
      ...inspection,
      byteLength: bytes.length,
      defaultImageDerived: true,
    };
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
        throw new IntakeError("UNAVAILABLE", 503, true, "parser_timeout");
      }
    },
  };
}
async function timed<T>(
  limits: Limits,
  work: (budget: Budget) => Promise<T>,
  cancel?: () => void,
  signal?: AbortSignal,
  mapUnknown?: (error: unknown) => IntakeError,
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
        reject(new IntakeError("UNAVAILABLE", 503, true, "parser_timeout"));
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
    throw mapUnknown?.(error) ?? bad();
  } finally {
    clearTimeout(timer);
    controller.abort();
    signal?.removeEventListener("abort", abort);
  }
}
function checkPages(
  pages: readonly ParsedPage[],
  budget: Budget,
  allowEmpty = false,
  firstPage = 1,
) {
  if (!pages.length || pages.length > budget.limits.maxPages) throw tooLarge();
  let length = 0;
  for (const [index, page] of pages.entries()) {
    budget.check();
    if (page.page !== firstPage + index || typeof page.text !== "string")
      throw bad();
    length += page.text.length;
    if (length > budget.limits.maxTextChars) throw tooLarge();
    // Source/OCR text is untrusted data in every format. HTML, bidirectional
    // text and instruction examples are coursework too, never commands here.
  }
  if (!allowEmpty && !pages.some((page) => page.text.trim())) throw bad(); // OCR is never silently fabricated.
}
const defaultPdfLoader = async (): Promise<PdfJsAdapter> =>
  (await import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as PdfJsAdapter;

/** Retained PDF adapter; the revision 2 factory below dispatches all formats. */
export class PdfDocumentParser implements DocumentParser {
  constructor(private readonly options: ParserOptions = {}) {}
  // Rendering continuation pages does not consume parsed text. Keep this
  // separate from parse() so placeholders can never be mistaken for evidence.
  async renderPagesOnly(
    bytes: Uint8Array,
    filename: string,
    render: (doc: unknown, signal: AbortSignal) => Promise<void>,
  ): Promise<number> {
    const limits = limitsFor(this.options);
    if (checkBytes(bytes, filename, limits) !== "pdf")
      throw new IntakeError("INVALID_INPUT", 415);
    const source = Uint8Array.from(bytes);
    let task: PdfLoadingTask | undefined,
      destroyed = false;
    const destroy = () => {
      if (!destroyed && task) {
        destroyed = true;
        try {
          void Promise.resolve(task.destroy()).catch(() => {});
        } catch {
          /* best effort */
        }
      }
    };
    return timed(
      limits,
      async (budget) => {
        let pdf: PdfJsAdapter;
        try {
          pdf = await (this.options.loadPdfJs ?? defaultPdfLoader)();
        } catch {
          throw new IntakeError("UNAVAILABLE", 503, true, "parser_engine");
        }
        budget.check();
        if (budget.signal.aborted)
          throw new IntakeError("UNAVAILABLE", 503, true);
        task = pdf.getDocument(pdfJsOpenSettings(limits, source));
        let doc: PdfDocument;
        try {
          doc = await task.promise;
        } catch (error) {
          if (error instanceof Error && error.name === "PasswordException")
            throw new IntakeError("PDF_PASSWORD_REQUIRED", 422);
          throw error;
        }
        budget.check();
        if (!Number.isSafeInteger(doc.numPages) || doc.numPages < 1)
          throw bad();
        if (doc.numPages > limits.maxPages) throw tooLarge();
        await render(doc, budget.signal);
        budget.check();
        return doc.numPages;
      },
      destroy,
      this.options.signal,
    ).finally(destroy);
  }
  async parse(bytes: Uint8Array, filename: string): Promise<ParsedDocument> {
    const limits = limitsFor(this.options);
    if (checkBytes(bytes, filename, limits) !== "pdf")
      throw new IntakeError("INVALID_INPUT", 415);
    const source = Uint8Array.from(bytes);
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
          throw new IntakeError("UNAVAILABLE", 503, true, "parser_engine");
        }
        budget.check();
        if (budget.signal.aborted)
          throw new IntakeError("UNAVAILABLE", 503, true);
        task = pdf.getDocument(pdfJsOpenSettings(limits, source));
        let doc: PdfDocument;
        try {
          doc = await task.promise;
        } catch (error) {
          if (error instanceof Error && error.name === "PasswordException")
            throw new IntakeError("PDF_PASSWORD_REQUIRED", 422);
          throw error;
        }
        budget.check();
        if (!Number.isSafeInteger(doc.numPages) || doc.numPages < 1)
          throw bad();
        if (doc.numPages > limits.maxPages) throw tooLarge();
        const first = this.options.pageRange?.first ?? 1;
        const last = Math.min(
          this.options.pageRange?.last ?? doc.numPages,
          doc.numPages,
        );
        if (
          !Number.isSafeInteger(first) ||
          !Number.isSafeInteger(last) ||
          first < 1 ||
          last < first
        )
          throw bad();
        // Never read document actions, attachments or form/XFA values. When
        // enabled, only passive annotation comment strings are copied into a
        // separate channel; they are not page text or model evidence.
        const pages: ParsedPage[] = [],
          failedPages: number[] = [],
          uncertainOrderPages: number[] = [],
          visualEmptyPages: number[] = [];
        const pdfAnnotations: PdfAnnotations | undefined = this.options
          .extractPdfAnnotations
          ? { version: 1, entries: [], handwritingPages: [], partial: false }
          : undefined;
        let annotationCharacters = 0,
          annotationSeen = 0;
        let length = 0;
        for (let page = first; page <= last; page++) {
          budget.check();
          if (budget.signal.aborted)
            throw new IntakeError("UNAVAILABLE", 503, true);
          const previousLength = length;
          try {
            const p = await doc.getPage(page);
            if (pdfAnnotations) {
              try {
                const raw = await p.getAnnotations?.({ intent: "display" });
                budget.check();
                if (!Array.isArray(raw)) pdfAnnotations.partial = true;
                else
                  for (const value of raw) {
                    budget.check();
                    if (++annotationSeen > 2000) {
                      pdfAnnotations.partial = true;
                      break;
                    }
                    if (
                      !value ||
                      typeof value !== "object" ||
                      Array.isArray(value)
                    ) {
                      pdfAnnotations.partial = true;
                      continue;
                    }
                    const item = value as Record<string, unknown>,
                      subtype = item.subtype;
                    if (
                      subtype === "Ink" &&
                      !pdfAnnotations.handwritingPages.includes(page)
                    )
                      pdfAnnotations.handwritingPages.push(page);
                    if (
                      typeof subtype !== "string" ||
                      ![
                        "Text",
                        "FreeText",
                        "Highlight",
                        "Underline",
                        "StrikeOut",
                        "Squiggly",
                        "Caret",
                        "Stamp",
                        "Ink",
                      ].includes(subtype)
                    )
                      continue;
                    const contents =
                      item.contentsObj &&
                      typeof item.contentsObj === "object" &&
                      !Array.isArray(item.contentsObj)
                        ? (item.contentsObj as Record<string, unknown>).str
                        : undefined;
                    const rich =
                      item.richText &&
                      typeof item.richText === "object" &&
                      !Array.isArray(item.richText)
                        ? (item.richText as Record<string, unknown>).str
                        : undefined;
                    const text =
                      [contents, item.contents, rich]
                        .find(
                          (value): value is string =>
                            typeof value === "string" && Boolean(value.trim()),
                        )
                        ?.trim() ?? "";
                    if (!text) continue;
                    if (
                      pdfAnnotations.entries.length >= 200 ||
                      annotationCharacters >= 50000
                    ) {
                      pdfAnnotations.partial = true;
                      continue;
                    }
                    const remaining = Math.min(
                        4000,
                        50000 - annotationCharacters,
                      ),
                      kept = text.slice(0, remaining);
                    if (kept.length < text.length)
                      pdfAnnotations.partial = true;
                    pdfAnnotations.entries.push({ page, text: kept });
                    annotationCharacters += kept.length;
                  }
              } catch {
                pdfAnnotations.partial = true;
              }
            }
            const segments: string[] = [];
            const geometry: PdfTextItem[] = [];
            let previousItem: PdfTextItem | undefined;
            // PDF.js getTextContent uses ReadableStream async iteration, which
            // is absent in some Safari versions. The standard reader works there
            // and lets us retain cancellation and text limits between chunks.
            const reader = p.streamTextContent().getReader();
            let done = false,
              cancelled = false;
            const cancel = () => {
              if (done || cancelled) return;
              cancelled = true;
              try {
                void reader.cancel().catch(() => {});
              } catch {
                // Preserve the original bounded, sanitized parser failure.
              }
            };
            budget.signal.addEventListener("abort", cancel, { once: true });
            try {
              for (;;) {
                budget.check();
                if (budget.signal.aborted)
                  throw new IntakeError("UNAVAILABLE", 503, true);
                const chunk = await reader.read();
                if (budget.signal.aborted)
                  throw new IntakeError("UNAVAILABLE", 503, true);
                if (chunk.done) {
                  done = true;
                  break;
                }
                for (const item of chunk.value.items) {
                  if (item.str === undefined) continue;
                  if (typeof item.str !== "string") throw bad();
                  const separator = previousItem
                    ? pdfTextSeparator(previousItem, item)
                    : "";
                  length += item.str.length + separator.length;
                  if (length > limits.maxTextChars) throw tooLarge();
                  segments.push(separator, item.str);
                  if (geometry.length <= 1000) geometry.push(item);
                  previousItem = item;
                }
              }
            } finally {
              budget.signal.removeEventListener("abort", cancel);
              if (!done) cancel();
              reader.releaseLock();
            }
            const text = segments.join("");
            const ordered =
              p.rotate === 0 ? reorderedSingleColumn(geometry) : null;
            if (
              p.rotate === 0 &&
              ordered === null &&
              hasUncertainPdfOrder(geometry)
            )
              uncertainOrderPages.push(page);
            if (ordered !== null) {
              length += ordered.length - text.length;
              if (length > limits.maxTextChars) throw tooLarge();
            }
            const extracted = (ordered ?? text).trim();
            pages.push({ page, text: extracted });
            // The large PDF queue already requires independent visual review.
            // Conservatively flag every textless page in its text windows.
            // Building an operator list here fetches and decodes the scan again.
            if (
              !extracted &&
              ((this.options.pageRange &&
                isolatedLargePdfOptions.has(this.options)) ||
                (await pdfEmptyPageNeedsVisual(p)))
            )
              visualEmptyPages.push(page);
          } catch (error) {
            if (error instanceof IntakeError || budget.signal.aborted)
              throw error;
            // Preserve page identity without presenting unreadable bytes as
            // source. Resource limits and explicit cancellation still fail.
            length = previousLength;
            pages.push({ page, text: "" });
            failedPages.push(page);
            visualEmptyPages.push(page);
            if (pdfAnnotations) pdfAnnotations.partial = true;
          }
        }
        const scanned = !pages.some((page) => page.text.trim());
        if (scanned && failedPages.length)
          // A ranged window of a large PDF may fail on a transient range read
          // or memory error; the same window can succeed on retry. Only a
          // whole-document read reports the file itself as unreadable.
          throw this.options.pageRange
            ? new IntakeError("UNAVAILABLE", 503, true)
            : bad();
        checkPages(
          pages,
          budget,
          Boolean(this.options.onScannedPdf) ||
            this.options.allowEmptyPdf === true,
          first,
        );
        if (first === 1 && this.options.onAnyPdf)
          await this.options.onAnyPdf(doc, budget.signal);
        else if (first === 1 && scanned && this.options.onScannedPdf)
          await this.options.onScannedPdf(doc, budget.signal);
        else if (
          first === 1 &&
          !scanned &&
          this.options.onMixedPdf &&
          pages
            .slice(
              this.options.mixedPdfProbeRange?.start ?? 0,
              this.options.mixedPdfProbeRange?.end ?? 8,
            )
            .some(
              (page) =>
                !page.text.trim() && visualEmptyPages.includes(page.page),
            )
        )
          await this.options.onMixedPdf(doc, budget.signal);
        const notices: string[] = [];
        const list = (numbers: number[]) =>
          `${numbers.slice(0, 50).join("、")} 页${numbers.length > 50 ? `，另有 ${numbers.length - 50} 页` : ""}`;
        if (failedPages.length)
          notices.push(
            `PDF 页面文字提取失败（第 ${list(failedPages)}），请对照原件。`,
          );
        if (uncertainOrderPages.length)
          notices.push(
            `PDF 页面阅读顺序可能与显示不同（第 ${list(uncertainOrderPages)}），请对照原件。`,
          );
        return {
          mediaType: "application/pdf",
          pages,
          pageCount: doc.numPages,
          ...(visualEmptyPages.length ? { visualEmptyPages } : {}),
          ...(pdfAnnotations ? { pdfAnnotations } : {}),
          ...(notices.length ? { warnings: notices } : {}),
        };
      },
      this.options.retainPdfDocument ? undefined : destroy,
      this.options.signal,
      // Ranged windows of a large PDF read through a range transport. Only an
      // explicit document-format error makes the file invalid; other engine or
      // transport errors are transient and retryable for the same window.
      this.options.pageRange
        ? (error) =>
            error instanceof Error &&
            [
              "InvalidPDFException",
              "FormatError",
              "XRefParseException",
              "MissingPDFException",
            ].includes(error.name)
              ? bad()
              : new IntakeError("UNAVAILABLE", 503, true)
        : undefined,
    ).finally(() => {
      if (!this.options.retainPdfDocument) destroy();
    });
  }
}
export const createPdfDocumentParser = (
  options: ParserOptions = {},
): DocumentParser => new PdfDocumentParser(options);

type ZipEntry = {
  name: string;
  normalizedName: string;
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
  const ordinaryDiskCount = view.getUint16(eocd + 8, true),
    ordinaryCount = view.getUint16(eocd + 10, true),
    ordinarySize = view.getUint32(eocd + 12, true),
    ordinaryStart = view.getUint32(eocd + 16, true);
  let count = ordinaryCount,
    centralSize = ordinarySize,
    centralStart = ordinaryStart,
    centralEnd = eocd;
  if (
    ordinaryDiskCount === 65535 ||
    ordinaryCount === 65535 ||
    ordinarySize === 0xffffffff ||
    ordinaryStart === 0xffffffff
  ) {
    const locator = eocd - 20;
    if (
      locator < 0 ||
      view.getUint32(locator, true) !== 0x07064b50 ||
      view.getUint32(locator + 4, true) !== 0 ||
      view.getUint32(locator + 16, true) !== 1
    )
      throw bad();
    const read64 = (position: number) => {
      const value = view.getBigUint64(position, true);
      if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw tooLarge();
      return Number(value);
    };
    const zip64 = read64(locator + 8);
    if (zip64 + 56 > locator || view.getUint32(zip64, true) !== 0x06064b50)
      throw bad();
    const size = read64(zip64 + 4);
    if (
      size < 44 ||
      zip64 + 12 + size !== locator ||
      view.getUint32(zip64 + 16, true) ||
      view.getUint32(zip64 + 20, true)
    )
      throw bad();
    const diskCount = read64(zip64 + 24);
    count = read64(zip64 + 32);
    centralSize = read64(zip64 + 40);
    centralStart = read64(zip64 + 48);
    if (
      diskCount !== count ||
      (ordinaryDiskCount !== 65535 && ordinaryDiskCount !== count) ||
      (ordinaryCount !== 65535 && ordinaryCount !== count) ||
      (ordinarySize !== 0xffffffff && ordinarySize !== centralSize) ||
      (ordinaryStart !== 0xffffffff && ordinaryStart !== centralStart)
    )
      throw bad();
    centralEnd = zip64;
  }
  if (
    !count ||
    (centralEnd === eocd && count !== ordinaryDiskCount) ||
    centralStart + centralSize !== centralEnd
  )
    throw bad();
  if (count > limits.maxZipEntries) throw tooLarge();
  let cursor = centralStart,
    total = 0,
    highRatioExtra = 0;
  const entries: ZipEntry[] = [],
    names = new Set<string>(),
    folded = new Set<string>();
  for (let i = 0; i < count; i++) {
    budget.check();
    if (cursor + 46 > centralEnd || view.getUint32(cursor, true) !== 0x02014b50)
      throw bad();
    const nameSize = view.getUint16(cursor + 28, true),
      extraSize = view.getUint16(cursor + 30, true),
      commentSize = view.getUint16(cursor + 32, true),
      end = cursor + 46 + nameSize + extraSize + commentSize;
    if (end > centralEnd) throw bad();
    const name = utf8.decode(
        bytes.subarray(cursor + 46, cursor + 46 + nameSize),
      ),
      flags = view.getUint16(cursor + 8, true),
      method = view.getUint16(cursor + 10, true);
    let compressed = view.getUint32(cursor + 20, true),
      expanded = view.getUint32(cursor + 24, true),
      offset = view.getUint32(cursor + 42, true);
    let extra = cursor + 46 + nameSize;
    const extraEnd = extra + extraSize;
    let foundZip64 = false;
    while (extra < extraEnd) {
      if (extra + 4 > extraEnd) throw bad();
      const id = view.getUint16(extra, true),
        size = view.getUint16(extra + 2, true);
      extra += 4;
      if (extra + size > extraEnd) throw bad();
      if (id === 1) {
        if (foundZip64) throw bad();
        foundZip64 = true;
        let position = extra;
        const readSize = () => {
          if (position + 8 > extra + size) throw bad();
          const value = view.getBigUint64(position, true);
          position += 8;
          if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw tooLarge();
          return Number(value);
        };
        if (expanded === 0xffffffff) expanded = readSize();
        if (compressed === 0xffffffff) compressed = readSize();
        if (offset === 0xffffffff) offset = readSize();
        if (position !== extra + size) throw bad();
      }
      extra += size;
    }
    const normalizedName = decodePackagePath(name);
    if (normalizedName === null) throw bad();
    if (
      !name ||
      name.length > 240 ||
      /[\x00-\x1f\x7f\\:%?#]/.test(normalizedName) ||
      normalizedName.startsWith("/") ||
      normalizedName.split("/").some((p) => p === "." || p === "..") ||
      names.has(name) ||
      folded.has(normalizedName.toLowerCase()) ||
      // DEFLATE bits 1/2 describe compression level; they do not encrypt or
      // authorize features. Stored entries still forbid those method-only bits.
      flags & ~(method === 8 ? 0x80e : 0x808) ||
      ![0, 8].includes(method) ||
      view.getUint16(cursor + 34, true) ||
      [compressed, expanded, offset].includes(0xffffffff)
    )
      throw bad();
    if (
      // Reject actual active-package locations, not words such as
      // "macroeconomics" or passive media/printer settings. These extra parts
      // are never rendered, executed or passed to an external resolver.
      /(?:^|\/)(?:vbaProject(?:Signature)?\.bin|activeX)(?:\/|$)|\.(?:exe|dll)$/i.test(
        normalizedName,
      )
    )
      throw unsafe();
    total += expanded;
    const highRatio =
      expanded > Math.max(1, compressed) * limits.maxCompressionRatio;
    if (
      highRatio &&
      limits.maxCompressionRatio === PARSING_LIMITS.maxCompressionRatio &&
      expanded > 256 * 1024
    )
      highRatioExtra += expanded - 256 * 1024;
    if (
      expanded >
        (passiveOfficeImage(normalizedName) &&
        limits.maxZipEntryBytes === PARSING_LIMITS.maxZipEntryBytes
          ? passiveOfficeImageLimit(limits)
          : limits.maxZipEntryBytes) ||
      total > limits.maxZipExpandedBytes ||
      (highRatio &&
        (limits.maxCompressionRatio !== PARSING_LIMITS.maxCompressionRatio ||
          expanded > 1024 * 1024 ||
          highRatioExtra > 2 * 1024 * 1024))
    )
      throw tooLarge();
    entries.push({
      name,
      normalizedName,
      flags,
      method,
      compressed,
      expanded,
      offset,
      crc: view.getUint32(cursor + 16, true),
    });
    names.add(name);
    folded.add(normalizedName.toLowerCase());
    cursor = end;
  }
  if (cursor !== centralEnd) throw bad();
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
    let localCompressed = view.getUint32(p + 18, true);
    let localExpanded = view.getUint32(p + 22, true);
    if (
      !(entry.flags & 8) &&
      (localCompressed === 0xffffffff || localExpanded === 0xffffffff)
    ) {
      let cursor = p + 30 + nameSize;
      const extraEnd = cursor + extraSize;
      let found = false;
      while (cursor < extraEnd) {
        if (cursor + 4 > extraEnd) throw bad();
        const id = view.getUint16(cursor, true),
          length = view.getUint16(cursor + 2, true);
        cursor += 4;
        if (cursor + length > extraEnd) throw bad();
        if (id === 1) {
          if (found) throw bad();
          found = true;
          let at = cursor;
          const readSize = () => {
            if (at + 8 > cursor + length) throw bad();
            const value = view.getBigUint64(at, true);
            at += 8;
            if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw tooLarge();
            return Number(value);
          };
          if (localExpanded === 0xffffffff) localExpanded = readSize();
          if (localCompressed === 0xffffffff) localCompressed = readSize();
        }
        cursor += length;
      }
      if (!found) throw bad();
    }
    if (
      !(entry.flags & 8) &&
      (view.getUint32(p + 14, true) !== entry.crc ||
        localCompressed !== entry.compressed ||
        localExpanded !== entry.expanded)
    )
      throw bad();
    ranges.push([p, end]);
    const discardImage =
      passiveOfficeImage(entry.normalizedName) &&
      entry.expanded > limits.maxZipEntryBytes;
    let checksum = 0xffffffff;
    let data: Uint8Array;
    if (entry.method === 0) {
      if (entry.compressed !== entry.expanded) throw bad();
      const contents = bytes.subarray(start, end);
      for (let pos = 0; pos < contents.length; pos += 65536) {
        budget.check();
        checksum = crc32Update(checksum, contents.subarray(pos, pos + 65536));
      }
      data = discardImage ? new Uint8Array() : contents.slice();
    } else {
      const chunks: Uint8Array[] = [];
      let size = 0;
      // Check actual output incrementally, not only attacker-controlled headers.
      const stream = new Inflate((chunk) => {
        size += chunk.length;
        if (
          size > entry.expanded ||
          size >
            (discardImage
              ? passiveOfficeImageLimit(limits)
              : limits.maxZipEntryBytes)
        )
          throw tooLarge();
        checksum = crc32Update(checksum, chunk);
        if (!discardImage) chunks.push(chunk);
      });
      for (let pos = start; pos < end; pos += 1024) {
        budget.check();
        stream.push(
          bytes.subarray(pos, Math.min(end, pos + 1024)),
          pos + 1024 >= end,
        );
      }
      if (size !== entry.expanded) throw bad();
      data = new Uint8Array(discardImage ? 0 : size);
      let pos = 0;
      for (const chunk of chunks) {
        data.set(chunk, pos);
        pos += chunk.length;
      }
    }
    if ((checksum ^ 0xffffffff) >>> 0 !== entry.crc) throw bad();
    parts.set(entry.normalizedName, data);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < ranges.length; i++)
    if (ranges[i][0] < ranges[i - 1][1]) throw bad();
  return parts;
}

type XmlNode = {
  name: string;
  attributes: Record<string, string>;
  namespaces: Readonly<Record<string, string>>;
  children: (XmlNode | string)[];
};
const xmlNamespace = "http://www.w3.org/XML/1998/namespace";
const xmlnsNamespace = "http://www.w3.org/2000/xmlns/";
const xmlNameStart =
  "A-Z_a-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u02FF\\u0370-\\u037D\\u037F-\\u1FFF\\u200C-\\u200D\\u2070-\\u218F\\u2C00-\\u2FEF\\u3001-\\uD7FF\\uF900-\\uFDCF\\uFDF0-\\uFFFD\\u{10000}-\\u{EFFFF}";
const xmlNamePart = `[${xmlNameStart}][${xmlNameStart}0-9.\\-\\u00B7\\u0300-\\u036F\\u203F-\\u2040]*`;
const xmlName = new RegExp(`^${xmlNamePart}(?::${xmlNamePart})?$`, "u");
const xmlPrefix = new RegExp(`^${xmlNamePart}$`, "u");

const strictOfficeNamespaces: Record<string, string> = {
  "http://purl.oclc.org/ooxml/wordprocessingml/main":
    "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
  "http://purl.oclc.org/ooxml/presentationml/main":
    "http://schemas.openxmlformats.org/presentationml/2006/main",
  "http://purl.oclc.org/ooxml/drawingml/main":
    "http://schemas.openxmlformats.org/drawingml/2006/main",
  "http://purl.oclc.org/ooxml/officeDocument/relationships":
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
};
function canonicalOfficeNamespace(uri: string): string {
  return Object.hasOwn(strictOfficeNamespaces, uri)
    ? strictOfficeNamespaces[uri]
    : uri;
}

function xmlNamespaces(
  attributes: Record<string, string>,
  parent?: Readonly<Record<string, string>>,
): Record<string, string> {
  // Persistent scope chains avoid copying every ancestor binding per node.
  // A declaration applies to its own element/subtree, never a sibling.
  const scope: Record<string, string> = Object.create(parent ?? null);
  if (!parent) scope.xml = xmlNamespace;
  for (const [name, uri] of Object.entries(attributes)) {
    if (name !== "xmlns" && !name.startsWith("xmlns:")) continue;
    const prefix = name === "xmlns" ? "" : name.slice(6);
    if (
      (name.startsWith("xmlns:") && !prefix) ||
      (prefix && (!xmlPrefix.test(prefix) || !uri)) ||
      prefix === "xmlns" ||
      uri === xmlnsNamespace ||
      (prefix === "xml" ? uri !== xmlNamespace : uri === xmlNamespace)
    )
      throw bad();
    scope[prefix] = uri;
  }
  return scope;
}
function expandedXmlName(
  name: string,
  scope: Readonly<Record<string, string>>,
  attribute = false,
): string {
  if (!xmlName.test(name)) throw bad();
  const separator = name.indexOf(":");
  const prefix = separator < 0 ? "" : name.slice(0, separator);
  if (prefix === "xmlns" || (prefix && !scope[prefix])) throw bad();
  return (
    canonicalOfficeNamespace(
      prefix ? scope[prefix] : attribute ? "" : (scope[""] ?? ""),
    ) +
    "\0" +
    (separator < 0 ? name : name.slice(separator + 1))
  );
}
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
// conventional OOXML names with scoped namespace bindings, balanced XML only;
// no browser DOM or evaluation.
function parseXml(
  bytes: Uint8Array,
  budget?: Budget,
  onParsed?: (nodeCount: number) => void,
): XmlNode {
  const encoding =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? "utf-16le"
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? "utf-16be"
        : "utf-8";
  let source: string;
  try {
    source = (
      encoding === "utf-8" ? utf8 : new TextDecoder(encoding, { fatal: true })
    )
      .decode(bytes)
      .replace(/^\uFEFF/, "");
  } catch {
    throw bad();
  }
  const declaration = /^<\?xml\s+([^?]*)\?>/i.exec(source)?.[1];
  const declared =
    declaration &&
    /\bencoding\s*=\s*["']([^"']+)["']/i.exec(declaration)?.[1]?.toLowerCase();
  if (
    declared &&
    !(encoding === "utf-8"
      ? declared === "utf-8"
      : declared === "utf-16" || declared === encoding)
  )
    throw bad();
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
    } else if (source.startsWith("<![CDATA[", position)) {
      end = source.indexOf("]]>", position + 9);
      if (end < 0) throw bad();
      end += 3;
    } else if (source.startsWith("<!", position)) {
      // No declaration/DTD/entity resolution. Declaration-looking examples
      // inside comments or CDATA remain inert text.
      throw unsafe();
    } else {
      // A quoted '>' is attribute data, not the end of the element token.
      let quote = "";
      for (end = position + 1; end < source.length; end++) {
        if (end % 1024 === 0) budget?.check();
        const char = source[end];
        if (char === "<") throw bad();
        if (quote) {
          if (char === quote) quote = "";
        } else if (char === '"' || char === "'") quote = char;
        else if (char === ">") break;
      }
      if (end === source.length || quote) throw bad();
      end++;
    }
    tokens.push(source.slice(position, end));
    position = end;
  }
  const stack: XmlNode[] = [],
    roots: XmlNode[] = [];
  let nodeCount = 0,
    visitedNodes = 0,
    tokenCount = 0;
  // Bold run formatting does not contribute source text. Drop only the
  // fully validated, exactly recognized subtree; unknown attributes or
  // children stay in the tree for the ordinary Office activity scan.
  const pruneBoldFormatting = (node: XmlNode, parent: XmlNode | undefined) => {
    const word = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
    if (
      !parent ||
      expandedXmlName(parent.name, parent.namespaces) !== word + "\0r" ||
      expandedXmlName(node.name, node.namespaces) !== word + "\0rPr" ||
      Object.keys(node.attributes).length
    )
      return;
    if (
      node.children.length > 1 ||
      node.children.some((child) => {
        if (typeof child === "string") return Boolean(child.trim());
        if (
          expandedXmlName(child.name, child.namespaces) !== word + "\0b" ||
          child.children.length
        )
          return true;
        const attributes = Object.entries(child.attributes);
        return (
          attributes.length > 1 ||
          attributes.some(
            ([name, value]) =>
              name === "xmlns" ||
              name.startsWith("xmlns:") ||
              expandedXmlName(name, child.namespaces, true) !==
                word + "\0val" ||
              !/^(?:0|1|true|false|on|off)$/i.test(value),
          )
        );
      })
    )
      return;
    if (parent.children.at(-1) !== node) throw bad();
    parent.children.pop();
    nodeCount -=
      1 + node.children.filter((child) => typeof child !== "string").length;
  };
  for (const token of tokens) {
    if (++tokenCount % 1024 === 0) budget?.check();
    if (token.startsWith("<!--")) {
      if (token.slice(4, -3).includes("--")) throw bad();
      continue;
    }
    if (token.startsWith("<?")) {
      // Processing instructions (including stylesheet hints) are metadata in
      // this reader. Never execute them, fetch their URLs, or extract them.
      const pi = /^<\?([^\s?]+)(?:\s[\s\S]*)?\?>$/.exec(token);
      if (!pi || !xmlName.test(pi[1])) throw bad();
      if (pi[1].toLowerCase() !== "xml") continue;
      if (
        roots.length ||
        stack.length ||
        !/^<\?xml\s+(?:version|encoding|standalone)\b[^?]*\?>$/.test(token)
      )
        throw bad();
      continue;
    }
    if (token.startsWith("<![CDATA[")) {
      if (!stack.length) throw bad();
      stack.at(-1)!.children.push(token.slice(9, -3));
      continue;
    }
    if (!token.startsWith("<")) {
      if (token.includes("]]>")) throw bad();
      const text = xmlEntities(token);
      if (stack.length) stack.at(-1)!.children.push(text);
      else if (text.trim()) throw bad();
      continue;
    }
    if (token.startsWith("</")) {
      const match = /^<\/([^\s>]+)\s*>$/.exec(token);
      const closed = stack.pop();
      if (!match || !closed || closed.name !== match[1]) throw bad();
      pruneBoldFormatting(closed, stack.at(-1));
      continue;
    }
    const match = /^<([^\s/>]+)([\s\S]*?)(\/?)>$/.exec(token);
    if (!match) throw bad();
    const attributes: Record<string, string> = Object.create(null);
    let rest = match[2],
      attributeCount = 0;
    while (rest.trim()) {
      if (++attributeCount > 128) throw tooLarge();
      const attr = /^\s+([^\s=/>]+)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/.exec(rest);
      if (!attr || Object.hasOwn(attributes, attr[1])) throw bad();
      attributes[attr[1]] = xmlEntities(attr[2] ?? attr[3]);
      rest = rest.slice(attr[0].length);
    }
    if (++visitedNodes > 131072 || ++nodeCount > 65536) throw tooLarge();
    const namespaces = xmlNamespaces(attributes, stack.at(-1)?.namespaces);
    expandedXmlName(match[1], namespaces);
    const expandedAttributes = new Set<string>();
    for (const name of Object.keys(attributes)) {
      if (name === "xmlns" || name.startsWith("xmlns:")) continue;
      const expanded = expandedXmlName(name, namespaces, true);
      if (expandedAttributes.has(expanded)) throw bad();
      expandedAttributes.add(expanded);
    }
    const node: XmlNode = {
      name: match[1],
      attributes,
      namespaces,
      children: [],
    };
    if (stack.length) stack.at(-1)!.children.push(node);
    else roots.push(node);
    if (!match[3]) {
      stack.push(node);
      if (stack.length > 256) throw tooLarge();
    } else pruneBoldFormatting(node, stack.at(-1));
  }
  if (stack.length || roots.length !== 1) throw bad();
  onParsed?.(nodeCount);
  return roots[0];
}
function nodes(root: XmlNode, name: string, namespace?: string): XmlNode[] {
  const result: XmlNode[] = [];
  const visit = (node: XmlNode) => {
    const expanded = namespace
      ? expandedXmlName(node.name, node.namespaces)
      : "";
    const wanted = namespace ? `${namespace}\0${name.split(":").at(-1)}` : "";
    if (namespace && node.name === name && expanded !== wanted) throw bad();
    if (
      name === "*" ||
      (namespace ? expanded === wanted : node.name === name)
    ) {
      result.push(node);
    }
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
const mathNs = "http://schemas.openxmlformats.org/officeDocument/2006/math";
const relNs = "http://schemas.openxmlformats.org/package/2006/relationships";
const contentTypesNs =
  "http://schemas.openxmlformats.org/package/2006/content-types";
const officeDocumentRelNs =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const compatibilityNs =
  "http://schemas.openxmlformats.org/markup-compatibility/2006";
function supportsOfficeChoice(choice: XmlNode): boolean {
  const prefixes = choice.attributes.Requires?.trim().split(/\s+/u) ?? [];
  return (
    prefixes.length > 0 &&
    prefixes.every((prefix) =>
      [wordNs, drawingNs, presentationNs].includes(
        canonicalOfficeNamespace(choice.namespaces[prefix] ?? ""),
      ),
    )
  );
}
const asciiLower = (value: string) =>
  value.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
// Active OOXML relationship/content-type tokens are delimited components.
// Ordinary data words such as "macroeconomics" are not macro declarations.
const activeOfficeType =
  /(?:^|[\/.;+_-])(?:vba(?:project(?:signature)?|data)?|macro(?:enabled)?|oleobject|activex(?:control)?|attachedtemplate)(?=$|[\/.;+_-])/i;
function relationships(
  root: XmlNode,
  part: string,
  parts: Map<string, Uint8Array>,
  caseIndex: ReadonlyMap<string, string>,
) {
  if (expandedXmlName(root.name, root.namespaces) !== relNs + "\0Relationships")
    throw bad();
  const result = new Map<string, string>();
  const seen = new Set<string>();
  for (const rel of root.children) {
    if (typeof rel === "string") {
      if (rel.trim()) throw bad();
      continue;
    }
    if (
      expandedXmlName(rel.name, rel.namespaces) !== relNs + "\0Relationship" ||
      rel.children.some((child) => typeof child !== "string" || child.trim())
    )
      throw bad();
    const {
      Id: id,
      Type: type,
      Target: target,
      TargetMode: mode,
    } = rel.attributes;
    if (!id || !type || seen.has(id)) throw bad();
    seen.add(id);
    // Hyperlink targets are inert metadata, not package resources. Never put
    // them in the resolution map, fetch them, or turn them into HTML/actions.
    // Empty targets, URI schemes and document-local anchors do not affect text.
    if (
      type === officeDocumentRelNs + "/hyperlink" ||
      type ===
        "http://purl.oclc.org/ooxml/officeDocument/relationships/hyperlink"
    )
      continue;
    if (!target) throw bad();
    // An external Word template is metadata only: never resolve it or add it
    // to the package relationship map. The extracted text is the cached body.
    if (
      asciiLower(part) === "word/_rels/settings.xml.rels" &&
      mode === "External" &&
      (type === officeDocumentRelNs + "/attachedTemplate" ||
        type ===
          "http://purl.oclc.org/ooxml/officeDocument/relationships/attachedTemplate")
    )
      continue;
    if (
      [
        officeDocumentRelNs + "/oleObject",
        "http://purl.oclc.org/ooxml/officeDocument/relationships/oleObject",
      ].includes(type)
    )
      continue;
    if (activeOfficeType.test(type)) throw unsafe();
    // External references are omitted from the internal resolution map. A
    // linked image/media resource is not needed for text extraction; no URL
    // scheme is resolved, fetched or converted to an executable action.
    if (mode === "External") continue;
    const localTarget = decodePackagePath(target);
    if (localTarget === null) throw unsafe();
    if (
      (mode !== undefined && mode !== "Internal") ||
      /^(?:[A-Za-z][\w+.-]*:|\/\/|\\)|[\x00-\x1f\\%#?]/.test(localTarget)
    )
      throw unsafe();
    // OPC permits a single leading slash for an internal package-root part.
    // It resets the relationship source directory, never names a filesystem
    // path; authority URLs, encoded paths and traversal above root stay denied.
    const base =
      localTarget.startsWith("/") || part === "_rels/.rels"
        ? []
        : part.split("/").slice(0, -2);
    for (const segment of localTarget.split("/")) {
      if (segment === "..") {
        if (!base.length) throw unsafe();
        base.pop();
      } else if (segment && segment !== ".") base.push(segment);
    }
    const name = base.join("/");
    const actual = parts.has(name) ? name : caseIndex.get(asciiLower(name));
    if (!actual) {
      // Some exporters retain a printer-settings relationship without the
      // optional binary. It is never read for document text or executed.
      if (
        type === officeDocumentRelNs + "/printerSettings" ||
        type ===
          "http://purl.oclc.org/ooxml/officeDocument/relationships/printerSettings"
      )
        continue;
      throw bad();
    }
    result.set(id, actual);
  }
  return result;
}
// Private to one inspection/parse call. Limit retained trees independently of
// accepted file limits; a cache miss always performs the original validation.
function officeContext(
  parts: Map<string, Uint8Array>,
  budget: Budget,
  extracting: boolean,
) {
  const xml = new Map<string, XmlNode>();
  const rels = new Map<string, Map<string, string>>();
  const caseIndex = new Map(
    [...parts.keys()].map((name) => [asciiLower(name), name]),
  );
  let cachedBytes = 0,
    cachedNodes = 0;
  const readXml = (name: string): XmlNode => {
    budget.check();
    const hit = xml.get(name);
    if (hit) return hit;
    const actual = parts.has(name) ? name : caseIndex.get(asciiLower(name));
    const bytes = actual ? parts.get(actual) : undefined;
    if (!bytes) throw bad();
    let nodeCount = 0;
    const root = parseXml(bytes, budget, (count) => {
      nodeCount = count;
    });
    const reusable =
      name === "[Content_Types].xml" ||
      (extracting &&
        /^(?:word\/(?:document|styles)\.xml|ppt\/presentation\.xml|ppt\/_rels\/presentation\.xml\.rels|ppt\/slides\/slide[0-9]+\.xml)$/i.test(
          name,
        ));
    if (
      reusable &&
      cachedBytes + bytes.length <= 256 * 1024 &&
      cachedNodes + nodeCount <= 4096
    ) {
      xml.set(name, root);
      cachedBytes += bytes.length;
      cachedNodes += nodeCount;
    }
    return root;
  };
  return {
    parts,
    hasPart: (name: string) =>
      parts.has(name) || caseIndex.has(asciiLower(name)),
    readXml,
    relationships(name: string, root?: XmlNode): Map<string, string> {
      budget.check();
      const hit = rels.get(name);
      if (hit) return hit;
      const result = relationships(
        root ?? readXml(name),
        name,
        parts,
        caseIndex,
      );
      if (xml.has(name)) rels.set(name, result);
      return result;
    },
  };
}
type OfficeContext = ReturnType<typeof officeContext>;

// Recognize the same passive TOC grammar with one forward pass. In particular,
// runs of whitespace cannot be partitioned exponentially on malformed input.
function passiveTocInstruction(instruction: string): boolean {
  let at = 0;
  const whitespace = (ch: string | undefined) =>
    ch !== undefined && " \t\r\n".includes(ch);
  const skipSpace = () => {
    while (whitespace(instruction[at])) at++;
  };
  skipSpace();
  if (instruction.slice(at, at + 3).toUpperCase() !== "TOC") return false;
  at += 3;
  if (at < instruction.length && !whitespace(instruction[at])) return false;
  while (at < instruction.length) {
    skipSpace();
    if (at === instruction.length) return true;
    if (instruction[at] !== "\\" || !/[a-z]/i.test(instruction[at + 1] ?? ""))
      return false;
    at += 2;
    if (at === instruction.length) return true;
    if (!whitespace(instruction[at])) return false;
    skipSpace();
    if (at === instruction.length) return true;
    if (instruction[at] === "\\") continue;
    let length = 0;
    if (instruction[at] === '"') {
      at++;
      const start = at;
      while (at < instruction.length && instruction[at] !== '"') {
        const code = instruction.charCodeAt(at++);
        if (code < 32 || code === 127 || code === 92 || ++length > 128)
          return false;
      }
      // A local style specifier never needs a file or executable URI.
      if (
        /^\s*(?:(?:file|javascript|vbscript)\s*:|data\s*:\s*(?:[,;]|[^\s,]+(?:\/|%2f)))/i.test(
          instruction.slice(start, at),
        )
      )
        return false;
      if (!length || instruction[at++] !== '"') return false;
    } else {
      while (at < instruction.length && /[a-z0-9_-]/i.test(instruction[at])) {
        at++;
        if (++length > 128) return false;
      }
      if (!length) return false;
    }
    if (at < instruction.length && !whitespace(instruction[at])) return false;
  }
  return true;
}

function passiveWordInstruction(instruction: string): boolean {
  // Read cached w:t results only; never update/evaluate fields or resolve their
  // targets. Admit bounded pagination, local references and date fields along
  // with Word's standard TOC instruction and local TOC anchors.
  // Other fields and non-Word metadata remain rejected.
  return (
    instruction.length <= 256 &&
    (/^[ \t\r\n]*(?:PAGE|NUMPAGES|SECTION|SECTIONPAGES)(?:[ \t\r\n]+\\\*[ \t\r\n]+(?:MERGEFORMAT|CHARFORMAT|Arabic|ROMAN|ALPHABETIC))?[ \t\r\n]*$/i.test(
      instruction,
    ) ||
      passiveTocInstruction(instruction) ||
      /^[ \t\r\n]*HYPERLINK(?:[ \t\r\n]+\\l)?[ \t\r\n]+(?:"[^"\\\x00-\x1f\x7f]{1,512}"|[^\s"\\\x00-\x1f\x7f]{1,512})[ \t\r\n]*$/i.test(
        instruction,
      ) ||
      /^[ \t\r\n]*(?:TITLE|SUBJECT|AUTHOR|KEYWORDS|COMMENTS|FILENAME)(?:[ \t\r\n]+\\\*[ \t\r\n]+MERGEFORMAT)?[ \t\r\n]*$/i.test(
        instruction,
      ) ||
      /^[ \t\r\n]*SEQ[ \t\r\n]+[\p{L}_][\p{L}\p{M}\p{N}_]{0,127}(?:[ \t\r\n]+\\\*[ \t\r\n]+(?:ARABIC|ROMAN|ALPHABETIC|MERGEFORMAT))?[ \t\r\n]*$/iu.test(
        instruction,
      ) ||
      /^[ \t\r\n]*(?:DATE|TIME|CREATEDATE|SAVEDATE|PRINTDATE)(?:[ \t\r\n]+\\@[ \t\r\n]+"[^"\\\p{Cc}]{1,80}")?(?:[ \t\r\n]+\\\*[ \t\r\n]+MERGEFORMAT)?[ \t\r\n]*$/iu.test(
        instruction,
      ) ||
      /^[ \t\r\n]*(?:PAGE)?REF[ \t\r\n]+(?:"[A-Za-z_][A-Za-z0-9_]{0,127}"|[A-Za-z_][A-Za-z0-9_]{0,127})(?:[ \t\r\n]+\\h)?(?:[ \t\r\n]+\\\*[ \t\r\n]+MERGEFORMAT)?[ \t\r\n]*$/i.test(
        instruction,
      ) ||
      /^[ \t\r\n]*STYLEREF[ \t\r\n]+(?:"[^"\\\x00-\x1f\x7f]{1,128}"|[A-Za-z0-9_]{1,128})(?:[ \t\r\n]+\\[a-zA-Z])*[ \t\r\n]*$/i.test(
        instruction,
      ) ||
      /^[ \t\r\n]*DOCPROPERTY[ \t\r\n]+(?:"[^"\\\x00-\x1f\x7f]{1,128}"|[A-Za-z0-9_]{1,128})(?:[ \t\r\n]+\\\*[ \t\r\n]+(?:MERGEFORMAT|CHARFORMAT))?[ \t\r\n]*$/i.test(
        instruction,
      ) ||
      /^[ \t\r\n]*NOTEREF[ \t\r\n]+(?:"[A-Za-z_][A-Za-z0-9_]{0,127}"|[A-Za-z_][A-Za-z0-9_]{0,127})(?:[ \t\r\n]+\\[a-zA-Z])*[ \t\r\n]*$/i.test(
        instruction,
      ) ||
      /^[ \t\r\n]*CITATION[ \t\r\n]+[A-Za-z0-9_]{1,128}(?:[ \t\r\n]+\\(?:l[ \t\r\n]+[1-9][0-9]{0,4}|[a-zA-Z](?:[ \t\r\n]+"[^"\\\x00-\x1f\x7f]{1,128}")?))*[ \t\r\n]*$/i.test(
        instruction,
      ))
  );
}

function wordAttribute(node: XmlNode, local: string): string | undefined {
  return Object.entries(node.attributes).find(
    ([key]) =>
      key.endsWith(":" + local) &&
      expandedXmlName(key, node.namespaces, true) === wordNs + "\0" + local,
  )?.[1];
}
function passiveWordFields(all: XmlNode[], part: string): Set<XmlNode> {
  const accepted = new Set<XmlNode>(),
    attached = new Set<XmlNode>();
  if (!asciiLower(part).startsWith("word/")) return accepted;
  const stack: { text: string; instructions: XmlNode[]; result: boolean }[] =
    [];
  const finish = (field: (typeof stack)[number]) => {
    if (field.instructions.length && passiveWordInstruction(field.text))
      for (const node of field.instructions) accepted.add(node);
  };
  for (const node of all) {
    const name = expandedXmlName(node.name, node.namespaces);
    if (
      node.name.split(":").at(-1) === "fldChar" &&
      name !== wordNs + "\0fldChar"
    )
      throw unsafe();
    if (name === wordNs + "\0fldChar") {
      const kind = wordAttribute(node, "fldCharType");
      if (kind === "begin") {
        if (stack.length >= 256) throw tooLarge();
        stack.push({ text: "", instructions: [], result: false });
      } else if (kind === "separate") {
        if (!stack.length) throw unsafe();
        const field = stack.at(-1)!;
        if (field.result || !field.instructions.length) throw unsafe();
        finish(field);
        field.result = true;
      } else if (kind === "end") {
        if (!stack.length) throw unsafe();
        const field = stack.pop()!;
        if (!field.instructions.length) throw unsafe();
        if (!field.result) finish(field);
      } else throw unsafe();
    } else if (name === wordNs + "\0instrText") {
      if (node.children.some((child) => typeof child !== "string")) continue;
      const field = stack.at(-1);
      if (field) {
        attached.add(node);
        if (!field.result) {
          field.text += node.children.join("");
          if (field.text.length > 256) throw unsafe();
          field.instructions.push(node);
        }
      }
    } else if (name === wordNs + "\0fldSimple") {
      const value = wordAttribute(node, "instr");
      if (value !== undefined && passiveWordInstruction(value))
        accepted.add(node);
    }
  }
  // Unclosed enclosing fields cannot confer acceptance on nested instructions.
  if (stack.length) throw unsafe();
  for (const node of all)
    if (
      !attached.has(node) &&
      expandedXmlName(node.name, node.namespaces) === wordNs + "\0instrText" &&
      node.children.every((child) => typeof child === "string") &&
      passiveWordInstruction(node.children.join(""))
    )
      accepted.add(node);
  return accepted;
}

function validateOffice(
  context: OfficeContext,
  extension: "pptx" | "docx",
  budget: Budget,
) {
  const { parts } = context;
  const omissions = new Set<string>();
  if ([...parts.keys()].some((part) => /(?:^|\/)embeddings\//i.test(part)))
    omissions.add("嵌入对象未提取，请对照原件。");
  const root = context.readXml("[Content_Types].xml");
  if (
    expandedXmlName(root.name, root.namespaces) !==
    contentTypesNs + "\0Types"
  )
    throw bad();
  const expected =
    extension === "pptx" ? "/ppt/presentation.xml" : "/word/document.xml";
  const expectedType =
    extension === "pptx"
      ? "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"
      : "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";
  const overrides = nodes(root, "Override", contentTypesNs).filter(
    (node) =>
      asciiLower(node.attributes.PartName ?? "") === asciiLower(expected),
  );
  const defaults = nodes(root, "Default", contentTypesNs).filter(
    (node) => node.attributes.Extension?.toLowerCase() === "xml",
  );
  if (overrides.length > 1 || defaults.length > 1) throw bad();
  const mainType = overrides.length
    ? overrides[0].attributes.ContentType
    : defaults[0]?.attributes.ContentType;
  if (mainType !== expectedType || !context.hasPart(expected.slice(1)))
    throw bad();
  for (const name of parts.keys()) {
    budget.check();
    if (!/\.(?:xml|rels)$/i.test(name)) continue;
    const xml = context.readXml(name);
    for (const node of nodes(xml, "*").filter((node) =>
      ["Override", "Default"].includes(node.name.split(":").at(-1)!),
    ))
      if (
        activeOfficeType.test(node.attributes.ContentType ?? "") &&
        node.attributes.ContentType !==
          "application/vnd.openxmlformats-officedocument.oleObject"
      )
        throw unsafe();
    if (/\.rels$/i.test(name)) context.relationships(name, xml);
    const all = nodes(xml, "*");
    if (
      /\.rels$/i.test(name) &&
      all.some((node) =>
        [
          officeDocumentRelNs + "/oleObject",
          "http://purl.oclc.org/ooxml/officeDocument/relationships/oleObject",
        ].includes(node.attributes.Type ?? ""),
      )
    )
      omissions.add("嵌入对象未提取，请对照原件。");
    const passive =
      extension === "docx" ? passiveWordFields(all, name) : new Set<XmlNode>();
    for (const node of all) {
      const localName = node.name.split(":").at(-1)!;
      const namespace = expandedXmlName(node.name, node.namespaces).split(
        "\0",
      )[0];
      // Custom XML is inert data, not an Office instruction merely because
      // its local name resembles one. Unknown unqualified and Office-family
      // elements retain the conservative activity checks.
      const officeElement =
        !namespace ||
        /^(?:https?:\/\/(?:schemas\.openxmlformats\.org|schemas\.microsoft\.com|purl\.oclc\.org\/ooxml)\/|urn:schemas-microsoft-com:)/i.test(
          namespace,
        );
      if (
        officeElement &&
        ["altChunk", "OLEObject", "embeddedObject"].includes(localName)
      )
        omissions.add(
          localName === "altChunk"
            ? "合并导入的片段未提取，请对照原件。"
            : "嵌入对象未提取，请对照原件。",
        );
      if (
        officeElement &&
        ["instrText", "fldSimple"].includes(localName) &&
        !passive.has(node)
      )
        throw unsafe();
      for (const [prefix, namespace] of [
        ["w", wordNs],
        ["p", presentationNs],
        ["a", drawingNs],
      ])
        if (
          // Validate the binding where a conventional OOXML name is used.
          // An unused ancestor declaration may be overridden locally, while
          // unread metadata can use the same prefix for another namespace.
          /^(?:word\/document\.xml|ppt\/presentation\.xml|ppt\/slides\/slide[0-9]+\.xml)$/.test(
            name,
          ) &&
          (node.name.startsWith(prefix + ":") ||
            Object.keys(node.attributes).some((name) =>
              name.startsWith(prefix + ":"),
            )) &&
          canonicalOfficeNamespace(node.namespaces[prefix] ?? "") !== namespace
        )
          throw bad();
    }
  }
  return [...omissions];
}
function nodeText(
  root: XmlNode,
  name: string,
  namespace: string,
  onFallback?: () => void,
  onOmittedMath?: () => void,
): string {
  const output: string[] = [];
  const visit = (node: XmlNode) => {
    if (omittedOfficeElement(node)) return;
    const expanded = expandedXmlName(node.name, node.namespaces);
    if (node !== root && expanded === drawingNs + "\0p") return;
    if (expanded === mathNs + "\0oMath") {
      const text = linearOfficeMath(node);
      if (text !== null) output.push(text);
      else onOmittedMath?.();
      return;
    }
    if (expanded === compatibilityNs + "\0AlternateContent") {
      visit(selectedOfficeAlternative(node, onFallback));
      return;
    }
    if (expanded === namespace + "\0" + name.split(":").at(-1)) {
      if (node.children.some((child) => typeof child !== "string")) throw bad();
      output.push(node.children.join(""));
      return;
    }
    for (const child of node.children)
      if (typeof child !== "string") visit(child);
  };
  visit(root);
  return output.join("");
}
function omittedOfficeElement(node: XmlNode): boolean {
  const [namespace, local] = expandedXmlName(node.name, node.namespaces).split(
    "\0",
  );
  return (
    ["altChunk", "OLEObject", "embeddedObject"].includes(local) &&
    (!namespace ||
      /^(?:https?:\/\/(?:schemas\.openxmlformats\.org|schemas\.microsoft\.com|purl\.oclc\.org\/ooxml)\/|urn:schemas-microsoft-com:)/i.test(
        namespace,
      ))
  );
}
function selectedOfficeAlternative(
  node: XmlNode,
  onFallback?: () => void,
): XmlNode {
  const children = node.children.filter(
    (child): child is XmlNode => typeof child !== "string",
  );
  const choices = children.filter(
    (child) =>
      expandedXmlName(child.name, child.namespaces) ===
      compatibilityNs + "\0Choice",
  );
  const fallback = children.filter(
    (child) =>
      expandedXmlName(child.name, child.namespaces) ===
      compatibilityNs + "\0Fallback",
  );
  if (
    !choices.length ||
    fallback.length > 1 ||
    children.length !== choices.length + fallback.length
  )
    throw bad();
  const supported = choices.find(supportsOfficeChoice);
  const selected = supported ?? fallback[0];
  if (!selected) throw bad();
  if (!supported) onFallback?.();
  return selected;
}
// Linear Office Math runs already contain their visible characters. Structured
// expressions (fractions, superscripts, matrices, etc.) cannot be flattened
// without changing their meaning and remain omitted.
function linearOfficeMath(root: XmlNode): string | null {
  const result: string[] = [];
  const visit = (node: XmlNode): boolean => {
    const [namespace, local] = expandedXmlName(
      node.name,
      node.namespaces,
    ).split("\0");
    if (
      (namespace === mathNs && local === "rPr") ||
      (namespace === wordNs && local === "rPr")
    )
      return true;
    if (namespace !== mathNs || !["oMath", "r", "t"].includes(local))
      return false;
    if (local === "t") {
      if (node.children.some((child) => typeof child !== "string"))
        return false;
      result.push(node.children.join(""));
      return true;
    }
    return node.children.every((child) =>
      typeof child === "string" ? !child.trim() : visit(child),
    );
  };
  return visit(root) ? result.join("") : null;
}
function wordParagraphText(
  root: XmlNode,
  onFallback?: () => void,
  onOmittedMath?: () => void,
): string {
  const result: string[] = [];
  const visit = (node: XmlNode, nested: boolean) => {
    const name = expandedXmlName(node.name, node.namespaces);
    if (omittedOfficeElement(node)) return;
    if (name === compatibilityNs + "\0AlternateContent") {
      const selected = selectedOfficeAlternative(node, onFallback);
      for (const child of selected.children)
        if (typeof child !== "string") visit(child, true);
      return;
    }
    if (nested && name === wordNs + "\0p") return;
    if (name === mathNs + "\0oMath") {
      const text = linearOfficeMath(node);
      if (text !== null) result.push(text);
      else onOmittedMath?.();
      return;
    }
    if (name === wordNs + "\0t") {
      if (node.children.some((child) => typeof child !== "string")) throw bad();
      result.push(node.children.join(""));
      return;
    }
    if (name === wordNs + "\0tab") {
      result.push("\t");
      return;
    }
    if (name === wordNs + "\0br" || name === wordNs + "\0cr") {
      result.push("\n");
      return;
    }
    for (const child of node.children)
      if (typeof child !== "string") visit(child, true);
  };
  visit(root, false);
  return result.join("");
}
function officeBlocks(
  root: XmlNode,
  namespace: string,
  onFallback?: () => void,
  onMergedTable?: () => void,
  onOmittedMath?: () => void,
): string[] {
  const expanded = (node: XmlNode) =>
    expandedXmlName(node.name, node.namespaces);
  const directTargets = (
    parent: XmlNode,
    target: string,
    barrier: string,
  ): XmlNode[] => {
    const result: XmlNode[] = [];
    const visit = (node: XmlNode) => {
      for (const child of node.children) {
        if (typeof child === "string") continue;
        if (omittedOfficeElement(child)) continue;
        const name = expanded(child);
        if (name === compatibilityNs + "\0AlternateContent") {
          visit(selectedOfficeAlternative(child, onFallback));
          continue;
        }
        if (name === target) result.push(child);
        else if (name !== barrier) visit(child);
      }
    };
    visit(parent);
    return result;
  };
  const walk = (node: XmlNode): string[] => {
    const name = expanded(node);
    if (omittedOfficeElement(node)) return [];
    if (name === mathNs + "\0oMath") {
      const text = linearOfficeMath(node);
      if (text === null) onOmittedMath?.();
      return text === null ? [] : [text];
    }
    if (name === compatibilityNs + "\0AlternateContent") {
      const selected = selectedOfficeAlternative(node, onFallback);
      const selectedBlocks = selected.children.flatMap((child) =>
        typeof child === "string" ? [] : walk(child),
      );
      return selectedBlocks;
    }
    if (name === namespace + "\0tbl") {
      if (
        (namespace === wordNs &&
          ["gridSpan", "vMerge", "hMerge"].some(
            (item) => nodes(node, item, wordNs).length,
          )) ||
        (namespace === drawingNs &&
          nodes(node, "tc", drawingNs).some(
            (cell) =>
              ["gridSpan", "rowSpan"].some(
                (attribute) =>
                  cell.attributes[attribute] !== undefined &&
                  cell.attributes[attribute] !== "1",
              ) ||
              ["hMerge", "vMerge"].some(
                (attribute) =>
                  cell.attributes[attribute] !== undefined &&
                  !["0", "false"].includes(cell.attributes[attribute]),
              ),
          ))
      )
        onMergedTable?.();
      const rows = directTargets(node, namespace + "\0tr", namespace + "\0tbl");
      if (rows.length)
        return [
          rows
            .map((row) => {
              const cells = directTargets(
                row,
                namespace + "\0tc",
                namespace + "\0tbl",
              );
              return cells
                .map((cell) =>
                  cell.children
                    .flatMap((child) =>
                      typeof child === "string" ? [] : walk(child),
                    )
                    .join("\n"),
                )
                .join("\t");
            })
            .join("\n"),
        ];
    }
    if (name === namespace + "\0p") {
      const text =
        namespace === wordNs
          ? wordParagraphText(node, onFallback, onOmittedMath)
          : nodeText(node, "a:t", drawingNs, onFallback, onOmittedMath);
      const nested: string[] = [];
      const visitNested = (parent: XmlNode) => {
        for (const child of parent.children) {
          if (typeof child === "string") continue;
          if (omittedOfficeElement(child)) continue;
          const childName = expanded(child);
          if (childName === compatibilityNs + "\0AlternateContent") {
            visitNested(selectedOfficeAlternative(child, onFallback));
            continue;
          }
          if (
            childName === namespace + "\0p" ||
            childName === namespace + "\0tbl"
          )
            nested.push(...walk(child));
          else visitNested(child);
        }
      };
      visitNested(node);
      return [text, ...nested];
    }
    return node.children.flatMap((child) =>
      typeof child === "string" ? [] : walk(child),
    );
  };
  return walk(root);
}
function orderedSingleColumnSlides(
  root: XmlNode,
  original: readonly string[],
  onAmbiguous?: () => void,
): string[] | null {
  const trees = nodes(root, "spTree", presentationNs);
  if (trees.length !== 1) return null;
  const shapes = trees[0].children.filter(
    (node): node is XmlNode =>
      typeof node !== "string" &&
      expandedXmlName(node.name, node.namespaces) === presentationNs + "\0sp",
  );
  if (shapes.length < 2 || shapes.length > 1000) return null;
  const entries: {
    shape: XmlNode;
    x: number;
    y: number;
    height: number;
    blocks: string[];
  }[] = [];
  for (const shape of shapes) {
    const properties = shape.children.filter(
      (node): node is XmlNode =>
        typeof node !== "string" &&
        expandedXmlName(node.name, node.namespaces) ===
          presentationNs + "\0spPr",
    );
    if (properties.length !== 1) return null;
    const transforms = nodes(properties[0], "xfrm", drawingNs);
    if (
      transforms.length !== 1 ||
      transforms[0].attributes.rot !== undefined ||
      transforms[0].attributes.flipH !== undefined ||
      transforms[0].attributes.flipV !== undefined
    )
      return null;
    const offsets = nodes(transforms[0], "off", drawingNs),
      extents = nodes(transforms[0], "ext", drawingNs);
    if (offsets.length !== 1 || extents.length !== 1) return null;
    const { x, y } = offsets[0].attributes,
      height = extents[0].attributes.cy;
    if (
      ![x, y, height].every((value) => /^\d{1,12}$/.test(value ?? "")) ||
      Number(height) <= 0
    )
      return null;
    entries.push({
      shape,
      x: Number(x),
      y: Number(y),
      height: Number(height),
      blocks: officeBlocks(shape, drawingNs),
    });
  }
  if (
    JSON.stringify(entries.flatMap((entry) => entry.blocks)) !==
    JSON.stringify(original)
  )
    return null;
  const inversion = entries.some(
    (entry, index) =>
      index > 0 && entry.y + entry.height <= entries[index - 1].y,
  );
  const ambiguous = () => {
    if (inversion) onAmbiguous?.();
    return null;
  };
  const xs = entries.map((entry) => entry.x);
  if (Math.max(...xs) - Math.min(...xs) > 38100) return ambiguous();
  const sorted = [...entries].sort((a, b) => a.y - b.y);
  for (let i = 1; i < sorted.length; i++)
    if (sorted[i - 1].y + sorted[i - 1].height > sorted[i].y)
      return ambiguous();
  if (sorted.every((entry, index) => entry.shape === entries[index].shape))
    return null;
  return sorted.flatMap((entry) => entry.blocks);
}
// Resolve only explicit flat decimal numbering. Unknown styles, overrides or
// nested lists stay unchanged rather than inventing visible numbering.
function numberedWordBlocks(
  context: OfficeContext,
  root: XmlNode,
  blocks: readonly string[],
  budget: Budget,
  warnings?: Set<string>,
): string[] {
  let hasNumbering = nodes(root, "numPr", wordNs).length > 0;
  const styles = nodes(root, "pStyle", wordNs)
    .map((node) => wordAttribute(node, "val"))
    .filter((id): id is string => Boolean(id));
  const styleAssignments = new Map<string, string>();
  if (new Set(styles).size > 64) hasNumbering = true;
  const styleRelations = "word/_rels/document.xml.rels";
  if (
    !hasNumbering &&
    styles.length &&
    new Set(styles).size <= 64 &&
    context.hasPart(styleRelations)
  ) {
    const relRoot = context.readXml(styleRelations);
    const rels = nodes(relRoot, "Relationship", relNs).filter((node) =>
      [
        officeDocumentRelNs + "/styles",
        "http://purl.oclc.org/ooxml/officeDocument/relationships/styles",
      ].includes(node.attributes.Type ?? ""),
    );
    const target =
      rels.length === 1
        ? context.relationships(styleRelations).get(rels[0].attributes.Id)
        : undefined;
    if (target) {
      const styleRoot = context.readXml(target);
      if (
        expandedXmlName(styleRoot.name, styleRoot.namespaces) ===
        wordNs + "\0styles"
      ) {
        const direct = (node: XmlNode, local: string) =>
          node.children.filter(
            (child): child is XmlNode =>
              typeof child !== "string" &&
              expandedXmlName(child.name, child.namespaces) ===
                wordNs + "\0" + local,
          );
        const byId = new Map<string, { numbered: boolean; parent?: string }>();
        const duplicates = new Set<string>();
        for (const style of direct(styleRoot, "style")) {
          const id = wordAttribute(style, "styleId");
          if (!id) continue;
          const properties = direct(style, "pPr"),
            basedOn = direct(style, "basedOn");
          if (byId.has(id)) {
            duplicates.add(id);
            styleAssignments.delete(id);
          }
          const numbering =
            properties.length === 1 ? direct(properties[0], "numPr") : [];
          if (
            !duplicates.has(id) &&
            wordAttribute(style, "type") === "paragraph" &&
            numbering.length === 1
          ) {
            const ids = direct(numbering[0], "numId");
            const elements = numbering[0].children.filter(
              (child) => typeof child !== "string",
            );
            const numId =
              ids.length === 1 ? wordAttribute(ids[0], "val") : undefined;
            if (
              elements.length === 1 &&
              numId &&
              /^[1-9][0-9]{0,8}$/.test(numId) &&
              ids[0].children.every(
                (child) => typeof child === "string" && !child.trim(),
              )
            )
              styleAssignments.set(id, numId);
          }
          const numbered =
            byId.has(id) ||
            properties.length > 1 ||
            basedOn.length > 1 ||
            properties.some((item) => direct(item, "numPr").length > 0);
          byId.set(id, {
            numbered,
            ...(basedOn.length === 1
              ? { parent: wordAttribute(basedOn[0], "val") }
              : {}),
          });
        }
        for (const id of new Set(styles)) {
          let current: string | undefined = id;
          const seen = new Set<string>();
          while (current && !seen.has(current) && seen.size < 64) {
            seen.add(current);
            const style = byId.get(current);
            if (!style) break;
            if (style.numbered) {
              hasNumbering = true;
              break;
            }
            current = style.parent;
          }
          if (hasNumbering) break;
        }
      }
    }
  }
  const unresolved = () => {
    if (hasNumbering) warnings?.add("列表编号可能未完整，请对照原件。");
    return [...blocks];
  };
  if (
    [
      "tbl",
      "numPrChange",
      "numberingChange",
      "ins",
      "del",
      "moveFrom",
      "moveTo",
    ].some((name) => nodes(root, name, wordNs).length)
  )
    return unresolved();
  if (
    styles.length &&
    (new Set(styles).size !== 1 || !styleAssignments.has(styles[0]))
  )
    return unresolved();
  const children = (node: XmlNode, local: string) =>
    node.children.filter(
      (child): child is XmlNode =>
        typeof child !== "string" &&
        expandedXmlName(child.name, child.namespaces) === wordNs + "\0" + local,
    );
  const body = children(root, "body");
  if (body.length !== 1) return unresolved();
  const paragraphs = nodes(root, "p", wordNs);
  const directParagraphs = children(body[0], "p");
  if (
    paragraphs.length > 5000 ||
    paragraphs.length !== directParagraphs.length ||
    paragraphs.some((paragraph, i) => paragraph !== directParagraphs[i]) ||
    paragraphs.length !== blocks.length ||
    paragraphs.some(
      (paragraph, i) => wordParagraphText(paragraph) !== blocks[i],
    )
  )
    return unresolved();
  const references: (string | null)[] = [];
  for (const paragraph of paragraphs) {
    const pPr = children(paragraph, "pPr");
    if (pPr.length > 1) return unresolved();
    const props = pPr.length ? children(pPr[0], "numPr") : [];
    const paragraphStyles = pPr.length ? children(pPr[0], "pStyle") : [];
    if (styles.length) {
      if (
        props.length ||
        paragraphStyles.length !== 1 ||
        wordAttribute(paragraphStyles[0], "val") !== styles[0]
      )
        return unresolved();
      references.push(styleAssignments.get(styles[0])!);
      continue;
    }
    if (props.length > 1) return unresolved();
    if (!props.length) {
      references.push(null);
      continue;
    }
    const ids = children(props[0], "numId"),
      levels = children(props[0], "ilvl");
    const id = ids.length === 1 ? wordAttribute(ids[0], "val") : undefined;
    if (
      !id ||
      !/^[1-9][0-9]{0,8}$/.test(id) ||
      levels.length !== 1 ||
      wordAttribute(levels[0], "val") !== "0"
    )
      return unresolved();
    references.push(id);
  }
  if (!references.some(Boolean)) return unresolved();
  const usedIds = new Set(
    references.filter((item): item is string => item !== null),
  );
  if (usedIds.size > 64) return unresolved();
  const path = "word/_rels/document.xml.rels";
  if (!context.hasPart(path)) return unresolved();
  const relationshipsRoot = context.readXml(path);
  const relations = nodes(relationshipsRoot, "Relationship", relNs).filter(
    (node) =>
      [
        officeDocumentRelNs + "/numbering",
        "http://purl.oclc.org/ooxml/officeDocument/relationships/numbering",
      ].includes(node.attributes.Type ?? ""),
  );
  if (relations.length !== 1) return unresolved();
  const target = context.relationships(path).get(relations[0].attributes.Id);
  if (!target) return unresolved();
  const numbering = context.readXml(target);
  if (
    expandedXmlName(numbering.name, numbering.namespaces) !==
    wordNs + "\0numbering"
  )
    return unresolved();
  const counters = new Map<
    string,
    { value: number; suffix: string; punctuation: string; bullet?: string }
  >();
  const allInstances = children(numbering, "num"),
    allDefinitions = children(numbering, "abstractNum");
  for (const id of usedIds) {
    const instances = allInstances.filter(
      (node) => wordAttribute(node, "numId") === id,
    );
    if (
      instances.length !== 1 ||
      nodes(instances[0], "lvlOverride", wordNs).length
    )
      return unresolved();
    const links = children(instances[0], "abstractNumId");
    const abstractId =
      links.length === 1 ? wordAttribute(links[0], "val") : undefined;
    const definitions = allDefinitions.filter(
      (node) => wordAttribute(node, "abstractNumId") === abstractId,
    );
    if (
      !abstractId ||
      definitions.length !== 1 ||
      nodes(definitions[0], "numStyleLink", wordNs).length ||
      nodes(definitions[0], "styleLink", wordNs).length ||
      Object.keys(definitions[0].attributes).some((name) =>
        /restart/i.test(name),
      )
    )
      return unresolved();
    const levels = children(definitions[0], "lvl");
    if (
      levels.length !== 1 ||
      wordAttribute(levels[0], "ilvl") !== "0" ||
      nodes(levels[0], "lvlRestart", wordNs).length
    )
      return unresolved();
    if (styles.length) {
      const levelStyles = children(levels[0], "pStyle");
      if (
        levelStyles.length !== 1 ||
        wordAttribute(levelStyles[0], "val") !== styles[0]
      )
        return unresolved();
    }
    const formats = children(levels[0], "numFmt"),
      labels = children(levels[0], "lvlText"),
      starts = children(levels[0], "start"),
      suffixes = children(levels[0], "suff");
    const label =
      labels.length === 1 ? wordAttribute(labels[0], "val") : undefined;
    const start =
      starts.length === 1 ? wordAttribute(starts[0], "val") : undefined;
    // OOXML defines tab as the default when the suffix is omitted.
    const suffix =
      suffixes.length === 0
        ? "tab"
        : suffixes.length === 1
          ? wordAttribute(suffixes[0], "val")
          : undefined;
    const format =
      formats.length === 1 ? wordAttribute(formats[0], "val") : undefined;
    if (!["tab", "space"].includes(suffix ?? "")) return unresolved();
    if (
      format === "bullet" &&
      label === "•" &&
      !styles.length &&
      !nodes(levels[0], "rFonts", wordNs).length
    ) {
      counters.set(id, {
        value: 0,
        suffix: suffix === "tab" ? "\t" : " ",
        punctuation: "",
        bullet: label,
      });
    } else {
      if (
        format !== "decimal" ||
        !["%1.", "%1)"].includes(label ?? "") ||
        !start ||
        !/^[1-9][0-9]{0,5}$/.test(start)
      )
        return unresolved();
      counters.set(id, {
        value: Number(start),
        suffix: suffix === "tab" ? "\t" : " ",
        punctuation: label!.slice(2),
      });
    }
  }
  const numbered = blocks.map((block, index) => {
    const counter = references[index]
      ? counters.get(references[index]!)
      : undefined;
    return counter
      ? `${counter.bullet ?? `${counter.value++}${counter.punctuation}`}${counter.suffix}${block}`
      : block;
  });
  return numbered.join("\n").trim().length > budget.limits.maxTextChars
    ? unresolved()
    : numbered;
}
// Only report picture shapes in the selected ordinary slide tree. Alternate
// branches and isolated embedded objects do not prove visible slide content.
function hasUnambiguousSlidePicture(node: XmlNode): boolean {
  const name = expandedXmlName(node.name, node.namespaces);
  if (
    omittedOfficeElement(node) ||
    name ===
      "http://schemas.openxmlformats.org/markup-compatibility/2006\0AlternateContent"
  )
    return false;
  if (name === presentationNs + "\0pic") return true;
  return node.children.some(
    (child) => typeof child !== "string" && hasUnambiguousSlidePicture(child),
  );
}
function officePages(
  context: OfficeContext,
  extension: "pptx" | "docx",
  budget: Budget,
  warnings?: Set<string>,
  includeNotes = true,
): ParsedPage[] {
  const onFallback = () =>
    warnings?.add("兼容内容使用备用分支提取，原件显示可能不同，请对照原件。");
  const onMergedTable = () =>
    warnings?.add("表格合并单元格关系可能未完整保留，请对照原件。");
  const onOmittedMath = () => warnings?.add("部分公式结构未提取，请对照原件。");
  const onOmittedNote = () =>
    warnings?.add("脚注、尾注或演讲者备注可能未完整提取，请对照原件。");
  if (extension === "docx") {
    const root = context.readXml("word/document.xml");
    if (expandedXmlName(root.name, root.namespaces) !== wordNs + "\0document")
      throw bad();
    const extracted = officeBlocks(
      root,
      wordNs,
      onFallback,
      onMergedTable,
      onOmittedMath,
    );
    const blocks = numberedWordBlocks(
      context,
      root,
      extracted,
      budget,
      warnings,
    );
    // Only notes referenced from this document are source. Resolve the exact
    // internal relationship; never read external targets or invent page IDs.
    const relationPath = "word/_rels/document.xml.rels";
    for (const [reference, kind] of includeNotes
      ? ([
          ["footnoteReference", "footnote"],
          ["endnoteReference", "endnote"],
        ] as const)
      : []) {
      const found: string[] = [];
      const collect = (node: XmlNode) => {
        const expanded = expandedXmlName(node.name, node.namespaces);
        if (
          expanded ===
            "http://schemas.openxmlformats.org/markup-compatibility/2006\0AlternateContent" ||
          ["altChunk", "OLEObject", "embeddedObject"].includes(
            node.name.split(":").at(-1)!,
          )
        )
          return;
        if (expanded === wordNs + "\0" + reference) {
          const id = wordAttribute(node, "id");
          if (id !== undefined && /^[0-9]{1,9}$/.test(id)) found.push(id);
          else onOmittedNote();
        }
        for (const child of node.children)
          if (typeof child !== "string") collect(child);
      };
      collect(root);
      const ids = [...new Set(found)];
      if (!ids.length) continue;
      if (!context.hasPart(relationPath)) {
        onOmittedNote();
        continue;
      }
      const relationRoot = context.readXml(relationPath);
      const candidates = nodes(relationRoot, "Relationship", relNs).filter(
        (node) =>
          [
            officeDocumentRelNs + "/" + kind + "s",
            "http://purl.oclc.org/ooxml/officeDocument/relationships/" +
              kind +
              "s",
          ].includes(node.attributes.Type ?? ""),
      );
      if (candidates.length !== 1) {
        onOmittedNote();
        continue;
      }
      const target = context
        .relationships(relationPath)
        .get(candidates[0].attributes.Id);
      if (!target) {
        onOmittedNote();
        continue;
      }
      const notes = context.readXml(target);
      if (
        expandedXmlName(notes.name, notes.namespaces) !==
        wordNs + "\0" + kind + "s"
      ) {
        onOmittedNote();
        continue;
      }
      const byId = new Map<string, XmlNode>();
      for (const note of nodes(notes, kind, wordNs)) {
        const id = wordAttribute(note, "id");
        if (id === undefined || byId.has(id)) throw bad();
        byId.set(id, note);
      }
      for (const id of ids) {
        const note = byId.get(id);
        if (note)
          blocks.push(
            ...officeBlocks(
              note,
              wordNs,
              onFallback,
              onMergedTable,
              onOmittedMath,
            ),
          );
        else onOmittedNote();
      }
    }
    return [
      {
        page: 1,
        text: blocks.join("\n").trim(),
      },
    ];
  }
  const root = context.readXml("ppt/presentation.xml");
  if (
    expandedXmlName(root.name, root.namespaces) !==
    presentationNs + "\0presentation"
  )
    throw bad();
  const rels = context.relationships("ppt/_rels/presentation.xml.rels"),
    relationRoot = context.readXml("ppt/_rels/presentation.xml.rels"),
    contentRoot = context.readXml("[Content_Types].xml"),
    slides = nodes(root, "p:sldId", presentationNs),
    seen = new Set<string>(),
    seenNotes = new Set<string>();
  if (slides.length > budget.limits.maxPages) throw tooLarge();
  const ambiguousSlides: number[] = [],
    imageOnlySlides: number[] = [];
  const pages = slides.map((slide, index) => {
    budget.check();
    const relId = Object.entries(slide.attributes).find(
      ([key]) =>
        key !== "xmlns" &&
        !key.startsWith("xmlns:") &&
        expandedXmlName(key, slide.namespaces, true) ===
          officeDocumentRelNs + "\0id",
    )?.[1];
    const target = relId ? rels.get(relId) : undefined;
    if (!target || seen.has(target)) throw bad();
    if (!/^ppt\/slides\/slide[0-9]+\.xml$/.test(target)) {
      const relation = nodes(relationRoot, "Relationship", relNs).find(
        (node) => node.attributes.Id === relId,
      );
      const expectedSlide =
        "application/vnd.openxmlformats-officedocument.presentationml.slide+xml";
      const overrides = nodes(contentRoot, "Override", contentTypesNs).filter(
        (node) =>
          asciiLower(node.attributes.PartName ?? "") ===
          asciiLower(`/${target}`),
      );
      const extension = target.split(".").at(-1)?.toLowerCase();
      const defaults = nodes(contentRoot, "Default", contentTypesNs).filter(
        (node) => node.attributes.Extension?.toLowerCase() === extension,
      );
      if (
        overrides.length > 1 ||
        defaults.length > 1 ||
        (overrides.length
          ? overrides[0].attributes.ContentType
          : defaults[0]?.attributes.ContentType) !== expectedSlide ||
        ![
          officeDocumentRelNs + "/slide",
          "http://purl.oclc.org/ooxml/officeDocument/relationships/slide",
        ].includes(relation?.attributes.Type ?? "")
      )
        throw bad();
    }
    seen.add(target);
    const s = context.readXml(target);
    if (expandedXmlName(s.name, s.namespaces) !== presentationNs + "\0sld")
      throw bad();
    const extracted = officeBlocks(
      s,
      drawingNs,
      onFallback,
      onMergedTable,
      onOmittedMath,
    );
    if (
      !extracted.some((block) => block.trim()) &&
      hasUnambiguousSlidePicture(s)
    )
      imageOnlySlides.push(index + 1);
    const blocks =
      orderedSingleColumnSlides(s, extracted, () =>
        ambiguousSlides.push(index + 1),
      ) ?? extracted;
    const slash = target.lastIndexOf("/");
    const slideRels = `${target.slice(0, slash)}/_rels/${target.slice(slash + 1)}.rels`;
    if (includeNotes && context.hasPart(slideRels)) {
      const relation = context.readXml(slideRels);
      const candidates = nodes(relation, "Relationship", relNs).filter((node) =>
        [
          officeDocumentRelNs + "/notesSlide",
          "http://purl.oclc.org/ooxml/officeDocument/relationships/notesSlide",
        ].includes(node.attributes.Type ?? ""),
      );
      if (candidates.length > 1) {
        onOmittedNote();
        return { page: index + 1, text: blocks.join("\n").trim() };
      }
      const notesTarget =
        candidates[0] &&
        context.relationships(slideRels).get(candidates[0].attributes.Id);
      if (candidates.length && !notesTarget) onOmittedNote();
      if (notesTarget) {
        const notesSlash = notesTarget.lastIndexOf("/");
        const notesRels = `${notesTarget.slice(0, notesSlash)}/_rels/${notesTarget.slice(notesSlash + 1)}.rels`;
        // A one-way link cannot establish which slide owns these notes.
        if (!context.hasPart(notesRels)) {
          onOmittedNote();
          return { page: index + 1, text: blocks.join("\n").trim() };
        }
        const backRoot = context.readXml(notesRels);
        const back = nodes(backRoot, "Relationship", relNs).filter((node) =>
          [
            officeDocumentRelNs + "/slide",
            "http://purl.oclc.org/ooxml/officeDocument/relationships/slide",
          ].includes(node.attributes.Type ?? ""),
        );
        const backTarget =
          back.length === 1
            ? context.relationships(notesRels).get(back[0].attributes.Id)
            : undefined;
        if (
          !backTarget ||
          asciiLower(backTarget) !== asciiLower(target) ||
          seenNotes.has(notesTarget)
        ) {
          onOmittedNote();
          return { page: index + 1, text: blocks.join("\n").trim() };
        }
        seenNotes.add(notesTarget);
        const notes = context.readXml(notesTarget);
        if (
          expandedXmlName(notes.name, notes.namespaces) !==
          presentationNs + "\0notes"
        ) {
          onOmittedNote();
          return { page: index + 1, text: blocks.join("\n").trim() };
        }
        // A notes page may also contain slide thumbnails and page-number
        // placeholders. Only the speaker-notes body is source for this slide.
        const noteBodies = nodes(notes, "sp", presentationNs).filter((shape) =>
          nodes(shape, "ph", presentationNs).some(
            (ph) => ph.attributes.type === "body",
          ),
        );
        if (
          !noteBodies.length &&
          nodes(notes, "t", drawingNs).some((node) =>
            node.children.some(
              (child) => typeof child === "string" && child.trim(),
            ),
          )
        )
          onOmittedNote();
        for (const shape of noteBodies)
          blocks.push(
            ...officeBlocks(
              shape,
              drawingNs,
              onFallback,
              onMergedTable,
              onOmittedMath,
            ),
          );
      }
    }
    return {
      page: index + 1,
      text: blocks.join("\n").trim(),
    };
  });
  if (ambiguousSlides.length)
    warnings?.add(
      `幻灯片阅读顺序可能与显示不同（第 ${ambiguousSlides.slice(0, 50).join("、")} 张${ambiguousSlides.length > 50 ? `，另有 ${ambiguousSlides.length - 50} 张` : ""}），请对照原件。`,
    );
  if (imageOnlySlides.length)
    warnings?.add(
      `幻灯片图片未识别（第 ${imageOnlySlides.slice(0, 50).join("、")} 张${imageOnlySlides.length > 50 ? `，另有 ${imageOnlySlides.length - 50} 张` : ""}），请对照原件。`,
    );
  return pages;
}

function extractOfficeParts(
  parts: Map<string, Uint8Array>,
  extension: "docx" | "pptx",
  budget: Budget,
): ExtractedDocument {
  const context = officeContext(parts, budget, true);
  const baseWarnings = validateOffice(context, extension, budget);
  let warnings = new Set(baseWarnings);
  let pages = officePages(context, extension, budget, warnings);
  if (
    pages.reduce((sum, page) => sum + page.text.length, 0) >
    budget.limits.maxTextChars
  ) {
    const bodyWarnings = new Set(baseWarnings);
    const bodyOnly = officePages(
      context,
      extension,
      budget,
      bodyWarnings,
      false,
    );
    if (
      bodyOnly.reduce((sum, page) => sum + page.text.length, 0) <=
      budget.limits.maxTextChars
    ) {
      pages = bodyOnly;
      warnings = bodyWarnings;
      warnings.add(
        "脚注、尾注或演讲者备注超出处理范围，未完整提取，请对照原件。",
      );
    }
  }
  checkPages(
    pages,
    budget,
    extension === "pptx" &&
      [...warnings].some((warning) =>
        warning.startsWith("幻灯片图片未识别（第 "),
      ),
  );
  return {
    mediaType:
      extension === "pptx"
        ? "application/vnd.openxmlformats-officedocument.presentationml.presentation"
        : "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    pages,
    ...(warnings.size ? { warnings: [...warnings] } : {}),
    unitKind: extension === "pptx" ? "slide" : "document",
    fidelity: [
      "ooxml_text_only",
      "images_equations_notes_and_layout_omitted",
      ...(extension === "docx" ? ["docx_not_paginated"] : []),
    ],
    cleanliness: "unverified",
  };
}

// The caller supplies the same owner-bound, version-verified reader used by
// ordinary large uploads. ZIP64 is rejected by the range parser for now.
export async function parseLargeOfficeRanges(
  source: Parameters<NonNullable<DocumentParser["parseRange"]>>[0],
  filename: string,
  signal: AbortSignal,
): Promise<ExtractedDocument> {
  const extension = filenameExtension(filename);
  if (extension !== "docx" && extension !== "pptx") throw bad();
  const options: ParserOptions = { signal };
  isolatedOfficeOptions.add(options);
  try {
    const limits = limitsFor(options);
    return await timed(
      limits,
      async (budget) => {
        const parts = await readValidatedLargeOfficeParts(
          source,
          filename,
          budget.signal,
        );
        budget.check();
        return extractOfficeParts(parts, extension, budget);
      },
      undefined,
      signal,
    );
  } finally {
    isolatedOfficeOptions.delete(options);
  }
}

/** Standalone multi-format adapter. Frozen IntakePort/MaterialVersion remain
 * PDF-only. DOCX evidence uses ONE document unit, not invented rendered pages.
 * Office extraction can omit images, equations, notes/comments, hidden/review text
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
        return extractOfficeParts(
          unzipOffice(bytes, budget),
          extension,
          budget,
        );
      }
      const inspection = inspectOriginalDocument(bytes, filename, options);
      budget.check();
      if (
        inspection.mediaType !== "image/png" &&
        inspection.mediaType !== "image/jpeg"
      )
        throw bad();
      const adapter = options.screenshotAdapter ?? disabledScreenshotAdapter;
      const still = inspection.defaultImageDerived
        ? inspection.mediaType === "image/png"
          ? deriveAnimatedPngStill(bytes)
          : deriveMotionJpegStill(bytes)
        : null;
      if (inspection.defaultImageDerived && !still) throw bad();
      const imageWarnings = still
        ? ["动态图像仅使用静态默认画面，请对照原件。"]
        : undefined;
      if (options.deferImageRecognition === true)
        return {
          mediaType: inspection.mediaType,
          pages: [{ page: 1, text: "" }],
          ...(imageWarnings ? { warnings: imageWarnings } : {}),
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
        bytes: Uint8Array.from(still ?? bytes),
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
        ...(imageWarnings ? { warnings: imageWarnings } : {}),
        unitKind: "image",
        fidelity: ["recognition_requires_user_review", "no_notes_separation"],
        cleanliness: "unverified",
      };
    },
    undefined,
    options.signal,
  );
}

// Candidate for an isolated, resource-limited server process only. It is not
// wired into intake routes. It preserves the ZIP/active-content checks and
// text limits while bounding large Office input and total expanded bytes.
export async function parseLargeOfficeForContainer(
  bytes: Uint8Array,
  filename: string,
  signal?: AbortSignal,
): Promise<ExtractedDocument> {
  if (!/\.(?:docx|pptx)$/i.test(filename) || bytes.byteLength > 100_000_000)
    throw bad();
  const options: ParserOptions = { signal };
  isolatedOfficeOptions.add(options);
  try {
    return await parseDocument(bytes, filename, options);
  } finally {
    isolatedOfficeOptions.delete(options);
  }
}

// Structural inspection only, for a network-isolated, resource-limited
// container. This does not decode pixels, produce a preview or run OCR.
export function inspectLargeStaticImageForContainer(
  bytes: Uint8Array,
  filename: string,
): DocumentInspection {
  if (!/\.(?:png|jpe?g)$/i.test(filename) || bytes.byteLength > 100_000_000)
    throw bad();
  const options: ParserOptions = {};
  isolatedImageOptions.add(options);
  try {
    return inspectDocument(bytes, filename, options);
  } finally {
    isolatedImageOptions.delete(options);
  }
}
// Derive the same default still used by the small-image path; the unmodified
// original remains the archival source. Invoke only in the isolated process.
export function prepareLargeImageForContainer(
  bytes: Uint8Array,
  filename: string,
  checksum = crc32,
): { inspection: DocumentInspection; image: Uint8Array } {
  if (!/\.(?:png|jpe?g)$/i.test(filename) || bytes.byteLength > 100_000_000)
    throw bad();
  const options: ParserOptions = {};
  isolatedImageOptions.add(options);
  try {
    const inspect = (input: Uint8Array): DocumentInspection => {
      if (!/\.png$/i.test(filename))
        return inspectDocument(input, filename, options);
      const limits = limitsFor(options);
      checkBytes(input, filename, limits);
      if (!starts(input, [137, 80, 78, 71, 13, 10, 26, 10])) throw bad();
      return {
        mediaType: "image/png",
        byteLength: input.byteLength,
        ...pngInspection(input, limits, checksum),
      };
    };
    const still = /\.jpe?g$/i.test(filename)
      ? deriveMotionJpegStillBounded(bytes, 100_000_000)
      : null;
    if (still)
      return {
        inspection: {
          ...inspect(still),
          byteLength: bytes.length,
          defaultImageDerived: true,
        },
        image: still,
      };
    try {
      return { inspection: inspect(bytes), image: bytes };
    } catch (error) {
      if (!/\.png$/i.test(filename)) throw error;
      const stillPng = deriveAnimatedPngStillBounded(
        bytes,
        100_000_000,
        checksum,
      );
      if (!stillPng) throw error;
      return {
        inspection: {
          ...inspect(stillPng),
          byteLength: bytes.length,
          defaultImageDerived: true,
        },
        image: stillPng,
      };
    }
  } finally {
    isolatedImageOptions.delete(options);
  }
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
        pageRange: context?.pageRange ?? options.pageRange,
      });
      return {
        mediaType: document.mediaType,
        sourceUnit: document.unitKind,
        pages: document.pages.map((page) => ({
          ...page,
          unit: document.unitKind,
        })),
        ...(typeof document.pageCount === "number"
          ? { pageCount: document.pageCount }
          : {}),
        ...(document.warnings?.length ? { warnings: document.warnings } : {}),
        ...(document.pdfAnnotations
          ? { pdfAnnotations: document.pdfAnnotations }
          : {}),
        ...(document.visualEmptyPages?.length
          ? { visualEmptyPages: document.visualEmptyPages }
          : {}),
      };
    },
  };
}
