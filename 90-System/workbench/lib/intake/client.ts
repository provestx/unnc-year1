import { z } from "zod";
import {
  QUEUE_BATCH_HEADER,
  QUEUE_CANCEL_HEADER,
  QUEUE_RECEIPTS_HEADER,
  QUEUE_SUMMARY_HEADER,
  QUEUE_FACTS_FORMAT,
} from "./queue-summary";
import { ordinaryCombinedLimit } from "./upload-limits";
import {
  PERSONAL_MATERIAL_FORMAT_HEADER,
  PERSONAL_MATERIAL_FORMAT,
} from "../materials/wire-format";
import {
  parseUploadResourceDiagnostic,
  type UploadResourceDiagnostic,
} from "./upload-resource-error";
import {
  CONTRACT_VERSION,
  INTAKE_PARSE_TIMEOUT_MS,
  aiDraftSchema,
  classificationSchema,
  confirmationSchema,
  intakeOperationSchema,
  enqueueIntakeSchema,
  intakeStates,
  sha256,
  taskDraftSchema,
  uuid,
  intakeDocumentSchema,
  intakeCoverageSchema,
  visualProgressSchema,
  failedTextBatchRetryQuoteSchema,
  retryFailedTextBatchSchema,
  visualReclassifySchema,
  intakeFailureDiagnosticSchema,
  taskIdSchema,
  modelJobSchema,
  uploadQueuePageSchema,
  legacyIntakePageSchema,
  intakeMetadataResponseSchema,
  type LegacyIntakePage,
  type IntakeMetadata,
  type AiDraft,
  type Confirmation,
  type ConfirmationReceipt,
  type CourseIdentity,
  type ErrorCode,
  type IntakeStatus,
  type TrustedPrincipal,
  type UploadQueuePage,
} from "../stage2-contracts";

const revision = z.string().min(1).max(120);
const timestamp = z.string().datetime({ offset: true });
const stableCode = z.string().regex(/^[A-Z][A-Z0-9_]{0,79}$/);
const errorCodes = [
  "AUTH_REQUIRED",
  "FORBIDDEN",
  "NOT_FOUND",
  "INVALID_INPUT",
  "PDF_PASSWORD_REQUIRED",
  "REVISION_CONFLICT",
  "IDEMPOTENCY_CONFLICT",
  "UPLOAD_REQUIRED",
  "UNSAFE_OUTPUT",
  "MODEL_DISABLED",
  "USAGE_LIMIT",
  "RECLAIMED",
  "UNAVAILABLE",
] as const;
const receiptSchema = z
  .object({
    receiptId: uuid,
    intakeId: uuid,
    accountId: uuid,
    serverSha256: sha256,
    byteLength: z.number().int().positive().max(100_000_000),
    originalId: uuid,
    verifiedAt: timestamp,
    materialVersionId: uuid.nullable(),
    committedAt: timestamp.nullable(),
  })
  .strict();
const statusSchema = z
  .object({
    contractVersion: z.literal(CONTRACT_VERSION),
    intakeId: uuid,
    revision,
    state: z.enum(intakeStates),
    attempt: z.number().int().min(0),
    receipt: receiptSchema.nullable(),
    document: intakeDocumentSchema.optional(),
    coverage: intakeCoverageSchema.optional(),
    failureDiagnostic: intakeFailureDiagnosticSchema.optional(),
    providerRejection: z
      .enum(["access_denied", "access_denied_partial"])
      .optional(),
    retentionExpired: z.boolean().optional(),
    modelJob: modelJobSchema.optional(),
    manualPdfPreparation: z.object({ ready: z.boolean() }).strict().optional(),
    parseProgress: z
      .object({
        parsedPages: z.number().int().min(0).max(2000),
        totalPages: z.number().int().min(1).max(2000),
        ready: z.boolean(),
      })
      .strict()
      .optional(),
    visualProgress: z
      .object({
        preparedPages: z.number().int().min(0).max(2000),
        totalPages: z.number().int().min(1).max(2000),
      })
      .strict()
      .optional(),
    draft: z.object({ revision, value: aiDraftSchema }).strict().nullable(),
    generatedQuestions: z
      .object({
        operationId: uuid,
        questions: aiDraftSchema.shape.recallQuestions.unwrap().min(1),
        discardedQuestionCount: z.number().int().min(1).max(7).optional(),
        batchNotice: z.string().min(1).max(500).optional(),
      })
      .strict()
      .refine(
        (value) =>
          value.questions.length + (value.discardedQuestionCount ?? 0) <= 8,
      )
      .optional(),
    failure: z
      .object({ code: stableCode, retryable: z.boolean() })
      .strict()
      .nullable(),
    retentionUntil: timestamp,
  })
  .strict();
const confirmationReceiptSchema = z
  .object({
    contractVersion: z.literal(CONTRACT_VERSION),
    saved: z.literal(true),
    operationId: uuid,
    requestHash: sha256,
    intakeId: uuid,
    intakeRevision: revision,
    materialVersionId: uuid,
    uploadReceiptId: uuid,
    taskIds: z.array(taskIdSchema).max(30),
    savedAt: timestamp,
  })
  .strict();
const errorSchema = z
  .object({
    contractVersion: z.literal(CONTRACT_VERSION),
    error: z
      .object({
        code: z.enum(errorCodes),
        retryable: z.boolean(),
        requestId: z.string().min(1).max(200),
        reason: z.enum(["still-processing", "state-changed"]).optional(),
      })
      .strict(),
  })
  .strict();
// User input may be incomplete while typing. Provider output always goes
// through aiDraftSchema; this narrower exception is only for private edits.
const editSchema = aiDraftSchema
  .extend({
    classification: classificationSchema
      .extend({
        title: z.string().max(200),
        academicYear: z.string().max(9).nullable(),
      })
      .strict(),
    tasks: z
      .array(
        taskDraftSchema
          .extend({
            title: z.string().max(200),
            deadline: z
              .object({
                value: z.string().max(40).nullable(),
                basis: z.enum([
                  "source",
                  "proposed",
                  "none",
                  "needs_confirmation",
                ]),
              })
              .strict(),
          })
          .strict(),
      )
      .max(30),
  })
  .strict();

export type IntakeClientCode = ErrorCode | "NETWORK_ERROR" | "INVALID_RESPONSE";
export type UploadInputIssue =
  | "filename"
  | "empty"
  | "file_size"
  | "large_unavailable"
  | "image_size"
  | "course"
  | "scan_images"
  | "pdf_read"
  | "pdf_resource_limit"
  | "pdf_preparation"
  | "combined_size";
export class IntakeClientError extends Error {
  constructor(
    readonly code: IntakeClientCode,
    readonly retryable = false,
    readonly status: number | null = null,
    readonly uploadIssue?: UploadInputIssue,
    readonly requestId?: string,
    readonly uploadResource?: UploadResourceDiagnostic,
    readonly reason?: "still-processing" | "state-changed",
  ) {
    super(code);
    this.name = "IntakeClientError";
  }
}
const invalid = () => new IntakeClientError("INVALID_RESPONSE", true);
// The large-upload protocol has only one definite capacity rejection.
// Require both the server's typed body and its fixed diagnostic headers.
export function largeUploadLimitError(response: Response, body: unknown) {
  if (response.status !== 429) return;
  const result = errorSchema.safeParse(body);
  const resource = parseUploadResourceDiagnostic(
    response.headers.get("X-Workbench-Upload-Reason"),
    response.headers.get("X-Workbench-Upload-Stage"),
  );
  if (
    result.success &&
    result.data.error.code === "USAGE_LIMIT" &&
    !result.data.error.retryable &&
    resource?.reason === "ACTIVE_INTAKES" &&
    resource.stage === "preflight"
  )
    return new IntakeClientError(
      "USAGE_LIMIT",
      false,
      429,
      undefined,
      result.data.error.requestId,
      resource,
    );
}
const invalidInput = (issue?: UploadInputIssue) =>
  new IntakeClientError("INVALID_INPUT", false, null, issue);
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

function draftIsConsistent(draft: AiDraft): boolean {
  const year = draft.classification.academicYear;
  if (year && Number(year.slice(5)) !== Number(year.slice(0, 4)) + 1)
    return false;
  const ids = new Set<string>();
  return draft.tasks.every((task) => {
    if (ids.has(task.draftTaskId)) return false;
    ids.add(task.draftTaskId);
    const { value, basis } = task.deadline;
    return basis === "none" || basis === "needs_confirmation"
      ? value === null
      : value !== null;
  });
}

export function validatedIntakeStatus(
  value: unknown,
  expectedIntakeId?: string,
  expectedAccountId?: string,
): IntakeStatus {
  const parsed = statusSchema.safeParse(value);
  if (!parsed.success) throw invalid();
  const status = parsed.data;
  if (
    (expectedIntakeId && status.intakeId !== expectedIntakeId) ||
    (status.receipt &&
      (status.receipt.intakeId !== status.intakeId ||
        (expectedAccountId && status.receipt.accountId !== expectedAccountId) ||
        (status.receipt.materialVersionId === null) !==
          (status.receipt.committedAt === null))) ||
    (status.state === "committed" &&
      (!status.receipt?.materialVersionId || !status.receipt.committedAt)) ||
    (status.draft && !draftIsConsistent(status.draft.value)) ||
    (status.generatedQuestions &&
      (status.state !== "committed" ||
        status.draft !== null ||
        status.modelJob?.intent !== "recall_questions" ||
        status.modelJob.state !== "complete" ||
        status.modelJob.operationId !== status.generatedQuestions.operationId))
  )
    throw invalid();
  return status;
}

// Same canonical object ordering as the server. The hash binds a receipt to the
// complete submitted body; status=committed is deliberately not a receipt.
async function confirmationHash(input: Confirmation): Promise<string> {
  const sorted = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(sorted)
      : value && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value)
              .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
              .map(([key, entry]) => [key, sorted(entry)]),
          )
        : value;
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(sorted(input))),
  );
  return Array.from(new Uint8Array(hash), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

async function boundedJson(response: Response): Promise<unknown> {
  const limit = 512 * 1024;
  if (
    !response.headers.get("content-type")?.includes("application/json") ||
    Number(response.headers.get("content-length") || 0) > limit ||
    !response.body
  )
    throw invalid();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel();
        throw invalid();
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let at = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, at);
      at += chunk.byteLength;
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw invalid();
  } finally {
    reader.releaseLock();
  }
}

type IntakeOperation = z.infer<typeof intakeOperationSchema>;
export type IntakeClient = {
  publishLarge(
    operationId: string,
    signal?: AbortSignal,
  ): Promise<IntakeStatus>;
  upload(input: {
    operationId: string;
    file: File;
    images?: File[];
    autoProcess?: {
      courseId: string;
      generateExercises: boolean;
      reviewBeforeArchive?: true;
    };
    visualContinuation?: true;
    signal?: AbortSignal;
  }): Promise<IntakeStatus>;
  visualProgress(
    intakeId: string,
  ): Promise<z.infer<typeof visualProgressSchema>>;
  failedTextBatchRetryQuote(
    intakeId: string,
  ): Promise<z.infer<typeof failedTextBatchRetryQuoteSchema>>;
  retryFailedTextBatch(
    input: z.infer<typeof retryFailedTextBatchSchema>,
  ): Promise<IntakeStatus>;
  resumeVisual(
    input: IntakeOperation,
    signal?: AbortSignal,
  ): Promise<IntakeStatus>;
  reclassifyVisual(
    input: z.infer<typeof visualReclassifySchema>,
    signal?: AbortSignal,
  ): Promise<IntakeStatus>;
  stageVisualContinuation(input: {
    operationId: string;
    intakeId: string;
    expectedRevision: string;
    firstPage: number;
    images: File[];
    signal?: AbortSignal;
  }): Promise<IntakeStatus>;
  queue(cursor?: string, limit?: number): Promise<UploadQueuePage>;
  legacy(cursor?: string): Promise<LegacyIntakePage>;
  enqueue(input: z.infer<typeof enqueueIntakeSchema>): Promise<IntakeStatus>;
  pending(cursor?: string): Promise<LegacyIntakePage>;
  metadata(intakeId: string): Promise<IntakeMetadata>;
  status(intakeId: string): Promise<IntakeStatus>;
  draft(input: IntakeOperation): Promise<IntakeStatus>;
  confirm(
    input: Confirmation,
    expectedUploadReceiptId: string,
  ): Promise<ConfirmationReceipt>;
  cancel(input: IntakeOperation): Promise<IntakeStatus>;
  resume(input: IntakeOperation): Promise<IntakeStatus>;
};

export function createIntakeClient(
  options: {
    fetch?: typeof fetch;
    csrfToken?: string;
    accountId?: string;
    includeUploadReceipts?: boolean;
  } = {},
): IntakeClient {
  const fetcher = options.fetch ?? fetch;
  if (options.accountId && !uuid.safeParse(options.accountId).success)
    throw invalidInput();
  const request = async (
    path: string,
    body?: FormData | Record<string, unknown>,
    accepted = [200],
    outerSignal?: AbortSignal,
  ): Promise<unknown> => {
    const headers = new Headers({ Accept: "application/json" });
    if (path.startsWith("queue?") || path.startsWith("status?"))
      headers.set(QUEUE_SUMMARY_HEADER, QUEUE_FACTS_FORMAT);
    if (path.startsWith("queue?")) {
      headers.set(QUEUE_BATCH_HEADER, "1");
      if (options.accountId && options.includeUploadReceipts)
        headers.set(QUEUE_CANCEL_HEADER, "1");
      if (options.accountId && options.includeUploadReceipts)
        headers.set(QUEUE_RECEIPTS_HEADER, "1");
    }
    if (path === "confirm")
      headers.set(PERSONAL_MATERIAL_FORMAT_HEADER, PERSONAL_MATERIAL_FORMAT);
    if (body && options.csrfToken)
      headers.set("X-Workbench-CSRF", options.csrfToken);
    if (body && !(body instanceof FormData))
      headers.set("Content-Type", "application/json");
    const bound =
      path === "draft"
        ? 150_000
        : path === "upload" ||
            path === "large-publish" ||
            path === "visual-batch" ||
            path === "visual-resume" ||
            path === "visual-reclassify"
          ? INTAKE_PARSE_TIMEOUT_MS
          : 30_000;
    let response: Response;
    try {
      response = await fetcher("/api/local/v2/intake/" + path, {
        method: body ? "POST" : "GET",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        headers,
        body:
          body instanceof FormData
            ? body
            : body
              ? JSON.stringify(body)
              : undefined,
        signal: outerSignal
          ? AbortSignal.any([outerSignal, AbortSignal.timeout(bound)])
          : AbortSignal.timeout(bound),
      });
    } catch {
      throw new IntakeClientError("NETWORK_ERROR", true);
    }
    const value = await boundedJson(response);
    if (!accepted.includes(response.status)) {
      if (path === "large-publish") {
        const limit = largeUploadLimitError(response, value);
        if (limit) throw limit;
      }
      const parsed = errorSchema.safeParse(value);
      if (!parsed.success) throw invalid();
      const resource =
        path === "upload" || path === "visual-batch"
          ? parseUploadResourceDiagnostic(
              response.headers.get("X-Workbench-Upload-Reason"),
              response.headers.get("X-Workbench-Upload-Stage"),
            )
          : null;
      const trustedResource =
        resource &&
        ((resource.stage === "preflight" &&
          response.status === 429 &&
          parsed.data.error.code === "USAGE_LIMIT") ||
          (resource.reason === "ACTIVE_INTAKES" &&
            resource.stage === "after_write_failure" &&
            response.status === 429 &&
            parsed.data.error.code === "USAGE_LIMIT") ||
          (resource.stage === "after_write_failure" &&
            response.status === 503 &&
            parsed.data.error.code === "UNAVAILABLE"))
          ? resource
          : undefined;
      throw new IntakeClientError(
        parsed.data.error.code,
        parsed.data.error.retryable,
        response.status,
        undefined,
        parsed.data.error.requestId,
        trustedResource,
        parsed.data.error.reason,
      );
    }
    return value;
  };
  const operation = async (
    action: "draft" | "cancel" | "resume",
    input: IntakeOperation,
  ) => {
    const parsed = intakeOperationSchema.safeParse(input);
    if (!parsed.success) throw invalidInput();
    return validatedIntakeStatus(
      await request(action, parsed.data),
      input.intakeId,
      options.accountId,
    );
  };
  return {
    async publishLarge(operationId, signal) {
      if (!uuid.safeParse(operationId).success) throw invalidInput();
      return validatedIntakeStatus(
        await request(
          "large-publish",
          {
            contractVersion: CONTRACT_VERSION,
            operationId,
          },
          [200],
          signal,
        ),
        undefined,
        options.accountId,
      );
    },
    async upload({
      operationId,
      file,
      images = [],
      autoProcess,
      visualContinuation,
      signal,
    }) {
      if (!uuid.safeParse(operationId).success) throw invalidInput();
      if (
        !file.name ||
        file.name.length > 200 ||
        /[\x00-\x1f\x7f/\\]/.test(file.name) ||
        !/\.(pdf|pptx|docx|png|jpe?g)$/i.test(file.name)
      )
        throw invalidInput("filename");
      if (file.size <= 0) throw invalidInput("empty");
      if (file.size > 20 * 1024 * 1024) throw invalidInput("file_size");
      if (/\.(png|jpe?g)$/i.test(file.name) && file.size > 8 * 1024 * 1024)
        throw invalidInput("image_size");
      // File.type is untrusted browser/provider metadata, not a content check.
      // The server inspects the actual bytes against the supported extension.
      if (
        autoProcess &&
        (!uuid.safeParse(autoProcess.courseId).success ||
          typeof autoProcess.generateExercises !== "boolean")
      )
        throw invalidInput("course");
      if (
        visualContinuation &&
        (!autoProcess || images.length !== 8 || !/\.pdf$/i.test(file.name))
      )
        throw invalidInput("scan_images");
      if (
        images.length > 8 ||
        images.some(
          (image) =>
            !["image/png", "image/jpeg"].includes(image.type) ||
            image.size <= 0,
        ) ||
        images.reduce((sum, image) => sum + image.size, 0) > 8 * 1024 * 1024
      )
        throw invalidInput("scan_images");
      if (
        file.size + images.reduce((sum, image) => sum + image.size, 0) >
        ordinaryCombinedLimit(file.size, file.name)
      )
        throw invalidInput("combined_size");
      const form = new FormData();
      form.set("contractVersion", CONTRACT_VERSION);
      form.set("operationId", operationId);
      form.set("filename", file.name);
      form.set("file", file);
      if (autoProcess) {
        form.set("processingMode", "automatic");
        form.set("courseId", autoProcess.courseId);
        form.set("generateExercises", String(autoProcess.generateExercises));
        if (autoProcess.reviewBeforeArchive)
          form.set("reviewBeforeArchive", "true");
        if (visualContinuation) form.set("visualContinuation", "true");
      }
      images.forEach((image, index) => form.set(`image${index + 1}`, image));
      return validatedIntakeStatus(
        await request("upload", form, [200, 201, 202], signal),
        undefined,
        options.accountId,
      );
    },
    async resumeVisual(input, signal) {
      const parsed = intakeOperationSchema.safeParse(input);
      if (!parsed.success) throw invalidInput();
      return validatedIntakeStatus(
        await request("visual-resume", parsed.data, [200], signal),
        input.intakeId,
        options.accountId,
      );
    },
    async reclassifyVisual(input, signal) {
      const parsed = visualReclassifySchema.safeParse(input);
      if (!parsed.success) throw invalidInput();
      return validatedIntakeStatus(
        await request("visual-reclassify", parsed.data, [200], signal),
        input.intakeId,
        options.accountId,
      );
    },
    async visualProgress(intakeId) {
      if (!uuid.safeParse(intakeId).success) throw invalidInput();
      const value = visualProgressSchema.safeParse(
        await request("visual-progress?" + new URLSearchParams({ intakeId })),
      );
      if (!value.success || value.data.intakeId !== intakeId)
        throw new IntakeClientError("INVALID_RESPONSE", true);
      return value.data;
    },
    async failedTextBatchRetryQuote(intakeId) {
      if (!uuid.safeParse(intakeId).success) throw invalidInput();
      const value = failedTextBatchRetryQuoteSchema.safeParse(
        await request(
          "failed-text-batch-retry?" + new URLSearchParams({ intakeId }),
        ),
      );
      if (!value.success || value.data.intakeId !== intakeId)
        throw new IntakeClientError("INVALID_RESPONSE", true);
      return value.data;
    },
    async retryFailedTextBatch(input) {
      const parsed = retryFailedTextBatchSchema.safeParse(input);
      if (!parsed.success) throw invalidInput();
      return validatedIntakeStatus(
        await request("retry-failed-text-batch", parsed.data),
        input.intakeId,
        options.accountId,
      );
    },
    async stageVisualContinuation(input) {
      if (
        ![input.operationId, input.intakeId, input.expectedRevision].every(
          (value) => uuid.safeParse(value).success,
        ) ||
        !Number.isSafeInteger(input.firstPage) ||
        input.firstPage < 9 ||
        input.firstPage > 2000 ||
        input.images.length < 1 ||
        input.images.length > 8 ||
        input.images.some(
          (image) =>
            !["image/png", "image/jpeg"].includes(image.type) || image.size < 1,
        ) ||
        input.images.reduce((sum, image) => sum + image.size, 0) >
          8 * 1024 * 1024
      )
        throw invalidInput("scan_images");
      const form = new FormData();
      form.set("contractVersion", CONTRACT_VERSION);
      form.set("operationId", input.operationId);
      form.set("intakeId", input.intakeId);
      form.set("expectedRevision", input.expectedRevision);
      form.set("firstPage", String(input.firstPage));
      input.images.forEach((image, index) =>
        form.set(`image${index + 1}`, image),
      );
      return validatedIntakeStatus(
        await request("visual-batch", form, [200], input.signal),
        input.intakeId,
        options.accountId,
      );
    },
    async queue(cursor, limit = 20) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 50)
        throw invalidInput();
      if (cursor !== undefined && (!cursor || cursor.length > 240))
        throw invalidInput();
      // Bound the whole read, including response-body consumption, even if a
      // stalled transport ignores abort. This GET never starts processing.
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new IntakeClientError("NETWORK_ERROR", true));
        }, 15_000);
      });
      let raw: unknown;
      try {
        raw = await Promise.race([
          request(
            "queue?limit=" +
              limit +
              (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
            undefined,
            [200],
            controller.signal,
          ),
          deadline,
        ]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
      const value = uploadQueuePageSchema.safeParse(raw);
      if (
        !value.success ||
        value.data.items.some(
          (item) =>
            item.uploadReceipt &&
            item.uploadReceipt.accountId !== options.accountId,
        ) ||
        new Set(value.data.items.map((item) => item.intakeId)).size !==
          value.data.items.length
      )
        throw invalid();
      return value.data;
    },
    async status(intakeId) {
      if (!uuid.safeParse(intakeId).success) throw invalidInput();
      return validatedIntakeStatus(
        await request("status?intakeId=" + encodeURIComponent(intakeId)),
        intakeId,
        options.accountId,
      );
    },
    async pending(cursor) {
      if (cursor !== undefined && (!cursor || cursor.length > 240))
        throw invalidInput();
      const value = legacyIntakePageSchema.safeParse(
        await request(
          "pending?limit=20" +
            (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
        ),
      );
      if (
        !value.success ||
        new Set(value.data.items.map((item) => item.intakeId)).size !==
          value.data.items.length ||
        (value.data.nextCursor !== null &&
          (!value.data.items.length || value.data.nextCursor === cursor))
      )
        throw invalid();
      return value.data;
    },
    async legacy(cursor) {
      if (cursor !== undefined && (!cursor || cursor.length > 240))
        throw invalidInput();
      const value = legacyIntakePageSchema.safeParse(
        await request(
          "legacy?limit=20" +
            (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
        ),
      );
      if (
        !value.success ||
        new Set(value.data.items.map((item) => item.intakeId)).size !==
          value.data.items.length ||
        (value.data.nextCursor !== null &&
          (!value.data.items.length || value.data.nextCursor === cursor))
      )
        throw invalid();
      return value.data;
    },
    async enqueue(raw) {
      const input = enqueueIntakeSchema.safeParse(raw);
      if (!input.success) throw invalidInput();
      return validatedIntakeStatus(
        await request("enqueue", input.data),
        input.data.intakeId,
        options.accountId,
      );
    },
    async metadata(intakeId) {
      if (!uuid.safeParse(intakeId).success) throw invalidInput();
      const value = intakeMetadataResponseSchema.safeParse(
        await request("metadata?intakeId=" + encodeURIComponent(intakeId)),
      );
      if (!value.success || value.data.item.intakeId !== intakeId)
        throw invalid();
      return value.data.item;
    },
    draft: (input) => operation("draft", input),
    cancel: (input) => operation("cancel", input),
    resume: (input) => operation("resume", input),
    async confirm(input, expectedUploadReceiptId) {
      const parsed = confirmationSchema.safeParse(input);
      if (
        !parsed.success ||
        !uuid.safeParse(expectedUploadReceiptId).success ||
        !draftIsConsistent({
          schemaVersion: CONTRACT_VERSION,
          classification: input.classification,
          tasks: input.tasks,
          warnings: [],
        })
      )
        throw invalidInput();
      const expectedHash = await confirmationHash(parsed.data);
      const value = confirmationReceiptSchema.safeParse(
        await request("confirm", parsed.data, [200, 201]),
      );
      if (
        !value.success ||
        value.data.operationId !== input.operationId ||
        value.data.intakeId !== input.intakeId ||
        value.data.uploadReceiptId !== expectedUploadReceiptId ||
        value.data.requestHash !== expectedHash ||
        value.data.taskIds.length !== input.tasks.length ||
        new Set(value.data.taskIds).size !== value.data.taskIds.length
      )
        throw invalid();
      return value.data;
    },
  };
}

export function canUseIntake(
  principal: TrustedPrincipal | null,
  capability: "own:uploads:write" | "own:intake:confirm",
): boolean {
  return Boolean(
    principal?.kind === "account" &&
    uuid.safeParse(principal.accountId).success &&
    principal.dataOwner === principal.accountId &&
    Array.isArray(principal.capabilities) &&
    principal.capabilities.includes(capability),
  );
}

// A page-memory intent, created only after this page's upload/resume succeeds.
// Reading a stored intake never creates permission to dispatch model work.
export class ForegroundIntakeChain {
  private readonly initial: IntakeStatus;
  private readonly parseAttempt: number;
  private parseSent = false;
  private manualPdfRevision: string | null = null;
  private modelSent = false;
  private halted = false;
  private done = false;
  private queued: {
    input: IntakeOperation;
    attempt: number;
    receipt: NonNullable<IntakeStatus["receipt"]>;
  } | null = null;
  private outstanding: IntakeOperation | null = null;

  constructor(
    status: IntakeStatus,
    private readonly accountId: string,
    private readonly previousReceipt: IntakeStatus["receipt"] = null,
    private readonly newOperationId = () => crypto.randomUUID(),
  ) {
    if (!uuid.safeParse(accountId).success) throw invalidInput();
    this.initial = copy(validatedIntakeStatus(status, undefined, accountId));
    this.parseAttempt = status.attempt + (status.state === "staged" ? 1 : 0);
    if (
      !["staged", "validating", "awaiting_confirmation"].includes(
        status.state,
      ) ||
      status.draft ||
      status.failure ||
      (status.modelJob && status.modelJob.state !== "queued")
    )
      this.halted = true;
  }

  get pending(): IntakeOperation | null {
    return this.outstanding ? copy(this.outstanding) : null;
  }
  get complete(): boolean {
    return this.done;
  }
  stop(): void {
    this.halted = true;
  }
  reject(error: IntakeClientError): void {
    // A 503 can arrive after a committed operation lost its response. Its exact
    // phase remains sent; only a matching GET may establish the next phase.
    if (
      [401, 403, 404, 409, 422].includes(error.status ?? 0) ||
      !["NETWORK_ERROR", "INVALID_RESPONSE", "UNAVAILABLE"].includes(error.code)
    )
      this.stop();
  }
  private sameOriginal(
    left: NonNullable<IntakeStatus["receipt"]>,
    right: NonNullable<IntakeStatus["receipt"]>,
  ): boolean {
    return (
      left.originalId === right.originalId &&
      left.accountId === right.accountId &&
      left.intakeId === right.intakeId &&
      left.serverSha256 === right.serverSha256 &&
      left.byteLength === right.byteLength
    );
  }
  observe(value: IntakeStatus): void {
    const status = validatedIntakeStatus(
      value,
      this.initial.intakeId,
      this.accountId,
    );
    if (this.halted || this.done) return;
    if (
      status.failure ||
      ["failed", "cancelled", "reclaim_pending", "reclaimed"].includes(
        status.state,
      ) ||
      status.modelJob?.state === "unknown"
    ) {
      this.stop();
      return;
    }
    const job = status.modelJob;
    if (
      !this.queued &&
      (this.parseSent || this.initial.modelJob?.state === "queued") &&
      status.state === "awaiting_confirmation" &&
      job?.state === "queued"
    ) {
      if (
        !status.receipt ||
        status.draft ||
        status.attempt !== this.parseAttempt ||
        job.attempt !== status.attempt ||
        job.revision !== status.revision ||
        job.intent ||
        (this.previousReceipt &&
          !this.sameOriginal(this.previousReceipt, status.receipt))
      ) {
        this.stop();
        throw invalid();
      }
      this.queued = {
        input: {
          contractVersion: CONTRACT_VERSION,
          operationId: job.operationId,
          intakeId: status.intakeId,
          expectedRevision: status.revision,
        },
        attempt: status.attempt,
        receipt: copy(status.receipt),
      };
      this.outstanding = null;
    }
    if (this.queued && this.modelSent && job?.state === "complete") {
      if (
        status.state !== "awaiting_confirmation" ||
        !status.receipt ||
        !this.sameOriginal(this.queued.receipt, status.receipt) ||
        status.receipt.receiptId !== this.queued.receipt.receiptId ||
        job.operationId !== this.queued.input.operationId ||
        job.attempt !== this.queued.attempt + 1 ||
        status.attempt !== job.attempt ||
        job.revision !== status.revision ||
        job.intent ||
        !status.draft
      ) {
        this.stop();
        throw invalid();
      }
      this.done = true;
      this.outstanding = null;
    }
  }
  take(status: IntakeStatus): IntakeOperation | null {
    this.observe(status);
    if (this.halted || this.done) return null;
    if (
      !this.parseSent &&
      !this.queued &&
      ["staged", "validating"].includes(this.initial.state) &&
      status.state === this.initial.state &&
      status.revision === this.initial.revision &&
      status.attempt === this.initial.attempt &&
      !status.modelJob
    ) {
      this.parseSent = true;
      this.outstanding = {
        contractVersion: CONTRACT_VERSION,
        operationId: this.newOperationId(),
        intakeId: status.intakeId,
        expectedRevision: status.revision,
      };
      return copy(this.outstanding);
    }
    if (
      this.parseSent &&
      !this.queued &&
      status.state === "parsing" &&
      (status.manualPdfPreparation?.ready === true ||
        status.parseProgress?.ready === true) &&
      status.attempt === this.parseAttempt &&
      !status.modelJob &&
      status.revision !== this.manualPdfRevision
    ) {
      this.manualPdfRevision = status.revision;
      this.outstanding = {
        contractVersion: CONTRACT_VERSION,
        operationId: this.newOperationId(),
        intakeId: status.intakeId,
        expectedRevision: status.revision,
      };
      return copy(this.outstanding);
    }
    if (
      this.queued &&
      !this.modelSent &&
      status.state === "awaiting_confirmation" &&
      status.modelJob?.state === "queued" &&
      status.modelJob.operationId === this.queued.input.operationId &&
      status.revision === this.queued.input.expectedRevision &&
      status.attempt === this.queued.attempt &&
      status.receipt?.receiptId === this.queued.receipt.receiptId &&
      this.sameOriginal(this.queued.receipt, status.receipt)
    ) {
      this.modelSent = true;
      this.outstanding = copy(this.queued.input);
      return copy(this.outstanding);
    }
    return null;
  }
}

const blankDraft = (): AiDraft => ({
  schemaVersion: CONTRACT_VERSION,
  classification: {
    courseId: null,
    academicYear: null,
    term: null,
    officialWeek: null,
    materialType: "other",
    title: "",
    confidence: "low",
    evidence: [],
  },
  tasks: [],
  warnings: [],
});

// Private in-memory state only. A controller may retain this instance across
// navigation, but raw files, drafts and operation bodies must not be persisted
// into URLs, browser storage or telemetry.
export class IntakeSession {
  current: IntakeStatus | null = null;
  editedDraft: AiDraft | null = null;
  receipt: ConfirmationReceipt | null = null;
  error: IntakeClientError | null = null;
  private pending: Confirmation | null = null;
  private pendingReceiptId: string | null = null;
  private draftRevision: string | null = null;
  private evidenceBaseline: AiDraft | null = null;
  private selected = new Set<string>();
  private conflicted = false;
  private confirming = false;
  private retained: AiDraft | null = null;
  private retainedDirty = false;
  private draftAttempt: number | null = null;
  constructor(
    public client: IntakeClient,
    private readonly options: {
      courses: readonly CourseIdentity[];
      accountId?: string;
      fallbackFilename?: string;
      newOperationId?: () => string;
    },
  ) {}
  updateInputs(client: IntakeClient, courses: readonly CourseIdentity[]): void {
    this.client = client;
    this.options.courses = courses;
  }
  get pendingConfirmation(): Confirmation | null {
    return this.pending ? copy(this.pending) : null;
  }
  get hasConflict(): boolean {
    return this.conflicted;
  }
  get retainedEdits(): AiDraft | null {
    return this.retained ? copy(this.retained) : null;
  }
  private get editorChanged(): boolean {
    return Boolean(
      this.editedDraft &&
      (JSON.stringify(this.editedDraft) !==
        JSON.stringify(this.evidenceBaseline) ||
        this.selected.size > 0),
    );
  }
  get hasUnsavedEdits(): boolean {
    return this.retainedDirty || this.editorChanged;
  }
  private resetEditor(status: IntakeStatus) {
    if (this.editedDraft) {
      this.retainedDirty ||= this.editorChanged;
      this.retained = copy(this.editedDraft);
    }
    this.editedDraft = copy(status.draft?.value ?? blankDraft());
    const filename = this.options.fallbackFilename;
    if (
      !status.draft &&
      status.document?.sourceUnit === "slide" &&
      filename &&
      /\.pptx$/i.test(filename)
    ) {
      this.editedDraft.classification.title = filename
        .replace(/\.pptx$/i, "")
        .trim()
        .slice(0, 200);
    }
    this.evidenceBaseline = copy(this.editedDraft);
    this.draftRevision = status.draft?.revision ?? status.revision;
    this.draftAttempt = status.attempt;
    this.selected.clear();
  }
  isSelected(taskId: string): boolean {
    return this.selected.has(taskId);
  }
  applyStatus(value: IntakeStatus): void {
    const status = validatedIntakeStatus(
      value,
      this.current?.intakeId,
      this.options.accountId,
    );
    const before = this.current;
    // Old servers omit the negotiated fact. Do not erase a definite rejection
    // for the same intake and retention deadline with an older-format read.
    if (
      before?.retentionExpired === true &&
      status.retentionExpired === undefined &&
      before.intakeId === status.intakeId &&
      before.retentionUntil === status.retentionUntil
    )
      status.retentionExpired = true;
    this.current = status;
    if (
      !this.pending &&
      this.editedDraft &&
      (status.state !== "awaiting_confirmation" ||
        (before && status.attempt !== before.attempt) ||
        (status.draft && status.draft.revision !== this.draftRevision))
    ) {
      this.retainedDirty ||= this.editorChanged;
      this.retained = copy(this.editedDraft);
      this.editedDraft = null;
      this.evidenceBaseline = null;
      this.draftRevision = null;
      this.draftAttempt = null;
      this.selected.clear();
    }
    if (
      !this.editedDraft &&
      status.state === "awaiting_confirmation" &&
      !["queued", "running", "unknown"].includes(status.modelJob?.state ?? "")
    ) {
      this.resetEditor(status);
    }
    // A committed status could belong to another operation. Only confirm()
    // validates the matching operation/hash/upload receipt and marks success.
  }
  async load(intakeId: string): Promise<IntakeStatus> {
    const before = this.current;
    const status = await this.client.status(intakeId);
    // A poll started before cancel/resume must not overwrite its newer status.
    if (this.current !== before) return this.current ?? status;
    this.applyStatus(status);
    return status;
  }
  setEditedDraft(draft: AiDraft): void {
    if (this.pending) throw new IntakeClientError("UNAVAILABLE");
    if (!this.editedDraft || !this.evidenceBaseline) throw invalidInput();
    const parsed = editSchema.safeParse(draft);
    if (!parsed.success) throw invalidInput();
    const course = this.options.courses.find(
      (candidate) => candidate.courseId === draft.classification.courseId,
    );
    if (
      (draft.classification.courseId && !course) ||
      (course &&
        draft.classification.academicYear &&
        draft.classification.academicYear !== course.academicYear) ||
      (course &&
        draft.classification.term &&
        draft.classification.term !== course.term) ||
      (draft.classification.academicYear &&
        /^\d{4}-\d{4}$/.test(draft.classification.academicYear) &&
        Number(draft.classification.academicYear.slice(5)) !==
          Number(draft.classification.academicYear.slice(0, 4)) + 1)
    )
      throw invalidInput();
    const evidence = (value: unknown) => JSON.stringify(value);
    if (
      draft.schemaVersion !== CONTRACT_VERSION ||
      evidence(draft.classification.evidence) !==
        evidence(this.evidenceBaseline.classification.evidence) ||
      draft.tasks.some((task) => {
        const original = this.evidenceBaseline!.tasks.find(
          (candidate) => candidate.draftTaskId === task.draftTaskId,
        );
        return (
          !original || evidence(task.evidence) !== evidence(original.evidence)
        );
      }) ||
      new Set(draft.tasks.map((task) => task.draftTaskId)).size !==
        draft.tasks.length
    )
      throw invalidInput();
    this.editedDraft = copy(draft);
  }
  selectTask(taskId: string, selected: boolean): void {
    if (
      this.pending ||
      !this.editedDraft?.tasks.some((task) => task.draftTaskId === taskId)
    )
      throw invalidInput();
    if (selected) this.selected.add(taskId);
    else this.selected.delete(taskId);
  }
  discardPendingConfirmation(): void {
    if (!this.conflicted) throw new IntakeClientError("UNAVAILABLE");
    const status = this.current;
    if (!status || status.state !== "awaiting_confirmation")
      throw new IntakeClientError("UNAVAILABLE");
    this.pending = null;
    this.pendingReceiptId = null;
    this.conflicted = false;
    this.error = null;
    const fresh = status.draft?.value ?? blankDraft();
    const sameEvidence =
      JSON.stringify(this.evidenceBaseline?.classification.evidence) ===
        JSON.stringify(fresh.classification.evidence) &&
      JSON.stringify(
        this.evidenceBaseline?.tasks.map((task) => ({
          id: task.draftTaskId,
          evidence: task.evidence,
        })),
      ) ===
        JSON.stringify(
          fresh.tasks.map((task) => ({
            id: task.draftTaskId,
            evidence: task.evidence,
          })),
        );
    // This explicit conflict action can keep edits only against the identical
    // source/task identity set. Otherwise retain a separate copy and rebuild.
    if (
      sameEvidence &&
      this.editedDraft &&
      this.draftAttempt === status.attempt
    ) {
      this.retainedDirty ||= this.editorChanged;
      this.retained = copy(this.editedDraft);
      this.evidenceBaseline = copy(fresh);
      this.draftRevision = status.draft?.revision ?? status.revision;
    } else this.resetEditor(status);
  }
  async confirm(): Promise<ConfirmationReceipt> {
    if (this.confirming) throw new IntakeClientError("UNAVAILABLE");
    if (this.receipt) return copy(this.receipt);
    const recoveringExisting = Boolean(this.pending);
    const status = this.current;
    if (!this.pending) {
      if (
        !status ||
        status.state !== "awaiting_confirmation" ||
        ["queued", "running", "unknown"].includes(
          status.modelJob?.state ?? "",
        ) ||
        !status.receipt ||
        !this.editedDraft ||
        !this.draftRevision
      )
        throw invalidInput();
      const draft = aiDraftSchema.safeParse({
        ...this.editedDraft,
        tasks: this.editedDraft.tasks.filter((task) =>
          this.selected.has(task.draftTaskId),
        ),
      });
      if (
        !draft.success ||
        !draftIsConsistent(draft.data) ||
        !draft.data.classification.courseId ||
        !draft.data.classification.academicYear ||
        !draft.data.classification.term ||
        !this.options.courses.some(
          (course) =>
            course.courseId === draft.data.classification.courseId &&
            course.academicYear === draft.data.classification.academicYear &&
            course.term === draft.data.classification.term,
        )
      )
        throw invalidInput();
      const tasks = draft.data.tasks;
      const input = confirmationSchema.safeParse({
        contractVersion: CONTRACT_VERSION,
        operationId: this.options.newOperationId?.() ?? crypto.randomUUID(),
        expectedRevision: status.revision,
        intakeId: status.intakeId,
        draftRevision: this.draftRevision,
        classification: draft.data.classification,
        tasks,
      });
      if (!input.success) throw invalidInput();
      this.pending = copy(input.data);
      this.pendingReceiptId = status.receipt.receiptId;
    }
    this.confirming = true;
    try {
      const receipt = await this.client.confirm(
        copy(this.pending),
        this.pendingReceiptId!,
      );
      this.receipt = copy(receipt);
      this.pending = null;
      this.pendingReceiptId = null;
      this.error = null;
      return receipt;
    } catch (error) {
      this.error = error instanceof IntakeClientError ? error : invalid();
      // A validated 422 rejects this input before confirmation commits. Keep
      // the private editor, but allow correction with a fresh operation. Unknown
      // replies still retain the exact request for receipt recovery.
      if (
        this.error.code === "INVALID_INPUT" &&
        this.error.status === 422 &&
        !this.error.retryable
      ) {
        this.pending = null;
        this.pendingReceiptId = null;
      }
      // The first definite expiration rejection cannot have committed this
      // request. A replay after an uncertain earlier dispatch is different:
      // that earlier request may still commit, so retain its operation ID.
      if (
        !recoveringExisting &&
        this.error.code === "RECLAIMED" &&
        this.error.status === 409 &&
        !this.error.retryable
      ) {
        this.pending = null;
        this.pendingReceiptId = null;
        if (this.current)
          this.current = { ...this.current, retentionExpired: true };
      }
      this.conflicted =
        this.error.status === 409 &&
        ["REVISION_CONFLICT", "IDEMPOTENCY_CONFLICT"].includes(this.error.code);
      throw this.error;
    } finally {
      this.confirming = false;
    }
  }
}
