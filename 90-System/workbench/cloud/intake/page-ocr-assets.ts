import { OcrStepError } from "./ocr-diagnostics";
import { bytesHash } from "../../lib/intake/primitives";
import type { PageOcrAssets } from "./page-ocr";

// Code-only releases retain the previous ASSETS namespace. Fetch only the
// fixed public packages, never any URL or headers from the intake request.
const packages = new Map([
  ["/core.js", "tesseract.js-core@6.1.2/tesseract-core-simd-lstm.js"],
  ["/core.bin", "tesseract.js-core@6.1.2/tesseract-core-simd-lstm.wasm"],
  ["/chi.bin", "@tesseract.js-data/chi_sim@1.0.0/4.0.0_best_int/chi_sim.traineddata.gz"],
  ["/eng.bin", "@tesseract.js-data/eng@1.0.0/4.0.0_best_int/eng.traineddata.gz"],
]);

// Only immutable engine data is shared. Never cache a request, canvas, page
// or OCR instance across users. Failed asset reads may be retried next turn.
export function loadPageOcr(
  get: (request: Request) => Promise<Response>,
  entries: readonly {
    route: string;
    fileName: string;
    digest: string;
    size: number;
  }[],
) {
  let verified: PageOcrAssets | undefined;
  return async () => {
    if (verified) return verified;
    const files = await Promise.all(
      entries.map(async ({ route, fileName, digest, size }) => {
        if (
          fileName !== `ocr/${digest}.bin` ||
          !/^[0-9a-f]{64}$/.test(digest) ||
          size < 1 ||
          size > 4 * 1024 * 1024
        )
          throw Error("Invalid OCR manifest");
        const path = packages.get(route);
        if (!path) throw Error("Invalid OCR resource");
        const request = (base: string) => get(new Request(base + path, {
          redirect: "manual", signal: AbortSignal.timeout(10000),
        }));
        // Fall back only on a transport failure. Reject redirects, unexpected
        // status, size and digest without ever using an alternate response.
        const response = await request("https://unpkg.com/").catch(() =>
          request("https://cdn.jsdelivr.net/npm/"),
        );
        if (response.status !== 200 || !response.body) throw Error("OCR engine unavailable");
        const reader = response.body.getReader();
        const data = new Uint8Array(size);
        let offset = 0;
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (offset + value.length > size) throw Error("OCR engine size");
            data.set(value, offset);
            offset += value.length;
          }
        } finally {
          await reader.cancel().catch(() => {});
        }
        if (offset !== size || (await bytesHash(data)) !== digest)
          throw Error("OCR engine integrity failure");
        return [route, data] as const;
      }),
    ).catch((error) => {
      throw new OcrStepError("assets", error);
    });
    verified = new Map(files);
    return verified;
  };
}
