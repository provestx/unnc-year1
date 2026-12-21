import fs from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import {
  boundedPdfWorker,
  textRangePdfWorker,
} from "./range-pdf-worker-patch.mjs";

// Fixed package files are embedded in the server build. No path, byte content,
// or digest can be supplied by a request or fetched from an external origin.
export function rangePdfAssetsPlugin() {
  const moduleId = "virtual:workbench-range-pdf-assets";
  const resolvedId = "\0" + moduleId;
  const require = createRequire(import.meta.url);
  return {
    name: "workbench-range-pdf-assets",
    enforce: "pre",
    transform(code, id) {
      if (
        /[/\\]pdfjs-dist[/\\]legacy[/\\]build[/\\]pdf\.worker\.mjs(?:\?.*)?$/.test(
          id,
        )
      )
        return { code: textRangePdfWorker(code), map: null };
    },
    resolveId(id) {
      if (id === moduleId) return resolvedId;
    },
    load(id) {
      if (id !== resolvedId) return;
      const paths = [
        "pdfjs-dist/legacy/build/pdf.mjs",
        "pdfjs-dist/legacy/build/pdf.worker.mjs",
      ];
      const files = paths.map((name, index) => {
        const source = fs.readFileSync(require.resolve(name));
        return index === 1
          ? Buffer.from(boundedPdfWorker(source.toString("utf8")))
          : source;
      });
      if (
        files.some((file) => !file.length) ||
        files.reduce((n, file) => n + file.length, 0) > 4 * 1024 * 1024
      )
        throw Error("Range PDF engine assets exceed verified bounds");
      const encoded = files.map((file) => file.toString("base64"));
      const hashes = files.map((file) =>
        createHash("sha256").update(file).digest("hex"),
      );
      return `const decode = s => new Uint8Array(Buffer.from(s, "base64"));\nexport function builtRangePdfAssets() { return { pdfModule: decode(${JSON.stringify(encoded[0])}), pdfWorker: decode(${JSON.stringify(encoded[1])}), pdfModuleSha256: ${JSON.stringify(hashes[0])}, pdfWorkerSha256: ${JSON.stringify(hashes[1])} }; }\n`;
    },
  };
}
