import { acceptedLearningPrincipal } from "./learning/background-authority";
import { createCourseCreation } from "./materials/course-creation";
import type { MaterialLifecyclePort } from "../lib/materials/lifecycle";
import { MaterialLifecycleService } from "./materials/lifecycle";
import { projectContributor } from "./access/account-lifecycle";
import { IntakeRepository, type Statement } from "./intake/repository";
import { IntakeService } from "./intake/service";
import { runAutomaticUploads } from "./intake/automatic-runner";
import { MaterialService } from "./materials/service";
import { createD1QuestionEvidenceVerifier } from "./materials/question-evidence";
import { createD1LearningCommitGuard } from "./learning/commit-guard";
import { D1LearningRepository } from "./learning/repository";
import { PrivateLearningService } from "./learning/service";
import { assertLearningSourceSignal } from "./learning/source";
import { D1DailyUsage } from "./intake/daily-usage";
import type { LearningModelPort } from "./learning/ports";
import { ownedMaterialSchema } from "../lib/materials/display";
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
import type { Stage2Package } from "./stage2-runtime";
import type {
  DocumentParser,
  ParseDispatcher,
  PrivateStorage,
} from "./intake/ports";
import type {
  DraftProviderPort,
  MaterialPort,
  LearningSourceSnapshot,
  Stage2WorkJob,
} from "../lib/stage2-contracts";
import type { createStage2AccessAssembly } from "./stage2-access-assembly";
import {
  assertModelDomainPorts,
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
  "eligibility" | "initialQuestions" | "learningSourceRevision";
type PrivateLearningSource = {
  [Method in LearningSourceMethod]: (
    ...args: Parameters<NonNullable<MaterialPort[Method]>>
  ) => Promise<Awaited<ReturnType<NonNullable<MaterialPort[Method]>>> | null>;
} & Pick<MaterialPort, "learningSourceSnapshot" | "learningSourceMetadata"> & {
    library?(
      principal: Parameters<MaterialPort["eligibility"]>[0],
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
    modelDomainPorts?: ModelDomainPorts;
    learning?: { model?: LearningModelPort };
    privateLearningSource?: PrivateLearningSource;
    materialLifecycle?: boolean | { now?: () => Date };
    parseTimeoutMs?: number;
    requestDrivenIntake?: boolean;
    pauseMaterialEnrichment?: boolean;
    enqueueWork?: (job: Stage2WorkJob) => Promise<void>;
    materialAdapters?: Pick<
      ConstructorParameters<typeof IntakeService>[0],
      "prepareClean" | "initialCandidates" | "initialEvidence"
    >;
  },
): Stage2Package {
  const repository = new IntakeRepository(db, {
    materialLifecycle: Boolean(options.materialLifecycle),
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
  const intake = new IntakeService({
    repository,
    storage,
    parser: options.parser,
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
    pauseMaterialEnrichment: options.pauseMaterialEnrichment,
    parseTimeoutMs: options.parseTimeoutMs,
    prepareClean: options.materialAdapters?.prepareClean,
    initialCandidates: options.materialAdapters?.initialCandidates,
    initialEvidence: options.materialAdapters?.initialEvidence,
  });
  const materials = new MaterialService(repository, storage, {
    questionEvidence: options.learning
      ? createD1QuestionEvidenceVerifier(db)
      : options.materialAdapters?.initialEvidence,
    auditOwner: async (id) =>
      (await repository.contributor(id))?.accountId ?? null,
  });
  // An account's confirmed original is an independent source namespace. It
  // never fabricates clean pages or shared-bank evidence; absent private
  // receipts alone permit falling back to the existing shared material path.
  const learningMaterials = {
    async learningSourceMetadata(
      principal: Parameters<MaterialPort["eligibility"]>[0],
      versionId: string,
      signal?: AbortSignal,
    ): Promise<LearningSourceSnapshot | null> {
      assertLearningSourceSignal(signal);
      const value =
        await options.privateLearningSource?.learningSourceMetadata?.(
          principal,
          versionId,
          signal,
        );
      assertLearningSourceSignal(signal);
      // Only private absence falls back. A revoked/corrupt private snapshot
      // throws and can never borrow another source namespace.
      return (
        value ??
        learningMaterials.learningSourceSnapshot(principal, versionId, signal)
      );
    },
    async learningSourceSnapshot(
      principal: Parameters<MaterialPort["eligibility"]>[0],
      versionId: string,
      signal?: AbortSignal,
    ): Promise<LearningSourceSnapshot | null> {
      assertLearningSourceSignal(signal);
      const privateSnapshot =
        await options.privateLearningSource?.learningSourceSnapshot?.(
          principal,
          versionId,
          signal,
        );
      assertLearningSourceSignal(signal);
      if (privateSnapshot) return privateSnapshot;
      // Legacy/shared adapters retain their existing qualification checks.
      // Only an absent private source permits this fallback; errors propagate.
      const fallback = options.privateLearningSource?.learningSourceSnapshot
        ? materials
        : learningMaterials;
      const eligibility = await fallback.eligibility(principal, versionId);
      assertLearningSourceSignal(signal);
      if (!eligibility.eligible || eligibility.initialQuestions !== "ready")
        return {
          eligibility,
          initialQuestions: null,
          qualificationRevision: null,
        };
      const initialQuestions = await fallback.initialQuestions(
        principal,
        versionId,
      );
      assertLearningSourceSignal(signal);
      const qualificationRevision = await fallback.learningSourceRevision(
        principal,
        versionId,
      );
      assertLearningSourceSignal(signal);
      return { eligibility, initialQuestions, qualificationRevision };
    },
    eligibility: async (...args: Parameters<MaterialPort["eligibility"]>) =>
      (await options.privateLearningSource?.eligibility(...args)) ??
      materials.eligibility(...args),
    initialQuestions: async (
      ...args: Parameters<MaterialPort["initialQuestions"]>
    ) => {
      if (options.privateLearningSource?.learningSourceSnapshot) {
        const snapshot =
          await options.privateLearningSource.learningSourceSnapshot(...args);
        return snapshot
          ? snapshot.initialQuestions
          : materials.initialQuestions(...args);
      }
      if (await options.privateLearningSource?.eligibility(...args))
        return options.privateLearningSource!.initialQuestions(...args);
      return materials.initialQuestions(...args);
    },
    learningSourceRevision: async (
      ...args: Parameters<NonNullable<MaterialPort["learningSourceRevision"]>>
    ) => {
      if (await options.privateLearningSource?.eligibility(...args))
        return options.privateLearningSource!.learningSourceRevision(...args);
      return materials.learningSourceRevision(...args);
    },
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
        throw new Stage2BoundaryError(error.code, error.status);
      throw error;
    }
  }
  const modules: Stage2Package = {
    provider,
    ...(options.materialLifecycle
      ? {
          materialLifecycle: (() => {
            const lifecycle = new MaterialLifecycleService({
              db,
              identity: ports.identity,
              storage,
              initialQuestions: (actor, id) =>
                learningMaterials.initialQuestions(actor, id),
              ...(typeof options.materialLifecycle === "object"
                ? options.materialLifecycle
                : {}),
            });
            const port: MaterialLifecyclePort = {
              read: (actor, id) => safe(() => lifecycle.read(actor, id)),
              listTrash: (actor) => safe(() => lifecycle.listTrash(actor)),
              withdraw: (actor, input) =>
                safe(() => lifecycle.withdraw(actor, input)),
              restore: (actor, input) =>
                safe(() => lifecycle.restore(actor, input)),
            };
            return port;
          })(),
        }
      : {}),
    projectConfirmation: async (receipt) => ({
      ...receipt,
      contributor: await projectContributor(db, receipt.contributor),
    }),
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
            model: learningModel,
            remaining: options.modelDomainPorts
              ? (ownerId) => new D1DailyUsage(db).remaining(`native:${ownerId}`)
              : undefined,
          }),
        }
      : {}),
    materialPreview: (actor, id) =>
      safe(async () => {
        const fresh = await ports.identity.revalidate(actor);
        const descriptor = await materials.personalOriginal(fresh, id);
        await ports.identity.revalidate(actor);
        return descriptor;
      }),
    materialLibrary: (actor) =>
      safe(async () => {
        const fresh = await ports.identity.revalidate(actor);
        if (options.privateLearningSource?.library) {
          const items = await options.privateLearningSource.library(fresh);
          await ports.identity.revalidate(actor);
          return items;
        }
        const rows = await db
          .prepare(
            `SELECT r.version_id,r.committed_at,json_extract(v.payload,'$.version.courseId') course_id,json_extract(i.payload,'$.filename') filename,r.original_id original_id,json_extract(i.payload,'$.uploadedAt') uploaded_at
        FROM material_upload_receipts r JOIN material_intakes i ON i.intake_id=r.intake_id AND i.owner_id=r.owner_id
        JOIN material_versions v ON v.version_id=r.version_id
        WHERE r.owner_id=? AND r.version_id IS NOT NULL AND r.committed_at IS NOT NULL AND r.revoked_at IS NULL
        AND NOT EXISTS(SELECT 1 FROM material_upload_receipts other WHERE other.owner_id=r.owner_id AND other.version_id=r.version_id
          AND other.committed_at IS NOT NULL AND other.revoked_at IS NULL
          AND (other.committed_at<r.committed_at OR (other.committed_at=r.committed_at AND other.receipt_id<r.receipt_id)))
        ORDER BY r.committed_at DESC,r.receipt_id LIMIT 1000`,
          )
          .bind(fresh.accountId)
          .all<{
            version_id: string;
            course_id: string;
            committed_at: string;
            filename: string;
            original_id: string;
            uploaded_at: string;
          }>();
        const items = [];
        for (const row of rows.results) {
          if (
            (await learningMaterials.eligibility(fresh, row.version_id))
              .eligible
          )
            items.push(
              ownedMaterialSchema.parse({
                materialVersionId: row.version_id,
                filename: row.filename,
                courseId: row.course_id,
                committedAt: row.committed_at,
                uploadedAt: row.uploaded_at ?? undefined,
                originalId: row.original_id,
                contributor: await projectContributor(
                  db,
                  await repository.contributor(row.version_id),
                ),
              }),
            );
        }
        await ports.identity.revalidate(actor);
        return items;
      }),
    intake: {
      enqueue: (actor, input) => safe(() => intake.enqueue(actor, input)),
      review: (actor, query) => safe(() => intake.review(actor, query)),
      legacy: (actor, query) => safe(() => intake.legacy(actor, query)),
      pending: (actor, query) => safe(() => intake.pending(actor, query)),
      metadata: (actor, id) => safe(() => intake.metadata(actor, id)),
      queue: (actor, query) => safe(() => intake.queue(actor, query)),
      regenerateQuestions: (actor, input) =>
        safe(() => intake.regenerateQuestions(actor, input)),
      regenerateQuestionsStatus: (actor, input) =>
        safe(async () => {
          await ports.identity.revalidate(actor);
          const result = await intake.regenerateQuestionsStatus(actor, input);
          await ports.identity.revalidate(actor);
          return result;
        }),
      upload: (actor, input) => safe(() => intake.upload(actor, input)),
      status: (actor, id) => safe(() => intake.status(actor, id)),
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
          const value = await learningMaterials.learningSourceMetadata(
            actor,
            id,
            signal,
          );
          assertLearningSourceSignal(signal);
          await ports.identity.revalidate(actor, undefined, signal);
          return value;
        }, signal),
      learningSourceSnapshot: (actor, id, signal) =>
        safe(async () => {
          const snapshot = await learningMaterials.learningSourceSnapshot(
            actor,
            id,
            signal,
          );
          assertLearningSourceSignal(signal);
          if (options.materialLifecycle)
            await ports.identity.revalidate(actor, undefined, signal);
          assertLearningSourceSignal(signal);
          return snapshot;
        }, signal),
      eligibility: (actor, id) =>
        safe(() => learningMaterials.eligibility(actor, id)),
      learningSourceRevision: (actor, id) =>
        safe(() => learningMaterials.learningSourceRevision(actor, id)),
      original: (actor, id) =>
        safe(async () => {
          if (options.materialLifecycle) await ports.identity.revalidate(actor);
          const response = await materials.original(actor, id);
          if (options.materialLifecycle) await ports.identity.revalidate(actor);
          return response;
        }),
      cleanPage: (actor, id, page) =>
        safe(async () => {
          const response = await materials.cleanPage(actor, id, page);
          if (options.materialLifecycle) {
            await ports.identity.revalidate(actor);
            if (!(await materials.eligibility(actor, id)).eligible)
              throw new IntakeError("UPLOAD_REQUIRED", 403);
          }
          return response;
        }),
      initialQuestions: (actor, id) =>
        safe(async () => {
          const snapshot = await learningMaterials.learningSourceSnapshot(
            actor,
            id,
          );
          if (options.materialLifecycle) {
            await ports.identity.revalidate(actor);
            // Upload qualification and question availability are distinct.
            // An eligible upload can legitimately have no usable question set;
            // the existing read contract returns null in that case. Opening a
            // practice still requires a verified ready set in learning/source.
            if (!snapshot?.eligibility.eligible)
              throw new IntakeError("UPLOAD_REQUIRED", 403);
          }
          return snapshot?.initialQuestions ?? null;
        }),
      bodyReader,
    },
    createCourse: createCourseCreation(db, ports.identity),
    courses: (actor) =>
      safe(async () => {
        const fresh = await ports.identity.revalidate(actor);
        return (await repository.courses(fresh.accountId)).map(
          validateCourseIdentity,
        );
      }),
    catalog: (accountId) =>
      safe(async () =>
        (await repository.courses(accountId)).map(validateCourseIdentity),
      ),
    background: {
      async learning(dryRun) {
        if (!modules.learning) return [];
        if (!dryRun) await assertMaintenanceOpen(db);
        const eligible = `FROM private_learning_sessions WHERE state='active'
          AND json_extract(payload,'$.mode') IS NOT 'drill'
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
        let cursor = { updated_at: "", session_id: "" },
          attempts = 0;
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
          for (const row of rows.results) {
            cursor = row;
            attempts++;
            let actor: Awaited<ReturnType<typeof acceptedLearningPrincipal>> =
              null;
            try {
              actor = await acceptedLearningPrincipal(
                db,
                row.session_id,
                row.operation_id,
              );
              if (!actor) continue;
              await modules.learning.executeGrade(
                actor,
                row.session_id,
                row.operation_id,
              );
              completed.push(row.session_id);
            } catch (error) {
              // A durable running/UNKNOWN claim is never re-sent by this scanner.
              const code = (error as { code?: unknown })?.code;
              // A validated job can only apply its stored result, never send AI.
              // Its unavailable source must keep that result and all guards, but
              // need not occupy an execution slot for the rest of this sweep.
              if (
                row.job_state === "validated" &&
                code === "SOURCE_UNAVAILABLE"
              )
                attempts--;
              if (actor) {
                try {
                  await modules.learning.rejectQueuedGrade(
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
            }
          }
        }
        return completed;
      },
      automatic: (dryRun = true) =>
        runAutomaticUploads(repository, intake, dryRun),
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
      reclaim: (dryRun) => intake.reclaim(dryRun),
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
