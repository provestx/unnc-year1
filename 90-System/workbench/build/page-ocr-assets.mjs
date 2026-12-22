import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { createHash } from "node:crypto";

const require = createRequire(import.meta.url);
const read = (name) => readFileSync(require.resolve(name));
export function pageOcrAssets() {
  const core = "tesseract.js-core/tesseract-core-simd-lstm";
  const language = (lang) =>
    read(`@tesseract.js-data/${lang}/4.0.0_best_int/${lang}.traineddata.gz`);
  return Object.entries({
    "/core.js": read(core + ".js"),
    "/core.bin": gzipSync(read(core + ".wasm")),
    "/chi.bin": language("chi_sim"),
    "/eng.bin": language("eng"),
  }).map(([route, source]) => {
    const digest = createHash("sha256").update(source).digest("hex");
    return { route, source, digest, fileName: `ocr/${digest}.bin` };
  });
}
