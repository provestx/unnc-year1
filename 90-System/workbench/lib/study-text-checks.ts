// These helpers operate on the NFKC check copy only. Keep the original
// strings for citations, storage, rendering and all other validation.
const basename =
  /^[\p{L}\p{N}_][\p{L}\p{M}\p{N}_ .()'’&,\u2010-\u2014-]{0,180}\.(?:pdf|docx?|pptx?|xlsx?|csv|tsv|txt|png|jpe?g)/iu;
const quotePairs = new Map([
  ['"', '"'],
  ["'", "'"],
  ["“", "”"],
  ["‘", "’"],
  ["「", "」"],
  ["《", "》"],
]);

function plainFilename(tail: string) {
  // A caption has a separator and one bounded local name. Never treat a
  // path, URI, encoded separator or extension prefix as a displayed name.
  const space = /^[ \t]+/u.exec(tail);
  if (!space) return false;
  const value = tail.slice(space[0].length);
  const close = quotePairs.get(value[0]);
  const name = basename.exec(close ? value.slice(1) : value)?.[0];
  if (!name) return false;
  const end = name.length + (close ? 1 : 0);
  if (close && value[end] !== close) return false;
  return /^(?:$|\s|[,;!。]|[.?](?=$|\s)|\)(?=$|[\s.,;!?。]))/u.test(
    value.slice(end + (close ? 1 : 0)),
  );
}

// Mask only the colon. A second scheme, markup or control character in
// the very same field is still visible to the caller's safety checks.
export function fileLabelCheckText(value: string) {
  return value.replace(/\bfile[ \t]*:/giu, (token: string, at: number) => {
    if (value.slice(0, at).trimEnd().endsWith("](")) return token;
    const start = at + token.length;
    return plainFilename(value.slice(start)) ? token.slice(0, -1) + " " : token;
  });
}

export function comparisonCheckText(value: string) {
  // HTML can parse a stray "<" as part of an attribute name. Leave a
  // literal input start tag with a closing ">" visible even in that case.
  const tagStart = value.search(/<input\s/iu);
  if (tagStart >= 0 && value.includes(">", tagStart)) return value;
  // Both prose and TeX can express a bounded input. Require a left operand,
  // a second comparison and a right operand. Leave the second operator intact.
  return value
    .replace(
      /([\p{L}\p{N}_)]\s*)<(?=\s*input\s*(?:<=?|≤|\\leq?\b)\s*[+−-]?(?:\p{L}|\d|\.\d))/giu,
      "$1 lt ",
    )
    .replace(
      /\b([a-z]|\d+(?:\.\d+)?)[ \t]*<(?=[ \t]+[ap][ \t]*>[ \t]*[+-]?(?:\d+(?:\.\d+)?|[a-z])\b)/giu,
      "$1 lt ",
    );
}
