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
};

export function incompleteTextParse(
  record: IntakeRecord,
): record is IntakeRecord & { textParse: TextParseCheckpoint } {
  const checkpoint = record.textParse;
  const total = checkpoint?.totalPages;
  return (
    checkpoint?.version === 1 &&
    checkpoint.originalSha256 === record.original.serverSha256 &&
    Number.isSafeInteger(total) &&
    (total as number) >= 1 &&
    (total as number) <= MAX_PAGES &&
    record.pages.length < (total as number) &&
    record.pages.every((page, index) => page.page === index + 1)
  );
}

export function pendingTextParsePublish(
  record: IntakeRecord,
): record is IntakeRecord & { textParse: TextParseCheckpoint } {
  const checkpoint = record.textParse;
  const total = checkpoint?.totalPages;
  return (
    checkpoint?.version === 1 &&
    checkpoint.originalSha256 === record.original.serverSha256 &&
    Number.isSafeInteger(total) &&
    (total as number) >= 1 &&
    (total as number) <= MAX_PAGES &&
    record.pages.length === (total as number) &&
    record.pages.every((page, index) => page.page === index + 1)
  );
}

export function resumableTextParse(record: IntakeRecord): boolean {
  return incompleteTextParse(record) || pendingTextParsePublish(record);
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
