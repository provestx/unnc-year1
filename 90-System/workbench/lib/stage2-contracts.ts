import { z } from "zod";

// Shared Stage 2 boundary. Not registered in production; ownership: integrator.
export const CONTRACT_VERSION = "unnc-stage2-v1" as const;
// Additive revision: existing v1 PDF requests remain valid.
export const CONTRACT_REVISION = 8 as const;
// Single parse window the Worker actually supports; client freeze waits use
// this bound plus any live workDeadline, not GET 200 as progress.
export const INTAKE_PARSE_TIMEOUT_MS = 120_000;
export const UPLOAD_MEDIA_TYPES = [
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "image/png",
  "image/jpeg",
] as const;
export const uploadMediaSchema = z.enum(UPLOAD_MEDIA_TYPES);
export type UploadMediaType = z.infer<typeof uploadMediaSchema>;
export const sourceUnitSchema = z.enum(["page", "slide", "document", "image"]);
export type SourceUnit = z.infer<typeof sourceUnitSchema>;
export const intakeDocumentSchema = z
  .object({
    mediaType: uploadMediaSchema,
    sourceUnit: sourceUnitSchema,
    unitCount: z.number().int().min(1).max(2000).nullable(),
    visualPageCount: z.number().int().min(1).max(8).optional(),
  })
  .strict()
  .superRefine((value, context) => {
    const expected =
      value.mediaType === "application/pdf"
        ? "page"
        : value.mediaType === UPLOAD_MEDIA_TYPES[1]
          ? "slide"
          : value.mediaType === UPLOAD_MEDIA_TYPES[2]
            ? "document"
            : "image";
    if (
      value.sourceUnit !== expected ||
      (value.visualPageCount !== undefined &&
        (expected !== "page" ||
          value.visualPageCount !== Math.min(value.unitCount ?? 0, 8))) ||
      ((expected === "document" || expected === "image") &&
        value.unitCount !== null &&
        value.unitCount !== 1)
    )
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Source units must match the verified format",
      });
  });
export type IntakeDocument = z.infer<typeof intakeDocumentSchema>;
export const uuid = z.string().uuid();
export const uploadAutoProcessSchema = z
  .object({
    courseId: uuid,
    generateExercises: z.boolean(),
    extractText: z.literal(true).optional(),
    reviewBeforeArchive: z.literal(true).optional(),
  })
  .strict()
  .refine((v) => !(v.extractText && v.generateExercises));
export type UploadAutoProcessInput = z.infer<typeof uploadAutoProcessSchema>;
export const uploadQueueQuerySchema = z
  .object({
    cursor: z.string().min(1).max(240).optional(),
    limit: z.number().int().min(1).max(50).optional(),
  })
  .strict();
export const intakeReviewReasonSchema = z.enum([
  "CONFIDENCE_MEDIUM",
  "CONFIDENCE_LOW",
  "MODEL_NOTES",
  "SOURCE_EVIDENCE",
  "COURSE_CONFLICT",
  "COURSE_DETAILS_CHANGED",
  "YEAR_CONFLICT",
  "TERM_CONFLICT",
  "TASK_SELECTION",
]);
export type IntakeReviewReason = z.infer<typeof intakeReviewReasonSchema>;
export const intakeFailureDiagnosticSchema = z.enum([
  "source_characters",
  "request_bytes",
  "parsed_characters",
  "parser_limit",
  "parser_rejected",
  "parser_timeout",
  "parser_range",
  "parser_render",
  "parser_engine",
  "model_slots_busy",
  "model_window_closed",
  "model_not_sent",
  "recall_empty_settled",
  "source_unavailable",
  "persist_payload",
  "derived_image_budget",
]);
export const intakeCoverageSchema = z
  .object({
    totalPages: z.number().int().min(1).max(2000),
    textLayerEmptyPages: z.number().int().min(0).max(2000).nullable(),
    visualPagesProvided: z.number().int().min(1).max(8).nullable(),
  })
  .strict();
export const uploadQueueItemSchema = z
  .object({
    intakeId: uuid,
    cancelRevision: z.string().min(1).max(120).optional(),
    uploadReceipt: z
      .object({ accountId: uuid, operationId: uuid })
      .strict()
      .optional(),
    filename: z.string().min(1).max(200),
    courseId: uuid,
    courseName: z.string().min(1).max(200),
    uploadedAt: z.string().datetime({ offset: true }),
    updatedAt: z.string().datetime({ offset: true }),
    generateExercises: z.boolean(),
    state: z.enum([
      "queued",
      "processing",
      "archived",
      "deleted",
      "cancelled",
      "needs_review",
      "failed",
      "unknown",
      "paused",
    ]),
    stage: z.enum(["parse", "recognize", "archive"]).nullable(),
    errorCode: z
      .string()
      .regex(/^[A-Z][A-Z0-9_]{0,79}$/)
      .nullable(),
    materialVersionId: uuid.nullable(),
    reviewRequired: z.boolean(),
    reviewReasons: z.array(intakeReviewReasonSchema).max(8).optional(),
    reviewWarningCount: z.number().int().min(0).max(20).optional(),
    coverage: intakeCoverageSchema.optional(),
    parseProgress: z
      .object({
        parsedPages: z.number().int().min(0).max(2000),
        totalPages: z.number().int().min(1).max(2000),
      })
      .strict()
      .optional(),
    recognitionProgress: z
      .object({
        kind: z.enum(["visual", "text"]),
        completed: z.number().int().min(0).max(2000),
        total: z.number().int().min(1).max(2000),
      })
      .strict()
      .refine(({ completed, total }) => completed <= total)
      .optional(),
    visualProgress: z
      .object({
        preparedPages: z.number().int().min(0).max(2000),
        totalPages: z.number().int().min(1).max(2000),
      })
      .strict()
      .optional(),
    failureDiagnostic: intakeFailureDiagnosticSchema.optional(),
    questionGeneration: z
      .object({
        state: z.enum(["queued", "running", "complete", "failed", "unknown"]),
        questionCount: z.number().int().min(1).max(20).optional(),
        errorCode: z
          .string()
          .regex(/^[A-Z][A-Z0-9_]{0,79}$/)
          .nullable()
          .optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type UploadQueueItem = z.infer<typeof uploadQueueItemSchema>;
export const uploadQueuePageSchema = z
  .object({
    contractVersion: z.literal(CONTRACT_VERSION),
    items: z.array(uploadQueueItemSchema).max(50),
    nextCursor: z.string().min(1).max(240).nullable(),
  })
  .strict();
export type UploadQueuePage = z.infer<typeof uploadQueuePageSchema>;
export const modelJobSchema = z
  .object({
    operationId: uuid,
    state: z.enum([
      "queued",
      "running",
      "complete",
      "failed",
      "unknown",
      "cancelled",
    ]),
    revision: z.string().min(1).max(120),
    attempt: z.number().int().min(0).max(1000000),
    intent: z.literal("recall_questions").optional(),
  })
  .strict();
const workReference = {
  intakeId: uuid,
  revision: z.string().min(1).max(120),
  attempt: z.number().int().min(0).max(1000000),
};
export const stage2WorkJobSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("parse"), ...workReference }).strict(),
  z
    .object({ kind: z.literal("draft"), ...workReference, operationId: uuid })
    .strict(),
]);
export type Stage2WorkJob = z.infer<typeof stage2WorkJobSchema>;
export const taskIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,120}$/);
export const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
export const visualProgressSchema = z
  .object({
    contractVersion: z.literal(CONTRACT_VERSION),
    intakeId: uuid,
    revision: uuid,
    uploadOperationId: uuid,
    originalSha256: sha256,
    state: z.enum([
      "staged",
      "parsing",
      "collecting",
      "ready",
      "unneeded",
      "failed",
    ]),
    stagedThrough: z.number().int().min(0).max(2000),
    parsedPages: z.number().int().min(0).max(2000).optional(),
    totalPages: z.number().int().min(1).max(2000).nullable(),
    resumable: z.boolean(),
    workDeadline: z.string().datetime({ offset: true }).optional(),
  })
  .strict();
export const failedTextBatchRetryQuoteSchema = z
  .object({
    contractVersion: z.literal(CONTRACT_VERSION),
    intakeId: uuid,
    revision: uuid,
    eligible: z.boolean(),
    captureRecoverable: z.boolean(),
    resumeKind: z.enum(["capture", "settled", "not_sent"]).nullable(),
    batchIndex: z.number().int().min(0).max(4999).nullable(),
    failedOperationId: uuid.nullable(),
    failedAttemptId: uuid.nullable(),
    parentOperationId: uuid.nullable(),
    fingerprint: sha256.nullable(),
    failurePhase: z.literal("response_validation").nullable(),
    validationStage: z
      .enum([
        "outer_json",
        "usage",
        "settlement",
        "envelope",
        "inner_json",
        "business",
        "output_bound",
      ])
      .nullable(),
    reason: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,79}$/)
      .nullable(),
    finishReason: z
      .enum(["stop", "length", "content_filter", "tool_calls", "other"])
      .nullable(),
    contentChars: z.number().int().min(0).max(1_000_000).nullable(),
    completionTokens: z.number().int().min(0).max(1_000_000).nullable(),
    refusal: z.enum(["not_eligible", "running", "unknown_billing"]).nullable(),
  })
  .strict();
export const regenerateQuestionsSchema = z
  .object({
    contractVersion: z.literal(CONTRACT_VERSION),
    operationId: uuid,
    materialVersionId: uuid,
  })
  .strict();
export const archivedOcrProgressSchema = z
  .object({
    revisionId: uuid,
    operationId: uuid,
    materialVersionId: uuid,
    state: z.enum([
      "preparing",
      "queued",
      "running",
      "unknown",
      "failed",
      "complete",
    ]),
    pageCount: z.number().int().min(1).max(2000),
    stagedPages: z.number().int().min(0).max(2000),
    resumable: z.boolean(),
    hasQuestions: z.boolean().optional(),
  })
  .strict();
export type ArchivedOcrProgress = z.infer<typeof archivedOcrProgressSchema>;
export const pdfAnnotationsSchema = z
  .object({
    version: z.literal(1),
    entries: z
      .array(
        z
          .object({
            page: z.number().int().min(1).max(2000),
            text: z.string().min(1).max(4000),
          })
          .strict(),
      )
      .max(200),
    handwritingPages: z.array(z.number().int().min(1).max(2000)).max(2000),
    partial: z.boolean(),
  })
  .strict()
  .refine(
    (value) =>
      value.entries.reduce((total, item) => total + item.text.length, 0) <=
        50000 &&
      value.handwritingPages.every(
        (page, index) =>
          index === 0 || page > value.handwritingPages[index - 1],
      ),
  );
const revision = z.string().min(1).max(120);
const shortText = z.string().min(1).max(200);
const timestamp = z.string().datetime({ offset: true });
export const usernameInput = z.string().regex(/^[A-Za-z0-9_]{5,15}$/);
export const capabilities = [
  "own:tasks:write",
  "own:uploads:write",
  "own:intake:confirm",
  "own:learning:read",
  "own:learning:write",
  "own:learning:grade",
  "business:manage",
  "business:body:read",
  "platform:admins:assign",
] as const;
export type Capability = (typeof capabilities)[number];
export type AccountId = string; // UUID, validated at every server boundary.
export type DataOwner = AccountId | "legacy:admin";
export type LegacyOwnerPrincipal = {
  kind: "legacy_admin";
  accountId: null;
  dataOwner: "legacy:admin";
  username: "Provest";
  role: "platform_owner";
  capabilities: readonly Capability[];
  grantRevision: string;
};
export function isLegacyOwnerPrincipal(
  value: TrustedPrincipal,
): value is LegacyOwnerPrincipal {
  return value.kind === "legacy_admin" && value.role === "platform_owner";
}
export type TrustedPrincipal =
  | LegacyOwnerPrincipal
  | {
      kind: "account";
      accountId: AccountId;
      dataOwner: AccountId;
      username: string; // Case-preserving display from trusted profile.
      role: "user" | "administrator" | "platform_owner";
      capabilities: readonly Capability[];
      grantRevision: string;
    }
  | {
      kind: "legacy_admin";
      accountId: null;
      dataOwner: "legacy:admin";
      username: "admin";
      role: "legacy_admin";
      capabilities: readonly [];
      grantRevision: null;
    }
  | {
      kind: "preview";
      accountId: null;
      dataOwner: null;
      username: "preview";
      role: "preview";
      capabilities: readonly [];
      grantRevision: null;
    };

export type RouteSpec = {
  method: "GET" | "POST";
  path: string;
  module: "A" | "B";
  capability: Capability | "authenticated";
  scope: "self" | "exact-version" | "audited-business" | "platform";
};
// Exact method+path matching. Unknown routes and other methods fail closed.
export const STAGE2_ROUTES: readonly RouteSpec[] = [
  {
    method: "GET",
    path: "/api/local/v2/exams",
    module: "B",
    capability: "own:learning:read",
    scope: "self",
  },
  {
    method: "POST",
    path: "/api/local/v2/exams",
    module: "B",
    capability: "own:learning:grade",
    scope: "self",
  },
  ...["lifecycle", "trash"].map((name) => ({
    method: "GET" as const,
    path: "/api/local/v2/materials/" + name,
    module: "B" as const,
    capability: "authenticated" as const,
    scope: "self" as const,
  })),
  ...["withdraw", "restore"].map((name) => ({
    method: "POST" as const,
    path: "/api/local/v2/materials/" + name,
    module: "B" as const,
    capability: "own:uploads:write" as const,
    scope: "self" as const,
  })),
  {
    method: "GET",
    path: "/api/local/v2/materials/mine",
    module: "B",
    capability: "authenticated",
    scope: "self",
  },
  ...[
    "session",
    "followup-context",
    "history",
    "followups",
    "monitor",
    "dashboard",
    "review-task",
    "review-attempt",
    "operation-receipt",
    "grade-report",
    "followup-check",
    "review-target",
    "review-result",
    "review-results",
    "review-arrangement-receipt",
    "calendar",
    "calendar-provenance",
    "task-deadlines",
    "review-plan",
    "review-preferences",
    "tutorial-completion",
  ].map((name) => ({
    method: "GET" as const,
    path: "/api/local/v2/learning/" + name,
    module: "B" as const,
    capability: "own:learning:read" as const,
    scope: "self" as const,
  })),
  {
    method: "POST",
    path: "/api/local/v2/learning/tutorial-completion",
    module: "B",
    capability: "own:learning:write",
    scope: "self",
  },
  {
    method: "POST",
    path: "/api/local/v2/learning/review-preferences",
    module: "B",
    capability: "own:learning:write",
    scope: "self",
  },
  {
    method: "POST",
    path: "/api/local/v2/learning/schedule-review",
    module: "B",
    capability: "own:tasks:write",
    scope: "self",
  },
  {
    method: "POST",
    path: "/api/local/v2/learning/arrange-review",
    module: "B",
    capability: "own:tasks:write",
    scope: "self",
  },
  ...[
    "open",
    "answer",
    "cancel",
    "archive",
    "restore",
    "pause",
    "end",
    "resume",
  ].map((name) => ({
    method: "POST" as const,
    path: "/api/local/v2/learning/" + name,
    module: "B" as const,
    capability: "own:learning:write" as const,
    scope: "self" as const,
  })),
  {
    method: "POST",
    path: "/api/local/v2/learning/grade",
    module: "B",
    capability: "own:learning:grade",
    scope: "self",
  },
  {
    method: "POST",
    path: "/api/local/v2/learning/recover-grade",
    module: "B",
    capability: "own:learning:grade",
    scope: "self",
  },
  {
    method: "GET",
    path: "/api/local/v2/materials/preview",
    module: "B",
    capability: "authenticated",
    scope: "exact-version",
  },
  {
    method: "GET",
    path: "/api/local/v2/admins/target",
    module: "A",
    capability: "platform:admins:assign",
    scope: "platform",
  },
  {
    method: "GET",
    path: "/api/local/v2/me",
    module: "A",
    capability: "authenticated",
    scope: "self",
  },
  {
    method: "GET",
    path: "/api/local/v2/model-status",
    module: "A",
    capability: "authenticated",
    scope: "self",
  },
  {
    method: "POST",
    path: "/api/local/v2/admins/deactivate",
    module: "A",
    capability: "platform:admins:assign",
    scope: "platform",
  },
  {
    method: "POST",
    path: "/api/local/v2/admins/assign",
    module: "A",
    capability: "platform:admins:assign",
    scope: "platform",
  },
  {
    method: "POST",
    path: "/api/local/v2/admin/body",
    module: "A",
    capability: "business:body:read",
    scope: "audited-business",
  },
  {
    method: "GET",
    path: "/api/local/v2/admin/body-target",
    module: "A",
    capability: "business:body:read",
    scope: "audited-business",
  },
  {
    method: "GET",
    path: "/api/local/v2/admin/body-resources",
    module: "A",
    capability: "business:body:read",
    scope: "audited-business",
  },
  {
    method: "POST",
    path: "/api/local/v2/tasks/save",
    module: "A",
    capability: "own:tasks:write",
    scope: "self",
  },
  {
    method: "GET",
    path: "/api/local/v2/courses",
    module: "B",
    capability: "authenticated",
    scope: "self",
  },
  {
    method: "POST",
    path: "/api/local/v2/courses",
    module: "B",
    capability: "own:uploads:write",
    scope: "self",
  },
  {
    method: "GET",
    path: "/api/local/v2/course-preferences",
    module: "B",
    capability: "authenticated",
    scope: "self",
  },
  {
    method: "POST",
    path: "/api/local/v2/course-preferences",
    module: "B",
    capability: "own:uploads:write",
    scope: "self",
  },
  {
    method: "POST",
    path: "/api/local/v2/intake/upload",
    module: "B",
    capability: "own:uploads:write",
    scope: "self",
  },
  ...(
    [
      "large-start",
      "large-part",
      "large-finish",
      "large-restart",
      "large-publish",
    ] as const
  ).map((name): RouteSpec => ({
    method: "POST",
    path: `/api/local/v2/intake/${name}`,
    module: "B",
    capability: "own:uploads:write",
    scope: "self",
  })),
  {
    method: "GET",
    path: "/api/local/v2/intake/large-status",
    module: "B",
    capability: "own:uploads:write",
    scope: "self",
  },
  {
    method: "GET",
    path: "/api/local/v2/intake/visual-progress",
    module: "B",
    capability: "own:uploads:write",
    scope: "self",
  },
  {
    method: "GET",
    path: "/api/local/v2/intake/failed-text-batch-retry",
    module: "B",
    capability: "own:uploads:write",
    scope: "self",
  },
  {
    method: "POST",
    path: "/api/local/v2/intake/retry-failed-text-batch",
    module: "B",
    capability: "own:uploads:write",
    scope: "self",
  },
  {
    method: "GET",
    path: "/api/local/v2/intake/pdf-annotations",
    module: "B",
    capability: "own:uploads:write",
    scope: "self",
  },
  {
    method: "POST",
    path: "/api/local/v2/intake/visual-resume",
    module: "B",
    capability: "own:uploads:write",
    scope: "self",
  },
  {
    method: "POST",
    path: "/api/local/v2/intake/visual-batch",
    module: "B",
    capability: "own:uploads:write",
    scope: "self",
  },
  {
    method: "POST",
    path: "/api/local/v2/intake/visual-reclassify",
    module: "B",
    capability: "own:uploads:write",
    scope: "self",
  },
  {
    method: "GET",
    path: "/api/local/v2/intake/status",
    module: "B",
    capability: "authenticated",
    scope: "self",
  },
  {
    method: "GET",
    path: "/api/local/v2/intake/queue",
    module: "B",
    capability: "authenticated",
    scope: "self",
  },
  ...["legacy", "metadata", "pending", "review"].map((name) => ({
    method: "GET" as const,
    path: "/api/local/v2/intake/" + name,
    module: "B" as const,
    capability: "authenticated" as const,
    scope: "self" as const,
  })),
  {
    method: "POST",
    path: "/api/local/v2/intake/draft",
    module: "B",
    capability: "own:uploads:write",
    scope: "self",
  },
  {
    method: "POST",
    path: "/api/local/v2/intake/confirm",
    module: "B",
    capability: "own:intake:confirm",
    scope: "self",
  },
  {
    method: "POST",
    path: "/api/local/v2/intake/cancel",
    module: "B",
    capability: "own:uploads:write",
    scope: "self",
  },
  {
    method: "POST",
    path: "/api/local/v2/intake/resume",
    module: "B",
    capability: "own:uploads:write",
    scope: "self",
  },
  {
    method: "POST",
    path: "/api/local/v2/intake/enqueue",
    module: "B",
    capability: "own:uploads:write",
    scope: "self",
  },
  {
    method: "GET",
    path: "/api/local/v2/materials/name",
    module: "B",
    capability: "authenticated",
    scope: "self",
  },
  {
    method: "POST",
    path: "/api/local/v2/materials/name",
    module: "B",
    capability: "own:uploads:write",
    scope: "self",
  },
  {
    method: "GET",
    path: "/api/local/v2/materials/original",
    module: "B",
    capability: "authenticated",
    scope: "self",
  },
  {
    method: "GET",
    path: "/api/local/v2/materials/initial-questions",
    module: "B",
    capability: "authenticated",
    scope: "exact-version",
  },
  {
    method: "GET",
    path: "/api/local/v2/materials/regenerate-questions",
    module: "B",
    capability: "own:uploads:write",
    scope: "self",
  },
  {
    method: "GET",
    path: "/api/local/v2/materials/archived-ocr",
    module: "B",
    capability: "own:uploads:write",
    scope: "self",
  },
  {
    method: "POST",
    path: "/api/local/v2/materials/archived-ocr",
    module: "B",
    capability: "own:uploads:write",
    scope: "self",
  },
  {
    method: "POST",
    path: "/api/local/v2/materials/archived-ocr-page",
    module: "B",
    capability: "own:uploads:write",
    scope: "self",
  },
  {
    method: "POST",
    path: "/api/local/v2/materials/archived-ocr-advance",
    module: "B",
    capability: "own:uploads:write",
    scope: "self",
  },
  {
    method: "GET",
    path: "/api/local/v2/materials/pdf-annotations",
    module: "B",
    capability: "own:uploads:write",
    scope: "self",
  },
  {
    method: "POST",
    path: "/api/local/v2/materials/regenerate-questions",
    module: "B",
    capability: "own:uploads:write",
    scope: "self",
  },
];

export const sourceEvidence = z
  .object({
    page: z.number().int().min(1).max(2000),
    excerpt: z.string().min(1).max(500),
    unit: sourceUnitSchema.optional(), // Legacy missing unit means PDF page only.
  })
  .strict();
// Recall excerpts can be longer while classification and task evidence retain
// their original limit. Downstream sourceText permits up to 4000 characters.
export const recallSourceEvidence = sourceEvidence.extend({
  excerpt: z.string().min(1).max(2000),
});
export const classificationSchema = z
  .object({
    courseId: uuid.nullable(),
    courseSuggestion: z
      .object({
        name: shortText,
        code: z
          .string()
          .max(40)
          .regex(/^[A-Za-z0-9]*$/)
          .optional(),
      })
      .strict()
      .optional(),
    academicYear: z
      .string()
      .regex(/^\d{4}-\d{4}$/)
      .nullable(),
    term: z.enum(["semester_1", "semester_2", "summer", "other"]).nullable(),
    officialWeek: z.number().int().min(1).max(60).nullable(),
    materialType: z.enum([
      "course-guide",
      "lecture",
      "seminar",
      "tutorial",
      "reading",
      "my-notes",
      "transcript",
      "coursework-brief",
      "rubric",
      "exam",
      "formula-sheet",
      "other",
    ]),
    title: shortText,
    confidence: z.enum(["high", "medium", "low"]),
    evidence: z.array(sourceEvidence).max(10),
  })
  .strict();
export const taskDraftSchema = z
  .object({
    draftTaskId: uuid,
    title: shortText,
    kind: z.enum([
      "assignment",
      "quiz",
      "exam",
      "preparation",
      "administrative",
      "event",
      "other",
    ]),
    deadline: z
      .object({
        value: timestamp.nullable(),
        basis: z.enum(["source", "proposed", "none", "needs_confirmation"]),
      })
      .strict(),
    body: z.string().max(4000),
    evidence: z.array(sourceEvidence).min(1).max(10),
  })
  .strict();
// Provider output: IDs refer only to server-supplied candidates. No owner,
// authority, storage key, answer, or persisted task ID can come from the model.
export const adminTargetQuerySchema = z
  .object({ username: z.string().regex(/^[A-Za-z0-9_]{1,32}$/) })
  .strict();
export const adminTargetSchema = z
  .object({
    kind: z.literal("account"),
    accountId: uuid,
    username: z.string().min(1).max(32),
    role: z.enum(["user", "administrator"]),
    grantRevision: z.string().min(1).max(120),
  })
  .strict();
export const adminTargetResponseSchema = z
  .object({
    contractVersion: z.literal(CONTRACT_VERSION),
    target: adminTargetSchema.nullable(),
  })
  .strict();

export const aiDraftSchema = z
  .object({
    schemaVersion: z.literal(CONTRACT_VERSION),
    classification: classificationSchema,
    tasks: z.array(taskDraftSchema).max(30),
    warnings: z.array(z.string().min(1).max(500)).max(20),
    // Generated in the same upload-recognition request. References contain
    // literal excerpts; the server verifies them and computes their hashes.
    recallQuestions: z
      .array(
        z
          .object({
            prompt: z.string().min(1).max(2000),
            rubricPoints: z
              .array(z.string().min(1).max(300))
              .min(1)
              .max(5)
              .optional(),
            sources: z.array(recallSourceEvidence).min(1).max(4),
          })
          .strict(),
      )
      .max(8)
      .optional(),
  })
  .strict();
export type AiDraft = z.infer<typeof aiDraftSchema>;
export type Classification = z.infer<typeof classificationSchema>;
export type TaskDraft = z.infer<typeof taskDraftSchema>;
export const operationSchema = z
  .object({
    contractVersion: z.literal(CONTRACT_VERSION),
    operationId: uuid,
    expectedRevision: revision,
  })
  .strict();
export const confirmationSchema = operationSchema
  .extend({
    intakeId: uuid,
    draftRevision: revision,
    classification: classificationSchema,
    tasks: z.array(taskDraftSchema).max(30), // Full selected/edited draft, not patches.
  })
  .strict();
export type Confirmation = z.infer<typeof confirmationSchema>;
export type Operation = z.infer<typeof operationSchema>;
export const intakeOperationSchema = operationSchema
  .extend({ intakeId: uuid })
  .strict();
export const enqueueIntakeSchema = intakeOperationSchema
  .extend({ autoProcess: uploadAutoProcessSchema })
  .strict();
export const retryFailedTextBatchSchema = intakeOperationSchema
  .extend({
    failedOperationId: uuid,
    failedAttemptId: uuid.nullable(),
    batchIndex: z.number().int().min(0).max(4999),
    fingerprint: sha256,
  })
  .strict();
export const visualReclassifySchema = intakeOperationSchema
  .extend({
    originalSha256: sha256,
  })
  .strict();
export const deactivateAccountSchema = operationSchema
  .extend({
    targetAccountId: uuid,
    confirmUsername: z.string().regex(/^[A-Za-z0-9_]{1,32}$/),
  })
  .strict();
export const deactivationReceiptSchema = z
  .object({
    contractVersion: z.literal(CONTRACT_VERSION),
    operationId: uuid,
    targetAccountId: uuid,
    state: z.literal("deactivated"),
    revision: uuid,
  })
  .strict();
export const adminAssignmentSchema = operationSchema
  .extend({
    targetAccountId: uuid,
    administrator: z.boolean(),
  })
  .strict();
export const adminBodySchema = z
  .object({
    contractVersion: z.literal(CONTRACT_VERSION),
    kind: z.enum([
      "task_body",
      "material_original",
      "material_clean_page",
      "practice_body",
    ]),
    resourceId: uuid,
    page: z.number().int().min(1).max(2000).nullable(),
    purpose: z.enum(["support", "moderation", "integrity_review"]),
    // Restricts a selected account; it never grants permission or ownership.
    expectedOwnerId: uuid.optional(),
  })
  .strict();
export const adminBodyTargetSchema = z
  .object({ accountId: uuid, username: z.string().min(1).max(32) })
  .strict();
export const adminBodyTargetResponseSchema = z
  .object({
    contractVersion: z.literal(CONTRACT_VERSION),
    target: adminBodyTargetSchema.nullable(),
  })
  .strict();
export const adminBodyResourceSchema = z
  .object({
    kind: z.enum(["material_original", "material_clean_page", "practice_body"]),
    resourceId: uuid,
    label: z.string().min(1).max(240),
    page: z.number().int().min(1).max(2000).nullable(),
  })
  .strict()
  .refine((value) =>
    value.kind === "material_clean_page"
      ? value.page !== null
      : value.page === null,
  );
export const adminBodyResourcesQuerySchema = z
  .object({
    accountId: uuid,
    cursor: z.string().min(1).max(120).optional(),
  })
  .strict();
export const adminBodyResourcesResponseSchema = z
  .object({
    contractVersion: z.literal(CONTRACT_VERSION),
    resources: z.array(adminBodyResourceSchema).max(20),
    nextCursor: z.string().min(1).max(120).nullable(),
  })
  .strict();
export const intakeStates = [
  "staged",
  "validating",
  "parsing",
  "awaiting_confirmation",
  "committed",
  "failed",
  "cancelled",
  "reclaim_pending",
  "reclaimed",
] as const;
export type IntakeState = (typeof intakeStates)[number];
// Read-only upload metadata. Never include draft bodies, receipts or storage refs.
export const intakeMetadataSchema = z
  .object({
    intakeId: uuid,
    filename: z.string().min(1).max(200),
    state: z.enum(intakeStates),
    revision: z.string().min(1).max(120),
    attempt: z.number().int().min(0),
    uploadedAt: z.string().datetime({ offset: true }),
    updatedAt: z.string().datetime({ offset: true }),
    retentionUntil: z.string().datetime({ offset: true }),
    course: z
      .object({ courseId: uuid, name: z.string().min(1).max(200) })
      .strict()
      .nullable(),
    hasDraft: z.boolean(),
    hasMaterial: z.boolean(),
    modelState: modelJobSchema.shape.state.nullable(),
    failureCode: z
      .string()
      .regex(/^[A-Z][A-Z0-9_]{0,79}$/)
      .nullable(),
    capacity: z
      .object({ pending: z.boolean(), executing: z.boolean() })
      .strict(),
  })
  .strict();
export type IntakeMetadata = z.infer<typeof intakeMetadataSchema>;
export const legacyIntakePageSchema = z
  .object({
    contractVersion: z.literal(CONTRACT_VERSION),
    items: z.array(intakeMetadataSchema).max(50),
    nextCursor: z.string().min(1).max(240).nullable(),
  })
  .strict();
export type LegacyIntakePage = z.infer<typeof legacyIntakePageSchema>;
export const intakeMetadataResponseSchema = z
  .object({
    contractVersion: z.literal(CONTRACT_VERSION),
    item: intakeMetadataSchema,
  })
  .strict();

export const INTAKE_TRANSITIONS: Record<IntakeState, readonly IntakeState[]> = {
  staged: ["validating", "cancelled", "reclaim_pending"],
  validating: ["parsing", "failed", "cancelled"],
  parsing: ["awaiting_confirmation", "failed", "cancelled"],
  awaiting_confirmation: [
    "committed",
    "failed",
    "cancelled",
    "reclaim_pending",
  ],
  committed: [],
  failed: ["validating", "cancelled", "reclaim_pending"],
  cancelled: ["validating", "reclaim_pending"],
  reclaim_pending: ["reclaimed"],
  reclaimed: [],
};
export type CourseIdentity = {
  courseId: string; // Immutable UUID, never title/abbreviation/Notion relation.
  academicYear: string;
  term: NonNullable<Classification["term"]>;
  name: string;
  code: string;
  aliases: readonly { source: "legacy" | "display"; value: string }[];
};
export type MaterialVersion = {
  materialId: string;
  materialVersionId: string;
  courseId: string;
  serverSha256: string; // SHA-256 of original received bytes, never client hash.
  canonicalSha256: string | null; // Only after verified cleaning; not a near-match score.
  byteLength: number;
  mediaType: UploadMediaType;
  sourceUnit?: SourceUnit; // Required by semantic validation for non-PDF.
  pageCount: number;
  revision: string;
};
// Server-only references. Browser receives authenticated endpoints, no key/URL.
export type OriginalRef = {
  originalId: string;
  ownerId: AccountId;
  serverSha256: string;
  privateStorageKey: string;
};
export type CleanPage =
  | {
      page: number;
      state: "pending" | "blocked" | "failed";
      cleanRef: null;
      reason: string;
    }
  | { page: number; state: "verified"; cleanRef: string; reason: null };
export type CleanManifest = {
  materialVersionId: string;
  revision: string;
  sanitizerVersion: string;
  state: "pending" | "partial" | "ready" | "failed";
  pages: readonly CleanPage[];
};
export type UploadReceipt = {
  receiptId: string;
  intakeId: string;
  accountId: AccountId;
  serverSha256: string;
  byteLength: number;
  originalId: string;
  verifiedAt: string; // Bytes/hash/type verified; not yet a formal contribution.
  materialVersionId: string | null; // Filled by confirmation transaction.
  committedAt: string | null;
};
export type IntakeStatus = {
  contractVersion: typeof CONTRACT_VERSION;
  intakeId: string;
  revision: string;
  state: IntakeState;
  attempt: number;
  receipt: UploadReceipt | null; // No verified receipt before byte/type validation.
  document?: IntakeDocument; // Missing only for legacy PDF status; server supplied.
  modelJob?: z.infer<typeof modelJobSchema>;
  /** Server-projected, owner-authorized continuation of manual PDF preparation. */
  manualPdfPreparation?: { ready: boolean };
  /** Server-projected text-parse checkpoint while the original is still being read. */
  parseProgress?: {
    parsedPages: number;
    totalPages: number;
    ready: boolean;
  };
  visualProgress?: {
    preparedPages: number;
    totalPages: number;
  };
  draft: { revision: string; value: AiDraft } | null; // Validated + safety cleared only.
  generatedQuestions?: {
    operationId: string;
    questions: NonNullable<AiDraft["recallQuestions"]>;
    discardedQuestionCount?: number;
    batchNotice?: string;
  };
  failure: { code: string; retryable: boolean } | null;
  coverage?: z.infer<typeof intakeCoverageSchema>;
  failureDiagnostic?: z.infer<typeof intakeFailureDiagnosticSchema>;
  providerRejection?: "access_denied" | "access_denied_partial";
  /** Server-side observation, only present on negotiated status reads. */
  retentionExpired?: boolean;
  retentionUntil: string;
};
export type ConfirmationReceipt = {
  contractVersion: typeof CONTRACT_VERSION;
  saved: true;
  operationId: string;
  requestHash: string; // Server-calculated canonical request hash.
  intakeId: string;
  intakeRevision: string;
  materialVersionId: string;
  uploadReceiptId: string;
  taskIds: readonly string[];
  savedAt: string;
};
export type MaterialAvailability = {
  materialVersionId: string;
  receiptId: string | null;
  available: boolean;
  initialQuestions: "ready" | "pending" | "unavailable";
  pageText?: "present" | "empty";
};
export type InitialQuestionSet = {
  setId: string;
  materialVersionId: string;
  revision: string;
  provenance:
    | "existing_verified"
    | "generated_verified"
    | "private_original"
    | "private_ocr"
    | "private_pages";
  questions: readonly {
    questionId: string;
    prompt: string;
    sources: readonly {
      page: number;
      excerptHash: string;
      unit?: SourceUnit;
    }[];
    // Exact server-resolved source text, private to the authenticated owner.
    // Shared question metadata does not acquire private-original provenance.
    sourceText?: readonly {
      page: number;
      excerptHash: string;
      unit?: SourceUnit;
      text: string;
    }[];
  }[];
};
export type ErrorCode =
  | "AUTH_REQUIRED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "INVALID_INPUT"
  | "PDF_PASSWORD_REQUIRED"
  | "REVISION_CONFLICT"
  | "IDEMPOTENCY_CONFLICT"
  | "UPLOAD_REQUIRED"
  | "UNSAFE_OUTPUT"
  | "MODEL_DISABLED"
  | "USAGE_LIMIT"
  | "RECLAIMED"
  | "UNAVAILABLE"
  | "SOURCE_UNAVAILABLE"
  | "NO_PAGE_TEXT"
  | "GRADE_UNCERTAIN"
  | "ARCHIVE_BLOCKED";
export type ContractError = {
  contractVersion: typeof CONTRACT_VERSION;
  error: {
    code: ErrorCode;
    retryable: boolean;
    requestId: string;
    reason?: string;
    conflictSessionId?: string;
  };
};

// A -> B trusted per-request resolution; unavailable grants are not empty grants.
export interface IdentityPort {
  resolve(request: Request): Promise<TrustedPrincipal | null>;
  authorize(principal: TrustedPrincipal, route: RouteSpec): Promise<void>;
  taskScope(
    principal: TrustedPrincipal,
  ): Promise<{ ownerId: DataOwner; source: "legacy-admin" | "provided" }>;
}
export type TaskWritePlan = {
  ownerId: AccountId;
  operationId: string;
  requestHash: string;
  expectedStateRevision: string;
  // Opaque parameterized D1 statement plan; caller cannot choose another owner.
  statements: readonly {
    sql: string;
    bindings: readonly (string | number | null)[];
  }[];
  taskIds: readonly string[];
  nextStateRevision: string;
};
export interface TaskConfirmationPort {
  // No commit or external calls: B combines this plan with intake/version/receipt
  // and receipt writes in ONE D1 atomic batch; A verifies owner/CAS readback.
  prepare(
    principal: TrustedPrincipal,
    operationId: string,
    requestHash: string,
    tasks: readonly TaskDraft[],
    courseId: string,
    evidenceVersionId: string,
  ): Promise<TaskWritePlan>;
  verify(plan: TaskWritePlan): Promise<void>;
}
export type TaskGatePredicate = {
  sql: string;
  bindings: TaskWritePlan["statements"][number]["bindings"];
};
// Atomic extension already implemented by A. B must assemble the native gate
// before version/task writes and assert committedCondition inside the same batch.
// No HTTP endpoint and no client SQL input is added by this companion port.
export interface TaskAtomicConfirmationPort extends TaskConfirmationPort {
  gate(
    plan: TaskWritePlan,
    prerequisite: TaskGatePredicate,
  ): TaskWritePlan["statements"][number];
  winningGate(plan: TaskWritePlan): TaskGatePredicate;
  committedCondition(plan: TaskWritePlan): TaskGatePredicate;
}
export type BodyTarget = {
  kind:
    "task_body" | "material_original" | "material_clean_page" | "practice_body";
  resourceId: string;
  ownerId: DataOwner;
  revision: string;
  page: number | null;
};
export interface BodyReaderPort {
  describe(
    kind: BodyTarget["kind"],
    resourceId: string,
    page: number | null,
  ): Promise<BodyTarget | null>;
  read(target: BodyTarget): Promise<Response>; // Not callable through self download bypass.
}
export interface AdminAuditPort {
  // A manages metadata lookup, authorization, durable audit then body read.
  read(
    principal: TrustedPrincipal,
    reader: BodyReaderPort,
    input: {
      kind: BodyTarget["kind"];
      resourceId: string;
      page: number | null;
      purpose: "support" | "moderation" | "integrity_review";
      expectedOwnerId?: string;
      requestId: string;
    },
  ): Promise<Response>;
}
export interface DraftProviderPort {
  readonly provider: "deepseek" | "openai";
  readonly mode: "disabled" | "synthetic" | "approved_live";
  classify(input: {
    intakeId: string;
    extractedPages: readonly {
      page: number;
      text: string;
      unit?: SourceUnit;
    }[];
    document?: IntakeDocument;
    courses: readonly CourseIdentity[];
    signal?: AbortSignal; // Server work deadline/cancellation only; never wire JSON.
    operationId?: string; // Server-owned model job/ledger linkage, never authority.
    generateExercises?: boolean; // Server-persisted intent; absent preserves legacy generation.
    generationIntent?: "recall_questions"; // Verified against the persisted regeneration job.
    textBatch?: { parentOperationId: string; index: number }; // Server-owned plan; resolved before dispatch.
    visualBatch?: {
      parentOperationId: string;
      index: number;
      ocrPagesPerBatch?: 4;
    }; // Server-owned visual plan, never client authority.
    archivedOcrRevisionId?: string; // Server-resolved archived OCR revision, never client authority.
  }): Promise<unknown>;
  // Server-owned recovery may return only an already captured, settled result.
  recoverCaptured?(
    input: Parameters<DraftProviderPort["classify"]>[0],
  ): Promise<unknown>;
}
export interface DraftValidationPort {
  // Schema + source/candidate validation + deterministic safety checks. No raw
  // model token is streamed into a browser or committed into formal records.
  validate(
    raw: unknown,
    input: {
      intakeId: string;
      extractedPages: readonly {
        page: number;
        text: string;
        unit?: SourceUnit;
      }[];
      document?: IntakeDocument;
      courses: readonly CourseIdentity[];
      generateExercises?: boolean;
      generationIntent?: "recall_questions";
    },
  ): Promise<AiDraft>;
}
export interface IntakePort {
  pdfAnnotations?(
    principal: TrustedPrincipal,
    intakeId: string,
  ): Promise<z.infer<typeof pdfAnnotationsSchema> | null>;
  materialTextProgress?(
    principal: TrustedPrincipal,
    versionId: string,
  ): Promise<unknown>;
  materialPdfAnnotations?(
    principal: TrustedPrincipal,
    versionId: string,
  ): Promise<z.infer<typeof pdfAnnotationsSchema> | null>;
  archivedOcrStatus?(
    principal: TrustedPrincipal,
    versionId: string,
  ): Promise<ArchivedOcrProgress | null>;
  archivedOcrStart?(
    principal: TrustedPrincipal,
    versionId: string,
    operationId: string,
  ): Promise<ArchivedOcrProgress>;
  archivedOcrPage?(
    principal: TrustedPrincipal,
    revisionId: string,
    page: number,
    bytes: Uint8Array,
  ): Promise<ArchivedOcrProgress>;
  archivedOcrAdvance?(
    principal: TrustedPrincipal,
    revisionId: string,
    retryUnsent: boolean,
  ): Promise<ArchivedOcrProgress>;
  enqueue?(
    principal: TrustedPrincipal,
    input: z.infer<typeof enqueueIntakeSchema>,
  ): Promise<IntakeStatus>;
  review?(
    principal: TrustedPrincipal,
    input: z.infer<typeof uploadQueueQuerySchema>,
  ): Promise<LegacyIntakePage>;
  pending?(
    principal: TrustedPrincipal,
    input: z.infer<typeof uploadQueueQuerySchema>,
  ): Promise<LegacyIntakePage>;
  legacy?(
    principal: TrustedPrincipal,
    input: z.infer<typeof uploadQueueQuerySchema>,
  ): Promise<LegacyIntakePage>;
  metadata?(
    principal: TrustedPrincipal,
    intakeId: string,
  ): Promise<IntakeMetadata>;
  regenerateQuestionsStatus?(
    principal: TrustedPrincipal,
    input: z.infer<typeof regenerateQuestionsSchema>,
  ): Promise<IntakeStatus>;
  regenerateQuestions?(
    principal: TrustedPrincipal,
    input: z.infer<typeof regenerateQuestionsSchema>,
  ): Promise<IntakeStatus>;
  recoverQuestions?(
    principal: TrustedPrincipal,
    input: z.infer<typeof regenerateQuestionsSchema>,
  ): Promise<IntakeStatus>;
  upload(
    principal: TrustedPrincipal,
    input: {
      operationId: string;
      filename: string;
      bytes: Uint8Array;
      images?: Uint8Array[];
      autoProcess?: UploadAutoProcessInput;
      visualContinuation?: true;
    },
  ): Promise<IntakeStatus>;
  visualProgress?(
    principal: TrustedPrincipal,
    intakeId: string,
  ): Promise<z.infer<typeof visualProgressSchema>>;
  failedTextBatchRetryQuote?(
    principal: TrustedPrincipal,
    intakeId: string,
  ): Promise<z.infer<typeof failedTextBatchRetryQuoteSchema>>;
  retryFailedTextBatch?(
    principal: TrustedPrincipal,
    input: z.infer<typeof retryFailedTextBatchSchema>,
  ): Promise<IntakeStatus>;
  resumeVisual?(
    principal: TrustedPrincipal,
    input: Operation & { intakeId: string },
  ): Promise<IntakeStatus>;
  stageVisualContinuation?(
    principal: TrustedPrincipal,
    input: {
      contractVersion: typeof CONTRACT_VERSION;
      operationId: string;
      intakeId: string;
      expectedRevision: string;
      firstPage: number;
      images: Uint8Array[];
    },
  ): Promise<IntakeStatus>;
  reclassifyVisual?(
    principal: TrustedPrincipal,
    input: z.infer<typeof visualReclassifySchema>,
  ): Promise<IntakeStatus>;
  status(
    principal: TrustedPrincipal,
    intakeId: string,
    includeFacts?: boolean,
    includeTextProgress?: boolean,
  ): Promise<IntakeStatus>;
  queue?(
    principal: TrustedPrincipal,
    input: z.infer<typeof uploadQueueQuerySchema>,
    includeTextProgress?: boolean,
    includeUploadReceipts?: boolean,
    includeCancelRevision?: boolean,
  ): Promise<UploadQueuePage>;
  draft(
    principal: TrustedPrincipal,
    input: Operation & { intakeId: string },
  ): Promise<IntakeStatus>;
  confirm(
    principal: TrustedPrincipal,
    input: Confirmation,
  ): Promise<ConfirmationReceipt>;
  cancel(
    principal: TrustedPrincipal,
    input: Operation & { intakeId: string },
  ): Promise<IntakeStatus>;
  resume(
    principal: TrustedPrincipal,
    input: Operation & { intakeId: string },
  ): Promise<IntakeStatus>;
}
export type LearningSourceSnapshot = {
  // Display metadata only; never part of verified source fingerprints.
  title?: string;
  availability: MaterialAvailability;
  initialQuestions: InitialQuestionSet | null;
  understandingQuestions?: InitialQuestionSet | null;
  loadUnderstandingPages?: () => Promise<InitialQuestionSet | null>;
  qualificationRevision: string | null;
};
export interface MaterialPort {
  // Display/candidate discovery only. This fresh persisted source does not
  // prove original-object availability and never authorizes opening or grading.
  learningSourceMetadata?(
    principal: TrustedPrincipal,
    versionId: string,
    signal?: AbortSignal,
  ): Promise<LearningSourceSnapshot | null>;
  // Server-only, one fresh source read. Never accepted from an HTTP DTO or
  // reused across requests; null means no currently available source.
  learningSourceSnapshot?(
    principal: TrustedPrincipal,
    versionId: string,
    signal?: AbortSignal,
  ): Promise<LearningSourceSnapshot | null>;
  // Server-only qualification epoch; never supplied by HTTP or a shared DTO.
  learningSourceRevision?(
    principal: TrustedPrincipal,
    versionId: string,
  ): Promise<string | null>;
  availability(
    principal: TrustedPrincipal,
    materialVersionId: string,
  ): Promise<MaterialAvailability>;
  original(principal: TrustedPrincipal, originalId: string): Promise<Response>;
  initialQuestions(
    principal: TrustedPrincipal,
    materialVersionId: string,
  ): Promise<InitialQuestionSet | null>;
  bodyReader: BodyReaderPort;
}
