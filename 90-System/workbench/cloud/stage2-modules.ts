import {
  createCoursePreferenceReader,
  createCoursePreferenceWriter,
} from "./materials/course-preferences";
import { readCalendarProvenance } from "./learning/calendar-provenance";
import {
  LEARNING_SWEEP_CURSOR_KEY,
  learningSweepCursorSchema,
} from "../lib/learning/sweep-cursor";
import { MaterialNameService } from "./materials/names";
import { acceptedLearningPrincipal } from "./learning/background-authority";
import { createCourseCreation } from "./materials/course-creation";
import type { MaterialLifecyclePort } from "../lib/materials/lifecycle";
import { MaterialLifecycleService } from "./materials/lifecycle";
import { createD1PrivateLearningSource } from "./learning/private-source";
import { ArchivedOcrPreparation } from "./learning/ocr-preparation";
import { ArchivedOcrRunner } from "./learning/ocr-runner";
import {
  IntakeRepository,
  largeUploadAdmission,
  RECLAIM_CRON_OBJECT_LIMIT,
  type Statement,
} from "./intake/repository";
import { D1LargeUploadRepository } from "./intake/large-upload-repository";
import { R2LargeUploadStorage } from "./intake/large-upload-storage";
import { LargeUploadService } from "./intake/large-upload-service";
import { withLargePdfParser } from "./intake/large-pdf-parser";
import { withLargeRangePdfParser } from "./intake/large-range-pdf";
import type { LargeRangePdfRenderer } from "./intake/large-range-browser";
import { withLargeRangeOfficeParser } from "./intake/large-range-office-parser";
import { withLargeRangeImageParser } from "./intake/large-range-image-parser";
import type { LargeRangeImageRenderer } from "./intake/large-range-image-browser";
import { matchesLargeRangeImageRenderer } from "./intake/large-range-image-authority";
import { withLargeOfficeParser } from "./intake/large-office-parser";
import { withLargeImageParser } from "./intake/large-image-parser";
import { IntakeService } from "./intake/service";
import { runAutomaticUploads } from "./intake/automatic-runner";
import { parallelIntakeReady } from "./intake/automatic-runner-lease";
import { MaterialService } from "./materials/service";
import { createD1LearningCommitGuard } from "./learning/commit-guard";
import { D1LearningRepository } from "./learning/repository";
import { PrivateLearningService } from "./learning/service";
import { withLiveIdentityRead } from "./access/inflight-read";
import { assertLearningSourceSignal } from "./learning/source";
import { D1DailyUsage } from "./intake/daily-usage";
import type { LearningModelPort } from "./learning/ports";
import { D1DraftAttemptLedger } from "./intake/ledger";
import { createDeepSeekDraftProvider } from "./intake/deepseek";
import { draftValidator } from "../lib/intake/validation";
import { IntakeError, UploadResourceError } from "../lib/intake/errors";
import { readAccountAuthority } from "./access/grants";
import { AccessError } from "./access/grants";
import {
  assertMaintenanceOpen,
  hasReleaseMaintenance,
} from "./access/release-maintenance";
import { validateCourseIdentity } from "../lib/materials/courses";
import { Stage2BoundaryError } from "./stage2-router";
import { LearningError } from "../lib/learning/domain";
import type { Stage2Package } from "./stage2-runtime";
import type {
  DocumentParser,
  ParseDispatcher,
  PrivateStorage,
} from "./intake/ports";
import type {
  DraftProviderPort,
  MaterialPort,
  Stage2WorkJob,
} from "../lib/stage2-contracts";
import type { createStage2AccessAssembly } from "./stage2-access-assembly";
import {
  assertModelDomainPorts,
  bindReviewedIntakeRecovery,
  type ModelDomainPorts,
} from "./model-domain-bridges";

const reviewedModules = new WeakMap<
  object,
  {
    pair: ModelDomainPorts;
    provider: DraftProviderPort;
    learning: PrivateLearningService;
  }
>();
export function assertReviewedStage2Modules(
  modules: Stage2Package,
  pair: ModelDomainPorts,
): void {
  const witness = reviewedModules.get(modules);
  assertModelDomainPorts(pair, "reviewed");
  if (
    witness?.pair !== pair ||
    witness.provider !== modules.provider ||
    witness.learning !== modules.learning
  )
    throw new Stage2BoundaryError("MODEL_DISABLED", 503);
}

type Ports = Parameters<
  NonNullable<
    NonNullable<
      Parameters<typeof createStage2AccessAssembly>[1]
    >["createModules"]
  >
>[0];
type LearningSourceMethod =
  "availability" | "initialQuestions" | "learningSourceRevision";
type PrivateLearningSource = {
  [Method in LearningSourceMethod]: (
    ...args: Parameters<NonNullable<MaterialPort[Method]>>
  ) => Promise<Awaited<ReturnType<NonNullable<MaterialPort[Method]>>> | null>;
} & Pick<MaterialPort, "learningSourceSnapshot" | "learningSourceMetadata"> & {
    library?(
      principal: Parameters<MaterialPort["availability"]>[0],
      versionIds?: readonly string[],
      beforeVersionId?: string,
    ): Promise<import("../lib/materials/display").OwnedMaterial[]>;
  };

// Uses supplied bindings/adapters only. No resources/keys/live approval are
// discovered, installed or provisioned, and no production mock is substituted.
export function createStage2Modules(
  db: D1Database,
  ports: Ports,
  options: {
    storage: PrivateStorage;
    parser: DocumentParser;
    dispatcher: ParseDispatcher;
    provider?: DraftProviderPort;
    exams?: Stage2Package["exams"];
    modelDomainPorts?: ModelDomainPorts;
    learning?: { model?: LearningModelPort };
    privateLearningSource?: PrivateLearningSource;
    materialLifecycle?: boolean | { now?: () => Date };
    largeUploads?: boolean;
    largeUploadBucket?: R2Bucket;
    isolatedLargeOriginals?: boolean;
    largeUploadGuard?: {
      createDispatch(input: {
        bucket: R2Bucket;
        isolatedOriginals?: boolean;
        beforeWrite(
          actor: import("../lib/stage2-contracts").TrustedPrincipal,
        ): Promise<void>;
        service(
          actor: import("../lib/stage2-contracts").TrustedPrincipal,
          storage: R2LargeUploadStorage,
          beforeDatabaseDispatch?: () => void,
        ): Promise<LargeUploadService>;
      }): NonNullable<
        import("./stage2-router").Stage2Adapters["largeUploadDispatch"]
      >;
    };
    largePdfParser?: { fetch(request: Request): Promise<Response> };
    largePdfRangeRenderer?: LargeRangePdfRenderer;
    largeOfficeParser?: { fetch(request: Request): Promise<Response> };
    largeOfficeRangeParser?: boolean;
    largeImageParser?: { fetch(request: Request): Promise<Response> };
    largeImageRangeRenderer?: LargeRangeImageRenderer;
    parseTimeoutMs?: number;
    requestDrivenIntake?: boolean;
    enqueueWork?: (job: Stage2WorkJob) => Promise<void>;
  },
): Stage2Package {
  if (options.largeOfficeRangeParser && options.largeOfficeParser)
    throw new IntakeError("INVALID_INPUT");
  if (options.largeImageRangeRenderer && options.largeImageParser)
    throw new IntakeError("INVALID_INPUT");
  if (
    options.largeImageRangeRenderer &&
    options.modelDomainPorts &&
    !matchesLargeRangeImageRenderer(
      options.modelDomainPorts,
      options.largeImageRangeRenderer,
    )
  )
    throw new IntakeError("UNAVAILABLE", 503);
  if (
    options.largeImageRangeRenderer &&
    (!options.largeUploads ||
      !options.largeUploadBucket ||
      typeof options.largeImageRangeRenderer.render !== "function")
  )
    throw new IntakeError("UNAVAILABLE", 503);
  if (options.largePdfRangeRenderer && options.largePdfParser)
    throw new IntakeError("INVALID_INPUT");
  if (
    options.largePdfRangeRenderer &&
    (!options.largeUploads ||
      !options.largeUploadBucket ||
      typeof options.largePdfRangeRenderer.render !== "function")
  )
    throw new IntakeError("UNAVAILABLE", 503);
  if (
    options.largeOfficeRangeParser &&
    (!options.largeUploads || !options.largeUploadBucket)
  )
    throw new IntakeError("UNAVAILABLE", 503);
  if (options.largeUploads && !options.largeUploadBucket)
    throw new IntakeError("UNAVAILABLE", 503);
  if (
    options.largeUploadGuard &&
    (!options.largeUploads ||
      !options.largeUploadBucket ||
      typeof options.largeUploadGuard.createDispatch !== "function")
  )
    throw new IntakeError("UNAVAILABLE", 503);
  const repository = new IntakeRepository(db, {
    materialLifecycle: Boolean(options.materialLifecycle),
    largeUploads: options.largeUploads,
  });
  const sourceProvider = options.provider ?? createDeepSeekDraftProvider();
  if (options.modelDomainPorts) {
    assertModelDomainPorts(options.modelDomainPorts, "reviewed");
    if (
      sourceProvider !== options.modelDomainPorts.draftProvider ||
      options.learning?.model !== options.modelDomainPorts.learningModel
    )
      throw new Stage2BoundaryError("MODEL_DISABLED", 503);
  } else if (sourceProvider.mode === "approved_live")
    throw new Stage2BoundaryError("MODEL_DISABLED", 503);
  const provider: DraftProviderPort = {
    provider: sourceProvider.provider,
    mode: sourceProvider.mode,
    async classify(input) {
      await assertMaintenanceOpen(db);
      const value = await sourceProvider.classify(input);
      await assertMaintenanceOpen(db);
      return value;
    },
  };
  if (options.modelDomainPorts)
    bindReviewedIntakeRecovery(provider, options.modelDomainPorts, () =>
      assertMaintenanceOpen(db),
    );
  const storage: PrivateStorage = {
    get: (key) => options.storage.get(key),
    async put(key, bytes) {
      await assertMaintenanceOpen(db);
      return options.storage.put(key, bytes);
    },
    async remove(key) {
      await assertMaintenanceOpen(db);
      return options.storage.remove(key);
    },
  };
  const dispatcher: ParseDispatcher = {
    async enqueue(job) {
      await assertMaintenanceOpen(db);
      if (options.requestDrivenIntake) return;
      return options.dispatcher.enqueue(job);
    },
  };
  const sourceModel = options.learning?.model;
  const learningModel: LearningModelPort | undefined = sourceModel && {
    enabled: sourceModel.enabled,
    async grade(request, signal, authorizeExecution) {
      assertLearningSourceSignal(signal);
      await assertMaintenanceOpen(db);
      assertLearningSourceSignal(signal);
      const result = await sourceModel.grade(
        request,
        signal,
        async (stageSignal?: AbortSignal) => {
          assertLearningSourceSignal(signal);
          assertLearningSourceSignal(stageSignal);
          await assertMaintenanceOpen(db);
          assertLearningSourceSignal(signal);
          assertLearningSourceSignal(stageSignal);
          await authorizeExecution?.(stageSignal);
          assertLearningSourceSignal(signal);
          assertLearningSourceSignal(stageSignal);
          await assertMaintenanceOpen(db);
          assertLearningSourceSignal(signal);
          assertLearningSourceSignal(stageSignal);
        },
      );
      assertLearningSourceSignal(signal);
      await assertMaintenanceOpen(db);
      assertLearningSourceSignal(signal);
      return result;
    },
  };
  const ledger = new D1DraftAttemptLedger(db);
  const pdfParser = options.largePdfRangeRenderer
    ? withLargeRangePdfParser(options.parser)
    : options.largePdfParser
      ? withLargePdfParser(options.parser, options.largePdfParser)
      : options.parser;
  const officeParser = options.largeOfficeRangeParser
    ? withLargeRangeOfficeParser(pdfParser)
    : options.largeOfficeParser
      ? withLargeOfficeParser(pdfParser, options.largeOfficeParser)
      : pdfParser;
  const intake = new IntakeService({
    repository,
    storage,
    parser: options.largeImageRangeRenderer
      ? withLargeRangeImageParser(officeParser, options.largeImageRangeRenderer)
      : options.largeImageParser
        ? withLargeImageParser(officeParser, options.largeImageParser)
        : officeParser,
    ...(options.largePdfParser
      ? { largePdfParser: options.largePdfParser }
      : {}),
    ...(options.largePdfRangeRenderer
      ? { largePdfRangeRenderer: options.largePdfRangeRenderer }
      : {}),
    allowLargeOffice: Boolean(
      options.largeOfficeParser || options.largeOfficeRangeParser,
    ),
    allowLargeImages: Boolean(
      options.largeImageParser || options.largeImageRangeRenderer,
    ),
    ...(options.largeUploads && options.largeUploadBucket
      ? {
          largeOriginalStorage: new R2LargeUploadStorage(
            options.largeUploadBucket,
          ),
        }
      : {}),
    provider,
    validator: draftValidator,
    tasks: ports.tasks,
    taskGate: (plan, prerequisite) => ports.tasks.gate(plan, prerequisite),
    confirmationIdentityChecks:
      options.materialLifecycle || hasReleaseMaintenance(db)
        ? (principal) => ports.identity.transactionChecks(principal)
        : undefined,
    taskChecks: (plan) => {
      const condition = ports.tasks.committedCondition(plan);
      return [
        {
          sql: `SELECT CASE WHEN (${condition.sql}) THEN 1 ELSE json('stage2-task-not-committed') END`,
          bindings: condition.bindings,
        },
      ] satisfies readonly Statement[];
    },
    dispatcher,
    autoDraft: provider.mode !== "disabled",
    requestDrivenIntake: options.requestDrivenIntake,
    parseTimeoutMs: options.parseTimeoutMs,
  });
  const archivedOcr = new ArchivedOcrPreparation({
    db,
    storage,
    materialLifecycle: Boolean(options.materialLifecycle),
    largeUploads: options.largeUploads,
    ...(options.largeUploads && options.largeUploadBucket
      ? {
          largeOriginalStorage: new R2LargeUploadStorage(
            options.largeUploadBucket,
          ),
        }
      : {}),
    identityChecks: (principal) => ports.identity.transactionChecks(principal),
  });
  const archivedOcrRunner = new ArchivedOcrRunner({
    db,
    storage,
    provider,
    validator: draftValidator,
    ...(options.largeUploads && options.largeUploadBucket
      ? {
          largeOriginalStorage: new R2LargeUploadStorage(
            options.largeUploadBucket,
          ),
        }
      : {}),
    identityChecks: (principal) => ports.identity.transactionChecks(principal),
  });
  const materials = new MaterialService(
    repository,
    storage,
    options.largeUploads && options.largeUploadBucket
      ? new R2LargeUploadStorage(options.largeUploadBucket)
      : undefined,
  );
  const privateSource =
    options.privateLearningSource ??
    createD1PrivateLearningSource(db, storage, {
      materialLifecycle: Boolean(options.materialLifecycle),
      ...(options.largeUploads && options.largeUploadBucket
        ? {
            largeOriginalStorage: new R2LargeUploadStorage(
              options.largeUploadBucket,
            ),
          }
        : {}),
    });
  const learningMaterials = {
    learningSourceMetadata:
      privateSource.learningSourceMetadata?.bind(privateSource),
    learningSourceSnapshot:
      privateSource.learningSourceSnapshot?.bind(privateSource),
    async availability(...args: Parameters<MaterialPort["availability"]>) {
      return (
        (await privateSource.availability(...args)) ?? {
          materialVersionId: args[1],
          receiptId: null,
          available: false,
          initialQuestions: "unavailable" as const,
        }
      );
    },
    initialQuestions: privateSource.initialQuestions.bind(privateSource),
    learningSourceRevision:
      privateSource.learningSourceRevision.bind(privateSource),
  };
  const sourceEnqueueWork =
    options.enqueueWork ??
    (async (job: Stage2WorkJob) => {
      if (job.kind !== "parse")
        throw new Stage2BoundaryError("UNAVAILABLE", 503);
      await dispatcher.enqueue({
        intakeId: job.intakeId,
        revision: job.revision,
        attempt: job.attempt,
      });
    });
  const enqueueWork = async (job: Stage2WorkJob) => {
    await assertMaintenanceOpen(db);
    if (options.requestDrivenIntake) return;
    return sourceEnqueueWork(job);
  };
  const bodyReader = {
    describe: materials.bodyReader.describe.bind(materials.bodyReader),
    async read(target: Parameters<typeof materials.bodyReader.read>[0]) {
      const response = await materials.bodyReader.read(target);
      const type = response.headers.get("Content-Type")?.split(";")[0];
      if (
        target.kind === "material_original" &&
        type?.startsWith("application/vnd.openxmlformats-officedocument.")
      ) {
        const original = await repository.original(target.resourceId);
        const record = original
          ? await repository.load(original.intakeId)
          : null;
        if (!record || record.ownerId !== target.ownerId)
          throw new Stage2BoundaryError("NOT_FOUND", 404);
        const parsed = await options.parser.parse(
          new Uint8Array(await response.arrayBuffer()),
          record.filename,
        );
        return Response.json({
          sourceUnit: parsed.sourceUnit,
          pages: parsed.pages,
        });
      }
      return response;
    },
  };
  async function safe<T>(work: () => Promise<T>, signal?: AbortSignal) {
    try {
      assertLearningSourceSignal(signal);
      await assertMaintenanceOpen(db);
      assertLearningSourceSignal(signal);
      const result = await work();
      assertLearningSourceSignal(signal);
      await assertMaintenanceOpen(db);
      assertLearningSourceSignal(signal);
      return result;
    } catch (error) {
      // Preserve only this typed, fixed-tag upload diagnostic; the router
      // still serializes the strict generic body and allowlists its headers.
      if (error instanceof UploadResourceError) throw error;
      if (error instanceof IntakeError || error instanceof AccessError)
        throw new Stage2BoundaryError(
          error.code,
          error.status,
          error instanceof IntakeError ? error.reason : undefined,
        );
      throw error;
    }
  }
  const materialNames = new MaterialNameService(db, ports.identity);
  const beforeLargeUploadWrite = async (
    actor: import("../lib/stage2-contracts").TrustedPrincipal,
  ) => {
    await ports.identity.revalidate(actor);
    await assertMaintenanceOpen(db);
  };
  const makeLargeUpload = async (
    actor: import("../lib/stage2-contracts").TrustedPrincipal,
    supplied?: R2LargeUploadStorage,
    beforeDatabaseDispatch?: () => void,
  ) => {
    const fresh = await ports.identity.revalidate(actor);
    if (
      fresh.kind !== "account" ||
      fresh.dataOwner !== fresh.accountId ||
      !options.largeUploadBucket
    )
      throw new AccessError("FORBIDDEN");
    const largeRepository = new D1LargeUploadRepository(
      db,
      async (ownerId, courseId) => {
        if (ownerId !== fresh.accountId)
          throw new IntakeError("FORBIDDEN", 403);
        const current = await ports.identity.revalidate(fresh);
        return intake.largeUploadConsentChecks(current, courseId);
      },
      undefined,
      beforeDatabaseDispatch,
      largeUploadAdmission,
    );
    const storage =
      supplied ??
      new R2LargeUploadStorage(
        options.largeUploadBucket,
        () => beforeLargeUploadWrite(fresh),
        undefined,
        options.isolatedLargeOriginals,
      );
    return new LargeUploadService(
      largeRepository,
      storage,
      (principal, state, largeStorage) =>
        intake.adoptLargePdf(
          principal,
          state,
          largeStorage,
          Boolean(options.largeOfficeParser || options.largeOfficeRangeParser),
          Boolean(options.largeImageParser || options.largeImageRangeRenderer),
          beforeDatabaseDispatch,
        ),
      Boolean(options.largeOfficeParser || options.largeOfficeRangeParser),
      Boolean(options.largeImageParser || options.largeImageRangeRenderer),
      false,
      beforeDatabaseDispatch,
    );
  };
  const guardedLargeUploadDispatch =
    options.largeUploadGuard && options.largeUploadBucket
      ? options.largeUploadGuard.createDispatch({
          bucket: options.largeUploadBucket,
          isolatedOriginals: options.isolatedLargeOriginals,
          beforeWrite: beforeLargeUploadWrite,
          service: makeLargeUpload,
        })
      : undefined;
  if (
    options.largeUploadGuard &&
    typeof guardedLargeUploadDispatch !== "function"
  )
    throw new IntakeError("UNAVAILABLE", 503);
  const modules: Stage2Package = {
    ...(options.exams ? { exams: options.exams } : {}),
    provider,
    materialNames,
    ...(options.materialLifecycle
      ? {
          materialLifecycle: (() => {
            const lifecycle = new MaterialLifecycleService({
              db,
              identity: ports.identity,
              storage,
              ...(options.largeUploads && options.largeUploadBucket
                ? {
                    largeOriginalStorage: new R2LargeUploadStorage(
                      options.largeUploadBucket,
                    ),
                  }
                : {}),
              initialQuestions: (actor, id) =>
                learningMaterials.initialQuestions(actor, id),
              ...(typeof options.materialLifecycle === "object"
                ? options.materialLifecycle
                : {}),
            });
            const port: MaterialLifecyclePort = {
              read: (actor, id) =>
                safe(async () => {
                  const [record, named] = await Promise.all([
                    lifecycle.read(actor, id),
                    materialNames.read(actor, id),
                  ]);
                  return { ...record, displayName: named.displayName };
                }),
              listTrash: (actor) =>
                safe(async () => {
                  const rows = await lifecycle.listTrash(actor);
                  const names = await materialNames.readMany(
                    actor,
                    rows.map((row) => row.materialVersionId),
                  );
                  const displayNames = new Map(
                    names.map((name) => [
                      name.materialVersionId,
                      name.displayName,
                    ]),
                  );
                  return rows.map((row) => ({
                    ...row,
                    displayName: displayNames.get(row.materialVersionId)!,
                  }));
                }),
              listTrashPage: (actor, cursor, limit) =>
                safe(async () => {
                  const page = await lifecycle.listTrashPage(
                    actor,
                    cursor,
                    limit,
                  );
                  const names = await materialNames.readMany(
                    actor,
                    page.materials.map((row) => row.materialVersionId),
                  );
                  const displayNames = new Map(
                    names.map((name) => [
                      name.materialVersionId,
                      name.displayName,
                    ]),
                  );
                  return {
                    ...page,
                    materials: page.materials.map((row) => ({
                      ...row,
                      displayName: displayNames.get(row.materialVersionId)!,
                    })),
                  };
                }),
              withdraw: (actor, input) =>
                safe(async () => {
                  return lifecycle.withdraw(actor, input);
                }),
              restore: (actor, input) =>
                safe(async () => {
                  return lifecycle.restore(actor, input);
                }),
            };
            return port;
          })(),
        }
      : {}),
    projectConfirmation: async (receipt) => {
      const projected = { ...receipt };
      Reflect.deleteProperty(projected, "contributor");
      return projected;
    },
    learningBackground: Boolean(options.learning),
    learningModelMode: options.modelDomainPorts
      ? "reviewed"
      : options.learning?.model?.enabled
        ? "synthetic"
        : "disabled",
    ...(options.learning
      ? {
          learning: new PrivateLearningService({
            identity: ports.identity,
            materials: learningMaterials,
            repository: new D1LearningRepository(db),
            commitGuard: createD1LearningCommitGuard(db, ports.identity, {
              materialLifecycle: Boolean(options.materialLifecycle),
            }),
            reviewTasks: (principal) => ports.tasks.read(principal),
            reviewMaterialLibrary: async (principal) => {
              const fresh = await ports.identity.revalidate(principal);
              if (!privateSource.library)
                throw new IntakeError("UNAVAILABLE", 503);
              const items = await privateSource.library(fresh);
              await ports.identity.revalidate(principal);
              return items;
            },
            model: learningModel,
            remaining: options.modelDomainPorts
              ? (ownerId) =>
                  new D1DailyUsage(db, {
                    disableMonetaryLimits: true,
                  }).remaining(`native:${ownerId}`)
              : undefined,
          }),
        }
      : {}),
    materialPreview: (actor, id) =>
      safe(async () => {
        const fresh = await ports.identity.revalidate(actor);
        const descriptor = await materials.personalOriginal(fresh, id);
        let source = null;
        try {
          source = await privateSource.learningSourceMetadata?.(fresh, id);
        } catch (error) {
          // Preview is the owned descriptor. An unreadable original snapshot
          // must not turn the owner's material card into a permission denial.
          if (
            !(error instanceof LearningError) ||
            error.code !== "SOURCE_UNAVAILABLE"
          )
            throw error;
        }
        await ports.identity.revalidate(actor);
        return descriptor
          ? {
              ...descriptor,
              initialQuestions:
                source?.availability.initialQuestions ?? "unavailable",
              ...(source?.availability.pageText
                ? { pageText: source.availability.pageText }
                : {}),
            }
          : null;
      }),
    calendarProvenance: (actor) =>
      safe(async () => {
        const fresh = await ports.identity.revalidate(actor);
        if (fresh.kind !== "account" || fresh.dataOwner !== fresh.accountId)
          throw new AccessError("FORBIDDEN");
        if (!privateSource.library) throw new IntakeError("UNAVAILABLE", 503);
        // Without a shared data generation, a write in another Worker could
        // make even an in-flight projection stale for a later reader.
        const projection = await readCalendarProvenance(
          db,
          fresh.accountId,
          (ids) => privateSource.library!(fresh, ids),
        );
        await withLiveIdentityRead(() => ports.identity.revalidate(actor));
        return projection;
      }),
    materialLibrary: (actor, beforeVersionId) =>
      safe(async () => {
        const fresh = await ports.identity.revalidate(actor);
        if (!privateSource.library) throw new IntakeError("UNAVAILABLE", 503);
        const items = await privateSource.library(
          fresh,
          undefined,
          beforeVersionId,
        );
        await ports.identity.revalidate(actor);
        return items;
      }),
    ...(options.largeUploads && options.largeUploadBucket
      ? {
          largeUploadFormats: {
            pdf: Boolean(
              options.largePdfParser || options.largePdfRangeRenderer,
            ),
            office: Boolean(
              options.largeOfficeParser || options.largeOfficeRangeParser,
            ),
            image: Boolean(
              options.largeImageParser || options.largeImageRangeRenderer,
            ),
          },
          ...(guardedLargeUploadDispatch
            ? { largeUploadDispatch: guardedLargeUploadDispatch }
            : {
                largeUpload: (
                  actor: import("../lib/stage2-contracts").TrustedPrincipal,
                ) => makeLargeUpload(actor),
              }),
        }
      : {}),
    intake: {
      pdfAnnotations: (actor, id) =>
        safe(async () => {
          const fresh = await ports.identity.revalidate(actor);
          const value = await intake.pdfAnnotations(fresh, id);
          await ports.identity.revalidate(actor);
          return value;
        }),
      materialTextProgress: (actor, id) =>
        safe(async () => {
          const fresh = await ports.identity.revalidate(actor);
          const value = await intake.materialTextProgress(fresh, id);
          await ports.identity.revalidate(actor);
          return value;
        }),
      materialPdfAnnotations: (actor, id) =>
        safe(async () => {
          const fresh = await ports.identity.revalidate(actor);
          const value = await intake.materialPdfAnnotations(fresh, id);
          await ports.identity.revalidate(actor);
          return value;
        }),
      archivedOcrStatus: (actor, versionId) =>
        safe(async () => {
          const fresh = await ports.identity.revalidate(actor);
          const revision = await archivedOcr.status(fresh, versionId);
          await ports.identity.revalidate(actor);
          return revision ? archivedOcr.progress(revision) : null;
        }),
      archivedOcrStart: (actor, versionId, operationId) =>
        safe(async () => {
          const fresh = await ports.identity.revalidate(actor);
          const revision = await archivedOcr.start(
            fresh,
            versionId,
            operationId,
          );
          await ports.identity.revalidate(actor);
          return archivedOcr.progress(revision);
        }),
      archivedOcrPage: (actor, revisionId, page, bytes) =>
        safe(async () => {
          const fresh = await ports.identity.revalidate(actor);
          const revision = await archivedOcr.stagePage(
            fresh,
            revisionId,
            page,
            bytes,
          );
          await ports.identity.revalidate(actor);
          return archivedOcr.progress(revision);
        }),
      archivedOcrAdvance: (actor, revisionId, retryUnsent) =>
        safe(async () => {
          const fresh = await ports.identity.revalidate(actor);
          const revision = retryUnsent
            ? await archivedOcrRunner.retryUnsent(fresh, revisionId)
            : await archivedOcrRunner.step(fresh, revisionId);
          await ports.identity.revalidate(actor);
          return archivedOcr.progress(revision);
        }),
      enqueue: (actor, input) => safe(() => intake.enqueue(actor, input)),
      review: (actor, query) => safe(() => intake.review(actor, query)),
      legacy: (actor, query) => safe(() => intake.legacy(actor, query)),
      pending: (actor, query) => safe(() => intake.pending(actor, query)),
      metadata: (actor, id) => safe(() => intake.metadata(actor, id)),
      queue: (actor, query, progress, receipts, cancelRevision) =>
        safe(() =>
          intake.queue(actor, query, progress, receipts, cancelRevision),
        ),
      regenerateQuestions: (actor, input) =>
        safe(() => intake.regenerateQuestions(actor, input)),
      recoverQuestions: (actor, input) =>
        safe(() => intake.recoverQuestions(actor, input)),
      regenerateQuestionsStatus: (actor, input) =>
        safe(async () => {
          await ports.identity.revalidate(actor);
          const result = await intake.regenerateQuestionsStatus(actor, input);
          await ports.identity.revalidate(actor);
          return result;
        }),
      upload: (actor, input) => safe(() => intake.upload(actor, input)),
      visualProgress: (actor, id) =>
        safe(() => intake.visualProgress(actor, id)),
      failedTextBatchRetryQuote: (actor, id) =>
        safe(() => intake.failedTextBatchRetryQuote(actor, id)),
      retryFailedTextBatch: (actor, input) =>
        safe(() => intake.retryFailedTextBatch(actor, input)),
      resumeVisual: (actor, input) =>
        safe(() => intake.resumeVisual(actor, input)),
      reclassifyVisual: (actor, input) =>
        safe(() => intake.reclassifyVisual(actor, input)),
      stageVisualContinuation: (actor, input) =>
        safe(() => intake.stageVisualContinuation(actor, input)),
      status: (actor, id, includeFacts, progress) =>
        safe(() => intake.status(actor, id, includeFacts, progress)),
      draft: (actor, input) =>
        safe(async () => {
          await ports.identity.revalidate(actor);
          const result = await intake.draft(actor, input);
          await ports.identity.revalidate(actor);
          return result;
        }),
      confirm: (actor, input) => safe(() => intake.confirm(actor, input)),
      cancel: (actor, input) => safe(() => intake.cancel(actor, input)),
      resume: (actor, input) => safe(() => intake.resume(actor, input)),
    },
    materials: {
      learningSourceMetadata: (actor, id, signal) =>
        safe(async () => {
          const value = await learningMaterials.learningSourceMetadata?.(
            actor,
            id,
            signal,
          );
          assertLearningSourceSignal(signal);
          await ports.identity.revalidate(actor, undefined, signal);
          return value ?? null;
        }, signal),
      learningSourceSnapshot: (actor, id, signal) =>
        safe(async () => {
          const snapshot = await learningMaterials.learningSourceSnapshot?.(
            actor,
            id,
            signal,
          );
          assertLearningSourceSignal(signal);
          if (options.materialLifecycle)
            await ports.identity.revalidate(actor, undefined, signal);
          assertLearningSourceSignal(signal);
          return snapshot ?? null;
        }, signal),
      availability: (actor, id) =>
        safe(() => learningMaterials.availability(actor, id)),
      learningSourceRevision: (actor, id) =>
        safe(() => learningMaterials.learningSourceRevision(actor, id)),
      original: (actor, id) =>
        safe(async () => {
          if (options.materialLifecycle) await ports.identity.revalidate(actor);
          const response = await materials.original(actor, id);
          if (options.materialLifecycle) await ports.identity.revalidate(actor);
          return response;
        }),
      initialQuestions: (actor, id) =>
        safe(async () => {
          const snapshot = await learningMaterials.learningSourceSnapshot?.(
            actor,
            id,
          );
          if (options.materialLifecycle) {
            await ports.identity.revalidate(actor);
            // Upload qualification and question availability are distinct.
            // An eligible upload can legitimately have no usable question set;
            // the existing read contract returns null in that case. Opening a
            // practice still requires a verified ready set in learning/source.
            if (!snapshot?.availability.available)
              throw new IntakeError("UPLOAD_REQUIRED", 403);
          }
          return snapshot?.initialQuestions ?? null;
        }),
      bodyReader,
    },
    createCourse: createCourseCreation(db, ports.identity),
    coursePreferences: createCoursePreferenceReader(db, ports.identity),
    saveCoursePreference: createCoursePreferenceWriter(db, ports.identity),
    courses: (actor) =>
      safe(async () => {
        const fresh = await ports.identity.revalidate(actor);
        const original = (await repository.courses(fresh.accountId)).map(
          validateCourseIdentity,
        );
        await withLiveIdentityRead(() => ports.identity.revalidate(actor));
        return original;
      }),
    catalog: (accountId) =>
      safe(async () => {
        const original = (await repository.courses(accountId)).map(
          validateCourseIdentity,
        );
        return original;
      }),
    background: {
      async learning(dryRun) {
        if (!modules.learning) return [];
        const learning = modules.learning;
        if (!dryRun) await assertMaintenanceOpen(db);
        const eligible = `FROM private_learning_sessions WHERE state='active'
          AND (json_extract(payload,'$.mode') IS NOT 'drill' OR EXISTS (
            SELECT 1 FROM private_learning_operations o
            WHERE o.owner_id=private_learning_sessions.owner_id
              AND o.session_id=private_learning_sessions.session_id
              AND o.route='grade'
              AND o.operation_id=json_extract(private_learning_sessions.payload,'$.job.operationId')
              AND json_extract(o.evidence,'$.mastery.followupExecution')='background-v1'
          ))
          AND json_extract(payload,'$.job.state') IN ('queued','validated')
          AND json_type(payload,'$.job.authorizationRevision')='text'
          AND json_extract(payload,'$.job.authorizationRevision')=('g:'||COALESCE((SELECT revision FROM account_grant_state WHERE user_id=owner_id),'ungranted')||'.o:'||COALESCE((SELECT revision FROM platform_owner WHERE singleton=1 AND user_id=owner_id),'-'))`;
        // Freeze the upper ordering key so this sweep does not chase later work.
        const end = await db
          .prepare(
            `SELECT updated_at,session_id ${eligible} ORDER BY updated_at DESC,session_id DESC LIMIT 1`,
          )
          .first<{ updated_at: string; session_id: string }>();
        if (!end) return [];
        const cursorKey = LEARNING_SWEEP_CURSOR_KEY;
        let cursor = { updated_at: "", session_id: "" },
          attempts = 0,
          savedCursor: string | null = null,
          cursorReadable = false;
        try {
          const saved = await db
            .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
            .bind(cursorKey)
            .first<{ payload: string }>();
          savedCursor = saved?.payload ?? null;
          cursorReadable = true;
          const value = learningSweepCursorSchema.safeParse(
            saved ? JSON.parse(saved.payload) : null,
          );
          if (value.success) cursor = value.data;
        } catch {
          // A cursor is only a fairness hint, never permission to execute.
        }
        if (
          cursor.updated_at > end.updated_at ||
          (cursor.updated_at === end.updated_at &&
            cursor.session_id >= end.session_id)
        )
          cursor = { updated_at: "", session_id: "" };
        const completed: string[] = [];
        while (attempts < 2) {
          const rows = await db
            .prepare(
              `SELECT updated_at,session_id,json_extract(payload,'$.job.operationId') operation_id,
                json_extract(payload,'$.job.state') job_state ${eligible}
                AND (updated_at,session_id)>(?,?) AND (updated_at,session_id)<=(?,?)
                ORDER BY updated_at,session_id LIMIT ?`,
            )
            .bind(
              cursor.updated_at,
              cursor.session_id,
              end.updated_at,
              end.session_id,
              2 - attempts,
            )
            .all<{
              updated_at: string;
              session_id: string;
              operation_id: string;
              job_state: string;
            }>();
          if (!rows.success) throw new AccessError("UNAVAILABLE", 503, true);
          if (dryRun) return rows.results.map((row) => row.session_id);
          if (!rows.results.length) break;
          // Each row has its own durable claim and budget reservation. Allow
          // the two bounded slots to wait for their providers independently;
          // never let a slow model request hold the other accepted job.
          cursor = rows.results[rows.results.length - 1];
          attempts += rows.results.length;
          const outcomes = await Promise.all(
            rows.results.map(async (row) => {
              let actor: Awaited<ReturnType<typeof acceptedLearningPrincipal>> =
                null;
              try {
                actor = await acceptedLearningPrincipal(
                  db,
                  row.session_id,
                  row.operation_id,
                );
                if (!actor) return { completed: false, freeSlot: false };
                await learning.executeGrade(
                  actor,
                  row.session_id,
                  row.operation_id,
                );
                return { completed: true, freeSlot: false };
              } catch (error) {
                // A durable running/UNKNOWN claim is never re-sent by this scanner.
                const code = (error as { code?: unknown })?.code;
                // A validated job can only apply its stored result, never send AI.
                // Its unavailable source must keep that result and all guards, but
                // need not occupy an execution slot for the rest of this sweep.
                const freeSlot =
                  row.job_state === "validated" &&
                  code === "SOURCE_UNAVAILABLE";
                if (actor) {
                  try {
                    await learning.rejectQueuedGrade(
                      actor,
                      row.session_id,
                      row.operation_id,
                      typeof code === "string" ? code : "UNAVAILABLE",
                    );
                  } catch {
                    /* Concurrent claim/revocation stays fenced for read-only recovery. */
                  }
                }
                console.warn(
                  JSON.stringify({
                    step: "learning_background",
                    code:
                      typeof code === "string" && /^[A-Z_]{1,40}$/.test(code)
                        ? code
                        : "UNAVAILABLE",
                  }),
                );
                return { completed: false, freeSlot };
              }
            }),
          );
          outcomes.forEach((outcome, index) => {
            if (outcome.freeSlot) attempts--;
            if (outcome.completed)
              completed.push(rows.results[index].session_id);
          });
        }
        if (!dryRun && cursor.session_id && cursorReadable) {
          try {
            const payload = JSON.stringify(
              learningSweepCursorSchema.parse({
                updated_at: cursor.updated_at,
                session_id: cursor.session_id,
              }),
            );
            // A concurrent sweep must not overwrite a newer cursor with its
            // stale snapshot. A failed compare simply leaves the newer hint.
            const written =
              savedCursor === null
                ? await db
                    .prepare(
                      "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?) ON CONFLICT(id) DO NOTHING",
                    )
                    .bind(cursorKey, payload)
                    .run()
                : await db
                    .prepare(
                      "UPDATE workbench_snapshot SET payload=? WHERE id=? AND payload=?",
                    )
                    .bind(payload, cursorKey, savedCursor)
                    .run();
            if (!written.success) throw new Error("cursor write failed");
          } catch {
            // Processing remains independently durable; a later sweep can retry.
            console.warn(
              JSON.stringify({
                step: "learning_sweep_cursor",
                code: "UNAVAILABLE",
              }),
            );
          }
        }
        return completed;
      },
      async automatic(dryRun = true) {
        if (!(await parallelIntakeReady(db))) {
          const uploads = await runAutomaticUploads(repository, intake, dryRun);
          const questions = await intake.runPendingQuestionBatches(dryRun);
          return [...uploads, ...questions];
        }
        // Both paths acquire the same bounded runner slots. Await both even if
        // one fails so in-flight work retains its normal cleanup and fences.
        const results = await Promise.allSettled([
          runAutomaticUploads(repository, intake, dryRun),
          intake.runPendingQuestionBatches(dryRun),
        ]);
        const failure = results.find((result) => result.status === "rejected");
        if (failure?.status === "rejected") throw failure.reason;
        let uploads = results[0].status === "fulfilled" ? results[0].value : [];
        let questions =
          results[1].status === "fulfilled" ? results[1].value : [];
        // If one category occupied both slots, give the other one a chance
        // after those slots are released instead of starving it each wake.
        if (!dryRun && uploads.length && !questions.length)
          questions = await intake.runPendingQuestionBatches(false);
        else if (!dryRun && questions.length && !uploads.length)
          uploads = await runAutomaticUploads(repository, intake, false);
        return [...uploads, ...questions];
      },
      async automaticStaged(dryRun = true) {
        return runAutomaticUploads(repository, intake, dryRun, true);
      },
      async automaticCandidate(ownerId: string, intakeId: string) {
        const uploads = await runAutomaticUploads(
          repository,
          intake,
          false,
          false,
          {
            ownerId,
            intakeId,
          },
        );
        const questions = await intake.runPendingQuestionBatches(false, {
          ownerId,
          intakeId,
        });
        return [...uploads, ...questions];
      },
      async process(job) {
        if (options.requestDrivenIntake) return false;
        await assertMaintenanceOpen(db);
        if (job.kind === "draft") {
          const record = await repository.load(job.intakeId);
          if (
            !record ||
            record.status.state !== "awaiting_confirmation" ||
            record.status.revision !== job.revision ||
            record.status.attempt !== job.attempt ||
            record.status.modelJob?.state !== "queued" ||
            record.status.modelJob.operationId !== job.operationId
          )
            return false;
          const actor = await readAccountAuthority(db, record.ownerId);
          if (!actor) return false;
          await intake.draft(actor.principal, {
            contractVersion: "unnc-stage2-v1",
            operationId: job.operationId,
            intakeId: job.intakeId,
            expectedRevision: job.revision,
          });
          return true;
        }
        const result = await intake.process(job);
        const record = await repository.load(job.intakeId);
        if (record?.status.modelJob?.state === "queued")
          await enqueueWork({
            kind: "draft",
            intakeId: record.status.intakeId,
            revision: record.status.revision,
            attempt: record.status.attempt,
            operationId: record.status.modelJob.operationId,
          });
        return result;
      },
      async pendingJobs(intakeId?: string) {
        if (options.requestDrivenIntake) return [];
        const parse = (await repository.pendingJobs()).map((record) => ({
          kind: "parse" as const,
          intakeId: record.status.intakeId,
          revision: record.status.revision,
          attempt: record.status.attempt,
        }));
        const rows = await db
          .prepare(
            "SELECT payload FROM material_intakes WHERE state='awaiting_confirmation' AND json_extract(payload,'$.status.modelJob.state')='queued' AND (? IS NULL OR intake_id=?) LIMIT 100",
          )
          .bind(intakeId ?? null, intakeId ?? null)
          .all<{ payload: string }>();
        const drafts = rows.results.map((row) => {
          const record = JSON.parse(
            row.payload,
          ) as import("./intake/ports").IntakeRecord;
          return {
            kind: "draft" as const,
            intakeId: record.status.intakeId,
            revision: record.status.revision,
            attempt: record.status.attempt,
            operationId: record.status.modelJob!.operationId,
          };
        });
        return [...parse, ...drafts];
      },
      enqueue: enqueueWork,
      async recoverExpiredWork(dryRun) {
        if (options.requestDrivenIntake) return [];
        await ledger.recoverPending(dryRun);
        return intake.recoverExpiredWork(dryRun);
      },
      reclaim: (dryRun) =>
        intake.reclaim(dryRun, { objectLimit: RECLAIM_CRON_OBJECT_LIMIT }),
    },
  };
  if (options.modelDomainPorts) {
    if (!modules.learning) throw new Stage2BoundaryError("MODEL_DISABLED", 503);
    Object.freeze(provider);
    Object.freeze(learningModel);
    reviewedModules.set(modules, {
      pair: options.modelDomainPorts,
      provider,
      learning: modules.learning,
    });
    Object.freeze(modules);
  }
  return modules;
}
