type Question = { stem: string; parts: { ask: string }[] };

// The caller separately checks exact and number-masked equations. Here a
// formula, a page number or a stock instruction is not evidence of a shared
// scenario. Keep Han characters separate so no tokenizer or network is needed.
const filler = new Set(
  (
    "a an the and of in on to for from at by with per as or if into this that these those it its " +
    "is are was were be has have had can will would may does do use using given let consider " +
    "what which how find determine calculate compute solve show explain state following question " +
    "shown above below provided each function equation graph " +
    "zero one two three four five six seven eight nine ten eleven twelve hundred thousand " +
    "的 了 在 是 和 与 为 将 有 已 知 设 请 求 若 则 零 〇 一 二 三 四 五 六 七 八 九 十 百 千 万 两"
  ).split(" "),
);
function terms(text: string) {
  const plain = text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\$+[^$]*\$+/gu, " ");
  const words = plain.match(/\p{Script=Han}|[a-z]{2,}/gu) ?? [];
  return words
    .filter((word) => !filler.has(word))
    .map((word) => word.replace(/([^s])s$/u, "$1"));
}

function pairs(words: string[]) {
  return [...new Set(words.slice(1).map((w, i) => words[i] + " " + w))];
}
function substantial(words: string[], minimum: number) {
  // Han conveys more per character. A pair of repeated words never suffices.
  return (
    words.length >= 3 &&
    words.reduce(
      (n, w) => n + (w.length === 1 ? 2 : Math.min(w.length, 8)),
      0,
    ) >= minimum
  );
}

// Compare within local passages, never a union of words from an entire paper.
// Overlapping passages also cover questions spanning a window boundary.
const span = 48;
export function originality(
  pages: { role: string; text: string }[],
  previous: string[],
) {
  const index = new Map<string, Set<string>[]>();
  function remember(words: string[]) {
    for (let start = 0; start < words.length; start += span / 2) {
      const window = words.slice(start, start + span);
      const phrases = pairs(window);
      const passage = new Set(window);
      for (const phrase of phrases) {
        const matches = index.get(phrase);
        if (matches) matches.push(passage);
        else index.set(phrase, [passage]);
      }
      if (start + span >= words.length) break;
    }
  }
  for (const page of pages)
    if (page.role === "mock") remember(terms(page.text));
  for (const last of previous) remember(terms(last));

  function similar(words: string[], context?: string[]) {
    const keys = [...new Set(words)];
    if (!substantial(keys, 20)) return false;
    const phrases = pairs(words);
    // Look up adjacent pairs first, then measure distinct vocabulary. A
    // matching task alone cannot override an unrelated stem.
    const hits = new Map<Set<string>, number>();
    for (const phrase of phrases) {
      for (const passage of index.get(phrase) ?? [])
        hits.set(passage, (hits.get(passage) ?? 0) + 1);
    }
    for (const [passage, count] of hits) {
      if (count < phrases.length * 0.4) continue;
      const shared = keys.filter((word) => passage.has(word)).length;
      if (shared < 3) continue;
      if (!context) {
        if (shared >= keys.length * 0.72) return true;
        continue;
      }
      const anchors = context.filter((word) => passage.has(word)).length;
      if (shared >= keys.length * 0.72 && anchors >= context.length * 0.6)
        return true;
      // More wording may change when the task also matches. Still require
      // several words in the stem, not just a repeated question suffix.
      if (
        count >= 3 &&
        shared >= 5 &&
        shared >= keys.length * 0.62 &&
        anchors >= Math.max(3, context.length * 0.5)
      )
        return true;
    }
    return false;
  }

  return (question: Question): boolean => {
    const stem = terms(question.stem);
    const context = [...new Set(stem)];
    const parts = question.parts.map(({ ask }) => terms(ask));
    if (substantial(context, 10)) {
      for (let i = 0; i < stem.length; i += span / 2) {
        const chunk = stem.slice(i, i + span / 2);
        if (similar(chunk)) return false;
      }
      if (
        stem.length < span / 2 &&
        parts.some((part) =>
          similar([...stem, ...part].slice(0, span / 2), context),
        )
      )
        return false;
    }
    // Commit only after every part has passed, including for retries.
    for (const part of parts) remember([...stem, ...part]);
    return true;
  };
}
