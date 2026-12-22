import { launch, type BrowserWorker } from "@cloudflare/playwright";
import type { Browser } from "playwright";
import { loadPageOcr } from "./intake/page-ocr-assets";
import {
  builtRangePdfAssets,
  pageOcrManifest,
} from "virtual:workbench-range-pdf-assets";
import { createProductionRangeInfrastructure } from "./production-range-infrastructure";
import type { ConfiguredRangeInfrastructure } from "./production-large-upload";

export type RangeEnvironment = {
  LARGE_RANGE_UPLOADS_ENABLED?: string;
  MATERIAL_ORIGINALS?: R2Bucket;
  ASSETS?: Fetcher;
  RANGE_BROWSER?: BrowserWorker;
};
const installed = new WeakMap<
  object,
  {
    bucket: R2Bucket;
    browser: BrowserWorker;
    pending: Promise<ConfiguredRangeInfrastructure>;
  }
>();

// A single immutable renderer set per server environment keeps runtime identity
// stable. This is not a backup lock: maintenance and release controls remain
// responsible for protecting the backup window.
export async function installedProductionRangeInfrastructure(
  env: RangeEnvironment,
): Promise<ConfiguredRangeInfrastructure | undefined> {
  if (env.LARGE_RANGE_UPLOADS_ENABLED !== "true") return undefined;
  if (!env.MATERIAL_ORIGINALS || !env.RANGE_BROWSER)
    throw new Error("Range upload infrastructure unavailable");
  const prior = installed.get(env);
  if (prior) {
    if (
      prior.bucket !== env.MATERIAL_ORIGINALS ||
      prior.browser !== env.RANGE_BROWSER
    )
      throw new Error("Range upload infrastructure changed");
    return prior.pending;
  }
  const pending = createProductionRangeInfrastructure({
    bucket: env.MATERIAL_ORIGINALS,
    browserBinding: env.RANGE_BROWSER,
    launch: async (binding, options) =>
      (await launch(binding, options)) as unknown as Browser,
    pdfAssets: {
      ...builtRangePdfAssets(),
      // Missing assets may stall OCR but must never select a paid fallback.
      pageOcr: env.ASSETS
        ? loadPageOcr(env.ASSETS, pageOcrManifest)
        : async () => {
            throw Error("OCR assets unavailable");
          },
    },
  });
  const state = {
    bucket: env.MATERIAL_ORIGINALS,
    browser: env.RANGE_BROWSER,
    pending,
  };
  installed.set(env, state);
  pending.catch(() => {
    if (installed.get(env) === state) installed.delete(env);
  });
  return pending;
}
