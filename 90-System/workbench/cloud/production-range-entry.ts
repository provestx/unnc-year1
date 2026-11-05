import { launch, type BrowserWorker } from "@cloudflare/playwright";
import type { Browser } from "playwright";
import { builtRangePdfAssets } from "virtual:workbench-range-pdf-assets";
import { createProductionRangeInfrastructure } from "./production-range-infrastructure";
import type { ConfiguredRangeInfrastructure } from "./production-large-upload";
import type {
  ProductionBackupGuardService,
  ProductionBackupGuardWriterInput,
} from "./production-backup-guard";
import type { TrustedPrincipal } from "../lib/stage2-contracts";

export type RangeEnvironment = {
  LARGE_RANGE_UPLOADS_ENABLED?: string;
  MATERIAL_ORIGINALS?: R2Bucket;
  RANGE_BROWSER?: BrowserWorker;
};
type ExecutionKind = "request" | "scheduled" | "queue" | "alarm";
const installed = new WeakMap<
  object,
  {
    infrastructure: Promise<ConfiguredRangeInfrastructure>;
    guard: ProductionBackupGuardService;
    executionAdmission(
      kind: ExecutionKind,
    ): Promise<ProductionBackupGuardWriterInput>;
  }
>();
const fullyEnrolled = new WeakSet<object>();

// This is intentionally closed until the actual release and backup paths can
// prove that *all* writers of the fixed D1/R2 group use the same guard. A new
// guard or an empty registration cannot establish coverage of old writers.
export function productionBackupWritersEnrolled(env?: object): boolean {
  return !!env && fullyEnrolled.has(env);
}

// Server initialization only; no route accepts these objects from a client.
// The switch above must not be changed without implementing and verifying the
// full writer/backup cutover on the exact production resource group.
export async function registerInstalledProductionRangeGuard(
  env: RangeEnvironment,
  input: {
    guard: ProductionBackupGuardService;
    admission(
      principal: TrustedPrincipal,
    ): Promise<ProductionBackupGuardWriterInput>;
    executionAdmission(
      kind: ExecutionKind,
    ): Promise<ProductionBackupGuardWriterInput>;
  },
): Promise<void> {
  if (
    !productionBackupWritersEnrolled(env) ||
    env.LARGE_RANGE_UPLOADS_ENABLED !== "true" ||
    !env.MATERIAL_ORIGINALS ||
    !env.RANGE_BROWSER ||
    typeof input.executionAdmission !== "function" ||
    installed.has(env)
  )
    throw new Error("Range backup writer enrollment unavailable");
  const pending = createProductionRangeInfrastructure({
    bucket: env.MATERIAL_ORIGINALS,
    browserBinding: env.RANGE_BROWSER,
    launch: async (binding, options) =>
      (await launch(binding, options)) as unknown as Browser,
    pdfAssets: builtRangePdfAssets(),
    guard: input.guard,
    admission: input.admission,
  });
  installed.set(env, {
    infrastructure: pending,
    guard: input.guard,
    executionAdmission: input.executionAdmission,
  });
  try {
    await pending;
  } catch (error) {
    installed.delete(env);
    throw error;
  }
}

export async function installedProductionRangeInfrastructure(
  env: RangeEnvironment,
): Promise<ConfiguredRangeInfrastructure | undefined> {
  if (env.LARGE_RANGE_UPLOADS_ENABLED !== "true") return undefined;
  const state = installed.get(env);
  if (!productionBackupWritersEnrolled(env) || !state)
    throw new Error("Range backup writer enrollment unavailable");
  return state.infrastructure;
}

export async function installedProductionBackupExecution(
  env: RangeEnvironment,
  kind: ExecutionKind,
) {
  const state = installed.get(env);
  if (
    env.LARGE_RANGE_UPLOADS_ENABLED !== "true" ||
    !productionBackupWritersEnrolled(env) ||
    !state
  )
    throw new Error("Range backup writer enrollment unavailable");
  const admission = await state.executionAdmission(kind);
  const roles = new Set(admission.resources.map((resource) => resource.role));
  if (!roles.has("source-database") || !roles.has("source-originals"))
    throw new Error("Range backup writer resource coverage unavailable");
  return { guard: state.guard, admission };
}
