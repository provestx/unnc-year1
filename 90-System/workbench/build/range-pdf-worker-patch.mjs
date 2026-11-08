// PDF.js groups all adjacent missing chunks into one request. Restrict each
// group to 16 64-KiB chunks so range transport and its worker never have to
// materialize a whole scanned image in a second temporary buffer.
export function boundedPdfWorker(source) {
  const original = "if (prevChunk >= 0 && prevChunk + 1 !== chunk) {";
  const replacement =
    "if (prevChunk >= 0 && (prevChunk + 1 !== chunk || chunk - beginChunk >= 16)) {";
  const first = source.indexOf(original);
  if (first < 0 || source.indexOf(original, first + original.length) !== -1)
    throw Error("Unsupported PDF.js range grouping implementation");
  return (
    source.slice(0, first) + replacement + source.slice(first + original.length)
  );
}
