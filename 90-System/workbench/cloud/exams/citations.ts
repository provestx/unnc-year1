import { z } from "zod";
import type { Reference } from "../../lib/exams/contract";
import { unsafeModelOutput } from "../../lib/model-output-diagnostics";
import type { Page } from "./generate";

const positive = z.number().int().positive();
const locator = { source: positive, page: positive };
export const ref = z.union([
  z.object({ ...locator, line: positive }).strict(),
  // Accept already captured replies. No model-authored text is persisted.
  z.object({ ...locator, excerpt: z.string().trim().min(4).max(100) }).strict(),
]);

// A cut is a UTF-16 offset *between* characters. Keep words and signed
// quantities intact, including when Chinese text has no separating spaces.
function blockedCuts(text: string) {
  const blocked = new Uint8Array(text.length + 1);
  for (const token of [
    /(?:(?!\p{Script=Han})[\p{L}\p{M}\p{N}_])+/gu,
    /(?=(\p{L}['’‐‑-]\p{L}))/gu,
    /(?:[+−﹣－±负-]\s*)?(?:[$£€¥￥]\s*)?(?:\p{Nd}+(?:\s*[.,，．]\s*\p{Nd}+|\s+\p{Nd}{3}(?!\p{Nd}))*|[.．]\p{Nd}+)(?:[eE][+−-]?\p{Nd}+)?(?:\s*[%％‰])?/gu,
    /[+−﹣－±-]\s*[\p{L}\p{N}]/gu,
    /[\u{10000}-\u{10ffff}]/gu,
  ]) {
    for (const m of text.matchAll(token)) {
      const end = m.index + (m[1] ?? m[0]).length;
      blocked.fill(1, m.index + 1, end);
    }
  }
  return blocked;
}

// Never turn the beginning of a longer word or amount into an apparently
// complete token at the prompt boundary. Inspect the uncut page first.
export function sourcePrefix(text: string, limit: number) {
  if (text.length <= limit) return text;
  const blocked = blockedCuts(text);
  let end = limit;
  while (end && blocked[end]) end--;
  return text.slice(0, end).trimEnd();
}

// Keep the wire format lossless, even for one unbroken token longer than
// the line limit. Such a fragment alone cannot serve as a quotation.
function lines(text: string) {
  const result: Record<number, string> = {};
  const excerpts: Record<number, string> = {};
  const blocked = blockedCuts(text);
  let cursor = 0;
  for (let i = 1; cursor < text.length; i++) {
    const max = Math.min(cursor + 100, text.length);
    let end = max;
    if (max < text.length) {
      const preferred = Math.min(max, text.length - 10);
      const chunk = text.slice(cursor, preferred);
      const sentence = Math.max(
        ...[". ", "? ", "! ", "。", "？", "！", "\n"].map((s) =>
          chunk.lastIndexOf(s),
        ),
      );
      const space = chunk.lastIndexOf(" ");
      const cut =
        sentence >= 35 ? sentence + 1 : space >= 35 ? space : chunk.length;
      end = cursor + cut;
      while (end > cursor && blocked[end]) end--;
      if (!text.slice(cursor, end).trim()) {
        end = max;
        while (end > cursor && blocked[end]) end--;
        if (end === cursor) {
          end = max;
          if (/[\ud800-\udbff]/.test(text[end - 1])) end--;
        }
      }
    }
    while (end < max && /\s/.test(text[end]) && !blocked[end + 1]) end++;
    result[i] = text.slice(cursor, end);
    let a = cursor,
      b = end;
    while (a < b && blocked[a]) a++;
    while (a < b && blocked[b]) b--;
    excerpts[i] = text.slice(a, b).trim();
    cursor = end;
  }
  return { result, excerpts };
}

// A typography change is safe only when we can map both ends back to
// whole tokens in the *same* selected page. NFKC would change exponents,
// subscripts and fractions, so fold only the explicitly listed glyphs.
function typography(text: string) {
  const offsets = new Map<number, number>([[0, 0]]);
  let folded = "";
  for (const m of text.matchAll(/[−﹣－-]\s*(?=\d)|\s+(?=[%％])|./gu)) {
    const c = m[0];
    folded += /^[−﹣－-]/u.test(c)
      ? "-"
      : /^\s+$/u.test(c) && /[%％]/u.test(text[m.index + c.length])
        ? ""
        : /[０-９％ﬀﬁﬂﬃﬄ]/u.test(c)
          ? c.normalize("NFKC")
          : c
              .replace(/[‘’]/gu, "'")
              .replace(/[“”]/gu, '"')
              .replace(/[‐‑]/gu, "-");
    offsets.set(folded.length, m.index + c.length);
  }
  return { folded, offsets };
}

function quoteFrom(text: string, quote: string) {
  const blocked = blockedCuts(text);
  const options = [quote];
  if (/^(?:A|An|The) [a-zA-Z]/.test(quote))
    options.push(quote[0].toLowerCase() + quote.slice(1));
  for (const literal of options) {
    let at = text.indexOf(literal);
    while (at >= 0) {
      const end = at + literal.length;
      if (!blocked[at] && !blocked[end]) return text.slice(at, end);
      at = text.indexOf(literal, at + 1);
    }
  }
  const { folded, offsets } = typography(text);
  for (const option of options) {
    const needle = typography(option).folded;
    if (!needle) continue;
    let at = folded.indexOf(needle);
    while (at >= 0) {
      const start = offsets.get(at),
        end = offsets.get(at + needle.length);
      if (
        start !== undefined &&
        end !== undefined &&
        !blocked[start] &&
        !blocked[end]
      )
        return text.slice(start, end);
      at = folded.indexOf(needle, at + 1);
    }
  }
  return reject();
}

function reject(): never {
  return unsafeModelOutput("exam_reference");
}

export function citations(pages: Page[]) {
  const fragments = pages.map(({ text, ...page }) => {
    const { result, excerpts } = lines(text);
    return { numbered: { ...page, lines: result }, excerpts };
  });
  const numbered = fragments.map((f) => f.numbered);
  function bind(r: z.infer<typeof ref>): Reference {
    const i = numbered.findIndex(
      (p) => p.source === r.source && p.page === r.page,
    );
    if (i < 0) return reject();
    const page = numbered[i];
    let excerpt: string;
    if ("line" in r) {
      excerpt = fragments[i].excerpts[r.line];
      if (!excerpt) return reject();
    } else {
      const quote = r.excerpt.replace(/\s+/g, " ");
      const text = pages[i].text.replace(/\s+/g, " ");
      excerpt = quoteFrom(text, quote);
    }
    // Trimming an overlong token may leave only a period or a list marker.
    // Count actual characters rather than punctuation or UTF-16 code units.
    if (!/[\p{L}\p{N}][\s\S]*[\p{L}\p{N}]/u.test(excerpt)) return reject();
    return { source: page.source, page: page.page, unit: page.unit, excerpt };
  }
  return { numbered, bind };
}
