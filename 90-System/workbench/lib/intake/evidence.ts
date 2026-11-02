// Restore typographic quotation marks, canonical Unicode and whitespace to
// the source's literal characters. Never fold dashes, mathematical symbols,
// word boundaries or other punctuation.
const equivalentText = (text: string) =>
  text
    .normalize("NFC")
    // Only standard Latin printing ligatures are expanded; the original
    // contiguous source substring is restored before it is stored.
    .replace(
      /[\uFB00-\uFB04]/gu,
      (ligature) =>
        ({ ﬀ: "ff", ﬁ: "fi", ﬂ: "fl", ﬃ: "ffi", ﬄ: "ffl" })[ligature]!,
    )
    .replace(/[\u2018\u2019]/gu, "'")
    .replace(/[\u201c\u201d]/gu, '"')
    // A soft hyphen is a discretionary, normally invisible line break;
    // the stored citation still retains the exact original substring.
    .replace(/\u00ad/gu, "")
    .replace(/\s+/gu, " ");

// Return the actual source substring so stored evidence still passes literal
// provenance checks and hashing downstream. Build offsets only on a fallback.
export function literalEvidenceMatcher(text: string) {
  let normalized: string | undefined;
  let starts: number[] | undefined;
  const ends: number[] = [];
  return (excerpt: string): string | null => {
    if (text.includes(excerpt)) return excerpt;
    const needle = equivalentText(excerpt);
    normalized ??= equivalentText(text);
    if (!needle.trim() || !normalized.includes(needle)) return null;
    if (!starts) {
      starts = [];
      let previous: string | undefined;
      let offset = 0;
      for (const { segment, index } of new Intl.Segmenter(undefined, {
        granularity: "grapheme",
      }).segment(text)) {
        const part = equivalentText(segment);
        if (!part) continue;
        if (part === " " && previous === " ") {
          ends[offset - 1] = index + segment.length;
          continue;
        }
        previous = part;
        for (let i = 0; i < part.length; i++) {
          starts.push(index);
          ends.push(index + segment.length);
          offset++;
        }
      }
    }
    let index = normalized.indexOf(needle);
    while (index !== -1) {
      const literal = text.slice(
        starts[index],
        ends[index + needle.length - 1],
      );
      // A match inside a combining cluster must not add unseen characters.
      if (equivalentText(literal) === needle) return literal;
      index = normalized.indexOf(needle, index + 1);
    }
    return null;
  };
}
