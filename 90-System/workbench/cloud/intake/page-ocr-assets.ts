import { bytesHash } from "../../lib/intake/primitives";
import type { PageOcrAssets } from "./page-ocr";

// Only immutable engine data is shared. Never cache a request, canvas, page
// or OCR instance across users. Failed asset reads may be retried next turn.
export function loadPageOcr(
  assets: Fetcher,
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
        const response = await assets.fetch(
          new Request("https://assets.invalid/" + fileName),
        );
        if (!response.ok) throw Error("OCR engine unavailable");
        const data = new Uint8Array(await response.arrayBuffer());
        if (data.length !== size || (await bytesHash(data)) !== digest)
          throw Error("OCR engine integrity failure");
        return [route, data] as const;
      }),
    );
    verified = new Map(files);
    return verified;
  };
}
