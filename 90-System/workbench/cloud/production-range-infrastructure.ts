import type { Browser } from "playwright";
import { bytesHash } from "../lib/intake/primitives";
import { createBrowserRunRangeRenderers } from "./intake/large-range-browser-run";
import type { LargeRangePdfEngineAssets } from "./intake/large-range-browser";
import { createGuardedLargeUploadDispatch } from "./intake/large-upload-writer-guard";
import type {
  ProductionBackupGuardService,
  ProductionBackupGuardWriterInput,
} from "./production-backup-guard";
import type { TrustedPrincipal } from "../lib/stage2-contracts";
import type { ConfiguredRangeInfrastructure } from "./production-large-upload";

// The caller is the installed server-owned production runtime, not an HTTP
// request. The supplied fixed-group guard must already cover every writer of
// the relevant D1 and R2 resources; this factory cannot establish enrollment.
export async function createProductionRangeInfrastructure<Binding>(input: {
  bucket: R2Bucket;
  browserBinding: Binding;
  launch(
    binding: Binding,
    options: { guardrails: { allowedDomains: string[] } },
  ): Promise<Browser>;
  pdfAssets: LargeRangePdfEngineAssets;
  guard: ProductionBackupGuardService;
  admission(
    principal: TrustedPrincipal,
  ): Promise<ProductionBackupGuardWriterInput>;
}): Promise<ConfiguredRangeInfrastructure> {
  if (
    !input.bucket ||
    !input.browserBinding ||
    typeof input.launch !== "function" ||
    typeof input.guard?.admitWriter !== "function" ||
    typeof input.guard?.checkWriter !== "function" ||
    typeof input.guard?.finishWriter !== "function" ||
    typeof input.admission !== "function" ||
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
    writerGuard: {
      createDispatch(dependencies) {
        if (dependencies.bucket !== input.bucket)
          throw new Error("Range upload bucket changed");
        return createGuardedLargeUploadDispatch({
          ...dependencies,
          guard: input.guard,
          admission: input.admission,
        });
      },
    },
  };
}
