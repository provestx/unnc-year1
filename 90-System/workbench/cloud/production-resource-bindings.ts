// Server-only resource names from the A receipt and proposed binding composition.
// Native handle evidence and independent review roots still grant authority.
import type { AccountEnv } from "./accounts";
import {
  registerReviewedProductionAssembly,
  type ReviewedProductionAssembly,
} from "./production-assembly";

export const productionResourceNames = Object.freeze({
  account: "b47e61f0f5f8d4c78c85f941a07ffa50",
  worker: "unncstudy-workbench",
  database: "unncstudy-personal",
  databaseId: "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6",
  originals: "unncstudy-private-originals",
  clean: "unncstudy-private-clean",
  originalsBinding: "MATERIAL_ORIGINALS",
  cleanBinding: "MATERIAL_CLEAN",
  restore: "unncstudy-restore-verification-20261013",
  restoreDatabaseId: "c8f74c6b-2225-4904-bb61-95cefe8f5e21",
});
export const productionResourceIds = Object.freeze({
  database: productionResourceNames.databaseId,
  originals: `r2:${productionResourceNames.account}:${productionResourceNames.originals}`,
  clean: `r2:${productionResourceNames.account}:${productionResourceNames.clean}`,
  // The durable work references reside in this database, not a new Queue/DO.
  background: productionResourceNames.databaseId,
});

type NamedProductionEnv = AccountEnv & {
  MATERIAL_ORIGINALS?: R2Bucket;
  MATERIAL_CLEAN?: R2Bucket;
};
type NamedAssemblyOptions = Omit<
  ReviewedProductionAssembly,
  "databaseResourceId" | "originals" | "clean" | "background"
>;
const unavailable = () =>
  new Error("Named production resource bindings unavailable; admission closed");
function bucket(value: R2Bucket | undefined): R2Bucket {
  if (
    !value ||
    [value.get, value.put, value.delete, value.list].some(
      (method) => typeof method !== "function",
    )
  )
    throw unavailable();
  return value;
}

// The server must explicitly supply genuine independent review roots. Merely
// deploying these bindings does not call this function or open admission.
export function registerNamedProductionResourceAssembly(
  env: NamedProductionEnv,
  options: NamedAssemblyOptions,
): void {
  const originals = bucket(env.MATERIAL_ORIGINALS);
  const clean = bucket(env.MATERIAL_CLEAN);
  if (originals === clean) throw unavailable();
  registerReviewedProductionAssembly(env, {
    ...options,
    databaseResourceId: productionResourceIds.database,
    originals: {
      resourceId: productionResourceIds.originals,
      bucket: originals,
    },
    clean: { resourceId: productionResourceIds.clean, bucket: clean },
    background: {
      resourceId: productionResourceIds.background,
      kind: "durable_outbox",
    },
  });
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw unavailable();
  return value as Record<string, unknown>;
}
function singleBinding(value: unknown): Record<string, unknown> {
  if (!Array.isArray(value) || value.length !== 1) throw unavailable();
  return record(value[0]);
}

// Pure proposal only: no file/API writes, env discovery, migration or enable
// flags. Apply it only in a separately approved deployment operation.
export function proposeProductionResourceConfig(
  current: Record<string, unknown>,
): Record<string, unknown> {
  const db = singleBinding(current.d1_databases);
  const assets = record(current.assets);
  const routine = singleBinding(record(current.durable_objects).bindings);
  const crons = record(current.triggers).crons;
  if (
    current.name !== productionResourceNames.worker ||
    current.account_id !== productionResourceNames.account ||
    db.binding !== "DB" ||
    db.database_name !== productionResourceNames.database ||
    db.database_id !== productionResourceNames.databaseId ||
    assets.binding !== "ASSETS" ||
    routine.name !== "ROUTINE_FIRE" ||
    routine.class_name !== "RoutineFire" ||
    (routine.script_name !== undefined &&
      routine.script_name !== productionResourceNames.worker) ||
    !Array.isArray(crons) ||
    crons.length !== 2 ||
    !crons.includes("30,50 14 * * *") ||
    !crons.includes("10 15 * * *") ||
    (current.r2_buckets !== undefined &&
      (!Array.isArray(current.r2_buckets) ||
        current.r2_buckets.length !== 0)) ||
    (current.queues !== undefined &&
      Object.keys(record(current.queues)).length !== 0)
  )
    throw unavailable();
  const proposal = structuredClone(current);
  proposal.r2_buckets = [
    {
      binding: productionResourceNames.originalsBinding,
      bucket_name: productionResourceNames.originals,
    },
    {
      binding: productionResourceNames.cleanBinding,
      bucket_name: productionResourceNames.clean,
    },
  ];
  return proposal;
}
