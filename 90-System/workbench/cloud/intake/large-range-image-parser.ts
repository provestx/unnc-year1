import { IntakeError } from "../../lib/intake/errors";
import { bytesHash } from "../../lib/intake/primitives";
import { inspectDocument } from "../../lib/intake/parsing";
import type { DocumentParser } from "./ports";
import type { LargeRangeImageRenderer } from "./large-range-image-browser";

// Explicit trusted-assembly opt-in; unsupported animation and motion images
// fail closed in the renderer rather than being represented as static images.
export function withLargeRangeImageParser(
  base: DocumentParser,
  renderer: LargeRangeImageRenderer,
): DocumentParser {
  return {
    parse: base.parse.bind(base),
    async parseRange(source, filename, options) {
      if (!/\.(?:png|jpe?g)$/i.test(filename)) {
        if (base.parseRange) return base.parseRange(source, filename, options);
        throw new IntakeError("INVALID_INPUT");
      }
      const preview = await renderer.render(source, filename, options.signal);
      const expected = /\.png$/i.test(filename) ? "image/png" : "image/jpeg";
      if (
        preview.sourceMediaType !== expected ||
        preview.mediaType !== "image/jpeg" ||
        !(preview.bytes instanceof Uint8Array) ||
        !preview.bytes.length ||
        preview.bytes.length > 250_000 ||
        (await bytesHash(preview.bytes)) !== preview.sha256 ||
        inspectDocument(preview.bytes, "preview.jpg").mediaType !== "image/jpeg"
      )
        throw new IntakeError("INVALID_INPUT");
      return {
        mediaType: expected,
        sourceUnit: "image",
        pages: [{ page: 1, text: "", unit: "image" }],
        warnings: [
          "大图片已转换为预览用于识别，请对照原件。",
          ...(preview.derivedAnimation
            ? ["动态图像仅使用静态默认画面，请对照原件。"]
            : []),
        ],
      };
    },
  };
}
