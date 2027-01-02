import { readExam, scanExam, writeExam } from "../lib/exams/contract";
import { conditionalPrivateJson } from "./conditional-private-json";
import { dispatchLargeUpload } from "./intake/large-upload-api";
import type { LargeUploadService } from "./intake/large-upload-service";
import {
  privateOriginalDownload,
  revalidatedPrivatePdf,
} from "./private-file-cache";
import { projectCalendarActivity } from "../lib/learning/calendar-provenance";
import { materialNameMutationSchema } from "../lib/materials/names";
import {
  QUEUE_BATCH_HEADER,
  QUEUE_CANCEL_HEADER,
  QUEUE_RECEIPTS_HEADER,
  QUEUE_SUMMARY_HEADER,
  QUEUE_SUMMARY_FORMAT,
  QUEUE_FACTS_FORMAT,
} from "../lib/intake/queue-summary";
import {
  PERSONAL_MATERIAL_FORMAT_HEADER,
  PERSONAL_MATERIAL_FORMAT,
} from "../lib/materials/wire-format";
import type { MaterialNamePort } from "../lib/materials/names";
import { timeLearning, withLearningTiming } from "./learning/timing";
import {
  withInflightReadScope,
  withLiveIdentityRead,
} from "./access/inflight-read";
import {
  READ_SCOPE_REQUEST,
  READ_SCOPE_OWNER,
  READ_SCOPE_GRANT,
} from "../lib/private-read-scope";
import {
  trashCursorSchema,
  type MaterialLifecyclePort,
} from "../lib/materials/lifecycle";
import { z } from "zod";
import {
  LearningError,
  followupCursorSchema,
  followupHistoryCursorSchema,
} from "../lib/learning/domain";
import { IntakeError, uploadResourceErrorHeaders } from "../lib/intake/errors";
import { stage2BodyLimit } from "./stage2-body-limit";
import { queueResponseTiming } from "./intake/timing";
import { DailyUsageError } from "./intake/daily-usage";
import { AccessError } from "./access/grants";
import type { PrivateLearningService } from "./learning/service";
import type {
  SiteTaskSaveOptions,
  SiteState,
  readReviewTaskReceipt,
} from "./site-tasks";
import {
  personalOriginalSchema,
  ownedMaterialSchema,
  type PersonalOriginal,
  type OwnedMaterial,
} from "../lib/materials/display";
import {
  CONTRACT_VERSION,
  isLegacyOwnerPrincipal,
  STAGE2_ROUTES,
  adminAssignmentSchema,
  deactivateAccountSchema,
  adminTargetQuerySchema,
  adminTargetResponseSchema,
  adminBodySchema,
  adminBodyTargetResponseSchema,
  adminBodyResourcesQuerySchema,
  adminBodyResourcesResponseSchema,
  confirmationSchema,
  intakeOperationSchema,
  enqueueIntakeSchema,
  retryFailedTextBatchSchema,
  visualReclassifySchema,
  regenerateQuestionsSchema,
  uuid,
  type AdminAuditPort,
  type BodyReaderPort,
  type CourseIdentity,
  type ErrorCode,
  type IdentityPort,
  type IntakePort,
  type MaterialPort,
  type RouteSpec,
  type TrustedPrincipal,
} from "../lib/stage2-contracts";
import {
  QUESTION_STATUS_FORMAT,
  QUESTION_STATUS_FORMAT_V2,
  QUESTION_STATUS_FORMAT_V3,
  QUESTION_STATUS_FORMAT_V4,
  QUESTION_STATUS_FORMAT_V5,
  QUESTION_STATUS_FORMAT_HEADER,
  QUESTION_RECOVERY_HEADER,
  QUESTION_RECOVERY_FORMAT,
} from "../lib/materials/wire-format";

// Integration-owned assembly only. Not imported by handler.ts or worker.ts.
// No default identity, model, storage, audit, or mock implementation is supplied.
export type Stage2Adapters = {
  exams?: import("./exams/service").ExamService;
  largeUploadFormats?: { pdf: boolean; office: boolean; image: boolean };
  largeUpload?: (principal: TrustedPrincipal) => Promise<LargeUploadService>;
  largeUploadDispatch?: (
    request: Request,
    principal: TrustedPrincipal,
  ) => Promise<unknown>;
  calendarProvenance?: (
    principal: TrustedPrincipal,
  ) => Promise<
    import("../lib/learning/calendar-provenance").CalendarProvenance
  >;
  identity: IdentityPort;
  mutationGuard: (
    request: Request,
    principal: TrustedPrincipal,
  ) => Promise<void>;
  intake?: IntakePort;
  materialLifecycle?: MaterialLifecyclePort;
  materialNames?: MaterialNamePort;
  projectConfirmation?: (
    receipt: import("../lib/stage2-contracts").ConfirmationReceipt,
  ) => Promise<import("../lib/stage2-contracts").ConfirmationReceipt>;
  materials?: MaterialPort;
  audit?: AdminAuditPort;
  bodyReader?: BodyReaderPort;
  lookupBodyTarget?: (
    principal: TrustedPrincipal,
    username: string,
  ) => Promise<unknown>;
  listBodyResources?: (
    principal: TrustedPrincipal,
    input: z.infer<typeof adminBodyResourcesQuerySchema>,
  ) => Promise<unknown>;
  courses?: (principal: TrustedPrincipal) => Promise<readonly CourseIdentity[]>;
  coursePreferences?: (principal: TrustedPrincipal) => Promise<{
    preferences: readonly import("./materials/course-preferences").CoursePreference[];
    courses: readonly CourseIdentity[];
  }>;
  saveCoursePreference?: (
    principal: TrustedPrincipal,
    input: unknown,
  ) => Promise<import("./materials/course-preferences").CoursePreference>;
  createCourse?: (
    principal: TrustedPrincipal,
    input: unknown,
  ) => Promise<{ contractVersion: string; course: CourseIdentity }>;
  deactivateAccount?: (
    principal: TrustedPrincipal,
    input: z.infer<typeof deactivateAccountSchema>,
  ) => Promise<unknown>;
  assignAdmin?: (
    principal: TrustedPrincipal,
    input: z.infer<typeof adminAssignmentSchema>,
  ) => Promise<unknown>;
  lookupAdminTarget?: (
    principal: TrustedPrincipal,
    username: string,
  ) => Promise<unknown>;
  saveTask?: (
    principal: TrustedPrincipal,
    input: unknown,
    saveOptions?: SiteTaskSaveOptions,
  ) => Promise<unknown>;
  readTasks?: (
    principal: TrustedPrincipal,
  ) => Promise<{ state: SiteState; payload: string | null }>;
  readReviewTaskReceipt?: (
    principal: TrustedPrincipal,
    input: {
      operationId: string;
      sessionId: string;
      answerId: string;
      date: string;
    },
  ) => ReturnType<typeof readReviewTaskReceipt>;
  learning?: PrivateLearningService;
  learningBackground?: boolean;
  materialLibrary?: (
    principal: TrustedPrincipal,
    beforeVersionId?: string,
  ) => Promise<readonly OwnedMaterial[]>;
  materialPreview?: (
    principal: TrustedPrincipal,
    versionId: string,
  ) => Promise<PersonalOriginal | null>;
};
const statusFor: Record<ErrorCode, number> = {
  AUTH_REQUIRED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  INVALID_INPUT: 422,
  PDF_PASSWORD_REQUIRED: 422,
  REVISION_CONFLICT: 409,
  IDEMPOTENCY_CONFLICT: 409,
  UPLOAD_REQUIRED: 403,
  UNSAFE_OUTPUT: 422,
  MODEL_DISABLED: 503,
  USAGE_LIMIT: 429,
  RECLAIMED: 409,
  UNAVAILABLE: 503,
  SOURCE_UNAVAILABLE: 403,
  NO_PAGE_TEXT: 409,
  GRADE_UNCERTAIN: 409,
  ARCHIVE_BLOCKED: 409,
};
export class Stage2BoundaryError extends Error {
  constructor(
    readonly code: ErrorCode,
    readonly status = statusFor[code],
    readonly reason?: "still-processing" | "state-changed",
  ) {
    super(code);
  }
}
const FILE_LIMIT = 20 * 1024 * 1024;
function requestLimit(request: Request) {
  return stage2BodyLimit({ path: new URL(request.url).pathname });
}
const queryIntake = z.object({ intakeId: uuid }).strict();
const queryQueue = z
  .object({
    cursor: z.string().min(1).max(240).optional(),
    limit: z.coerce.number().int().min(1).max(50).optional(),
  })
  .strict();
const queryOriginal = z.object({ originalId: uuid }).strict();
const queryVersion = z.object({ materialVersionId: uuid }).strict();
const legacyUploadFields = z
  .object({
    contractVersion: z.literal(CONTRACT_VERSION),
    operationId: uuid,
    filename: z
      .string()
      .min(1)
      .max(200)
      .regex(/^[^\x00-\x1f]+$/),
  })
  .strict();
const TEXT_PROGRESS_FORMAT = "facts-v3";
const uploadFields = z.union([
  legacyUploadFields,
  legacyUploadFields
    .extend({
      processingMode: z.literal("automatic"),
      courseId: uuid,
      generateExercises: z.enum(["true", "false"]).optional(),
      extractText: z.literal("true").optional(),
      visualContinuation: z.literal("true").optional(),
      reviewBeforeArchive: z.literal("true").optional(),
    })
    .strict(),
]);
function privateResponse(response: Response) {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "private, no-store");
  headers.set("Vary", "Cookie");
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
const json = (value: unknown) => privateResponse(Response.json(value));
function errorResponse(error: unknown, requestId: string) {
  // No exception text, model output or caller-owned error body crosses the API.
  const known =
    error instanceof Stage2BoundaryError ||
    error instanceof LearningError ||
    error instanceof AccessError ||
    error instanceof IntakeError ||
    error instanceof DailyUsageError;
  const code = known ? error.code : "UNAVAILABLE";
  const reason =
    known &&
    "reason" in error &&
    typeof error.reason === "string" &&
    /^[a-z0-9-]{1,40}$/.test(error.reason)
      ? error.reason
      : undefined;
  const conflictSessionId =
    known &&
    "conflictSessionId" in error &&
    typeof error.conflictSessionId === "string" &&
    uuid.safeParse(error.conflictSessionId).success
      ? error.conflictSessionId
      : undefined;
  return privateResponse(
    Response.json(
      {
        contractVersion: CONTRACT_VERSION,
        error: {
          code,
          retryable: code === "UNAVAILABLE",
          requestId,
          ...(reason ? { reason } : {}),
          ...(conflictSessionId ? { conflictSessionId } : {}),
        },
        ...(error instanceof DailyUsageError && error.remaining
          ? { remaining: error.remaining }
          : {}),
      },
      {
        headers: {
          ...uploadResourceErrorHeaders(error, requestId),
          ...(error instanceof LearningError && error.answerLimit
            ? { "X-Learning-Answer-Limit": "1" }
            : {}),
        },
        status: known
          ? error instanceof LearningError && error.code === "INVALID_INPUT"
            ? 422
            : error.status
          : 503,
      },
    ),
  );
}
function parsed<S extends z.ZodTypeAny>(schema: S, value: unknown): z.infer<S> {
  const result = schema.safeParse(value);
  if (!result.success) throw new Stage2BoundaryError("INVALID_INPUT");
  return result.data;
}
function query<S extends z.ZodTypeAny>(url: URL, schema: S): z.infer<S> {
  const entries = [...url.searchParams];
  if (new Set(entries.map(([key]) => key)).size !== entries.length)
    throw new Stage2BoundaryError("INVALID_INPUT");
  return parsed(schema, Object.fromEntries(entries));
}
function requireAdapter<T>(value: T | undefined): T {
  if (!value) throw new Stage2BoundaryError("UNAVAILABLE");
  return value;
}
function contentLength(request: Request, limit: number) {
  const value = request.headers.get("Content-Length");
  if (value === null) return;
  if (!/^\d+$/.test(value)) throw new Stage2BoundaryError("INVALID_INPUT", 400);
  if (!Number.isSafeInteger(Number(value)) || Number(value) > limit)
    throw new Stage2BoundaryError("INVALID_INPUT", 413);
}
async function boundedBytes(request: Request, limit: number) {
  contentLength(request, limit);
  if (!request.body) throw new Stage2BoundaryError("INVALID_INPUT", 400);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const item = await reader.read();
      if (item.done) break;
      size += item.value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new Stage2BoundaryError("INVALID_INPUT", 413);
      }
      chunks.push(item.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}
async function readJson(request: Request): Promise<unknown> {
  if (
    request.headers.get("Content-Type")?.split(";")[0].trim() !==
    "application/json"
  )
    throw new Stage2BoundaryError("INVALID_INPUT", 415);
  const bytes = await boundedBytes(request, requestLimit(request));
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new Stage2BoundaryError("INVALID_INPUT", 400);
  }
}
async function readMultipart(request: Request) {
  const type = request.headers
    .get("Content-Type")
    ?.split(";")[0]
    .trim()
    .toLowerCase();
  if (type !== "multipart/form-data")
    throw new Stage2BoundaryError("INVALID_INPUT", 415);
  const bytes = await boundedBytes(request, requestLimit(request));
  try {
    return await new Response(bytes, { headers: request.headers }).formData();
  } catch {
    throw new Stage2BoundaryError("INVALID_INPUT", 400);
  }
}
async function readUpload(request: Request) {
  const form = await readMultipart(request);
  const entries = [...form.entries()];
  if (new Set(entries.map(([key]) => key)).size !== entries.length)
    throw new Stage2BoundaryError("INVALID_INPUT");
  const file = form.get("file");
  if (!(file instanceof Blob) || file.size === 0)
    throw new Stage2BoundaryError("INVALID_INPUT");
  if (file.size > FILE_LIMIT)
    throw new Stage2BoundaryError("INVALID_INPUT", 413);
  const fields = parsed(
    uploadFields,
    Object.fromEntries(
      entries.filter(([key]) => key !== "file" && !/^image[1-8]$/.test(key)),
    ),
  );
  const images: Uint8Array[] = [];
  for (const [key, image] of entries
    .filter(([key]) => /^image[1-8]$/.test(key))
    .sort()) {
    if (
      key !== `image${images.length + 1}` ||
      !(image instanceof Blob) ||
      image.size < 1 ||
      image.size > 8 * 1024 * 1024
    )
      throw new Stage2BoundaryError("INVALID_INPUT");
    images.push(new Uint8Array(await image.arrayBuffer()));
  }
  // B validates magic bytes, encryption, content hash and page count.
  return {
    operationId: fields.operationId,
    filename: fields.filename,
    bytes: new Uint8Array(await file.arrayBuffer()),
    ...(images.length ? { images } : {}),
    ...("visualContinuation" in fields && fields.visualContinuation === "true"
      ? { visualContinuation: true as const }
      : {}),
    ...("processingMode" in fields
      ? {
          autoProcess: {
            courseId: fields.courseId,
            generateExercises: fields.generateExercises === "true",
            ...(fields.extractText || fields.generateExercises === undefined
              ? { extractText: true as const }
              : {}),
            ...(fields.reviewBeforeArchive === "true"
              ? { reviewBeforeArchive: true as const }
              : {}),
          },
        }
      : {}),
  };
}
async function readVisualContinuation(request: Request) {
  const form = await readMultipart(request);
  const entries = [...form.entries()];
  if (new Set(entries.map(([key]) => key)).size !== entries.length)
    throw new Stage2BoundaryError("INVALID_INPUT");
  const fields = parsed(
    z
      .object({
        contractVersion: z.literal(CONTRACT_VERSION),
        operationId: uuid,
        intakeId: uuid,
        expectedRevision: uuid,
        firstPage: z.coerce.number().int().min(9).max(2000),
      })
      .strict(),
    Object.fromEntries(entries.filter(([key]) => !/^image[1-8]$/.test(key))),
  );
  const images: Uint8Array[] = [];
  for (const [key, image] of entries
    .filter(([key]) => /^image[1-8]$/.test(key))
    .sort()) {
    if (
      key !== `image${images.length + 1}` ||
      !(image instanceof Blob) ||
      image.size < 1 ||
      image.size > 8 * 1024 * 1024
    )
      throw new Stage2BoundaryError("INVALID_INPUT");
    images.push(new Uint8Array(await image.arrayBuffer()));
  }
  if (
    !images.length ||
    images.reduce((sum, image) => sum + image.length, 0) > 8 * 1024 * 1024
  )
    throw new Stage2BoundaryError("INVALID_INPUT");
  return { ...fields, images };
}
async function readArchivedOcrPage(request: Request) {
  const form = await readMultipart(request);
  const entries = [...form.entries()];
  if (new Set(entries.map(([key]) => key)).size !== entries.length)
    throw new Stage2BoundaryError("INVALID_INPUT");
  const fields = parsed(
    z
      .object({
        contractVersion: z.literal(CONTRACT_VERSION),
        revisionId: uuid,
        page: z.coerce.number().int().min(1).max(2000),
      })
      .strict(),
    Object.fromEntries(entries.filter(([key]) => key !== "image")),
  );
  const image = form.get("image");
  if (!(image instanceof Blob) || image.size < 1)
    throw new Stage2BoundaryError("INVALID_INPUT", 422);
  if (image.size > 8 * 1024 * 1024)
    throw new Stage2BoundaryError("INVALID_INPUT", 413);
  return { ...fields, bytes: new Uint8Array(await image.arrayBuffer()) };
}
function adapterAvailable(route: RouteSpec, adapters: Stage2Adapters) {
  if (route.path.endsWith("/admin/body-target"))
    requireAdapter(adapters.lookupBodyTarget);
  else if (route.path.endsWith("/admin/body-resources"))
    requireAdapter(adapters.listBodyResources);
  else if (route.path.endsWith("/admins/target"))
    requireAdapter(adapters.lookupAdminTarget);
  else if (route.path.endsWith("/admins/deactivate"))
    requireAdapter(adapters.deactivateAccount);
  else if (route.path.endsWith("/admins/assign"))
    requireAdapter(adapters.assignAdmin);
  else if (route.path.endsWith("/admin/body")) {
    requireAdapter(adapters.audit);
    requireAdapter(adapters.bodyReader);
  } else if (route.path.endsWith("/tasks/save"))
    requireAdapter(adapters.saveTask);
  else if (route.path.endsWith("/course-preferences"))
    requireAdapter(
      route.method === "POST"
        ? adapters.saveCoursePreference
        : adapters.coursePreferences,
    );
  else if (route.path.endsWith("/courses"))
    requireAdapter(
      route.method === "POST" ? adapters.createCourse : adapters.courses,
    );
  else if (route.path.startsWith("/api/local/v2/intake/large-"))
    requireAdapter(adapters.largeUploadDispatch ?? adapters.largeUpload);
  else if (route.path.startsWith("/api/local/v2/intake/"))
    requireAdapter(adapters.intake);
  else if (route.path.startsWith("/api/local/v2/learning/"))
    requireAdapter(adapters.learning);
  else if (route.path.endsWith("/materials/pdf-annotations"))
    requireAdapter(adapters.intake?.materialPdfAnnotations);
  else if (route.path.endsWith("/materials/archived-ocr"))
    requireAdapter(
      route.method === "GET"
        ? adapters.intake?.archivedOcrStatus
        : adapters.intake?.archivedOcrStart,
    );
  else if (route.path.endsWith("/materials/archived-ocr-page"))
    requireAdapter(adapters.intake?.archivedOcrPage);
  else if (route.path.endsWith("/materials/archived-ocr-advance"))
    requireAdapter(adapters.intake?.archivedOcrAdvance);
  else if (route.path.endsWith("/materials/regenerate-questions"))
    requireAdapter(
      route.method === "GET"
        ? adapters.intake?.regenerateQuestionsStatus
        : adapters.intake?.regenerateQuestions,
    );
  else if (route.path.startsWith("/api/local/v2/materials/"))
    requireAdapter(adapters.materials);
}
async function dispatch(
  request: Request,
  url: URL,
  principal: TrustedPrincipal,
  adapters: Stage2Adapters,
  requestId: string,
) {
  const path = url.pathname;
  if (path === "/api/local/v2/exams") {
    const exams = requireAdapter(adapters.exams)(principal);
    const response = {
      contractVersion: CONTRACT_VERSION,
      owner: principal.dataOwner,
    };
    if (request.method === "GET")
      return json({ ...response, ...(await exams.read(query(url, readExam))) });
    const cmd = parsed(writeExam.or(scanExam), await readJson(request));
    return json({
      ...response,
      ...(cmd.action === "scan"
        ? { scan: await exams.scan(cmd, request.signal) }
        : { batch: await exams.write(cmd) }),
    });
  }
  if (path.startsWith("/api/local/v2/intake/large-"))
    return json(
      adapters.largeUploadDispatch
        ? await adapters.largeUploadDispatch(request, principal)
        : await dispatchLargeUpload(
            request,
            principal,
            await requireAdapter(adapters.largeUpload)(principal),
          ),
    );
  if (path.startsWith("/api/local/v2/learning/")) {
    const learning = requireAdapter(adapters.learning);
    const attachQuota = async (value: object) =>
      json({
        contractVersion: CONTRACT_VERSION,
        ...value,
        remaining: await timeLearning("quota", () =>
          learning.remaining(principal),
        ),
      });
    const learningJson = async (value: object | Promise<object>) => {
      if (request.method !== "GET") return attachQuota(await value);
      const [payload, remaining] = await Promise.all([
        value,
        timeLearning("quota", () => learning.remaining(principal)),
      ]);
      return json({
        contractVersion: CONTRACT_VERSION,
        ...payload,
        remaining,
      });
    };
    if (path.endsWith("/task-deadlines")) {
      query(url, z.object({}).strict());
      return learningJson(
        (async () => {
          const { state } = await timeLearning("task_snapshot", () =>
            requireAdapter(adapters.readTasks)(principal),
          );
          if (
            principal.kind !== "account" ||
            state.ownerId !== principal.accountId
          )
            throw new Stage2BoundaryError("FORBIDDEN");
          return {
            taskDeadlines: await learning.readTaskDeadlineBasis(
              principal,
              state.tasks,
            ),
          };
        })(),
      );
    }
    if (path.endsWith("/tutorial-completion")) {
      if (request.method === "GET") {
        query(url, z.object({}).strict());
        return json({
          contractVersion: CONTRACT_VERSION,
          complete: await learning.readTutorialCompletion(principal),
        });
      }
      const input = z
        .object({
          contractVersion: z.literal(CONTRACT_VERSION),
          sessionId: uuid,
        })
        .strict()
        .safeParse(await readJson(request));
      if (!input.success) throw new Stage2BoundaryError("INVALID_INPUT");
      return json({
        contractVersion: CONTRACT_VERSION,
        complete: await learning.saveTutorialCompletion(
          principal,
          input.data.sessionId,
        ),
      });
    }
    if (path.endsWith("/review-preferences")) {
      if (request.method === "GET") {
        query(url, z.object({}).strict());
        return learningJson(
          learning.readReviewPreferences(principal).then((preferences) => ({
            preferences,
          })),
        );
      }
      const raw = await readJson(request);
      if (
        !raw ||
        typeof raw !== "object" ||
        Array.isArray(raw) ||
        (raw as Record<string, unknown>).contractVersion !== CONTRACT_VERSION
      )
        throw new Stage2BoundaryError("INVALID_INPUT");
      const input = { ...(raw as Record<string, unknown>) };
      delete input.contractVersion;
      return learningJson(
        await learning.saveReviewPreferences(principal, input),
      );
    }
    if (path.endsWith("/calendar-provenance")) {
      query(url, z.object({}).strict());
      return learningJson(
        requireAdapter(adapters.calendarProvenance)(principal).then(
          (provenance) => ({ provenance }),
        ),
      );
    }
    if (path.endsWith("/calendar")) {
      const input = query(
        url,
        z.object({ from: z.string(), to: z.string() }).strict(),
      );
      return learningJson(
        Promise.all([
          learning.readCalendarActivity(principal, input.from, input.to),
          requireAdapter(adapters.calendarProvenance)(principal),
        ]).then(([calendar, provenance]) => ({
          calendar: {
            ...calendar,
            activity: projectCalendarActivity(calendar.activity, provenance),
            provenance,
          },
        })),
      );
    }
    if (path.endsWith("/review-plan")) {
      const input = query(
        url,
        z.object({ from: z.string(), to: z.string() }).strict(),
      );
      return learningJson(
        learning
          .readReviewPlan(principal, input.from, input.to)
          .then((reviewPlan) => ({ reviewPlan })),
      );
    }
    // Both are owner-authorized read-only projections; neither depends on the
    // other. Keep both checks and await both before disclosing the response.
    const sessionAndRemaining = (sessionId: string) =>
      Promise.all([
        timeLearning("readback", () =>
          learning.readSession(principal, sessionId),
        ),
        timeLearning("quota", () => learning.remaining(principal)),
      ]);
    if (path.endsWith("/followup-context")) {
      const input = query(
        url,
        z.object({ sessionId: uuid, answerId: uuid }).strict(),
      );
      return json({
        contractVersion: CONTRACT_VERSION,
        context: await timeLearning("readback", () =>
          learning.readFollowupContext(
            principal,
            input.sessionId,
            input.answerId,
          ),
        ),
      });
    }
    if (path.endsWith("/session")) {
      const sessionId = query(
        url,
        z.object({ sessionId: uuid }).strict(),
      ).sessionId;
      const [session, remaining] = await sessionAndRemaining(sessionId);
      return json({ contractVersion: CONTRACT_VERSION, session, remaining });
    }
    if (path.endsWith("/history")) {
      if (url.searchParams.has("coverage")) {
        const { materialVersionId } = query(
          url,
          z
            .object({ coverage: z.literal("1"), materialVersionId: uuid })
            .strict(),
        );
        return json({
          contractVersion: CONTRACT_VERSION,
          coverage: await learning.readQuestionCoverage(
            principal,
            materialVersionId,
          ),
        });
      }
      if (url.searchParams.has("quotaOnly")) {
        query(url, z.object({ quotaOnly: z.literal("1") }).strict());
        return attachQuota({});
      }
      const input = query(
        url,
        z
          .object({
            limit: z.coerce.number().int().min(1).max(100).optional(),
            followupPage: z.literal("1").optional(),
            materialVersionId: uuid.optional(),
            cursor: z.string().max(1024).optional(),
            beforeUpdatedAt: z.string().datetime({ offset: true }).optional(),
            beforeSessionId: uuid.optional(),
          })
          .strict()
          .refine(
            (value) =>
              Boolean(value.beforeUpdatedAt) === Boolean(value.beforeSessionId),
          ),
      );
      if (!input.followupPage && (input.materialVersionId || input.cursor))
        throw new Stage2BoundaryError("INVALID_INPUT");
      if (input.followupPage) {
        if (input.limit !== undefined)
          throw new Stage2BoundaryError("INVALID_INPUT");
        let cursor;
        if (input.cursor) {
          try {
            cursor = followupHistoryCursorSchema.parse(
              JSON.parse(input.cursor),
            );
          } catch {
            throw new Stage2BoundaryError("INVALID_INPUT");
          }
        }
        return learningJson(
          await learning.readFollowupHistoryPage(
            principal,
            input.materialVersionId,
            cursor,
          ),
        );
      }
      return learningJson(
        learning
          .readHistory(
            principal,
            input.limit,
            ["summary", "understanding-summary"].includes(
              request.headers.get("X-Learning-History") ?? "",
            ),
            request.headers.get("X-Learning-History") ===
              "understanding-summary",
            input.beforeUpdatedAt && input.beforeSessionId
              ? {
                  updatedAt: input.beforeUpdatedAt,
                  sessionId: input.beforeSessionId,
                }
              : undefined,
            request.headers.get("X-Learning-Continuation") === "1",
            request.headers.get("X-Learning-Followups") === "1",
          )
          .then((history) => ({ history })),
      );
    }
    if (path.endsWith("/followup-check")) {
      const input = query(
        url,
        z
          .object({
            sessionId: uuid,
            answerId: uuid,
            operationId: uuid.optional(),
          })
          .strict(),
      );
      return json({
        contractVersion: CONTRACT_VERSION,
        check: await learning.readFollowupCheck(principal, input),
      });
    }
    if (path.endsWith("/grade-report")) {
      const input = query(
        url,
        z.object({ sessionId: uuid, operationId: uuid }).strict(),
      );
      return learningJson({
        session: await learning.readOriginalGrade(
          principal,
          input.sessionId,
          input.operationId,
        ),
      });
    }
    if (path.endsWith("/operation-receipt")) {
      const input = query(
        url,
        z
          .object({
            route: z.enum(["open", "answer", "grade"]),
            operationId: uuid,
          })
          .strict(),
      );
      const receipt = await learning.readOperationReceipt(
        principal,
        input.route,
        input.operationId,
      );
      if (
        input.route === "grade" &&
        receipt &&
        request.headers.get("X-Workbench-Operation") === "delivery-v1"
      )
        return learningJson({
          receipt,
          usage: await learning.readGradeDelivery(principal, receipt),
        });
      return learningJson({ receipt });
    }
    if (path.endsWith("/review-attempt")) {
      const input = query(
        url,
        z.object({ sessionId: uuid, answerId: uuid }).strict(),
      );
      return learningJson(
        await learning.readReviewAttempt(
          principal,
          input.sessionId,
          input.answerId,
        ),
      );
    }
    if (path.endsWith("/review-task")) {
      const input = query(url, z.object({ answerId: uuid }).strict());
      return learningJson(
        await learning.reviewLegacyTaskTarget(principal, input.answerId),
      );
    }
    if (path.endsWith("/review-target")) {
      const input = query(
        url,
        z.object({ sessionId: uuid, answerId: uuid }).strict(),
      );
      return learningJson({
        source: await learning.reviewTarget(
          principal,
          input.sessionId,
          input.answerId,
        ),
      });
    }
    if (path.endsWith("/review-result")) {
      const input = query(
        url,
        z.object({ sessionId: uuid, answerId: uuid }).strict(),
      );
      return learningJson({
        result: await learning.readReviewResult(
          principal,
          input.sessionId,
          input.answerId,
        ),
      });
    }
    if (path.endsWith("/review-results")) {
      const input = query(url, z.object({ sessionId: uuid }).strict());
      return learningJson(
        await learning.readReviewResults(principal, input.sessionId),
      );
    }
    if (path.endsWith("/monitor")) {
      const input = query(
        url,
        z.object({ courseId: uuid.optional() }).strict(),
      );
      return learningJson({
        monitor: await learning.readMonitoring(
          principal,
          () => requireAdapter(adapters.materialLibrary)(principal),
          input.courseId,
        ),
      });
    }
    if (path.endsWith("/dashboard")) {
      const input = query(
        url,
        z.object({ courseId: uuid.optional() }).strict(),
      );
      return learningJson(
        learning
          .readMasteryDashboard(
            principal,
            () => requireAdapter(adapters.materialLibrary)(principal),
            input.courseId,
          )
          .then((dashboard) => ({ dashboard })),
      );
    }
    if (path.endsWith("/schedule-review")) {
      const library = await requireAdapter(adapters.materialLibrary)(principal);
      const input = await learning.reviewTaskInput(
        principal,
        await readJson(request),
        library,
      );
      return json(
        await requireAdapter(adapters.saveTask)(principal, input.taskInput, {
          replayOnly: true,
        }),
      );
    }
    if (path.endsWith("/review-arrangement-receipt")) {
      const input = query(
        url,
        z
          .object({
            operationId: uuid,
            sessionId: uuid,
            answerId: uuid,
            date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          })
          .strict(),
      );
      const receipt = await requireAdapter(adapters.readReviewTaskReceipt)(
        principal,
        input,
      );
      return json(receipt ?? { saved: false });
    }
    if (path.endsWith("/arrange-review")) {
      const { contractVersion: _contractVersion, ...input } = parsed(
        z
          .object({
            contractVersion: z.literal(CONTRACT_VERSION),
            operationId: uuid,
            sessionId: uuid,
            answerId: uuid,
            date: z.string(),
            shortReviewId: uuid.optional(),
          })
          .strict(),
        await readJson(request),
      );
      void _contractVersion;
      const existing = await requireAdapter(adapters.readReviewTaskReceipt)(
        principal,
        input,
      );
      if (existing) return json(existing);
      const library = await requireAdapter(adapters.materialLibrary)(principal);
      const plan = await learning.prepareReviewTask(principal, input, library);
      return json(
        await requireAdapter(adapters.saveTask)(
          principal,
          plan.taskInput,
          plan.options,
        ),
      );
    }
    if (path.endsWith("/followups")) {
      const input = query(
        url,
        z
          .object({
            materialVersionId: uuid.optional(),
            sourceSessionId: uuid.optional(),
            round: z.literal("1").optional(),
            page: z.literal("1").optional(),
            cursor: z.string().max(1024).optional(),
          })
          .strict(),
      );
      if (input.cursor && !input.page)
        throw new Stage2BoundaryError("INVALID_INPUT");
      if (input.round) {
        if (input.page || !input.sourceSessionId)
          throw new Stage2BoundaryError("INVALID_INPUT");
        return learningJson(
          await learning.readFollowupRound(
            principal,
            input.sourceSessionId,
            input.materialVersionId,
          ),
        );
      }
      if (input.page && input.sourceSessionId)
        throw new Stage2BoundaryError("INVALID_INPUT");
      if (input.page) {
        let cursor;
        if (input.cursor) {
          try {
            cursor = followupCursorSchema.parse(JSON.parse(input.cursor));
          } catch {
            throw new Stage2BoundaryError("INVALID_INPUT");
          }
        }
        return learningJson(
          await learning.readFollowupsPage(
            principal,
            input.materialVersionId,
            cursor,
          ),
        );
      }
      return learningJson({
        candidates: await learning.readFollowups(
          principal,
          input.materialVersionId,
          undefined,
          input.sourceSessionId,
        ),
      });
    }
    const raw = await readJson(request);
    if (
      !raw ||
      typeof raw !== "object" ||
      Array.isArray(raw) ||
      (raw as Record<string, unknown>).contractVersion !== CONTRACT_VERSION
    )
      throw new Stage2BoundaryError("INVALID_INPUT");
    const input = { ...(raw as Record<string, unknown>) };
    delete input.contractVersion;
    // Legacy guided pages cannot represent an explicit unknown choice.
    // Keep their data readable, but reject their guided mutations before write.
    if (request.headers.get("X-Guided-Answer-Contract") !== "2") {
      const guidedOpen = path.endsWith("/open") && input.mode === "drill";
      const existing =
        !path.endsWith("/open") && typeof input.sessionId === "string"
          ? await learning.readSession(principal, input.sessionId)
          : null;
      if (guidedOpen || existing?.mode === "drill")
        throw new Stage2BoundaryError("UNAVAILABLE", 503);
    }
    if (path.endsWith("/recover-grade")) {
      const parsed = z
        .object({ sessionId: uuid, operationId: uuid })
        .strict()
        .safeParse(input);
      if (!parsed.success) throw new Stage2BoundaryError("INVALID_INPUT");
      await learning.executeGrade(
        principal,
        parsed.data.sessionId,
        parsed.data.operationId,
        true,
      );
      return learningJson({
        session: await learning.readSession(principal, parsed.data.sessionId),
      });
    }
    let receipt;
    if (path.endsWith("/open")) receipt = await learning.open(principal, input);
    else if (path.endsWith("/answer"))
      receipt = await learning.saveAnswer(principal, input);
    else if (path.endsWith("/cancel"))
      receipt = await learning.cancelGrade(principal, input);
    else if (path.endsWith("/pause"))
      receipt = await learning.setFollowupState(principal, input, "pause");
    else if (path.endsWith("/end"))
      receipt = await learning.setFollowupState(principal, input, "end");
    else if (path.endsWith("/resume"))
      receipt = await learning.setFollowupState(principal, input, "resume");
    else if (path.endsWith("/archive"))
      receipt = await learning.archive(principal, input);
    else if (path.endsWith("/restore"))
      receipt = await learning.restore(principal, input);
    else if (path.endsWith("/grade")) {
      const background =
        request.headers.get("X-Learning-Execution") === "background";
      if (background && !adapters.learningBackground)
        throw new Stage2BoundaryError("UNAVAILABLE", 503);
      receipt = await learning.requestGrade(principal, input, background);
      // Same authenticated principal remains in this HTTP request; never
      // reconstruct it from a queue/job or serialize the session credentials.
      if (!background)
        await learning.executeGrade(
          principal,
          receipt.sessionId,
          receipt.operationId,
        );
    } else throw new Stage2BoundaryError("NOT_FOUND");
    // Older clients require a receipt-only envelope. Opt in explicitly so mixed
    // asset versions keep their existing strict response validation.
    if (request.headers.get("X-Learning-Readback") !== "session")
      return learningJson({ receipt });
    // Keep the normal identity/source-validated readback in this request, so a
    // trusted mutation response can confirm saving without a second full GET.
    // Draft saves do not consume AI quota. Keep the revision-bound session
    // readback, but avoid an unrelated quota read on every autosave.
    const draftAnswer = path.endsWith("/answer") && input.draft === true;
    const [session, remaining] = draftAnswer
      ? [
          await timeLearning("readback", () =>
            learning.readSession(principal, receipt.sessionId),
          ),
          undefined,
        ]
      : await sessionAndRemaining(receipt.sessionId);
    const bound = path.endsWith("/grade")
      ? session.job?.operationId === receipt.operationId
      : session.revision === receipt.revision;
    return json({
      contractVersion: CONTRACT_VERSION,
      receipt,
      ...(bound ? { session } : {}),
      ...(draftAnswer ? {} : { remaining }),
    });
  }
  if (path === "/api/local/v2/me") {
    query(url, z.object({}).strict());
    return json({
      contractVersion: CONTRACT_VERSION,
      kind: principal.kind,
      accountId: principal.accountId,
      dataOwner: principal.dataOwner,
      username: principal.username,
      role: principal.role,
      capabilities: principal.capabilities,
      grantRevision: principal.grantRevision,
    });
  }
  if (path === "/api/local/v2/model-status") {
    query(url, z.object({}).strict());
    return json({
      contractVersion: CONTRACT_VERSION,
      accountId: principal.accountId,
      grantRevision: principal.grantRevision,
      largeUploadFormats:
        principal.kind === "account" &&
        principal.dataOwner === principal.accountId &&
        (adapters.largeUpload || adapters.largeUploadDispatch)
          ? (adapters.largeUploadFormats ?? {
              pdf: false,
              office: false,
              image: false,
            })
          : { pdf: false, office: false, image: false },
    });
  }
  if (path === "/api/local/v2/course-preferences") {
    if (request.method === "POST")
      return json({
        contractVersion: CONTRACT_VERSION,
        preference: await requireAdapter(adapters.saveCoursePreference)(
          principal,
          await readJson(request),
        ),
      });
    query(url, z.object({}).strict());
    return json({
      contractVersion: CONTRACT_VERSION,
      ...(await requireAdapter(adapters.coursePreferences)(principal)),
    });
  }
  if (path === "/api/local/v2/courses") {
    if (request.method === "POST")
      return json(
        await requireAdapter(adapters.createCourse)(
          principal,
          await readJson(request),
        ),
      );
    query(url, z.object({}).strict());
    return json({
      contractVersion: CONTRACT_VERSION,
      courses: await timeLearning("db_read", () =>
        requireAdapter(adapters.courses)(principal),
      ),
    });
  }
  if (path === "/api/local/v2/admins/deactivate") {
    const input = parsed(deactivateAccountSchema, await readJson(request));
    return json(
      await requireAdapter(adapters.deactivateAccount)(principal, input),
    );
  }
  if (path === "/api/local/v2/admins/assign") {
    const input = parsed(adminAssignmentSchema, await readJson(request));
    return json(await requireAdapter(adapters.assignAdmin)(principal, input));
  }
  if (path === "/api/local/v2/admins/target") {
    const input = query(url, adminTargetQuerySchema);
    const response = adminTargetResponseSchema.safeParse({
      contractVersion: CONTRACT_VERSION,
      target: await requireAdapter(adapters.lookupAdminTarget)(
        principal,
        input.username,
      ),
    });
    if (!response.success) throw new Stage2BoundaryError("UNAVAILABLE", 503);
    return json(response.data);
  }
  if (path === "/api/local/v2/admin/body-target") {
    const input = query(url, adminTargetQuerySchema);
    const response = adminBodyTargetResponseSchema.safeParse({
      contractVersion: CONTRACT_VERSION,
      target: await requireAdapter(adapters.lookupBodyTarget)(
        principal,
        input.username,
      ),
    });
    if (!response.success) throw new Stage2BoundaryError("UNAVAILABLE", 503);
    return json(response.data);
  }
  if (path === "/api/local/v2/admin/body-resources") {
    const input = query(url, adminBodyResourcesQuerySchema);
    const data = await requireAdapter(adapters.listBodyResources)(
      principal,
      input,
    );
    const response = adminBodyResourcesResponseSchema.safeParse({
      contractVersion: CONTRACT_VERSION,
      ...(data && typeof data === "object" ? data : {}),
    });
    if (!response.success) throw new Stage2BoundaryError("UNAVAILABLE", 503);
    return json(response.data);
  }
  if (path === "/api/local/v2/admin/body") {
    const input = parsed(adminBodySchema, await readJson(request));
    return requireAdapter(adapters.audit).read(
      principal,
      requireAdapter(adapters.bodyReader),
      {
        kind: input.kind,
        resourceId: input.resourceId,
        page: input.page,
        purpose: input.purpose,
        ...(input.expectedOwnerId !== undefined
          ? { expectedOwnerId: input.expectedOwnerId }
          : {}),
        requestId,
      },
    );
  }
  if (path === "/api/local/v2/tasks/save") {
    // A validates the existing site-task input schema inside its wrapper.
    return json(
      await requireAdapter(adapters.saveTask)(
        principal,
        await readJson(request),
      ),
    );
  }
  if (path === "/api/local/v2/materials/pdf-annotations") {
    const materialVersionId = query(url, queryVersion).materialVersionId;
    return json({
      contractVersion: CONTRACT_VERSION,
      materialVersionId,
      ...(request.headers.get(QUEUE_SUMMARY_HEADER) === TEXT_PROGRESS_FORMAT
        ? {
            textProgress: await requireAdapter(
              adapters.intake?.materialTextProgress,
            )(principal, materialVersionId),
          }
        : {}),
      annotations: await requireAdapter(
        adapters.intake?.materialPdfAnnotations,
      )(principal, materialVersionId),
    });
  }
  if (path === "/api/local/v2/materials/archived-ocr") {
    const progress =
      request.method === "GET"
        ? await requireAdapter(adapters.intake?.archivedOcrStatus)(
            principal,
            query(url, queryVersion).materialVersionId,
          )
        : await (async () => {
            const input = parsed(
              regenerateQuestionsSchema,
              await readJson(request),
            );
            return requireAdapter(adapters.intake?.archivedOcrStart)(
              principal,
              input.materialVersionId,
              input.operationId,
            );
          })();
    return json({ contractVersion: CONTRACT_VERSION, progress });
  }
  if (path === "/api/local/v2/materials/archived-ocr-advance") {
    const input = parsed(
      z
        .object({
          contractVersion: z.literal(CONTRACT_VERSION),
          revisionId: uuid,
          retryUnsent: z.boolean().optional(),
        })
        .strict(),
      await readJson(request),
    );
    const progress = await requireAdapter(adapters.intake?.archivedOcrAdvance)(
      principal,
      input.revisionId,
      input.retryUnsent === true,
    );
    return json({ contractVersion: CONTRACT_VERSION, progress });
  }
  if (path === "/api/local/v2/materials/archived-ocr-page") {
    const input = await readArchivedOcrPage(request);
    const progress = await requireAdapter(adapters.intake?.archivedOcrPage)(
      principal,
      input.revisionId,
      input.page,
      input.bytes,
    );
    return json({ contractVersion: CONTRACT_VERSION, progress });
  }
  if (path === "/api/local/v2/materials/regenerate-questions") {
    const result =
      request.method === "GET"
        ? await requireAdapter(adapters.intake?.regenerateQuestionsStatus)(
            principal,
            query(url, regenerateQuestionsSchema),
          )
        : request.headers.get(QUESTION_RECOVERY_HEADER) ===
            QUESTION_RECOVERY_FORMAT
          ? await requireAdapter(adapters.intake?.recoverQuestions)(
              principal,
              parsed(regenerateQuestionsSchema, await readJson(request)),
            )
          : await requireAdapter(adapters.intake?.regenerateQuestions)(
              principal,
              parsed(regenerateQuestionsSchema, await readJson(request)),
            );
    if (
      request.headers.get(QUESTION_STATUS_FORMAT_HEADER) ===
      QUESTION_STATUS_FORMAT
    )
      return json(result);
    // Older clients cannot parse the settled-empty diagnostic.
    const status = { ...result };
    if (status.failureDiagnostic === "recall_empty_settled")
      delete status.failureDiagnostic;
    if (
      request.headers.get(QUESTION_STATUS_FORMAT_HEADER) ===
      QUESTION_STATUS_FORMAT_V5
    )
      return json(status);
    if (
      request.headers.get(QUESTION_STATUS_FORMAT_HEADER) ===
      QUESTION_STATUS_FORMAT_V4
    ) {
      if (status.providerRejection !== "access_denied_partial")
        return json(status);
      const { providerRejection: _partial, ...v4 } = status;
      void _partial;
      return json(v4);
    }
    if (
      request.headers.get(QUESTION_STATUS_FORMAT_HEADER) ===
      QUESTION_STATUS_FORMAT_V3
    ) {
      const { providerRejection: _rejection, ...v3 } = status;
      void _rejection;
      return json(v3);
    }
    if (
      request.headers.get(QUESTION_STATUS_FORMAT_HEADER) ===
      QUESTION_STATUS_FORMAT_V2
    ) {
      const { providerRejection: _rejection, ...v2Status } = status;
      void _rejection;
      if (!v2Status.generatedQuestions) return json(v2Status);
      // V2 cannot represent this disclosure. Keep the captured result for a
      // refreshed client instead of presenting an unqualified completion.
      if (v2Status.generatedQuestions.batchNotice)
        throw new Stage2BoundaryError("UNAVAILABLE");
      const { batchNotice: _batchNotice, ...generatedQuestions } =
        v2Status.generatedQuestions;
      return json({ ...v2Status, generatedQuestions });
    }
    const {
      generatedQuestions: _questions,
      failureDiagnostic: _diagnostic,
      providerRejection: _rejection,
      ...legacy
    } = status;
    void _rejection;
    return json(legacy);
  }
  if (path.startsWith("/api/local/v2/intake/")) {
    const intake = requireAdapter(adapters.intake);
    if (path.endsWith("/enqueue"))
      return json(
        await requireAdapter(intake.enqueue)(
          principal,
          parsed(enqueueIntakeSchema, await readJson(request)),
        ),
      );
    if (path.endsWith("/review"))
      return json(
        await requireAdapter(intake.review)(principal, query(url, queryQueue)),
      );
    if (path.endsWith("/pending"))
      return json(
        await requireAdapter(intake.pending)(principal, query(url, queryQueue)),
      );
    if (path.endsWith("/legacy"))
      return json(
        await requireAdapter(intake.legacy)(principal, query(url, queryQueue)),
      );
    if (path.endsWith("/metadata"))
      return json({
        contractVersion: CONTRACT_VERSION,
        item: await requireAdapter(intake.metadata)(
          principal,
          query(url, queryIntake).intakeId,
        ),
      });
    if (path.endsWith("/queue")) {
      const started = performance.now();
      const page = await requireAdapter(intake.queue)(
        principal,
        query(url, queryQueue),
        request.headers.get(QUEUE_SUMMARY_HEADER) === TEXT_PROGRESS_FORMAT,
        request.headers.get(QUEUE_RECEIPTS_HEADER) === "1",
        request.headers.get(QUEUE_CANCEL_HEADER) === "1",
      );
      const format = request.headers.get(QUEUE_SUMMARY_HEADER);
      const body =
        format === TEXT_PROGRESS_FORMAT ||
        (format === QUEUE_FACTS_FORMAT &&
          request.headers.get(QUEUE_BATCH_HEADER) === "1")
          ? page
          : {
              ...page,
              items: page.items.map(
                ({
                  recognitionProgress: _batches,
                  coverage: _coverage,
                  failureDiagnostic: _failureDiagnostic,
                  reviewWarningCount: _count,
                  ...item
                }) => {
                  void _batches;
                  if (format === QUEUE_FACTS_FORMAT)
                    return {
                      ...item,
                      coverage: _coverage,
                      failureDiagnostic: _failureDiagnostic,
                      reviewWarningCount: _count,
                    };
                  return format === QUEUE_SUMMARY_FORMAT
                    ? {
                        ...item,
                        ...(_count === undefined
                          ? {}
                          : { reviewWarningCount: _count }),
                      }
                    : item;
                },
              ),
            };
      const response = json(body);
      try {
        const elapsed = performance.now() - started;
        if (Number.isFinite(elapsed)) {
          const total = `queue;dur=${Math.round(Math.min(86_400_000, Math.max(0, elapsed)) * 1000) / 1000}`;
          const extra = queueResponseTiming.get(page);
          response.headers.set(
            "Server-Timing",
            extra ? `${total}, ${extra}` : total,
          );
        }
      } catch {
        /* Frozen headers keep the queue payload. */
      }
      return response;
    }
    if (path.endsWith("/visual-progress"))
      return json(
        await requireAdapter(intake.visualProgress)(
          principal,
          query(url, queryIntake).intakeId,
        ),
      );
    if (path.endsWith("/failed-text-batch-retry"))
      return json(
        await requireAdapter(intake.failedTextBatchRetryQuote)(
          principal,
          query(url, queryIntake).intakeId,
        ),
      );
    if (path.endsWith("/retry-failed-text-batch"))
      return json(
        await requireAdapter(intake.retryFailedTextBatch)(
          principal,
          parsed(retryFailedTextBatchSchema, await readJson(request)),
        ),
      );
    if (path.endsWith("/pdf-annotations")) {
      const intakeId = query(url, queryIntake).intakeId;
      return json({
        contractVersion: CONTRACT_VERSION,
        intakeId,
        annotations: await requireAdapter(intake.pdfAnnotations)(
          principal,
          intakeId,
        ),
      });
    }
    if (path.endsWith("/status"))
      return json(
        await intake.status(
          principal,
          query(url, queryIntake).intakeId,
          [QUEUE_FACTS_FORMAT, TEXT_PROGRESS_FORMAT].includes(
            request.headers.get(QUEUE_SUMMARY_HEADER) ?? "",
          ),
          request.headers.get(QUEUE_SUMMARY_HEADER) === TEXT_PROGRESS_FORMAT,
        ),
      );
    if (path.endsWith("/upload"))
      return json(await intake.upload(principal, await readUpload(request)));
    if (path.endsWith("/visual-batch"))
      return json(
        await requireAdapter(intake.stageVisualContinuation)(
          principal,
          await readVisualContinuation(request),
        ),
      );
    if (path.endsWith("/visual-resume"))
      return json(
        await requireAdapter(intake.resumeVisual)(
          principal,
          parsed(intakeOperationSchema, await readJson(request)),
        ),
      );
    if (path.endsWith("/visual-reclassify"))
      return json(
        await requireAdapter(intake.reclassifyVisual)(
          principal,
          parsed(visualReclassifySchema, await readJson(request)),
        ),
      );
    if (path.endsWith("/confirm")) {
      const receipt = await intake.confirm(
        principal,
        parsed(confirmationSchema, await readJson(request)),
      );
      const projected = adapters.projectConfirmation
        ? await adapters.projectConfirmation(receipt)
        : receipt;
      return json(
        request.headers.get(PERSONAL_MATERIAL_FORMAT_HEADER) ===
          PERSONAL_MATERIAL_FORMAT
          ? projected
          : { ...projected, contributor: null },
      );
    }
    const input = parsed(intakeOperationSchema, await readJson(request));
    if (path.endsWith("/draft"))
      return json(await intake.draft(principal, input));
    if (path.endsWith("/cancel"))
      return json(await intake.cancel(principal, input));
    if (path.endsWith("/resume"))
      return json(await intake.resume(principal, input));
  }
  if (
    path === "/api/local/v2/materials/lifecycle" ||
    path === "/api/local/v2/materials/trash" ||
    path === "/api/local/v2/materials/withdraw" ||
    path === "/api/local/v2/materials/restore"
  ) {
    const lifecycle = requireAdapter(adapters.materialLifecycle);
    if (path.endsWith("/trash")) {
      if (url.searchParams.has("page")) {
        const input = query(
          url,
          z
            .object({
              page: z.literal("1"),
              limit: z
                .string()
                .regex(/^(?:[1-9]|1[0-9]|20)$/)
                .optional(),
              afterAt: trashCursorSchema.shape.withdrawnAt.optional(),
              afterId: uuid.optional(),
            })
            .strict()
            .refine((value) => !!value.afterAt === !!value.afterId),
        );
        const cursor =
          input.afterAt && input.afterId
            ? { withdrawnAt: input.afterAt, materialVersionId: input.afterId }
            : null;
        return json({
          contractVersion: CONTRACT_VERSION,
          ...(await lifecycle.listTrashPage(
            principal,
            cursor,
            Number(input.limit ?? "20"),
          )),
        });
      }
      query(url, z.object({}).strict());
      return json({
        contractVersion: CONTRACT_VERSION,
        materials: await lifecycle.listTrash(principal),
      });
    }
    if (path.endsWith("/lifecycle")) {
      const input = query(
        url,
        queryVersion.extend({ preview: z.literal("1").optional() }).strict(),
      );
      return json({
        contractVersion: CONTRACT_VERSION,
        lifecycle: await lifecycle.read(principal, input.materialVersionId, {
          preview: input.preview === "1",
        }),
      });
    }
    const raw = await readJson(request);
    const input = parsed(
      z
        .object({
          contractVersion: z.literal(CONTRACT_VERSION),
          operationId: uuid,
          materialVersionId: uuid,
          expectedRevision: uuid.nullable(),
        })
        .strict(),
      raw,
    );
    const { contractVersion, ...mutation } = input;
    void contractVersion;
    return json({
      contractVersion: CONTRACT_VERSION,
      ...(await (path.endsWith("/withdraw")
        ? lifecycle.withdraw(principal, mutation)
        : lifecycle.restore(principal, mutation))),
    });
  }
  if (path.startsWith("/api/local/v2/materials/")) {
    const materials = requireAdapter(adapters.materials);
    if (path.endsWith("/name")) {
      const names = requireAdapter(adapters.materialNames);
      return json(
        request.method === "GET"
          ? await names.read(
              principal,
              query(url, queryVersion).materialVersionId,
            )
          : await names.rename(
              principal,
              parsed(
                materialNameMutationSchema
                  .extend({ contractVersion: z.literal(CONTRACT_VERSION) })
                  .transform(({ contractVersion, ...input }) => {
                    void contractVersion;
                    return input;
                  }),
                await readJson(request),
              ),
            ),
      );
    }
    if (path.endsWith("/mine")) {
      const page = query(url, z.object({ before: uuid.optional() }).strict());
      const library = await requireAdapter(adapters.materialLibrary)(
        principal,
        page.before,
      );
      const valid = ownedMaterialSchema.array().max(1000).safeParse(library);
      if (!valid.success) throw new Stage2BoundaryError("UNAVAILABLE");
      // Cached clients already send Details/Course but require the retired
      // nullable field and reject naming fields. Only the new header opts in.
      const personalFormat =
        request.headers.get(PERSONAL_MATERIAL_FORMAT_HEADER) ===
        PERSONAL_MATERIAL_FORMAT;
      const represented = personalFormat
        ? valid.data
        : valid.data.map(({ displayName, nameRevision, ...material }) => {
            void displayName;
            void nameRevision;
            return { ...material, contributor: null };
          });
      const courseMetadata =
        request.headers.get("X-Workbench-Material-Course") === "1";
      return json({
        contractVersion: CONTRACT_VERSION,
        materials:
          request.headers.get("X-Workbench-Material-Details") === "1"
            ? represented
            : represented
                .slice(0, 50)
                .map(
                  ({
                    courseId,
                    uploadedAt: _uploadedAt,
                    originalId: _originalId,
                    sourceReady: _sourceReady,
                    ...material
                  }) => {
                    void _uploadedAt;
                    void _originalId;
                    void _sourceReady;
                    return courseMetadata
                      ? { ...material, courseId }
                      : material;
                  },
                ),
      });
    }
    if (path.endsWith("/preview")) {
      const input = query(url, queryVersion);
      const descriptor = await requireAdapter(adapters.materialPreview)(
        principal,
        input.materialVersionId,
      );
      if (
        descriptor !== null &&
        (!personalOriginalSchema.safeParse(descriptor).success ||
          descriptor.materialVersionId !== input.materialVersionId)
      )
        throw new Stage2BoundaryError("UNAVAILABLE");
      return json({
        contractVersion: CONTRACT_VERSION,
        materialVersionId: input.materialVersionId,
        personalOriginal: descriptor,
      });
    }
    if (path.endsWith("/original"))
      return materials.original(
        principal,
        query(url, queryOriginal).originalId,
      );
    if (path.endsWith("/initial-questions")) {
      const asked = query(
        url,
        queryVersion.extend({
          purpose: z.enum(["understanding"]).optional(),
        }),
      );
      if (
        asked.purpose === "understanding" &&
        materials.learningSourceSnapshot
      ) {
        const snapshot = await materials.learningSourceSnapshot(
          principal,
          asked.materialVersionId,
        );
        return json(
          (await snapshot?.loadUnderstandingPages?.()) ??
            snapshot?.understandingQuestions ??
            snapshot?.initialQuestions ??
            null,
        );
      }
      return json(
        await materials.initialQuestions(principal, asked.materialVersionId),
      );
    }
  }
  throw new Stage2BoundaryError("NOT_FOUND");
}

export async function stage2Request(
  request: Request,
  adapters: Stage2Adapters,
): Promise<Response | null> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith("/api/local/v2/")) return null;
  const requestId = crypto.randomUUID();
  return withInflightReadScope(() =>
    withLearningTiming(url.pathname, requestId, async () => {
      try {
        const route = STAGE2_ROUTES.find(
          (item) =>
            item.path === url.pathname && item.method === request.method,
        );
        if (!route) throw new Stage2BoundaryError("NOT_FOUND");
        if (request.method === "POST" && url.search)
          throw new Stage2BoundaryError("INVALID_INPUT");
        const principal = await timeLearning("auth", () =>
          adapters.identity.resolve(request),
        );
        if (!principal) throw new Stage2BoundaryError("AUTH_REQUIRED");
        if (principal.kind !== "account" && !isLegacyOwnerPrincipal(principal))
          throw new Stage2BoundaryError("FORBIDDEN");
        if (
          isLegacyOwnerPrincipal(principal) &&
          route.path !== "/api/local/v2/me" &&
          !["platform", "audited-business"].includes(route.scope)
        )
          throw new Stage2BoundaryError("FORBIDDEN");
        if (
          principal.kind === "account" &&
          (!uuid.safeParse(principal.accountId).success ||
            principal.dataOwner !== principal.accountId)
        )
          throw new Stage2BoundaryError("UNAVAILABLE");
        if (
          route.capability !== "authenticated" &&
          !principal.capabilities.includes(route.capability)
        )
          throw new Stage2BoundaryError("FORBIDDEN");
        if (route.scope === "platform" && principal.role !== "platform_owner")
          throw new Stage2BoundaryError("FORBIDDEN");
        await timeLearning("auth", () =>
          adapters.identity.authorize(principal, route),
        );
        adapterAvailable(route, adapters);
        if (request.method === "POST") {
          requireAdapter(adapters.mutationGuard);
          if (request.headers.get("Origin") !== url.origin)
            throw new Stage2BoundaryError("FORBIDDEN");
          await timeLearning("auth", () =>
            adapters.mutationGuard(request, principal),
          );
          contentLength(request, requestLimit(request));
        }
        const dispatched = await dispatch(
          request,
          url,
          principal,
          adapters,
          requestId,
        );
        // Resolve/authorize may reuse one request-scoped session/authority
        // snapshot. Re-check live after payload IO before disclosing it.
        await withLiveIdentityRead(() =>
          timeLearning("auth", () =>
            adapters.identity.authorize(principal, route),
          ),
        );
        const conditionalOriginal =
          request.method === "GET" &&
          url.pathname.endsWith("/materials/original") &&
          principal.kind === "account" &&
          dispatched.status === 200;
        let response: Response;
        if (conditionalOriginal && principal.kind === "account") {
          const scope = `${principal.accountId}:${principal.grantRevision}:${url.searchParams.get("originalId")}`;
          response =
            (await privateOriginalDownload(request, dispatched, scope)) ??
            (await revalidatedPrivatePdf(
              request,
              privateResponse(dispatched),
              scope,
            ));
        } else response = privateResponse(dispatched);
        const scopedRead =
          request.method === "GET" &&
          request.headers.get(READ_SCOPE_REQUEST) === "1" &&
          principal.kind === "account";
        const conditionalToday =
          request.method === "GET" &&
          principal.kind === "account" &&
          response.status === 200 &&
          [
            "/api/local/v2/learning/calendar",
            "/api/local/v2/learning/calendar-provenance",
            "/api/local/v2/learning/review-plan",
            "/api/local/v2/learning/task-deadlines",
          ].includes(url.pathname);
        if (conditionalToday && principal.kind === "account")
          response = await conditionalPrivateJson(
            request,
            response,
            `${principal.accountId}:${principal.grantRevision}:${url.pathname}:${url.search}`,
          );
        if (scopedRead && principal.kind === "account") {
          const headers = new Headers(response.headers);
          headers.set(READ_SCOPE_OWNER, principal.accountId);
          headers.set(
            READ_SCOPE_GRANT,
            encodeURIComponent(principal.grantRevision),
          );
          headers.set("Vary", "Cookie, " + READ_SCOPE_REQUEST);
          return new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers,
          });
        }
        return response;
      } catch (error) {
        return errorResponse(error, requestId);
      }
    }),
  );
}
