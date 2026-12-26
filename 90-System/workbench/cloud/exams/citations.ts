import { z } from "zod";
import type { Reference } from "../../lib/exams/contract";
import { IntakeError } from "../../lib/intake/errors";
import type { Page } from "./generate";

const positive = z.number().int().positive();
const locator = { source: positive, page: positive };
export const ref = z.union([
  z.object({ ...locator, line: positive }).strict(),
  // Accept already captured replies. No model-authored text is persisted.
  z.object({ ...locator, excerpt: z.string().trim().min(4).max(100) }).strict(),
]);

// Lines are deterministic, one-based and lossless. Prefer sentence and word
// boundaries; avoid dividing UTF-16 surrogate pairs or generating orphan tails.
function lines(text: string) {
  const result: Record<number, string> = {};
  let cursor = 0;
  for (let i = 1; cursor < text.length; i++) {
    const left = text.length - cursor;
    let n = Math.min(100, left);
    if (left > 100) {
      const chunk = text.slice(cursor, cursor + Math.min(100, left - 10));
      const sentence = Math.max(
        ...[". ", "? ", "! ", "。", "？", "！", "\n"].map((s) =>
          chunk.lastIndexOf(s),
        ),
      );
      n = sentence >= 35 ? sentence + 1 : chunk.lastIndexOf(" ");
      if (n < 35) n = chunk.length;
      if (/[\ud800-\udbff]/.test(chunk[n - 1])) n--;
    }
    result[i] = text.slice(cursor, cursor + n);
    cursor += n;
  }
  return result;
}

function reject(): never {
  throw new IntakeError("UNSAFE_OUTPUT", 422);
}

export function citations(pages: Page[]) {
  const numbered = pages.map(({ text, ...page }) => ({
    ...page,
    lines: lines(text),
  }));
  function bind(r: z.infer<typeof ref>): Reference {
    const i = numbered.findIndex(
      (p) => p.source === r.source && p.page === r.page,
    );
    if (i < 0) return reject();
    const page = numbered[i];
    let excerpt: string;
    if ("line" in r) {
      excerpt = page.lines[r.line]?.trim();
      if (!excerpt) return reject();
    } else {
      const quote = r.excerpt.replace(/\s+/g, " ");
      const text = pages[i].text.replace(/\s+/g, " ");
      let at = text.indexOf(quote);
      // A sentence fragment can have its first letter capitalised, e.g.
      // "A binding ceiling" inside "At a binding ceiling". Keep exact case
      // for variables, units, proper symbols and every other word.
      if (at < 0 && /^(?:A|An|The) [a-zA-Z]/.test(quote)) {
        const literal = quote[0].toLowerCase() + quote.slice(1);
        at = text.indexOf(literal);
        if (at > 0 && /[\p{L}\p{N}]/u.test(text[at - 1])) return reject();
      }
      if (at < 0) return reject();
      excerpt = text.slice(at, at + quote.length);
    }
    return { source: page.source, page: page.page, unit: page.unit, excerpt };
  }
  return { numbered, bind };
}
