import { IntakeError } from "../../lib/intake/errors";
import { parseLargeOfficeRanges } from "../../lib/intake/parsing";
import type { DocumentParser } from "./ports";

// Explicit trusted-assembly opt-in only. All other formats use their existing
// parser and all Office ranges still come from the owner-bound R2 reader.
export function withLargeRangeOfficeParser(
  base: DocumentParser,
): DocumentParser {
  return {
    parse: base.parse.bind(base),
    async parseRange(source, filename, options) {
      if (!/\.(?:docx|pptx)$/i.test(filename)) {
        if (base.parseRange) return base.parseRange(source, filename, options);
        throw new IntakeError("INVALID_INPUT");
      }
      const result = await parseLargeOfficeRanges(
        source,
        filename,
        options.signal,
      );
      return {
        mediaType: result.mediaType,
        sourceUnit: result.unitKind === "slide" ? "slide" : "document",
        pages: result.pages.map((page) => ({
          ...page,
          unit: result.unitKind === "slide" ? "slide" : "document",
        })),
        ...(result.warnings?.length ? { warnings: result.warnings } : {}),
      };
    },
  };
}
