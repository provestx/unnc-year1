import { IntakeRepository, type Statement } from "./intake/repository";
import { IntakeService } from "./intake/service";
import { MaterialService } from "./materials/service";
import { D1DraftAttemptLedger } from "./intake/ledger";
import { createDeepSeekDraftProvider } from "./intake/deepseek";
import { draftValidator } from "../lib/intake/validation";
import { IntakeError } from "../lib/intake/errors";
import { readAccountAuthority } from "./access/grants";
import { AccessError } from "./access/grants";
import { validateCourseIdentity } from "../lib/materials/courses";
import { Stage2BoundaryError } from "./stage2-router";
import type { Stage2Package } from "./stage2-runtime";
import type {
  DocumentParser,
  ParseDispatcher,
  PrivateStorage,
} from "./intake/ports";
import type { DraftProviderPort, Stage2WorkJob } from "../lib/stage2-contracts";
import type { createStage2AccessAssembly } from "./stage2-access-assembly";

type Ports = Parameters<
  NonNullable<
    NonNullable<
      Parameters<typeof createStage2AccessAssembly>[1]
    >["createModules"]
  >
>[0];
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
    parseTimeoutMs?: number;
    enqueueWork?: (job: Stage2WorkJob) => Promise<void>;
    materialAdapters?: Pick<
      ConstructorParameters<typeof IntakeService>[0],
      "prepareClean" | "initialCandidates" | "initialEvidence"
    >;
  },
): Stage2Package {
  const repository = new IntakeRepository(db);
  const provider = options.provider ?? createDeepSeekDraftProvider();
  if (provider.mode === "approved_live")
    throw new Stage2BoundaryError("MODEL_DISABLED", 503);
  const ledger = new D1DraftAttemptLedger(db);
  const intake = new IntakeService({
    repository,
    storage: options.storage,
    parser: options.parser,
    provider,
    validator: draftValidator,
    tasks: ports.tasks,
    taskGate: (plan, prerequisite) => ports.tasks.gate(plan, prerequisite),
    taskChecks: (plan) => {
      const condition = ports.tasks.committedCondition(plan);
      return [
        {
          sql: `SELECT CASE WHEN (${condition.sql}) THEN 1 ELSE json('stage2-task-not-committed') END`,
          bindings: condition.bindings,
        },
      ] satisfies readonly Statement[];
    },
    dispatcher: options.dispatcher,
    autoDraft: provider.mode !== "disabled",
    parseTimeoutMs: options.parseTimeoutMs,
    prepareClean: options.materialAdapters?.prepareClean,
    initialCandidates: options.materialAdapters?.initialCandidates,
    initialEvidence: options.materialAdapters?.initialEvidence,
  });
  const materials = new MaterialService(repository, options.storage, {
    questionEvidence: options.materialAdapters?.initialEvidence,
    auditOwner: async (id) =>
      (await repository.contributor(id))?.accountId ?? null,
  });
  const enqueueWork =
    options.enqueueWork ??
    (async (job: Stage2WorkJob) => {
      if (job.kind !== "parse")
        throw new Stage2BoundaryError("UNAVAILABLE", 503);
      await options.dispatcher.enqueue({
        intakeId: job.intakeId,
        revision: job.revision,
        attempt: job.attempt,
      });
    });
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
  async function safe<T>(work: () => Promise<T>) {
    try {
      return await work();
    } catch (error) {
      if (error instanceof IntakeError || error instanceof AccessError)
        throw new Stage2BoundaryError(error.code, error.status);
      throw error;
    }
  }
  return {
    provider,
    intake: {
      upload: (actor, input) => safe(() => intake.upload(actor, input)),
      status: (actor, id) => safe(() => intake.status(actor, id)),
      draft: (actor, input) => safe(() => intake.draft(actor, input)),
      confirm: (actor, input) => safe(() => intake.confirm(actor, input)),
      cancel: (actor, input) => safe(() => intake.cancel(actor, input)),
      resume: (actor, input) => safe(() => intake.resume(actor, input)),
    },
    materials: {
      eligibility: (actor, id) => safe(() => materials.eligibility(actor, id)),
      original: (actor, id) => safe(() => materials.original(actor, id)),
      cleanPage: (actor, id, page) =>
        safe(() => materials.cleanPage(actor, id, page)),
      initialQuestions: (actor, id) =>
        safe(() => materials.initialQuestions(actor, id)),
      bodyReader,
    },
    courses: () =>
      safe(async () =>
        (await repository.courses()).map(validateCourseIdentity),
      ),
    catalog: () =>
      safe(async () =>
        (await repository.courses()).map(validateCourseIdentity),
      ),
    background: {
      async process(job) {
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
      async pendingJobs() {
        const parse = (await repository.pendingJobs()).map((record) => ({
          kind: "parse" as const,
          intakeId: record.status.intakeId,
          revision: record.status.revision,
          attempt: record.status.attempt,
        }));
        const rows = await db
          .prepare(
            "SELECT payload FROM material_intakes WHERE state='awaiting_confirmation' AND json_extract(payload,'$.status.modelJob.state')='queued' LIMIT 100",
          )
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
        await ledger.recoverPending(dryRun);
        return intake.recoverExpiredWork(dryRun);
      },
      reclaim: (dryRun) => intake.reclaim(dryRun),
    },
  };
}
