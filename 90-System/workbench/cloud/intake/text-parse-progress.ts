import type { IntakeRecord, ParsedPage, PdfAnnotations } from "./ports";

export const TEXT_PARSE_WINDOW_PAGES = 8;
export const TEXT_PARSE_LOADED_WINDOW_PAGES = 32;
export const TEXT_PARSE_CHECKPOINT_PAGES = 32;
export const TEXT_PARSE_LOOP_SLACK_MS = 8_000;
const MAX_PAGES = 2000;

export type TextParseCheckpoint = {
  version: 1;
  originalSha256: string;
  totalPages: number;
  emptyPages?: number;
  originalVersion?: string;
};

function numberedPages(record: IntakeRecord): boolean {
  return record.pages.every((page, index) => page.page === index + 1);
}

function boundedTotal(value: unknown): number | null {
  return Number.isSafeInteger(value) &&
    (value as number) >= 1 &&
    (value as number) <= MAX_PAGES
    ? (value as number)
    : null;
}

// Old workers stored version-less checkpoints or only document.unitCount.
export function compatibleTextParse(
  record: IntakeRecord,
): TextParseCheckpoint | null {
  if (!numberedPages(record)) return null;
  const checkpoint = record.textParse as
    (Partial<TextParseCheckpoint> & { totalPages?: number }) | undefined;
  if (
    checkpoint?.originalSha256 &&
    checkpoint.originalSha256 !== record.original.serverSha256
  )
    return null;
  const total =
    boundedTotal(checkpoint?.totalPages) ??
    boundedTotal(record.status.document?.unitCount);
  if (total === null || record.pages.length > total) return null;
  if (!checkpoint && record.pages.length === total) {
    // Text already covers the document. Parsing/failed rows still need this
    // so a lost checkpoint can publish instead of reading past the last page.
    if (
      record.status.state === "parsing" ||
      record.status.state === "validating" ||
      record.status.state === "failed"
    )
      return {
        version: 1,
        originalSha256: record.original.serverSha256,
        totalPages: total,
      };
    return null;
  }
  return {
    version: 1,
    originalSha256: record.original.serverSha256,
    totalPages: total,
  };
}

function textParseFingerprintMismatch(record: IntakeRecord): boolean {
  const checkpoint = record.textParse as
    (Partial<TextParseCheckpoint> & { originalSha256?: string }) | undefined;
  return (
    typeof checkpoint?.originalSha256 === "string" &&
    checkpoint.originalSha256 !== record.original.serverSha256
  );
}

function uncheckpointedNumberedPages(record: IntakeRecord): boolean {
  return (
    numberedPages(record) &&
    record.pages.length > 0 &&
    compatibleTextParse(record) === null &&
    boundedTotal(record.status.document?.unitCount) === null &&
    !textParseFingerprintMismatch(record)
  );
}

export function uncheckpointedParseProgress(
  record: IntakeRecord,
): { parsedPages: number; totalPages: number } | null {
  if (!uncheckpointedNumberedPages(record)) return null;
  const parsedPages = record.pages.length;
  return {
    parsedPages,
    totalPages: Math.min(MAX_PAGES, parsedPages + 1),
  };
}

export function incompleteTextParse(
  record: IntakeRecord,
): record is IntakeRecord & { textParse: TextParseCheckpoint } {
  const checkpoint = compatibleTextParse(record);
  return !!checkpoint && record.pages.length < checkpoint.totalPages;
}

export function pendingTextParsePublish(
  record: IntakeRecord,
): record is IntakeRecord & { textParse: TextParseCheckpoint } {
  const checkpoint = compatibleTextParse(record);
  return !!checkpoint && record.pages.length === checkpoint.totalPages;
}

export function resumableTextParse(record: IntakeRecord): boolean {
  if (incompleteTextParse(record) || pendingTextParsePublish(record))
    return true;
  // Failed records from before textParse checkpoints still keep numbered
  // pages. Resume from the next page instead of wiping them on 重新处理.
  // A different original fingerprint means those pages belong to another
  // file; restart from scratch instead of appending onto the new bytes.
  return uncheckpointedNumberedPages(record);
}

export function nextTextParseWindow(
  parsedPages: number,
  totalPages: number | null,
  windowPages = TEXT_PARSE_WINDOW_PAGES,
): { first: number; last: number } | null {
  const first = parsedPages + 1;
  if (totalPages !== null) {
    if (
      !Number.isSafeInteger(totalPages) ||
      totalPages < 1 ||
      first > totalPages
    )
      return null;
    return { first, last: Math.min(totalPages, first + windowPages - 1) };
  }
  return { first, last: first + windowPages - 1 };
}

export function mergePdfAnnotations(
  current: PdfAnnotations | undefined,
  incoming: PdfAnnotations | undefined,
): PdfAnnotations | undefined {
  if (!incoming)
    return current ? { ...current, entries: [...current.entries] } : undefined;
  if (!current) return { ...incoming, entries: [...incoming.entries] };
  const handwriting = [...current.handwritingPages];
  for (const page of incoming.handwritingPages)
    if (!handwriting.includes(page)) handwriting.push(page);
  handwriting.sort((left, right) => left - right);
  const seen = new Set(
    current.entries.map((entry) => `${entry.page}:${entry.text}`),
  );
  const entries = [...current.entries];
  for (const entry of incoming.entries) {
    const key = `${entry.page}:${entry.text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push(entry);
  }
  return {
    version: 1,
    entries,
    handwritingPages: handwriting,
    partial: current.partial || incoming.partial,
  };
}

export function uniqueWarnings(
  current: readonly string[] | undefined,
  incoming: readonly string[] | undefined,
): string[] {
  const result = [...(current ?? [])];
  for (const warning of incoming ?? [])
    if (!result.includes(warning)) result.push(warning);
  return result;
}

export function unreadPageWarning(pages: readonly number[]): string {
  const numbers = [...new Set(pages)].sort((left, right) => left - right);
  const listed = numbers.slice(0, 50).join("、");
  const extra = numbers.length > 50 ? `，另有 ${numbers.length - 50} 页` : "";
  return `PDF 页面文字提取失败（第 ${listed} 页${extra}），请对照原件。`;
}

export function fillParsedWindow(
  incoming: readonly ParsedPage[],
  first: number,
  last: number,
): ParsedPage[] {
  const byPage = new Map(incoming.map((page) => [page.page, page]));
  const pages: ParsedPage[] = [];
  for (let page = first; page <= last; page++)
    pages.push(byPage.get(page) ?? { page, text: "", unit: "page" });
  return pages;
}

export function appendParsedPages(
  current: readonly ParsedPage[],
  incoming: readonly ParsedPage[],
  first: number,
): ParsedPage[] | null {
  if (
    !incoming.length ||
    current.length !== first - 1 ||
    incoming.some((page, index) => page.page !== first + index)
  )
    return null;
  return [...current, ...incoming];
}
