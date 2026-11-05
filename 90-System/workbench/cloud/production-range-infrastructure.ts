import type { Browser } from "playwright";
import { bytesHash } from "../lib/intake/primitives";
import { createBrowserRunRangeRenderers } from "./intake/large-range-browser-run";
import type { LargeRangePdfEngineAssets } from "./intake/large-range-browser";
import type { ConfiguredRangeInfrastructure } from "./production-large-upload";

// Created only by the server runtime from its existing R2 and Browser bindings.
export async function createProductionRangeInfrastructure<Binding>(input: {
  bucket: R2Bucket;
  browserBinding: Binding;
  launch(
    binding: Binding,
    options: { guardrails: { allowedDomains: string[] } },
  ): Promise<Browser>;
  pdfAssets: LargeRangePdfEngineAssets;
}): Promise<ConfiguredRangeInfrastructure> {
  if (
    !input.bucket ||
    !input.browserBinding ||
    typeof input.launch !== "function" ||
    !(input.pdfAssets?.pdfModule instanceof Uint8Array) ||
    !(input.pdfAssets.pdfWorker instanceof Uint8Array) ||
    !input.pdfAssets.pdfModule.length ||
    !input.pdfAssets.pdfWorker.length ||
    input.pdfAssets.pdfModule.length + input.pdfAssets.pdfWorker.length >
      4 * 1024 * 1024 ||
    !/^[a-f0-9]{64}$/.test(input.pdfAssets.pdfModuleSha256) ||
    !/^[a-f0-9]{64}$/.test(input.pdfAssets.pdfWorkerSha256)
  )
    throw new Error("Range upload infrastructure unavailable");
  // Snapshot trusted build assets before hashing: callers cannot mutate the
  // engine after it has been accepted for an account's original.
  const assets = {
    ...input.pdfAssets,
    pdfModule: input.pdfAssets.pdfModule.slice(),
    pdfWorker: input.pdfAssets.pdfWorker.slice(),
  };
  if (
    (await bytesHash(assets.pdfModule)) !== assets.pdfModuleSha256 ||
    (await bytesHash(assets.pdfWorker)) !== assets.pdfWorkerSha256
  )
    throw new Error("Range PDF engine integrity failure");
  const renderers = createBrowserRunRangeRenderers(
    input.browserBinding,
    input.launch,
    assets,
  );
  return {
    bucket: input.bucket,
    pdfRenderer: renderers.pdf,
    imageRenderer: renderers.image,
  };
}
