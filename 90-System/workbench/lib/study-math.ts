import katex, { type KatexOptions } from "katex";

export const studyMathOptions: KatexOptions = {
  output: "htmlAndMathml",
  trust: false,
  strict: "ignore",
  maxExpand: 100,
  maxSize: 10,
  throwOnError: true,
};
type Part = { raw: string; expression?: string; display?: boolean };
const escaped = (text: string, at: number) => {
  let slashes = 0;
  while (at > 0 && text[--at] === "\\") slashes++;
  return slashes % 2 === 1;
};

// Display only: do not rewrite saved questions/answers or interpret their HTML
// and Markdown. Preserve code examples, currency, unmatched delimiters and text.
export function splitStudyMath(text: string): Part[] {
  const parts: Part[] = [];
  let start = 0,
    at = 0,
    count = 0;
  while (at < text.length && count < 200) {
    const code = /^(?:`+|~{3,})/.exec(text.slice(at));
    if (code && !escaped(text, at)) {
      const end = text.indexOf(code[0], at + code[0].length);
      at = end < 0 ? text.length : end + code[0].length;
      continue;
    }
    const open = ["$$", "\\[", "\\(", "$"].find((value) =>
      text.startsWith(value, at),
    );
    if (
      !open ||
      escaped(text, at) ||
      (open === "$" && /\s/.test(text[at + 1] || " "))
    ) {
      at++;
      continue;
    }
    const close = open === "\\[" ? "\\]" : open === "\\(" ? "\\)" : open;
    const display = open === "$$" || open === "\\[";
    let end = text.indexOf(close, at + open.length);
    while (end >= 0 && escaped(text, end)) {
      end = text.indexOf(close, end + close.length);
    }
    const expression = end < 0 ? "" : text.slice(at + open.length, end);
    if (
      end < 0 ||
      !expression.trim() ||
      (open === "$" &&
        (/\d/.test(text[end + 1] || "") || /\s/.test(text[end - 1]))) ||
      (!display && expression.includes("\n"))
    ) {
      at += open.length;
      continue;
    }
    if (start < at) parts.push({ raw: text.slice(start, at) });
    parts.push({
      raw: text.slice(at, end + close.length),
      expression,
      display,
    });
    at = start = end + close.length;
    count++;
  }
  if (start < text.length) parts.push({ raw: text.slice(start) });
  return parts;
}

export function renderStudyMath(expression: string, display = false) {
  if (expression.length > 4096) return null;
  try {
    // A fresh options/macros object prevents one formula changing later ones.
    return katex.renderToString(expression, {
      ...studyMathOptions,
      macros: {},
      displayMode: display,
    });
  } catch {
    return null;
  }
}

export function normalizeMarkdownMath(text: string) {
  return splitStudyMath(text)
    .map((part) =>
      part.expression === undefined
        ? literalDollars(part.raw)
        : part.raw.startsWith("\\")
          ? part.display
            ? `\n\n$$\n${part.expression}\n$$\n\n`
            : `$${part.expression}$`
          : part.raw,
    )
    .join("");
}

// remark-math otherwise treats currency such as "$5 and $10" as an equation.
// Escape only unmatched dollars outside code; leave ordinary Markdown intact.
function literalDollars(text: string) {
  let result = "",
    at = 0;
  while (at < text.length) {
    const code = /^(?:`+|~{3,})/.exec(text.slice(at));
    if (code && !escaped(text, at)) {
      const end = text.indexOf(code[0], at + code[0].length);
      const next = end < 0 ? text.length : end + code[0].length;
      result += text.slice(at, next);
      at = next;
    } else {
      if (text[at] === "$" && !escaped(text, at)) result += "\\";
      result += text[at++];
    }
  }
  return result;
}
