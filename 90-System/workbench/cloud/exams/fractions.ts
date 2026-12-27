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
  // Repair a single JSON backslash only inside a complete equation.
  // e.g. \times and \neq otherwise decode as TAB and newline. Never
  // change quoted keys, valid doubled slashes or guess a missing closer.
  if (raw.includes("\\")) {
    raw = raw.replace(/"(?:[^"\\]|\\.)*"(\s*:)?/gu, (field, colon) =>
      colon
        ? field
        : field.replace(
            /(?<!\\)\$\$[^$"\r\n]{1,3000}\$\$|(?<!\\)\$[^$"\r\n]{1,3000}\$|(?<!\\)(\\{1,2})\([^"\r\n]{1,3000}?\1\)|(?<!\\)(\\{1,2})\[[^"\r\n]{1,3000}?\2\]/gu,
            (formula) =>
              formula.replace(
                /(?<!\\)\\(?=(?:frac|dfrac|tfrac|sqrt|text|mathrm|mathbf|times|cdot|div|pm|neq?|geq?|leq?|approx|left|right|Delta|delta|theta|lambda|alpha|beta|pi|sum|infty|begin|end)\b|[()[\]%,;!])/gu,
                "\\\\",
              ),
          ),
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

// A returned notes document can close a part but omit the enclosing parts
// and question delimiters before the next exercise or the chapter. Only
// insert those missing delimiters at the two known schema boundaries.
// In chapter.concepts a single extra object closer can also precede
// the next heading. Never remove a field or pick between duplicate keys.
// The shared scanner still checks the complete document, including repeated
// keys, and a question without its own evidence cannot be accepted.
export function normalizeExamContent(raw: string) {
  const text = quoteExamFractions(raw);
  if (
    text.length > 256000 ||
    !/^\s*\{\s*"questions"\s*:\s*\[/u.test(text) ||
    !text.includes('"chapter"')
  )
    return text;
  let stack = "",
    previous = "",
    parts = false,
    concepts = false;
  const edits: [number, string][] = [];
  for (const m of text.matchAll(/"(?:[^"\\]|\\.)*"|[{}[\],]/gu)) {
    const token = m[0];
    if (token === "{" || token === "[") {
      if (stack === "{[{" && token === "[") parts = previous === '"parts"';
      if (stack === "{{" && token === "[") concepts = previous === '"concepts"';
      stack += token;
      if (stack.length > 8) return text;
    } else if (token === "}" || token === "]") {
      if (
        concepts &&
        stack === "{{[" &&
        previous === "}" &&
        token === "}" &&
        /^\s*,\s*\{\s*"heading"\s*:/u.test(
          text.slice(m.index + 1, m.index + 100),
        )
      ) {
        return text.slice(0, m.index) + text.slice(m.index + 1);
      }
      if (!stack.endsWith(token === "}" ? "{" : "[")) return text;
      stack = stack.slice(0, -1);
    } else if (token === "," && parts) {
      const next = text.slice(m.index + 1, m.index + 100);
      if (
        stack === "{[{[" &&
        previous === "}" &&
        /^\s*\{\s*"topic"\s*:/u.test(next)
      ) {
        if (edits.length >= 3) return text;
        edits.push([m.index, "]}"]);
        stack = "{[";
        parts = false;
      } else if (
        stack === "{[{" &&
        previous === "]" &&
        /^\s*"chapter"\s*:\s*\{/u.test(next)
      ) {
        edits.push([m.index, "}]"]);
        return edits
          .reverse()
          .reduce(
            (s, [i, insert]) => s.slice(0, i) + insert + s.slice(i),
            text,
          );
      }
    }
    previous = token;
  }
  return text;
}
