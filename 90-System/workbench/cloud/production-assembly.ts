// Server-only wiring. No resources, credentials, role changes or model transport
// are discovered or created. The real review registry is empty until supplied.
import {
  createStage2Runtime,
  stage2Runtime,
  commitReviewedProductionRuntime,
  type Stage2Runtime,
} from "./stage2-runtime";
import { createStage2Modules } from "./stage2-modules";
import { R2PrivateStorage } from "./intake/adapters";
import { createIntakeDocumentParser } from "../lib/intake/parsing";
import {
  stage2WorkJobSchema,
  type Stage2WorkJob,
} from "../lib/stage2-contracts";
import { bindAccountLifecycle } from "./access/account-lifecycle";
import { isolatedAccountMode, type AccountEnv } from "./accounts";
import {
  bindProductionReleaseMaintenance,
  maintenanceSnapshot,
  assertMaintenanceOpen,
  releaseCanonicalJson,
  releaseDigest,
} from "./access/release-maintenance";
import {
  loadProductionAssemblyAuthority,
  productionAssemblyReview,
  productionAssemblyDigest,
  bindReviewedProductionModelPorts,
  type ProductionReviewRoot,
} from "./production-authority";
import {
  createReviewedProductionAdmissionController,
  type ProductionAdmissionRoot,
  verifyReviewedProductionAdmissionState,
} from "./production-admission";
import type { ReleaseInitializeInput } from "../lib/access/release-maintenance";
import type { ModelDomainPorts } from "./model-domain-bridges";

export type ReviewedProductionAssembly = {
  approvalId: string;
  sourceRevision: string;
  root: ProductionReviewRoot;
  admissionRoot?: ProductionAdmissionRoot;
  bootstrap?: { approvalId: string; input: ReleaseInitializeInput };
  databaseResourceId: string;
  originals: { resourceId: string; bucket: R2Bucket };
  clean: { resourceId: string; bucket: R2Bucket };
  background: {
    resourceId: string;
    kind: "durable_outbox" | "queue";
    queue?: Queue<Stage2WorkJob>;
  };
  now?: () => number;
  modelDomainPorts?: ModelDomainPorts;
};
const registrations = new WeakMap<
  AccountEnv,
  Readonly<ReviewedProductionAssembly>
>();
const installing = new WeakMap<AccountEnv, Promise<Stage2Runtime>>();
const admissionControllers = new WeakMap<
  AccountEnv,
  ReturnType<typeof createReviewedProductionAdmissionController>
>();
const assemblyScopes = new WeakMap<
  AccountEnv,
  { assemblyDigest: string; sourceRevision: string; resourceId: string }
>();
const closed = () =>
  new Error("Reviewed production wiring unavailable; admission closed");
export async function productionSchemaHash(db: D1Database): Promise<string> {
  const result = await db
    .prepare(
      "SELECT name,type,sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name",
    )
    .all<{ name: string; type: string; sql: string }>();
  if (!result.success || !Array.isArray(result.results)) throw closed();
  const rows = result.results
    .filter(
      (row) =>
        !row.name.startsWith("sqlite_") &&
        !row.name.startsWith("_cf_") &&
        !row.name.startsWith("workbench_migration_journal"),
    )
    .map(({ name, type, sql }) => ({
      name,
      type,
      sql: sql
        .replace(/\bIF\s+NOT\s+EXISTS\b/gi, "")
        .replace(/\s+/g, " ")
        .replace(/;\s*$/, "")
        .trim(),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return releaseDigest(releaseCanonicalJson(rows));
}
// Registration is an in-process server operation, never an environment option.
// Only the exact env handle is wired; a copied env cannot inherit authority.
export function registerReviewedProductionAssembly(
  env: AccountEnv,
  options: ReviewedProductionAssembly,
): void {
  if (
    isolatedAccountMode(env) ||
    env.ACCOUNTS_ENABLED !== "true" ||
    env.STAGE2_ACCESS_ENABLED !== "true" ||
    !env.DB ||
    !options ||
    typeof options.root?.read !== "function" ||
    typeof options.root?.readEvidence !== "function" ||
    !options.originals?.bucket ||
    !options.clean?.bucket ||
    options.originals.bucket === options.clean.bucket ||
    options.originals.resourceId === options.clean.resourceId ||
    !options.background ||
    (options.background.kind === "queue" &&
      typeof options.background.queue?.send !== "function")
  )
    throw closed();
  if (registrations.has(env) || stage2Runtime(env)) throw closed();
  registrations.set(
    env,
    Object.freeze({
      ...options,
      originals: Object.freeze({ ...options.originals }),
      clean: Object.freeze({ ...options.clean }),
      background: Object.freeze({ ...options.background }),
      ...(options.bootstrap
        ? {
            bootstrap: Object.freeze({
              approvalId: options.bootstrap.approvalId,
              input: Object.freeze(structuredClone(options.bootstrap.input)),
            }),
          }
        : {}),
    }),
  );
}
async function construct(
  env: AccountEnv,
  options: Readonly<ReviewedProductionAssembly>,
) {
  const authority = await loadProductionAssemblyAuthority({
    database: env.DB,
    approvalId: options.approvalId,
    sourceRevision: options.sourceRevision,
    resourceIds: {
      database: options.databaseResourceId,
      originals: options.originals.resourceId,
      clean: options.clean.resourceId,
      background: options.background.resourceId,
    },
    root: options.root,
    now: options.now,
  });
  const review = productionAssemblyReview(authority, env.DB);
  if (review.modelDispatch !== "disabled") {
    if (!options.modelDomainPorts) throw closed();
    await bindReviewedProductionModelPorts(
      authority,
      env.DB,
      options.modelDomainPorts,
    );
  } else if (options.modelDomainPorts) throw closed();
  if (
    review.backgroundKind !== options.background.kind ||
    (await productionSchemaHash(env.DB)) !== review.schemaHash
  )
    throw closed();
  // Install the single raw-handle fence before constructing any repositories.
  bindProductionReleaseMaintenance(env.DB, authority);
  const admission = options.admissionRoot
    ? createReviewedProductionAdmissionController({
        database: env.DB,
        authority,
        root: options.admissionRoot,
        now: options.now,
      })
    : undefined;
  if (options.bootstrap) {
    if (!admission) throw closed();
    await admission.initialize(
      options.bootstrap.approvalId,
      options.bootstrap.input,
    );
  }
  const snapshot = await maintenanceSnapshot(env.DB);
  const initialClosed =
    snapshot.state === "closed" &&
    snapshot.revision === review.initialClosedRevision &&
    snapshot.manifestHash === review.manifestHash &&
    snapshot.deploymentRevision === review.deploymentRevision;
  const admissionState =
    !initialClosed && options.admissionRoot
      ? await verifyReviewedProductionAdmissionState(
          env.DB,
          authority,
          options.admissionRoot,
        )
      : undefined;
  if (!admissionState && !initialClosed) throw closed();
  productionAssemblyReview(authority, env.DB);
  if ((await productionSchemaHash(env.DB)) !== review.schemaHash)
    throw closed();
  bindAccountLifecycle(env.DB, []); // No production deactivation authority.
  const originals = new R2PrivateStorage(options.originals.bucket);
  const clean = new R2PrivateStorage(options.clean.bucket);
  const select = (key: string) => {
    if (key.startsWith("original/")) return originals;
    if (key.startsWith("clean/")) return clean;
    throw closed();
  };
  const enqueue = async (raw: Stage2WorkJob) => {
    productionAssemblyReview(authority, env.DB);
    await assertMaintenanceOpen(env.DB);
    const job = stage2WorkJobSchema.parse(raw);
    // For the D1 path, the durable intake/work state is already committed before
    // enqueue. Scheduled reconcile drains those references without an in-memory
    // queue or an invented Cloudflare Queue subscription.
    if (options.background.kind === "queue")
      await options.background.queue!.send(job);
    await assertMaintenanceOpen(env.DB);
  };
  const runtime = createStage2Runtime(env, {
    productionAuthority: authority,
    productionBackground: review.backgroundKind,
    productionModelPorts: options.modelDomainPorts,
    createModules(ports) {
      return createStage2Modules(env.DB, ports, {
        storage: {
          async get(key) {
            productionAssemblyReview(authority, env.DB);
            await assertMaintenanceOpen(env.DB);
            const bytes = await select(key).get(key);
            await assertMaintenanceOpen(env.DB);
            return bytes;
          },
          async put(key, bytes) {
            productionAssemblyReview(authority, env.DB);
            await assertMaintenanceOpen(env.DB);
            await select(key).put(key, bytes);
            await assertMaintenanceOpen(env.DB);
          },
          async remove(key) {
            productionAssemblyReview(authority, env.DB);
            await assertMaintenanceOpen(env.DB);
            await select(key).remove(key);
            await assertMaintenanceOpen(env.DB);
          },
        },
        parser: createIntakeDocumentParser(),
        dispatcher: { enqueue: (job) => enqueue({ kind: "parse", ...job }) },
        enqueueWork: enqueue,
        ...(options.modelDomainPorts
          ? {
              provider: options.modelDomainPorts.draftProvider,
              modelDomainPorts: options.modelDomainPorts,
              learning: { model: options.modelDomainPorts.learningModel },
            }
          : { learning: {} }),
        materialLifecycle: true,
      });
    },
  });
  productionAssemblyReview(authority, env.DB);
  const scope = {
    assemblyDigest: productionAssemblyDigest(authority, env.DB),
    sourceRevision: review.sourceRevision,
    resourceId: review.resourceIds.database,
  };
  await commitReviewedProductionRuntime(env, runtime, admissionState);
  assemblyScopes.set(env, scope);
  if (admission) admissionControllers.set(env, admission);
  return runtime;
}

export function reviewedProductionAdmissionController(env: AccountEnv) {
  if (!stage2Runtime(env)) return undefined;
  return admissionControllers.get(env);
}

export function reviewedProductionAssemblyScope(env: AccountEnv) {
  if (!stage2Runtime(env)) return undefined;
  const scope = assemblyScopes.get(env);
  return scope ? Object.freeze({ ...scope }) : undefined;
}
export async function ensureReviewedProductionRuntime(
  env: AccountEnv,
  expectedSourceRevision?: string,
): Promise<Stage2Runtime | undefined> {
  const options = registrations.get(env);
  if (!options) return undefined;
  if (
    expectedSourceRevision !== undefined &&
    (!/^[a-f0-9]{40}$/.test(expectedSourceRevision) ||
      expectedSourceRevision !== options.sourceRevision)
  )
    throw closed();
  const existing = stage2Runtime(env);
  if (existing) return existing;
  let pending = installing.get(env);
  if (!pending) {
    pending = construct(env, options);
    installing.set(env, pending);
    pending.then(
      () => installing.delete(env),
      () => installing.delete(env),
    );
  }
  return pending;
}
