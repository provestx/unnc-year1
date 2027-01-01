import { bindAccountFileWrites } from "./access/file-writes";
// Server-only wiring. No resources, credentials, role changes or model transport
// are discovered or created. The real review registry is empty until supplied.
import {
  createStage2Runtime,
  stage2Runtime,
  commitReviewedProductionRuntime,
  type Stage2Runtime,
} from "./stage2-runtime";
import { examService } from "./exams/service";
import { createStage2Modules } from "./stage2-modules";
import { R2PrivateStorage } from "./intake/adapters";
import { createWorkerDocumentParser } from "../lib/intake/worker-parsing.mjs";
import {
  stage2WorkJobSchema,
  type Stage2WorkJob,
} from "../lib/stage2-contracts";
import { bindAccountLifecycle } from "./access/account-lifecycle";
import {
  configureNativeAccountPolicy,
  isolatedAccountMode,
  type AccountEnv,
} from "./accounts";
import {
  withProductionReleaseMaintenance,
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
  readReviewedProductionBootstrapState,
  type ProductionAdmissionRoot,
  type ReviewedProductionAdmissionState,
  verifyReviewedProductionAdmissionState,
} from "./production-admission";
import type { ReleaseInitializeInput } from "../lib/access/release-maintenance";
import type { ModelDomainPorts } from "./model-domain-bridges";
import type { createIdentityPort } from "./access/identity";
import type { MaterialPort } from "../lib/stage2-contracts";
import { createIdentityNamePolicy } from "../lib/access/identity-names";
import { createProductionOwnerMaintenancePort } from "./access/release-maintenance";
import {
  loadProductionOwnerOperationAuthority,
  productionOwnerOperationBinding,
  createProductionOwnerOperations,
  type ProductionOwnerOperationRoot,
} from "./production-owner-operations";
import {
  bindProductionLegacyOwnerBridge,
  readLegacyOwnerBinding,
} from "./access/legacy-owner";
import { bindSiteMaintenance } from "./access/site-maintenance";
import { createConfiguredProductionModelDomainPorts } from "./production-model-ports";
import { createD1PrivateLearningSource } from "./learning/private-source";
import {
  configuredLargeUpload,
  type ConfiguredRangeInfrastructure,
} from "./production-large-upload";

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
  createModelPorts?: () => Promise<ModelDomainPorts>;
  owner?: {
    approvalId: string;
    root: ProductionOwnerOperationRoot;
    execute?: "activate";
  };
};
type ProductionModelServices = {
  identity: ReturnType<typeof createIdentityPort>;
  materials: MaterialPort;
};
const modelServices = new WeakMap<AccountEnv, ProductionModelServices>();
export function productionModelDomainServices(env: AccountEnv) {
  const services = modelServices.get(env);
  const runtime = stage2Runtime(env);
  const scope = assemblyScopes.get(env);
  if (!services || !runtime || (!scope && !configuredRuntimes.has(env)))
    throw closed();
  return services;
}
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

const configuredRuntimes = new WeakSet<AccountEnv>();
const configuredProviders = new WeakMap<AccountEnv, string>();
const configuredInstalling = new WeakMap<AccountEnv, Promise<Stage2Runtime>>();
const configuredLargeIdentities = new WeakMap<AccountEnv, readonly unknown[]>();
// 1.1 production wiring uses deployed configuration and existing D1 identity
// records. Historical review loaders remain offline compatibility code only.
export async function ensureConfiguredProductionRuntime(
  env: AccountEnv & {
    MATERIAL_ORIGINALS?: R2Bucket;
    MATERIAL_CLEAN?: R2Bucket;
    GRADER_API_KEY?: string;
    OPENAI_API_KEY?: string;
    LARGE_UPLOADS_ENABLED?: string;
    LARGE_OFFICE_UPLOADS_ENABLED?: string;
    LARGE_IMAGE_UPLOADS_ENABLED?: string;
    LARGE_RANGE_UPLOADS_ENABLED?: string;
    LARGE_PDF_CONTAINER?: DurableObjectNamespace;
    LARGE_OFFICE_CONTAINER?: DurableObjectNamespace;
    LARGE_IMAGE_CONTAINER?: DurableObjectNamespace;
  },
  _buildCommit?: string | null,
  rangeInfrastructure?: ConfiguredRangeInfrastructure,
): Promise<Stage2Runtime | undefined> {
  void _buildCommit;
  if (!isolatedAccountMode(env) && env.DB) configureNativeAccountPolicy(env.DB);
  if (isolatedAccountMode(env) || env.STAGE2_ACCESS_ENABLED !== "true")
    return stage2Runtime(env);
  if (
    env.ACCOUNTS_ENABLED !== "true" ||
    !env.DB ||
    !env.MATERIAL_ORIGINALS ||
    !env.MATERIAL_CLEAN ||
    env.MATERIAL_ORIGINALS === env.MATERIAL_CLEAN
  )
    throw new Error("Production bindings unavailable");
  bindAccountFileWrites(env.MATERIAL_ORIGINALS, env.DB);
  const largeUpload = configuredLargeUpload(env, rangeInfrastructure);
  if (
    largeUpload?.kind === "container" &&
    (!largeUpload.largeOfficeParser || !largeUpload.largeImageParser)
  )
    throw new Error("Large upload format bindings unavailable");
  const selectedProvider = env.MODEL_PROVIDER ?? "deepseek";
  const largeIdentity =
    largeUpload?.kind === "range"
      ? [
          "range",
          largeUpload.largeUploadBucket,
          largeUpload.largePdfRangeRenderer,
          largeUpload.largeImageRangeRenderer,
          largeUpload.largeUploadGuard,
        ]
      : largeUpload?.kind === "container"
        ? [
            "container",
            largeUpload.largeUploadBucket,
            env.LARGE_PDF_CONTAINER,
            env.LARGE_OFFICE_CONTAINER,
            env.LARGE_IMAGE_CONTAINER,
            env.LARGE_OFFICE_UPLOADS_ENABLED,
            env.LARGE_IMAGE_UPLOADS_ENABLED,
          ]
        : ["disabled"];
  const sameLargeIdentity = () => {
    const prior = configuredLargeIdentities.get(env);
    return (
      !!prior &&
      prior.length === largeIdentity.length &&
      prior.every((value, index) => value === largeIdentity[index])
    );
  };
  const existing = stage2Runtime(env);
  if (existing) {
    const installedProvider = configuredProviders.get(env);
    if (
      (installedProvider && installedProvider !== selectedProvider) ||
      (selectedProvider === "openai" && installedProvider !== "openai") ||
      (largeUpload?.kind === "range" && !configuredRuntimes.has(env)) ||
      (configuredRuntimes.has(env) && !sameLargeIdentity())
    )
      throw closed();
    return existing;
  }
  const pending = configuredInstalling.get(env);
  if (pending) {
    const runtime = await pending;
    if (
      configuredProviders.get(env) !== selectedProvider ||
      !sameLargeIdentity()
    )
      throw closed();
    return runtime;
  }
  const install = (async () => {
    bindSiteMaintenance(env.DB);
    bindAccountLifecycle(env.DB, []);
    let services: ProductionModelServices | undefined;
    const models = await createConfiguredProductionModelDomainPorts(env, {
      ...(largeUpload?.kind === "range"
        ? { largeImageRangeRenderer: largeUpload.largeImageRangeRenderer }
        : {}),
      identity: () => {
        if (!services) throw closed();
        return services.identity;
      },
      materials: () => {
        if (!services) throw closed();
        return services.materials;
      },
    });
    const originals = new R2PrivateStorage(env.MATERIAL_ORIGINALS!);
    const clean = new R2PrivateStorage(env.MATERIAL_CLEAN!);
    const privateLearningSource = createD1PrivateLearningSource(
      env.DB,
      originals,
      {
        materialLifecycle: true,
        ...(largeUpload
          ? { largeOriginalStorage: largeUpload.largeOriginalStorage }
          : {}),
      },
    );
    const select = (key: string) =>
      key.startsWith("original/") || key.startsWith("visual/")
        ? originals
        : key.startsWith("clean/")
          ? clean
          : (() => {
              throw closed();
            })();
    if ((env.MODEL_PROVIDER ?? "deepseek") !== selectedProvider) throw closed();
    const runtime = createStage2Runtime(env, {
      configuredProduction: true,
      requestDrivenIntake: true,
      productionBackground: "durable_outbox",
      productionModelPorts: models,
      createModules(ports) {
        const modules = createStage2Modules(env.DB, ports, {
          requestDrivenIntake: true,
          storage: {
            get: (key) => select(key).get(key),
            async put(key, bytes) {
              await assertMaintenanceOpen(env.DB);
              await select(key).put(key, bytes);
            },
            async remove(key) {
              await assertMaintenanceOpen(env.DB);
              await select(key).remove(key);
            },
          },
          parser: createWorkerDocumentParser({ deferImageRecognition: true }),
          dispatcher: {
            async enqueue(job) {
              stage2WorkJobSchema.parse({ kind: "parse", ...job });
              await assertMaintenanceOpen(env.DB);
            },
          },
          async enqueueWork(job) {
            stage2WorkJobSchema.parse(job);
            await assertMaintenanceOpen(env.DB);
          },
          provider: models.draftProvider,
          exams: examService(
            env,
            ports.identity,
            largeUpload?.kind === "range"
              ? {
                  storage: largeUpload.largeOriginalStorage,
                  renderer: largeUpload.largePdfRangeRenderer,
                }
              : undefined,
          ),
          modelDomainPorts: models,
          learning: { model: models.learningModel },
          privateLearningSource,
          materialLifecycle: true,
          ...(largeUpload
            ? {
                largeUploads: true,
                largeUploadBucket: largeUpload.largeUploadBucket,
                isolatedLargeOriginals: true,
                ...(largeUpload.kind === "range"
                  ? {
                      largePdfRangeRenderer: largeUpload.largePdfRangeRenderer,
                      largeOfficeRangeParser:
                        largeUpload.largeOfficeRangeParser,
                      largeImageRangeRenderer:
                        largeUpload.largeImageRangeRenderer,
                      largeUploadGuard: largeUpload.largeUploadGuard,
                    }
                  : {
                      largePdfParser: largeUpload.largePdfParser,
                      ...(largeUpload.largeOfficeParser
                        ? { largeOfficeParser: largeUpload.largeOfficeParser }
                        : {}),
                      ...(largeUpload.largeImageParser
                        ? { largeImageParser: largeUpload.largeImageParser }
                        : {}),
                    }),
              }
            : {}),
        });
        services = { identity: ports.identity, materials: modules.materials };
        return modules;
      },
    });
    configuredProviders.set(env, selectedProvider);
    configuredLargeIdentities.set(env, largeIdentity);
    configuredRuntimes.add(env);
    modelServices.set(env, services!);
    return runtime;
  })();
  configuredInstalling.set(env, install);
  try {
    return await install;
  } finally {
    configuredInstalling.delete(env);
  }
}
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
      ...(options.owner ? { owner: Object.freeze({ ...options.owner }) } : {}),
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
  if (options.modelDomainPorts && options.createModelPorts) throw closed();
  const modelDomainPorts =
    options.modelDomainPorts ??
    (review.modelDispatch !== "disabled"
      ? await options.createModelPorts?.()
      : undefined);
  if (review.modelDispatch !== "disabled") {
    if (!modelDomainPorts) throw closed();
    await bindReviewedProductionModelPorts(authority, env.DB, modelDomainPorts);
  } else if (options.modelDomainPorts || options.createModelPorts)
    throw closed();
  if (
    review.backgroundKind !== options.background.kind ||
    (await productionSchemaHash(env.DB)) !== review.schemaHash
  )
    throw closed();
  // Install the single raw-handle fence before constructing any repositories.
  return withProductionReleaseMaintenance(env.DB, authority, async () => {
    const admission = options.admissionRoot
      ? createReviewedProductionAdmissionController({
          database: env.DB,
          authority,
          root: options.admissionRoot,
          now: options.now,
        })
      : undefined;
    let admissionState: ReviewedProductionAdmissionState | undefined;
    if (options.bootstrap) {
      if (!admission || !options.admissionRoot) throw closed();
      admissionState = await readReviewedProductionBootstrapState(
        env.DB,
        authority,
        options.admissionRoot,
        options.bootstrap,
      );
      if (!admissionState)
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
    if (!admissionState && !initialClosed && options.admissionRoot)
      admissionState = await verifyReviewedProductionAdmissionState(
        env.DB,
        authority,
        options.admissionRoot,
      );
    if (!admissionState && !initialClosed) throw closed();
    productionAssemblyReview(authority, env.DB);
    if ((await productionSchemaHash(env.DB)) !== review.schemaHash)
      throw closed();
    bindAccountLifecycle(env.DB, []); // No production deactivation authority.
    const ownerAuthority = options.owner
      ? await loadProductionOwnerOperationAuthority({
          database: env.DB,
          assemblyAuthority: authority,
          approvalId: options.owner.approvalId,
          root: options.owner.root,
          maintenance: createProductionOwnerMaintenancePort(env.DB, authority),
          now: options.now,
        })
      : undefined;
    let namePolicy: ReturnType<typeof createIdentityNamePolicy> | undefined;
    if (ownerAuthority) {
      const approved = productionOwnerOperationBinding(
        env.DB,
        ownerAuthority,
      ).record;
      if (approved.action.kind !== "activate") throw closed();
      bindProductionLegacyOwnerBridge(env.DB, ownerAuthority);
      if (!(await readLegacyOwnerBinding(env.DB))) {
        if (options.owner?.execute !== "activate") throw closed();
        const operation = createProductionOwnerOperations(
          env.DB,
          ownerAuthority,
        );
        if (!("activate" in operation)) throw closed();
        await operation.activate();
      }
      namePolicy = createIdentityNamePolicy({
        formerProvestAccountId: approved.binding.formerProvestAccountId,
        destinyAccountId: approved.binding.destinyAccountId,
      });
    }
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
    let services: ProductionModelServices | undefined;
    const runtime = createStage2Runtime(env, {
      productionAuthority: authority,
      requestDrivenIntake: true,
      productionBackground: review.backgroundKind,
      productionModelPorts: modelDomainPorts,
      productionOwnerAuthority: ownerAuthority,
      namePolicy,
      createModules(ports) {
        const modules = createStage2Modules(env.DB, ports, {
          requestDrivenIntake: true,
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
          parser: createWorkerDocumentParser({ deferImageRecognition: true }),
          dispatcher: { enqueue: (job) => enqueue({ kind: "parse", ...job }) },
          enqueueWork: enqueue,
          ...(modelDomainPorts
            ? {
                provider: modelDomainPorts.draftProvider,
                modelDomainPorts,
                learning: { model: modelDomainPorts.learningModel },
              }
            : { learning: {} }),
          privateLearningSource: createD1PrivateLearningSource(
            env.DB,
            originals,
            { materialLifecycle: true },
          ),
          materialLifecycle: true,
          // No verified sanitizer is installed. IntakeService persists every
          // page as blocked/NO_VERIFIED_CLEAN_SOURCE; private originals remain
          // private and are never a clean-page or initial-question fallback.
        });
        services = Object.freeze({
          identity: ports.identity,
          materials: modules.materials,
        });
        return modules;
      },
    });
    productionAssemblyReview(authority, env.DB);
    const scope = {
      assemblyDigest: productionAssemblyDigest(authority, env.DB),
      sourceRevision: review.sourceRevision,
      resourceId: review.resourceIds.database,
    };
    if (!services) throw closed();
    await commitReviewedProductionRuntime(env, runtime, admissionState);
    assemblyScopes.set(env, scope);
    modelServices.set(env, services);
    if (admission) admissionControllers.set(env, admission);
    return runtime;
  });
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
