// Providers sometimes write a rational coordinate as 5/3 rather than
// "5/3". A JSON string is the only change allowed. Never evaluate a
// formula, alter valid quoted text, or loosen the shared strict parser.
export function quoteExamFractions(raw: string) {
  if (raw.length > 256_000) return raw;
  // An actual line break or tab in a quoted teaching paragraph is data.
  // Escape it in place. Never add a closing quote or infer a missing field.
  if (/[\t\r\n]/u.test(raw))
    raw = raw.replace(/"(?:[^"\\]|\\.)*"/gu, (s) =>
      s.replace(/[\t\r\n]/gu, (c) => JSON.stringify(c).slice(1, -1)),
    );
  // A single JSON backslash before frac would decode as a form feed.
  // Restore only a lone command inside a delimited equation, never an
  // already escaped command or prose. Further validation still uses KaTeX.
  if (raw.includes("\\frac{")) {
    raw = raw.replace(/\$[^$"\r\n]{1,3000}\$/gu, (formula) =>
      formula.replace(/(?<!\\)\\frac(?=\{)/gu, "\\\\frac"),
    );
  }
  if (!raw.includes("/")) return raw;
  let count = 0;
  const result = raw.replace(
    /"(?:xs|ys)"\s*:\s*\[[0-9+eE.,\s/-]{1,1024}\]|"answer"\s*:\s*-?\d{1,10}\s*\/\s*[1-9]\d{0,9}(?=\s*[,}])|"(?:[^"\\]|\\.)*"/gu,
    (field) => {
      if (field.endsWith('"')) return field;
      return field.replace(
        /([[:,]\s*)(-?\d{1,10}\s*\/\s*[1-9]\d{0,9})(?=\s*(?:,|\]|$))/gu,
        (_, prefix: string, literal: string) => {
          count++;
          return prefix + JSON.stringify(literal.replace(/\s+/gu, ""));
        },
      );
    },
  );
  return count > 0 && count <= 128 ? result : raw;
}
