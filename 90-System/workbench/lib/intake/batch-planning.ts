import { IntakeError } from "./errors";
import type { SourceUnit } from "../stage2-contracts";

// UTF-16 offsets refer to the immutable parser output for the original unit.
// They are not page numbers and must be checked again against stored source.
export type SourceBatchSlice = {
  page: number;
  unit?: SourceUnit;
  start: number;
  end: number;
  text: string;
};
type SourcePage = { page: number; unit?: SourceUnit; text: string };
type BatchLimits = {
  maxCharacters: number;
  maxEncodedBytes: number;
  maxBatches: number;
};

// The serializer must construct the exact final request envelope. It is
// supplied by the caller so double-escaped JSON and metadata are measured, not
// approximated from the source character count. It must be monotone as text is
// appended and must not perform I/O or model calls.
export function planSourceBatches(
  pages: readonly SourcePage[],
  limits: BatchLimits,
  serialize: (slices: readonly SourceBatchSlice[]) => string,
): SourceBatchSlice[][] {
  if (
    !Array.isArray(pages) ||
    !pages.length ||
    pages.length > 2000 ||
    !Number.isSafeInteger(limits.maxCharacters) ||
    limits.maxCharacters < 1 ||
    !Number.isSafeInteger(limits.maxEncodedBytes) ||
    limits.maxEncodedBytes < 1 ||
    !Number.isSafeInteger(limits.maxBatches) ||
    limits.maxBatches < 1 ||
    limits.maxBatches > 5000
  )
    throw new IntakeError("INVALID_INPUT");
  const seen = new Set<number>();
  let sourceCharacters = 0;
  for (const page of pages) {
    if (
      !page ||
      !Number.isSafeInteger(page.page) ||
      page.page < 1 ||
      page.page > 2000 ||
      seen.has(page.page) ||
      typeof page.text !== "string" ||
      (page.unit !== undefined &&
        !["page", "slide", "document", "image"].includes(page.unit))
    )
      throw new IntakeError("INVALID_INPUT");
    seen.add(page.page);
    sourceCharacters += page.text.length;
    if (sourceCharacters > 1_000_000)
      throw new IntakeError("INVALID_INPUT", 413);
  }
  const encoder = new TextEncoder();
  const result: SourceBatchSlice[][] = [];
  let current: SourceBatchSlice[] = [],
    currentCharacters = 0;
  const fits = (slices: SourceBatchSlice[], characters: number) =>
    characters <= limits.maxCharacters &&
    encoder.encode(serialize(slices)).byteLength <= limits.maxEncodedBytes;
  const flush = () => {
    if (!current.length) return;
    result.push(current);
    if (result.length > limits.maxBatches)
      throw new IntakeError("INVALID_INPUT", 413);
    current = [];
    currentCharacters = 0;
  };
  for (const page of pages) {
    let start = 0;
    do {
      // Bound repeated envelope serialization even for thousands of tiny or
      // blank pages; the caller still receives every unit in source order.
      if (current.length >= 128) flush();
      const remaining = page.text.length - start;
      let low = 0,
        high = Math.min(remaining, limits.maxCharacters - currentCharacters);
      // Most complete pages fit. Check the whole remaining page once before
      // binary-searching its prefix; use the exact same final wire serializer.
      // This preserves batch boundaries and avoids repeated serialization of
      // all preceding pages for every search probe.
      if (
        remaining > 0 &&
        high === remaining &&
        fits(
          [
            ...current,
            {
              page: page.page,
              ...(page.unit ? { unit: page.unit } : {}),
              start,
              end: page.text.length,
              text: page.text.slice(start),
            },
          ],
          currentCharacters + remaining,
        )
      )
        low = high;
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        let candidate = mid;
        const boundary = start + candidate;
        if (
          candidate &&
          boundary < page.text.length &&
          /[\uD800-\uDBFF]/u.test(page.text[boundary - 1]) &&
          /[\uDC00-\uDFFF]/u.test(page.text[boundary])
        )
          candidate--;
        const part: SourceBatchSlice = {
          page: page.page,
          ...(page.unit ? { unit: page.unit } : {}),
          start,
          end: start + candidate,
          text: page.text.slice(start, start + candidate),
        };
        if (fits([...current, part], currentCharacters + candidate)) low = mid;
        else high = mid - 1;
      }
      // Never split a UTF-16 surrogate pair between two provider requests.
      let count = low;
      const end = start + count;
      if (
        count &&
        end < page.text.length &&
        /[\uD800-\uDBFF]/u.test(page.text[end - 1]) &&
        /[\uDC00-\uDFFF]/u.test(page.text[end])
      )
        count--;
      if (
        (remaining && count === 0) ||
        (!remaining &&
          !fits(
            [
              ...current,
              {
                page: page.page,
                ...(page.unit ? { unit: page.unit } : {}),
                start,
                end: start,
                text: "",
              },
            ],
            currentCharacters,
          ))
      ) {
        if (!current.length)
          throw new IntakeError("INVALID_INPUT", 422, false, "request_bytes");
        flush();
        continue;
      }
      current.push({
        page: page.page,
        ...(page.unit ? { unit: page.unit } : {}),
        start,
        end: start + count,
        text: page.text.slice(start, start + count),
      });
      currentCharacters += count;
      start += count;
      if (start < page.text.length) flush();
      else break;
    } while (true);
  }
  flush();
  return result;
}
