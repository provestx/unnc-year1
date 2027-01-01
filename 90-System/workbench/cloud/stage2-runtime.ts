import { withCancellationCleanup } from "./intake/cancel-cleanup";
import { coursePeriod } from "../lib/materials/course-display";
import type { MaterialNamePort } from "../lib/materials/names";
import { projectSnapshot } from "../lib/learning/retired-projection.mjs";
import {
  bindLegacyOwnerBridge,
  type LegacyOwnerBridge,
} from "./access/legacy-owner";
import { notifyLearningGradeWakeup } from "./learning/background-wakeup";
import { bindAccountLifecycle } from "./access/account-lifecycle";
import {
  hasSiteMaintenance,
  readSiteMaintenance,
} from "./access/site-maintenance";
import {
  assertMaintenanceOpen,
  bindReleaseMaintenance,
  hasProductionReleaseMaintenance,
  maintenanceSnapshot,
  withMaintenanceEpoch,
} from "./access/release-maintenance";
import type { MaterialLifecyclePort } from "../lib/materials/lifecycle";
import { z } from "zod";
import { createStage2AccessAssembly } from "./stage2-access-assembly";
import { AccessError } from "./access/grants";
import { accessErrorResponse, createIdentityPort } from "./access/identity";
import { stage2Request } from "./stage2-router";
import {
  isolatedAccountMode,
  configureNativeAccountPolicy,
  emptyAccountData,
  type AccountEnv,
} from "./accounts";
import {
  uuid,
  type CourseIdentity,
  type IntakePort,
  type MaterialPort,
  type TrustedPrincipal,
  type DraftProviderPort,
  stage2WorkJobSchema,
  type Stage2WorkJob,
} from "../lib/stage2-contracts";
import type { Data } from "../lib/workbench-types";
import { logIntakeFailure } from "../lib/intake/errors";
import {
  AUTOMATIC_UPLOAD_WAKEUP,
  AUTOMATIC_UPLOAD_WAKE_HTTP_MS,
  isAutomaticQueueRefresh,
  notifyAutomaticUploadWakeup,
} from "./intake/automatic-wakeup";
import type { RoutineFireNamespace } from "./routine-fire";
import type { PrivateLearningService } from "./learning/service";
import type { PersonalOriginal, OwnedMaterial } from "../lib/materials/display";
import { bindAccountNamePolicy } from "./access/account-names";
import type { createIdentityNamePolicy } from "../lib/access/identity-names";
import {
  productionAssemblyReview,
  assertReviewedProductionModelPorts,
  type ProductionAssemblyAuthority,
} from "./production-authority";
import {
  assertReviewedProductionAdmissionState,
  type ReviewedProductionAdmissionState,
} from "./production-admission";
import { assertReviewedStage2Modules } from "./stage2-modules";
import type { ModelDomainPorts } from "./model-domain-bridges";
import {
  productionOwnerOperationBinding,
  type ProductionOwnerOperationAuthority,
} from "./production-owner-operations";

export type Stage2Package = {
  exams?: import("./exams/service").ExamService;
  largeUploadFormats?: import("./stage2-router").Stage2Adapters["largeUploadFormats"];
  largeUpload?: import("./stage2-router").Stage2Adapters["largeUpload"];
  largeUploadDispatch?: import("./stage2-router").Stage2Adapters["largeUploadDispatch"];
  calendarProvenance?: (
    principal: TrustedPrincipal,
  ) => Promise<
    import("../lib/learning/calendar-provenance").CalendarProvenance
  >;
  intake: IntakePort;
  materialLifecycle?: MaterialLifecyclePort;
  materialNames?: MaterialNamePort;
  projectConfirmation?: (
    receipt: import("../lib/stage2-contracts").ConfirmationReceipt,
  ) => Promise<import("../lib/stage2-contracts").ConfirmationReceipt>;
  materials: MaterialPort;
  learning?: PrivateLearningService;
  learningBackground?: boolean;
  learningModelMode?: "disabled" | "synthetic" | "reviewed";
  materialLibrary?: (
    principal: TrustedPrincipal,
    beforeVersionId?: string,
  ) => Promise<readonly OwnedMaterial[]>;
  materialPreview?: (
    principal: TrustedPrincipal,
    versionId: string,
  ) => Promise<PersonalOriginal | null>;
  courses: (principal: TrustedPrincipal) => Promise<readonly CourseIdentity[]>;
  coursePreferences?: import("./stage2-router").Stage2Adapters["coursePreferences"];
  saveCoursePreference?: import("./stage2-router").Stage2Adapters["saveCoursePreference"];
  createCourse?: (
    principal: TrustedPrincipal,
    input: unknown,
  ) => Promise<{ contractVersion: string; course: CourseIdentity }>;
  provider: DraftProviderPort;
  catalog: (accountId?: string) => Promise<readonly CourseIdentity[]>;
  background: {
    learning?(dryRun: boolean): Promise<readonly string[]>;
    automatic?(dryRun: boolean): Promise<readonly string[]>;
    automaticStaged?(dryRun: boolean): Promise<readonly string[]>;
    automaticCandidate?(
      ownerId: string,
      intakeId: string,
    ): Promise<readonly string[]>;
    process(job: Stage2WorkJob): Promise<boolean>;
    pendingJobs(intakeId?: string): Promise<readonly Stage2WorkJob[]>;
    enqueue(job: Stage2WorkJob): Promise<void>;
    recoverExpiredWork(dryRun: boolean): Promise<unknown>;
    reclaim(dryRun: boolean): Promise<unknown>;
  };
};
export type Stage2Runtime = ReturnType<typeof createStage2Runtime>;
const runtimes = new WeakMap<AccountEnv, Stage2Runtime>();
const productionRuntimes = new WeakMap<
  object,
  { env: AccountEnv; authority: ProductionAssemblyAuthority }
>();
const jobSchema = z
  .object({
    intakeId: uuid,
    revision: z.string().min(1).max(120),
    attempt: z.number().int().min(0).max(1000000),
  })
  .strict();
function assertProductionBinding(
  env: AccountEnv,
  authority: ProductionAssemblyAuthority,
) {
  productionAssemblyReview(authority, env.DB);
  if (!hasProductionReleaseMaintenance(env.DB, authority))
    throw new AccessError("UNAVAILABLE", 503, true);
}
export function stage2Runtime(env: AccountEnv) {
  const runtime =
    env.STAGE2_ACCESS_ENABLED === "true" ? runtimes.get(env) : undefined;
  const production = runtime && productionRuntimes.get(runtime);
  if (production) {
    try {
      assertProductionBinding(env, production.authority);
    } catch {
      return undefined;
    }
  }
  return runtime;
}

// Explicit server construction only; nothing is provisioned and no provider
// key/live model is discovered from the environment. No default mock exists.
export function createStage2Runtime(
  env: AccountEnv,
  options: Omit<
    NonNullable<Parameters<typeof createStage2AccessAssembly>[1]>,
    "createModules"
  > & {
    productionAuthority?: ProductionAssemblyAuthority;
    configuredProduction?: boolean;
    productionModelPorts?: ModelDomainPorts;
    productionOwnerAuthority?: ProductionOwnerOperationAuthority;
    productionBackground?: "queue" | "durable_outbox";
    requestDrivenIntake?: boolean;
    namePolicy?: ReturnType<typeof createIdentityNamePolicy>;
    legacyOwnerBridge?: LegacyOwnerBridge;
    accountLifecycle?: { syntheticAccountIds: readonly string[] };
    releaseMaintenance?: Parameters<typeof bindReleaseMaintenance>[1];
    createModules: (
      ports: Parameters<
        NonNullable<
          NonNullable<
            Parameters<typeof createStage2AccessAssembly>[1]
          >["createModules"]
        >
      >[0],
    ) => Stage2Package;
  },
) {
  options = Object.freeze({ ...options });
  if (env.STAGE2_ACCESS_ENABLED !== "true")
    throw new AccessError("UNAVAILABLE", 503, true);
  if (
    !isolatedAccountMode(env) &&
    !options.productionAuthority &&
    !options.configuredProduction
  )
    throw new AccessError("UNAVAILABLE", 503, true);
  if (options.productionAuthority) {
    assertProductionBinding(env, options.productionAuthority);
    const review = productionAssemblyReview(
      options.productionAuthority,
      env.DB,
    );
    if (review.modelDispatch !== "disabled")
      assertReviewedProductionModelPorts(
        options.productionAuthority,
        env.DB,
        options.productionModelPorts,
      );
    else if (options.productionModelPorts)
      throw new AccessError("MODEL_DISABLED", 503);
  }
  if (
    options.productionModelPorts &&
    !options.productionAuthority &&
    !options.configuredProduction
  )
    throw new AccessError("MODEL_DISABLED", 503);
  if (options.productionOwnerAuthority) {
    if (!options.productionAuthority) throw new AccessError("UNAVAILABLE", 503);
    const owner = productionOwnerOperationBinding(
      env.DB,
      options.productionOwnerAuthority,
    ).record;
    const review = productionAssemblyReview(
      options.productionAuthority,
      env.DB,
    );
    if (
      owner.assemblyApprovalId !== review.approvalId ||
      owner.sourceRevision !== review.sourceRevision
    )
      throw new AccessError("UNAVAILABLE", 503);
  }
  if (
    options.productionAuthority &&
    (options.releaseMaintenance ||
      options.legacyOwnerBridge ||
      options.accountLifecycle)
  )
    throw new AccessError("UNAVAILABLE", 503, true);
  if (
    options.productionBackground &&
    !options.configuredProduction &&
    (!options.productionAuthority ||
      productionAssemblyReview(options.productionAuthority, env.DB)
        .backgroundKind !== options.productionBackground)
  )
    throw new AccessError("UNAVAILABLE", 503, true);
  if (
    options.legacyOwnerBridge ||
    options.accountLifecycle ||
    options.releaseMaintenance
  ) {
    const origin = new URL(
      env.ACCOUNT_PREVIEW_HTTP_ORIGIN ?? "https://invalid.invalid",
    );
    if (
      !options.productionAuthority &&
      (!isolatedAccountMode(env) ||
        !["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname))
    )
      throw new AccessError("UNAVAILABLE", 503);
  }
  if (options.legacyOwnerBridge)
    bindLegacyOwnerBridge(env.DB, options.legacyOwnerBridge);
  if (options.accountLifecycle)
    bindAccountLifecycle(env.DB, options.accountLifecycle.syntheticAccountIds);
  if (options.releaseMaintenance)
    bindReleaseMaintenance(env.DB, options.releaseMaintenance);
  if (options.namePolicy) bindAccountNamePolicy(env.DB, options.namePolicy);
  let modules: Stage2Package;
  const loadOwn =
    options.readOwnData ??
    (async (accountId: string, tasksOnly = false) => {
      const row = await env.DB.prepare(
        tasksOnly
          ? "SELECT json_object('tasks',json_extract(payload,'$.tasks'),'courses',json('[]')) AS payload FROM user_workbench_snapshots WHERE user_id=?"
          : "SELECT payload FROM user_workbench_snapshots WHERE user_id=?",
      )
        .bind(accountId)
        .first<{ payload: string }>();
      const own = row ? (JSON.parse(row.payload) as Data) : emptyAccountData();
      if (!Array.isArray(own.tasks) || !Array.isArray(own.courses))
        throw new AccessError("UNAVAILABLE", 503, true);
      if (tasksOnly) return { ...emptyAccountData(), tasks: own.tasks };
      const catalog = await modules.catalog(accountId);
      for (const course of catalog) {
        if (!uuid.safeParse(course.courseId).success)
          throw new AccessError("UNAVAILABLE", 503, true);
        const existing = own.courses.find(
          (item) => item.id === course.courseId,
        );
        if (existing) {
          existing.name = course.name;
          existing.code = course.code;
          existing.semester = coursePeriod(course);
        } else
          own.courses.push({
            id: course.courseId,
            name: course.name,
            code: course.code,
            semester: coursePeriod(course),
            dir: "",
            notion: null,
            files: [],
            questions: 0,
            due: 0,
          });
      }
      return projectSnapshot(own);
    });
  const access = createStage2AccessAssembly(env, {
    ...options,
    readOwnData: loadOwn,
    createModules(ports) {
      modules = options.createModules(ports);
      if (
        (options.productionAuthority || options.configuredProduction) &&
        options.productionModelPorts
      ) {
        if (options.productionAuthority)
          assertReviewedProductionModelPorts(
            options.productionAuthority,
            env.DB,
            options.productionModelPorts,
          );
        assertReviewedStage2Modules(modules, options.productionModelPorts);
      } else if (
        modules.provider.mode === "approved_live" ||
        modules.learningModelMode === "reviewed"
      )
        throw new AccessError("MODEL_DISABLED", 503);
      if (
        modules.provider.mode === "synthetic" ||
        modules.learningModelMode === "synthetic"
      ) {
        const origin = env.ACCOUNT_PREVIEW_HTTP_ORIGIN
          ? new URL(env.ACCOUNT_PREVIEW_HTTP_ORIGIN)
          : null;
        if (
          !isolatedAccountMode(env) ||
          !origin ||
          !["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname)
        )
          throw new AccessError("UNAVAILABLE", 503, true);
      }
      return modules;
    },
  });
  const runtime = {
    requestDrivenIntake: options.requestDrivenIntake === true,
    access,
    async request(
      request: Request,
      waitUntil?: (work: Promise<unknown>) => void,
    ) {
      if (options.productionAuthority)
        assertProductionBinding(env, options.productionAuthority);
      if (
        (modules.provider.mode === "synthetic" ||
          modules.learningModelMode === "synthetic") &&
        new URL(request.url).origin !== env.ACCOUNT_PREVIEW_HTTP_ORIGIN
      )
        return accessErrorResponse(new AccessError("FORBIDDEN", 403));
      const dispatch = () =>
        withMaintenanceEpoch(env.DB, () => access.request(request));
      const response =
        waitUntil &&
        request.method === "POST" &&
        new URL(request.url).pathname === "/api/local/v2/intake/cancel"
          ? await withCancellationCleanup(waitUntil, dispatch)
          : await dispatch();
      if (!response) return null;
      if (
        modules.learningBackground &&
        response.ok &&
        request.method === "POST" &&
        new URL(request.url).pathname === "/api/local/v2/learning/grade" &&
        request.headers.get("X-Learning-Execution") === "background"
      ) {
        const wakeup = notifyLearningGradeWakeup(
          request,
          response,
          (env as AccountEnv & { ROUTINE_FIRE?: RoutineFireNamespace })
            .ROUTINE_FIRE,
        );
        // The D1 grade receipt is already durable. Alarm notification must not
        // hold the accepted response; Cron can recover a lost notification.
        if (waitUntil) {
          try {
            waitUntil(wakeup);
          } catch {
            console.warn(
              JSON.stringify({ step: "learning_wakeup", code: "UNAVAILABLE" }),
            );
          }
        } else await wakeup;
      }
      if (options.requestDrivenIntake) {
        const namespace = (
          env as AccountEnv & { ROUTINE_FIRE?: RoutineFireNamespace }
        ).ROUTINE_FIRE;
        const wakeup = notifyAutomaticUploadWakeup(
          request,
          response,
          namespace,
        );
        const queueRefresh = isAutomaticQueueRefresh(request);
        // Keep scheduleAutomaticUploads (setAlarm) on the Worker lifecycle
        // after a bounded HTTP receipt. Afternoon crons are not a fallback.
        if (waitUntil && (queueRefresh || namespace)) {
          try {
            waitUntil(wakeup);
          } catch (error) {
            logIntakeFailure("intake_wait_until", error);
          }
        }
        if (!(queueRefresh && waitUntil)) {
          void wakeup.catch((error) =>
            logIntakeFailure("intake_dispatch", error),
          );
          let woke = false;
          try {
            await Promise.race([
              wakeup.then(() => {
                woke = true;
              }),
              new Promise<void>((resolve) => {
                setTimeout(resolve, AUTOMATIC_UPLOAD_WAKE_HTTP_MS);
              }),
            ]);
          } catch (error) {
            logIntakeFailure("intake_dispatch", error);
          }
          if (!woke)
            logIntakeFailure(
              "intake_dispatch",
              new Error("intake_wakeup_timeout"),
            );
        }
      }
      if (
        !options.requestDrivenIntake &&
        waitUntil &&
        response.ok &&
        request.method === "POST" &&
        /^\/api\/local\/v2\/intake\/(upload|resume)$/.test(
          new URL(request.url).pathname,
        )
      ) {
        let step: Parameters<typeof logIntakeFailure>[0] = "intake_dispatch";
        let intakeId: string | undefined;
        const work = response
          .clone()
          .json()
          .then(async (status) => {
            const parsed = jobSchema.strip().safeParse(status);
            if (!parsed.success) return;
            intakeId = parsed.data.intakeId;
            step = "intake_parse";
            await runtime.process({ kind: "parse", ...parsed.data });
            step = "intake_dispatch";
            const draft = (
              await modules.background.pendingJobs(parsed.data.intakeId)
            ).find(
              (job) =>
                job.kind === "draft" && job.intakeId === parsed.data.intakeId,
            );
            if (draft) {
              step = "intake_draft";
              await runtime.process(draft);
            }
          })
          .catch((error) => logIntakeFailure(step, error, intakeId));
        try {
          waitUntil(work);
        } catch (error) {
          logIntakeFailure("intake_wait_until", error, intakeId);
          /* The committed outbox remains recoverable. */
        }
      }
      const headers = new Headers(response.headers);
      headers.set("X-Stage2-Model-Mode", modules.provider.mode);
      return new Response(response.body, { status: response.status, headers });
    },
    async project(request: Request, tasksOnly = false): Promise<Data | null> {
      if (options.productionAuthority)
        assertProductionBinding(env, options.productionAuthority);
      if (env.STAGE2_ACCESS_ENABLED !== "true") return null;
      const actor = await access.identity.resolve(request);
      if (!actor || actor.kind !== "account") return null;
      return access.projectOwnData(actor, tasksOnly);
    },
    async process(raw: unknown) {
      if (options.productionAuthority)
        assertProductionBinding(env, options.productionAuthority);
      return withMaintenanceEpoch(env.DB, async () => {
        if (env.STAGE2_ACCESS_ENABLED !== "true")
          throw new AccessError("UNAVAILABLE", 503, true);
        await assertMaintenanceOpen(env.DB);
        const legacy = jobSchema.safeParse(raw);
        const job = stage2WorkJobSchema.safeParse(
          legacy.success ? { kind: "parse", ...legacy.data } : raw,
        );
        if (!job.success) throw new AccessError("INVALID_INPUT", 422);
        if (options.requestDrivenIntake) return false;
        return modules.background.process(job.data);
      });
    },
    async reconcile(dryRun = true) {
      if (options.productionAuthority)
        assertProductionBinding(env, options.productionAuthority);
      return withMaintenanceEpoch(env.DB, async () => {
        if (env.STAGE2_ACCESS_ENABLED !== "true")
          throw new AccessError("UNAVAILABLE", 503, true);
        if (!dryRun) await assertMaintenanceOpen(env.DB);
        // Foreground intake never scans, recovers or sends historical outbox work.
        if (options.requestDrivenIntake) return [];
        await modules.background.recoverExpiredWork(dryRun);
        const jobs = await modules.background.pendingJobs();
        if (!dryRun)
          for (const job of jobs.slice(0, 100)) {
            await assertMaintenanceOpen(env.DB);
            if (options.productionBackground === "durable_outbox")
              await modules.background.process(stage2WorkJobSchema.parse(job));
            else
              await modules.background.enqueue(stage2WorkJobSchema.parse(job));
          }
        return modules.background.reclaim(dryRun);
      });
    },
    async reclaimStorage(dryRun = true) {
      if (options.productionAuthority)
        assertProductionBinding(env, options.productionAuthority);
      return withMaintenanceEpoch(env.DB, async () => {
        if (env.STAGE2_ACCESS_ENABLED !== "true")
          throw new AccessError("UNAVAILABLE", 503, true);
        if (!dryRun) await assertMaintenanceOpen(env.DB);
        return modules.background.reclaim(dryRun);
      });
    },
    async reconcileLearning(dryRun = true) {
      if (options.productionAuthority)
        assertProductionBinding(env, options.productionAuthority);
      return withMaintenanceEpoch(env.DB, async () => {
        if (env.STAGE2_ACCESS_ENABLED !== "true")
          throw new AccessError("UNAVAILABLE", 503, true);
        if (!dryRun) await assertMaintenanceOpen(env.DB);
        return modules.background.learning?.(dryRun) ?? [];
      });
    },
    async automatic(dryRun = true) {
      if (options.productionAuthority)
        assertProductionBinding(env, options.productionAuthority);
      return withMaintenanceEpoch(env.DB, async () => {
        if (env.STAGE2_ACCESS_ENABLED !== "true")
          throw new AccessError("UNAVAILABLE", 503, true);
        if (!dryRun) await assertMaintenanceOpen(env.DB);
        return modules.background.automatic?.(dryRun) ?? [];
      });
    },
    async automaticStaged(dryRun = true) {
      if (options.productionAuthority)
        assertProductionBinding(env, options.productionAuthority);
      return withMaintenanceEpoch(env.DB, async () => {
        if (env.STAGE2_ACCESS_ENABLED !== "true")
          throw new AccessError("UNAVAILABLE", 503, true);
        if (!dryRun) await assertMaintenanceOpen(env.DB);
        return modules.background.automaticStaged?.(dryRun) ?? [];
      });
    },
    async automaticCandidate(ownerId: string, intakeId: string) {
      if (options.productionAuthority)
        assertProductionBinding(env, options.productionAuthority);
      return withMaintenanceEpoch(env.DB, async () => {
        if (env.STAGE2_ACCESS_ENABLED !== "true")
          throw new AccessError("UNAVAILABLE", 503, true);
        await assertMaintenanceOpen(env.DB);
        if (!modules.background.automaticCandidate)
          throw new AccessError("UNAVAILABLE", 503, true);
        return modules.background.automaticCandidate(ownerId, intakeId);
      });
    },
  };
  if (options.productionAuthority)
    productionRuntimes.set(runtime, {
      env,
      authority: options.productionAuthority,
    });
  else runtimes.set(env, runtime);
  return runtime;
}

export async function commitReviewedProductionRuntime(
  env: AccountEnv,
  runtime: Stage2Runtime,
  admissionState?: ReviewedProductionAdmissionState,
): Promise<void> {
  const production = productionRuntimes.get(runtime);
  if (
    !production ||
    production.env !== env ||
    !hasProductionReleaseMaintenance(env.DB, production.authority)
  )
    throw new AccessError("UNAVAILABLE", 503, true);
  const review = productionAssemblyReview(production.authority, env.DB);
  const snapshot = await maintenanceSnapshot(env.DB);
  if (admissionState)
    assertReviewedProductionAdmissionState(
      admissionState,
      env.DB,
      production.authority,
      snapshot,
    );
  else if (
    snapshot.state !== "closed" ||
    snapshot.revision !== review.initialClosedRevision ||
    snapshot.manifestHash !== review.manifestHash ||
    snapshot.deploymentRevision !== review.deploymentRevision
  )
    throw new AccessError("UNAVAILABLE", 503, true);
  assertProductionBinding(env, production.authority);
  if (stage2Runtime(env)) throw new AccessError("UNAVAILABLE", 503, true);
  runtimes.set(env, runtime);
}

export async function reconcileScheduledStage2(
  env: AccountEnv & { STAGE2_MAINTENANCE_ENABLED?: string },
  cron?: string,
  scope?: "automatic_upload" | "automatic_upload_staged",
) {
  const runtime = stage2Runtime(env);
  if (!runtime) return;
  const production = productionRuntimes.get(runtime);
  const dryRun = production
    ? (await maintenanceSnapshot(env.DB)).state !== "open"
    : hasSiteMaintenance(env.DB)
      ? (await readSiteMaintenance(env.DB)).enabled
      : env.STAGE2_MAINTENANCE_ENABLED !== "true";
  // Production afternoon crons keep their previous catch-up behavior and are
  // not a per-minute fallback. Only a separately installed `* * * * *`
  // trigger runs this opted-in queue; request-driven uploads wake RoutineFire
  // through waitUntil plus Durable Object setAlarm.
  if (scope === "automatic_upload")
    return dryRun ? [] : runtime.automatic(false);
  if (scope === "automatic_upload_staged")
    return dryRun ? [] : runtime.automaticStaged(false);
  // Opt-in upload watchdog. No learning, historic outbox or fixed-erasure
  // dispatch. Only enqueue a discovery alarm when work is actually runnable.
  if (cron === "*/5 * * * *" && runtime.requestDrivenIntake) {
    if (dryRun) return [];
    const wake = async () => {
      const ids = await runtime.automatic(true);
      if (!ids.length) return;
      const namespace = (
        env as AccountEnv & { ROUTINE_FIRE?: RoutineFireNamespace }
      ).ROUTINE_FIRE;
      if (!namespace) throw new AccessError("UNAVAILABLE", 503, true);
      await namespace
        .get(namespace.idFromName(AUTOMATIC_UPLOAD_WAKEUP))
        .scheduleAutomaticUploads();
    };
    // A notification failure cannot prevent bounded storage reclamation.
    const [notification, cleanup] = await Promise.allSettled([
      wake(),
      runtime.reclaimStorage(false),
    ]);
    if (notification.status === "rejected") throw notification.reason;
    if (cleanup.status === "rejected") throw cleanup.reason;
    return cleanup.value;
  }
  if (cron === "* * * * *") {
    const learning = await runtime.reconcileLearning(dryRun);
    const namespace = (
      env as AccountEnv & { ROUTINE_FIRE?: RoutineFireNamespace }
    ).ROUTINE_FIRE;
    if (!dryRun && namespace) {
      try {
        await namespace
          .get(namespace.idFromName(AUTOMATIC_UPLOAD_WAKEUP))
          .scheduleAutomaticUploads();
      } catch {
        return [...learning, ...(await runtime.automatic(false))];
      }
      return learning;
    }
    return [...learning, ...(await runtime.automatic(dryRun))];
  }
  const reconciled = await runtime.reconcile(dryRun);
  // Request-driven reconcile must not scan or replay historical outbox work,
  // but expired/cancelled derived page images still have to be reclaimed.
  if (!runtime.requestDrivenIntake) return reconciled;
  const reclaimed = await runtime.reclaimStorage(dryRun);
  return [
    ...(Array.isArray(reconciled) ? reconciled : []),
    ...(Array.isArray(reclaimed) ? reclaimed : []),
  ];
}
export async function reconcileAcceptedLearning(env: AccountEnv) {
  return stage2Runtime(env)?.reconcileLearning(false);
}

export async function stage2PublicRequest(
  request: Request,
  env: AccountEnv,
  waitUntil?: (work: Promise<unknown>) => void,
): Promise<Response | null> {
  const path = new URL(request.url).pathname;
  if (!path.startsWith("/api/local/v2/")) return null;
  const runtime = stage2Runtime(env);
  if (!runtime) {
    // Account identity must remain readable when reviewed AI assembly is
    // unavailable. Reuse the normal router and authoritative identity port;
    // no learning, intake or mutation adapters are installed by this path.
    if (
      path === "/api/local/v2/me" &&
      request.method === "GET" &&
      !isolatedAccountMode(env) &&
      env.STAGE2_ACCESS_ENABLED === "true" &&
      env.ACCOUNTS_ENABLED === "true" &&
      env.DB
    ) {
      configureNativeAccountPolicy(env.DB);
      bindAccountLifecycle(env.DB, []);
      return stage2Request(request, {
        identity: createIdentityPort(env, { readOnly: true }),
        mutationGuard: async () => {
          throw new AccessError("UNAVAILABLE", 503, true);
        },
      });
    }
    return accessErrorResponse(new AccessError("UNAVAILABLE", 503, true));
  }
  return runtime.request(request, waitUntil);
}
export async function consumeStage2ParseBatch(
  batch: Pick<MessageBatch<unknown>, "messages">,
  env: AccountEnv,
) {
  const runtime = stage2Runtime(env);
  for (const message of batch.messages) {
    if (
      !jobSchema.safeParse(message.body).success &&
      !stage2WorkJobSchema.safeParse(message.body).success
    ) {
      message.ack();
      continue;
    }
    try {
      if (!runtime) throw new AccessError("UNAVAILABLE", 503, true);
      await runtime.process(message.body);
      // false means stale/cancelled/already-processed; it must not be retried.
      message.ack();
    } catch {
      message.retry({ delaySeconds: 60 });
    }
  }
}
