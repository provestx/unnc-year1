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

// The server text extractor only inspects Image XObject dictionaries. Keep
// their pixel data lazy in ChunkedStream and in the resource walker. Actual
// byte access still goes through ensureByte/ensureRange. The separate browser
// renderer uses the eager worker above, including for visual verification.
export function textRangePdfWorker(source) {
  const streamClass = "class ChunkedStream extends Stream {";
  const helper = `function canDeferImage(dict) {
    if (!(dict instanceof Dict) || !isName(dict.getRaw("Type"), "XObject") ||
        !isName(dict.getRaw("Subtype"), "Image") || dict.has("F")) return false;
    const filter = dict.getRaw("Filter");
    return !dict.has("Filter") || isName(filter, "DCTDecode") || isName(filter, "FlateDecode");
  }`;
  let code = boundedPdfWorker(source);
  for (const [before, after] of [
    [streamClass, `${helper}\n${streamClass}`],
    [
      "if (start + length > this.progressiveDataLength) {",
      `if (start + length > this.progressiveDataLength && !canDeferImage(dict)) {`,
    ],
    [
      "if (stream.isDataLoaded) {\n              continue;",
      `if (stream.isDataLoaded || (this.keys === RESOURCES_KEYS_TEXT_CONTENT && canDeferImage(currentNode.dict))) {\n              continue;`,
    ],
  ]) {
    if (
      !code.includes(before) ||
      code.indexOf(before) !== code.lastIndexOf(before)
    )
      throw Error("Unsupported PDF.js image range implementation");
    code = code.replace(before, after);
  }
  return code;
}
