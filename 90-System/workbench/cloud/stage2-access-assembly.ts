import type { MaterialNamePort } from "../lib/materials/names";
import { accountLifecycleChecks } from "./access/account-lifecycle";
import type { MaterialLifecyclePort } from "../lib/materials/lifecycle";
import { emptyAccountData, type AccountEnv } from "./accounts";
import {
  createIdentityPort,
  stage2Route,
  accessErrorResponse,
} from "./access/identity";
import { isLegacyOwnerPrincipal } from "../lib/stage2-contracts";
import {
  createLegacyOwnerGrantManager,
  LegacyOwnerError,
} from "./access/legacy-owner";
import { createGrantManager, AccessError } from "./access/grants";
import { deactivateAccount } from "./access/deactivate-account";
import { createAdminTargetLookup } from "./access/account-directory";
import { createAdminBodyDirectory } from "./access/body-directory";
import { createTaskConfirmationPort } from "./access/task-confirmation";
import { createAdminAuditPort, handleAdminBodyRequest } from "./access/audit";
import {
  createBodyReaderRegistry,
  createMappedLegacyBodyReader,
  type LegacyBodyMapPort,
} from "./access/body-readers";
import { createNativeLearningBodyReader } from "./access/native-learning-body-reader";
import { overlaySiteTasks } from "./site-tasks";
import {
  stage2Request,
  Stage2BoundaryError,
  type Stage2Adapters,
} from "./stage2-router";
import type {
  BodyReaderPort,
  CourseIdentity,
  IntakePort,
  MaterialPort,
  TrustedPrincipal,
  TaskAtomicConfirmationPort,
} from "../lib/stage2-contracts";
import type { Data } from "../lib/workbench-types";
import type { PrivateLearningService } from "./learning/service";
import type { PersonalOriginal, OwnedMaterial } from "../lib/materials/display";

// Integrator-owned assembly of actual A ports. Not registered in production.
// B ports must be injected explicitly; there is no synthetic/live fallback.
export function createStage2AccessAssembly(
  env: AccountEnv & import("./access/erase-learning").ErasureStorage,
  options: {
    legacyRole?: NonNullable<
      Parameters<typeof createIdentityPort>[1]
    >["legacyRole"];
    readOwnData?: (accountId: string, tasksOnly?: boolean) => Promise<Data>;
    legacyBodyMaps?: LegacyBodyMapPort;
    materialBodyReader?: BodyReaderPort;
    intake?: IntakePort;
    largeUpload?: Stage2Adapters["largeUpload"];
    largeUploadDispatch?: Stage2Adapters["largeUploadDispatch"];
    largeUploadFormats?: Stage2Adapters["largeUploadFormats"];
    materialLifecycle?: MaterialLifecyclePort;
    materialNames?: MaterialNamePort;
    projectConfirmation?: (
      receipt: import("../lib/stage2-contracts").ConfirmationReceipt,
    ) => Promise<import("../lib/stage2-contracts").ConfirmationReceipt>;
    materials?: MaterialPort;
    learning?: PrivateLearningService;
    calendarProvenance?: Stage2Adapters["calendarProvenance"];
    materialLibrary?: (
      principal: TrustedPrincipal,
      beforeVersionId?: string,
    ) => Promise<readonly OwnedMaterial[]>;
    materialPreview?: (
      principal: TrustedPrincipal,
      versionId: string,
    ) => Promise<PersonalOriginal | null>;
    courses?: (
      principal: TrustedPrincipal,
    ) => Promise<readonly CourseIdentity[]>;
    coursePreferences?: Stage2Adapters["coursePreferences"];
    saveCoursePreference?: Stage2Adapters["saveCoursePreference"];
    createCourse?: (
      principal: TrustedPrincipal,
      input: unknown,
    ) => Promise<{ contractVersion: string; course: CourseIdentity }>;
    createModules?: (ports: {
      identity: ReturnType<typeof createIdentityPort>;
      tasks: ReturnType<typeof createTaskConfirmationPort>;
    }) => {
      exams?: Stage2Adapters["exams"];
      intake?: IntakePort;
      largeUpload?: Stage2Adapters["largeUpload"];
      largeUploadDispatch?: Stage2Adapters["largeUploadDispatch"];
      largeUploadFormats?: Stage2Adapters["largeUploadFormats"];
      materialLifecycle?: MaterialLifecyclePort;
      materialNames?: MaterialNamePort;
      projectConfirmation?: (
        receipt: import("../lib/stage2-contracts").ConfirmationReceipt,
      ) => Promise<import("../lib/stage2-contracts").ConfirmationReceipt>;
      materials?: MaterialPort;
      learning?: PrivateLearningService;
      learningBackground?: boolean;
      calendarProvenance?: Stage2Adapters["calendarProvenance"];
      materialLibrary?: (
        principal: TrustedPrincipal,
        beforeVersionId?: string,
      ) => Promise<readonly OwnedMaterial[]>;
      materialPreview?: (
        principal: TrustedPrincipal,
        versionId: string,
      ) => Promise<PersonalOriginal | null>;
      courses?: (
        principal: TrustedPrincipal,
      ) => Promise<readonly CourseIdentity[]>;
      coursePreferences?: Stage2Adapters["coursePreferences"];
      saveCoursePreference?: Stage2Adapters["saveCoursePreference"];
      createCourse?: (
        principal: TrustedPrincipal,
        input: unknown,
      ) => Promise<{ contractVersion: string; course: CourseIdentity }>;
    };
  } = {},
) {
  const identity = createIdentityPort(env, { legacyRole: options.legacyRole });
  const load =
    options.readOwnData ??
    (async (accountId: string, tasksOnly = false) => {
      const row = await env.DB.prepare(
        tasksOnly
          ? "SELECT json_object('tasks',json_extract(payload,'$.tasks'),'courses',json('[]')) AS payload FROM user_workbench_snapshots WHERE user_id=?"
          : "SELECT payload FROM user_workbench_snapshots WHERE user_id=?",
      )
        .bind(accountId)
        .first<{ payload: string }>();
      if (!row) return emptyAccountData();
      try {
        const data = JSON.parse(row.payload);
        if (!data || !Array.isArray(data.tasks) || !Array.isArray(data.courses))
          throw new Error("invalid own projection");
        return data as Data;
      } catch {
        throw new AccessError("UNAVAILABLE", 503, true);
      }
    });
  const tasks: ReturnType<typeof createTaskConfirmationPort> &
    TaskAtomicConfirmationPort = createTaskConfirmationPort(env, identity, {
    readOwnData: load,
  });
  const modules = options.createModules?.({ identity, tasks });
  const intake = options.intake ?? modules?.intake;
  const materials = options.materials ?? modules?.materials;
  const courses = options.courses ?? modules?.courses;
  const grants = createGrantManager(env.DB, identity);
  const audit = createAdminAuditPort({ db: env.DB, identity });
  const registrations: Parameters<
    typeof createBodyReaderRegistry
  >[0][number][] = [];
  const legacyReader = options.legacyBodyMaps
    ? createMappedLegacyBodyReader(env.DB, options.legacyBodyMaps)
    : undefined;
  if (legacyReader)
    registrations.push({
      kinds: ["task_body"],
      reader: legacyReader,
    });
  if (options.learning ?? modules?.learning)
    registrations.push({
      kinds: ["practice_body"],
      reader: createNativeLearningBodyReader(env.DB, legacyReader),
    });
  else if (legacyReader)
    registrations.push({ kinds: ["practice_body"], reader: legacyReader });
  const materialReader = options.materialBodyReader ?? materials?.bodyReader;
  if (materialReader)
    registrations.push({
      kinds: ["material_original"],
      reader: materialReader,
    });
  const reader = createBodyReaderRegistry(registrations);
  const bodyDirectory = createAdminBodyDirectory(env.DB, identity, reader, {
    nativePractice: Boolean(options.learning ?? modules?.learning),
  });
  async function remap<T>(callback: () => Promise<T>): Promise<T> {
    try {
      return await callback();
    } catch (error) {
      if (error instanceof AccessError || error instanceof LegacyOwnerError)
        throw new Stage2BoundaryError(error.code, error.status);
      throw error;
    }
  }
  const adapters: Stage2Adapters = {
    lookupBodyTarget: (principal, username) =>
      remap(() => bodyDirectory.lookup(principal, username)),
    listBodyResources: (principal, input) =>
      remap(() => bodyDirectory.list(principal, input)),
    lookupAdminTarget: (principal, username) =>
      remap(() =>
        createAdminTargetLookup(env.DB, identity)(principal, username),
      ),
    identity: {
      resolve: (request) => remap(() => identity.resolve(request)),
      authorize: (principal, route) =>
        remap(() => identity.authorize(principal, route)),
      taskScope: (principal) => remap(() => identity.taskScope(principal)),
    },
    mutationGuard: (request, principal) =>
      remap(() => identity.authorize(principal, stage2Route(request))),
    deactivateAccount: (principal, input) =>
      remap(() => deactivateAccount(env.DB, identity, principal, input, env)),
    assignAdmin: (principal, input) =>
      remap(() =>
        isLegacyOwnerPrincipal(principal)
          ? createLegacyOwnerGrantManager(env.DB, identity, {
              targetChecks: async (id) => {
                try {
                  return await accountLifecycleChecks(env.DB, id);
                } catch (error) {
                  if (error instanceof AccessError)
                    throw new LegacyOwnerError(
                      error.code as "FORBIDDEN" | "UNAVAILABLE",
                      error.status,
                      error.retryable,
                    );
                  throw error;
                }
              },
            }).assign(principal, input)
          : grants.assign(principal, input),
      ),
    readTasks: (principal) => remap(() => tasks.read(principal)),
    readReviewTaskReceipt: (principal, input) =>
      remap(() => tasks.reviewReceipt(principal, input)),
    saveTask: (principal, input, saveOptions) =>
      remap(async () => {
        if (!input || typeof input !== "object" || Array.isArray(input))
          throw new AccessError("INVALID_INPUT", 422);
        const service = options.learning ?? modules?.learning;
        return tasks.save(
          principal,
          input as Record<string, unknown>,
          undefined,
          !saveOptions && service
            ? {
                conflictingLegacyReview: (ids, links, restoringId) =>
                  service.conflictingLegacyReview(
                    principal,
                    ids,
                    links,
                    restoringId,
                  ),
              }
            : saveOptions,
        );
      }),
    intake,
    largeUpload: options.largeUpload ?? modules?.largeUpload,
    largeUploadDispatch:
      options.largeUploadDispatch ?? modules?.largeUploadDispatch,
    largeUploadFormats:
      options.largeUploadFormats ?? modules?.largeUploadFormats,
    materialLifecycle: options.materialLifecycle ?? modules?.materialLifecycle,
    materialNames: options.materialNames ?? modules?.materialNames,
    projectConfirmation:
      options.projectConfirmation ?? modules?.projectConfirmation,
    materials,
    courses,
    createCourse: options.createCourse ?? modules?.createCourse,
    coursePreferences: options.coursePreferences ?? modules?.coursePreferences,
    saveCoursePreference:
      options.saveCoursePreference ?? modules?.saveCoursePreference,
    exams: modules?.exams,
    learning: options.learning ?? modules?.learning,
    learningBackground: modules?.learningBackground,
    calendarProvenance:
      options.calendarProvenance ?? modules?.calendarProvenance,
    materialLibrary: options.materialLibrary ?? modules?.materialLibrary,
    materialPreview: options.materialPreview ?? modules?.materialPreview,
  };
  return {
    identity,
    tasks,
    grants,
    audit,
    reader,
    async request(request: Request) {
      const path = new URL(request.url).pathname;
      if (!path.startsWith("/api/local/v2/")) return null;
      if (env.STAGE2_ACCESS_ENABLED !== "true")
        return accessErrorResponse(new AccessError("UNAVAILABLE", 503, true));
      // Dedicated A handler persists pre-body denial audits, including invalid
      // method/query/CSRF. The generic skeleton must not bypass those events.
      if (path === "/api/local/v2/admin/body")
        return handleAdminBodyRequest(request, identity, audit, reader);
      return stage2Request(request, adapters);
    },
    async projectOwnData(
      principal: TrustedPrincipal,
      tasksOnly = false,
    ): Promise<Data> {
      if (env.STAGE2_ACCESS_ENABLED !== "true")
        throw new AccessError("UNAVAILABLE", 503, true);
      const actor = await identity.revalidate(principal);
      const loaded = await load(actor.accountId, tasksOnly);
      const own = tasksOnly
        ? { ...emptyAccountData(), tasks: loaded.tasks }
        : loaded;
      await overlaySiteTasks(env, own, {
        ownerId: actor.accountId,
        source: "provided",
      });
      return own;
    },
  };
}
