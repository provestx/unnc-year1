import { z } from "zod";
import {
  CONTRACT_VERSION,
  uploadQueueItemSchema,
  intakeReviewReasonSchema,
  intakeFailureDiagnosticSchema,
  intakeDocumentSchema,
  aiDraftSchema,
  type AiDraft,
  type IntakeDocument,
  type IntakeReviewReason,
  type CourseIdentity,
  type IntakeStatus,
  uuid,
  sha256,
  type UploadQueueItem,
} from "../../lib/stage2-contracts";
import { intakeReviewReasons } from "../../lib/intake/review";
import { IntakeError } from "../../lib/intake/errors";
import {
  INTAKE_AI_LIMITS,
  validateDraftInput,
} from "../../lib/intake/validation";
import type { IntakeRecord } from "./ports";
import { parallelIntakeRolloutReady } from "./automatic-runner-lease";
import {
  compatibleTextParse,
  resumableTextParse,
  uncheckpointedParseProgress,
} from "./text-parse-progress";

const timestamp = z.string().datetime({ offset: true });
export const automaticUploadIntentSchema = z
  .object({
    version: z.literal(1),
    authorizationRevision: uuid,
    grantRevision: z.string().min(1).max(200),
    courseId: uuid,
    courseName: z.string().min(1).max(200),
    coursePreferenceRevision: uuid.nullable().optional(),
    coursePreferencePayload: z.string().max(10000).nullable().optional(),
    generateExercises: z.boolean(),
    extractText: z.literal(true).optional(),
    reviewBeforeArchive: z.literal(true).optional(),
    requestedAt: timestamp,
    uploadOperationId: uuid,
    uploadRequestHash: sha256,
    authorizationRoute: z.literal("/intake/enqueue").optional(),
    consentBaseRevision: z.string().min(1).max(120).optional(),
    sourceSha256: sha256,
    parseOperationId: uuid,
    archiveOperationId: uuid,
    revokedAt: timestamp.nullable(),
    reviewRequired: z.boolean(),
    state: uploadQueueItemSchema.shape.state,
    stage: uploadQueueItemSchema.shape.stage,
    errorCode: uploadQueueItemSchema.shape.errorCode,
    reviewReasons: z.array(intakeReviewReasonSchema).max(8).optional(),
    lease: z
      .object({ token: uuid, until: timestamp, runnerToken: uuid.optional() })
      .strict()
      .nullable(),
  })
  .strict()
  .refine((v) => !(v.extractText && v.generateExercises))
  .refine(
    (value) =>
      Boolean(value.authorizationRoute) === Boolean(value.consentBaseRevision),
    "Enqueue consent route and base revision must be paired",
  )
  .refine(
    (value) =>
      (value.coursePreferenceRevision === undefined &&
        value.coursePreferencePayload === undefined) ||
      (value.coursePreferenceRevision === null &&
        value.coursePreferencePayload === null) ||
      (typeof value.coursePreferenceRevision === "string" &&
        typeof value.coursePreferencePayload === "string"),
    "Course preference snapshot must be complete",
  );
export class AutomaticReviewRequired extends Error {
  constructor(readonly reasons: IntakeReviewReason[]) {
    super("AUTOMATIC_REVIEW_REQUIRED");
    this.name = "AutomaticReviewRequired";
  }
}
export type AutomaticUploadIntent = z.infer<typeof automaticUploadIntentSchema>;

export function originalOnlyDraft(
  course: Pick<CourseIdentity, "courseId" | "academicYear" | "term">,
  filename: string,
): AiDraft {
  const base = filename.replace(/\.[^.]+$/, "").trim();
  const title = (base || "未命名资料").slice(0, 200);
  return aiDraftSchema.parse({
    schemaVersion: CONTRACT_VERSION,
    classification: {
      courseId: course.courseId,
      academicYear: course.academicYear,
      term: course.term,
      officialWeek: null,
      materialType: "other",
      title,
      confidence: "low",
      evidence: [],
    },
    tasks: [],
    warnings: [],
  });
}

// Data is not authority. Only the internal adapter can bind a persisted intent
// to current account/course/source checks; no client-supplied owner is accepted.
export function automaticIntent(
  record: IntakeRecord,
): AutomaticUploadIntent | null {
  if (record.autoProcess === undefined) return null;
  const parsed = automaticUploadIntentSchema.safeParse(record.autoProcess);
  if (
    !parsed.success ||
    parsed.data.sourceSha256 !== record.original.serverSha256 ||
    record.original.ownerId !== record.ownerId
  )
    throw new IntakeError("UNAVAILABLE", 503);
  return parsed.data;
}

const cursorSchema = z
  .object({ uploadedAt: timestamp, intakeId: uuid })
  .strict();
export type AutomaticQueueCursor = z.infer<typeof cursorSchema>;
export function readAutomaticQueueCursor(
  raw?: string,
): AutomaticQueueCursor | null {
  if (raw === undefined) return null;
  try {
    if (!raw.length || raw.length > 240 || !/^[A-Za-z0-9+/=]+$/.test(raw))
      throw Error();
    return cursorSchema.parse(JSON.parse(atob(raw)));
  } catch {
    throw new IntakeError("INVALID_INPUT", 422);
  }
}
export function automaticQueueCursor(record: IntakeRecord): string {
  return btoa(
    JSON.stringify(
      cursorSchema.parse({
        uploadedAt: record.uploadedAt,
        intakeId: record.status.intakeId,
      }),
    ),
  );
}

// Use only committed checkpoints. Queue rows intentionally omit all page text.
export function textProgress(record: IntakeRecord) {
  const state = record.status.state;
  const intent = automaticIntent(record);
  const prep = record.largePdfPreparation;
  const checkpoint = prep?.pageOcr;
  const total =
    record.status.document?.unitCount ?? record.textParse?.totalPages ?? null;
  const final = record.finalTextPages;
  const complete = !!(
    final &&
    ["embedded", "tesseract-v1"].includes(final.engine) &&
    total &&
    total === final.total &&
    record.parsedRevision &&
    record.status.document?.sourceUnit === "page" &&
    record.pages.length === total &&
    !prep &&
    Array.isArray(final.missing) &&
    final.missing.length === record.emptyPageCount &&
    final.missing.every(
      (p, i) =>
        Number.isInteger(p) && p > (final.missing[i - 1] ?? 0) && p <= total,
    )
  );
  const local =
    !checkpoint &&
    intent?.generateExercises !== false &&
    clientVisualHandoffReady(record);
  const removed = ["reclaimed", "reclaim_pending", "cancelled"].includes(state);
  const phase = removed
    ? "inactive"
    : state === "failed"
      ? "failed"
      : state === "committed"
        ? "archived"
        : checkpoint
          ? "ocr"
          : local
            ? "local_pages"
            : prep?.state === "collecting"
              ? "render"
              : ["queued", "running", "unknown"].includes(
                    record.status.modelJob?.state ?? "",
                  )
                ? "model"
                : state === "awaiting_confirmation" && record.draft
                  ? "ready"
                  : "extract";
  return {
    phase,
    totalPages: total,
    originalSaved:
      removed || record.status.failure?.code === "SOURCE_UNAVAILABLE"
        ? null
        : !!record.original.serverSha256,
    needsLocalPages: local,
    unit: record.status.document?.sourceUnit ?? null,
    recognizedPages: complete
      ? total
      : checkpoint &&
          total &&
          Number.isInteger(checkpoint.through) &&
          checkpoint.through >= 0 &&
          checkpoint.through <= total
        ? checkpoint.through
        : null,
    complete: complete
      ? true
      : checkpoint || (intent?.extractText && phase === "extract")
        ? false
        : null,
    missingPages: complete ? final!.missing : null,
    classificationRequested:
      checkpoint || complete || intent?.generateExercises === false
        ? false
        : record.draftCompletion?.route === "/intake/draft"
          ? true
          : null,
    extractText: intent?.extractText ?? null,
    materialVersionId: record.status.receipt?.materialVersionId ?? null,
  };
}

export function intakeRecordFacts(record: IntakeRecord) {
  const document = record.status.document;
  const failureDiagnostic =
    record.status.failure &&
    record.failureDiagnostic != null &&
    record.failureDiagnostic.revision === record.status.revision
      ? intakeFailureDiagnosticSchema.safeParse(record.failureDiagnostic.reason)
      : record.status.state === "failed" &&
          record.status.failure?.code === "INVALID_INPUT" &&
          record.largePdfPreparation
        ? { success: true as const, data: "parser_rejected" as const }
        : null;
  const pageTextsOmitted =
    (record as IntakeRecord & { pageTextsOmitted?: boolean })
      .pageTextsOmitted === true;
  const storedEmptyPages =
    record.textParse?.emptyPages ?? record.emptyPageCount;
  const parseCheckpoint = compatibleTextParse(record);
  const legacyParseProgress = uncheckpointedParseProgress(record);
  const visualUnneeded = record.visualPreparation?.state === "unneeded";
  const coverage =
    document?.mediaType === "application/pdf" &&
    document.unitCount !== null &&
    record.parsedRevision &&
    record.pages.length === document.unitCount
      ? {
          totalPages: document.unitCount,
          textLayerEmptyPages:
            document.visualPageCount === undefined || visualUnneeded
              ? Number.isSafeInteger(storedEmptyPages)
                ? storedEmptyPages!
                : pageTextsOmitted
                  ? null
                  : record.pages.filter((page) => !page.text.trim()).length
              : null,
          // The legacy coverage DTO can represent at most eight. Once all
          // continuation images are durably staged, null avoids falsely
          // claiming that only the first eight were supplied.
          visualPagesProvided: (() => {
            if (visualUnneeded) return null;
            if (record.visualPreparation?.state === "ready") return null;
            if (
              record.largePdfPreparation?.state === "ready" &&
              Array.isArray(record.largePdfPreparation.images) &&
              record.largePdfPreparation.images.length === document.unitCount &&
              record.largePdfPreparation.images.every(
                (image, index) => image.page === index + 1,
              )
            )
              return null;
            const prepared = record.largePdfPreparation
              ? record.largePdfPreparation.images.length
              : record.visualPreparation?.state === "collecting" &&
                  Array.isArray(record.visualPreparation.images)
                ? 8 + record.visualPreparation.images.length
                : null;
            if (prepared === null || prepared < 1)
              return document.visualPageCount ?? null;
            if (prepared >= document.unitCount || prepared > 8) return null;
            return prepared;
          })(),
        }
      : undefined;
  return {
    ...(coverage ? { coverage } : {}),
    ...(failureDiagnostic?.success
      ? { failureDiagnostic: failureDiagnostic.data }
      : {}),
    ...(parseCheckpoint
      ? {
          parseProgress: {
            parsedPages: record.pages.length,
            totalPages: parseCheckpoint.totalPages,
          },
        }
      : legacyParseProgress
        ? { parseProgress: legacyParseProgress }
        : {}),
    ...(() => {
      const total =
        parseCheckpoint?.totalPages ??
        (Number.isSafeInteger(record.status.document?.unitCount)
          ? record.status.document!.unitCount
          : null);
      if (total == null || total < 1) return {};
      if (
        record.largePdfPreparation &&
        Number.isSafeInteger(record.largePdfPreparation.images.length)
      )
        return {
          visualProgress: {
            preparedPages: record.largePdfPreparation.pageOcr?.through ?? record.largePdfPreparation.images.length,
            totalPages: total,
          },
        };
      if (
        record.visualPreparation?.state === "collecting" &&
        Array.isArray(record.visualPreparation.images)
      )
        return {
          visualProgress: {
            preparedPages: 8 + record.visualPreparation.images.length,
            totalPages: total,
          },
        };
      return {};
    })(),
  };
}

export function incompleteVisualCollection(record: IntakeRecord): boolean {
  return (
    record.visualPreparation?.state === "collecting" ||
    record.largePdfPreparation?.state === "collecting"
  );
}

// Visual continuation leftover metadata is not a text-classify envelope.
// Dropping it restores the existing bounded text-batch planner.
export function documentWithoutVisualPageCount(
  document: IntakeDocument,
): IntakeDocument {
  return intakeDocumentSchema.parse({
    mediaType: document.mediaType,
    sourceUnit: document.sourceUnit,
    unitCount: document.unitCount,
  });
}

export function clientVisualHandoffReady(record: IntakeRecord): boolean {
  const intent = automaticIntent(record);
  const job = record.status.modelJob;
  return (
    record.visualPreparation?.state === "collecting" &&
    record.status.state === "awaiting_confirmation" &&
    !record.workDeadline &&
    intent?.lease == null &&
    ["queued", "processing"].includes(intent?.state ?? "") &&
    job?.state === "queued" &&
    job.revision === record.status.revision &&
    job.attempt === record.status.attempt
  );
}

export function visualContinuationProgress(record: IntakeRecord): {
  state: "staged" | "parsing" | "collecting" | "ready" | "unneeded" | "failed";
  stagedThrough: number;
  parsedPages: number;
  totalPages: number | null;
} {
  const intent = automaticIntent(record);
  const totalPages = record.status.document?.unitCount ?? null;
  const parsedPages = record.pages.length;
  const stagedThrough = record.largePdfPreparation
    ? record.largePdfPreparation.images.length
    : record.visualPreparation
      ? 8 + record.visualPreparation.images.length
      : 0;
  const parseLive = ["staged", "validating", "parsing"].includes(
    record.status.state,
  );
  const collecting = incompleteVisualCollection(record);
  let state: ReturnType<typeof visualContinuationProgress>["state"];
  if (intent?.generateExercises === false) state = "unneeded";
  else if (record.visualPreparation?.state === "unneeded") state = "unneeded";
  else if (
    record.status.state === "failed" ||
    record.status.modelJob?.state === "failed"
  )
    state = "failed";
  else if (clientVisualHandoffReady(record)) state = "collecting";
  else if (parseLive || collecting)
    state = record.status.state === "staged" ? "staged" : "parsing";
  else if (
    record.largePdfPreparation?.state === "ready" ||
    record.visualPreparation?.state === "ready"
  )
    state = "ready";
  else state = "parsing";
  return { state, stagedThrough, parsedPages, totalPages };
}

export function terminalAutomaticParseFailure(record: IntakeRecord): boolean {
  // Four paid children may already be complete while merge/save of the parent
  // draft failed. That is assemble-only work, not a parse stop.
  if (completedTextBatchesNeedDraft(record)) return false;
  if (record.status.failure?.code === "UNSAFE_OUTPUT") return true;
  if (
    record.status.state !== "failed" &&
    record.status.modelJob?.state !== "failed"
  )
    return false;
  // Failed intakes stay failed until the owner clicks 继续读取 / enqueue.
  // Resumable checkpoints are for that manual restart, not the scheduler.
  if (record.status.state === "failed") return true;
  if (record.status.failure?.retryable === false) return true;
  return !resumableTextParse(record);
}

export function restartableFailedAutomatic(record: IntakeRecord): boolean {
  if (record.autoProcess == null) return false;
  const intent = automaticIntent(record);
  return (
    record.status.state === "failed" &&
    !!intent &&
    !intent.revokedAt &&
    intent.errorCode !== "CANCELLED" &&
    !record.draft &&
    !record.status.draft &&
    !record.status.receipt?.materialVersionId &&
    !record.largePdfPreparation &&
    !record.visualBatches &&
    !record.textBatches &&
    !["running", "unknown", "complete"].includes(
      record.status.modelJob?.state ?? "",
    ) &&
    !resumableTextParse(record)
  );
}

export function notSentClassifyEnvelopeFailure(record: IntakeRecord): boolean {
  const job = record.status.modelJob;
  const diagnostic = record.failureDiagnostic;
  return (
    job?.state === "failed" &&
    record.status.failure?.code === "INVALID_INPUT" &&
    record.status.failure.retryable === false &&
    diagnostic != null &&
    diagnostic.revision === record.status.revision &&
    (diagnostic.reason === "source_characters" ||
      diagnostic.reason === "request_bytes" ||
      diagnostic.reason === "model_not_sent")
  );
}

const CLASSIFY_ENVELOPE_BYTES = 256_000;

export function classifyEnvelopeRefusalFromPages(
  pages: IntakeRecord["pages"],
): "source_characters" | "request_bytes" | null {
  if (!Array.isArray(pages) || pages.length === 0) return null;
  let characters = 0;
  for (const page of pages) {
    if (!page || typeof page.text !== "string") return null;
    characters += page.text.length;
    if (characters > INTAKE_AI_LIMITS.sourceCharacters)
      return "source_characters";
  }
  const encoded = new TextEncoder().encode(
    JSON.stringify({ extractedPages: pages }),
  ).byteLength;
  return encoded > CLASSIFY_ENVELOPE_BYTES ? "request_bytes" : null;
}

export function rebuildClassifyEnvelopeRefusal(
  record: IntakeRecord,
): "source_characters" | "request_bytes" | null {
  const job = record.status.modelJob;
  const document = record.status.document;
  if (!job?.operationId || !document) return null;
  const input = {
    intakeId: record.status.intakeId,
    extractedPages: record.pages.map((page) => ({
      page: page.page,
      text: page.text,
      ...(page.unit ? { unit: page.unit } : {}),
    })),
    document,
    courses: [],
    generateExercises: record.autoProcess?.generateExercises ?? true,
    operationId: job.operationId,
  };
  try {
    validateDraftInput(input);
  } catch (error) {
    if (
      error instanceof IntakeError &&
      error.code === "INVALID_INPUT" &&
      (error.failureReason === "source_characters" ||
        error.failureReason === "request_bytes")
    )
      return error.failureReason;
    return null;
  }
  const encoded = new TextEncoder().encode(
    JSON.stringify({
      domain: "unnc-intake-model-v1",
      intakeId: input.intakeId,
      extractedPages: input.extractedPages,
      document: input.document,
      courses: input.courses,
      generateExercises: input.generateExercises,
      operationId: input.operationId,
    }),
  ).byteLength;
  return encoded > CLASSIFY_ENVELOPE_BYTES ? "request_bytes" : null;
}

export function persistedEnvelopeRefusalOnReceipt(
  receipt: IntakeStatus,
): "source_characters" | "request_bytes" | null {
  return receipt.failureDiagnostic === "source_characters" ||
    receipt.failureDiagnostic === "request_bytes"
    ? receipt.failureDiagnostic
    : null;
}

export function provenEnvelopeRefusalReason(
  record: IntakeRecord,
  receipt: IntakeStatus,
): "source_characters" | "request_bytes" | null {
  const rebuilt = rebuildClassifyEnvelopeRefusal(record);
  if (!rebuilt) return null;
  const persisted = persistedEnvelopeRefusalOnReceipt(receipt);
  if (persisted && persisted !== rebuilt) return null;
  return rebuilt;
}

export function envelopeNotSentDraftStatus(status: IntakeStatus): boolean {
  const job = status.modelJob;
  return (
    status.state === "awaiting_confirmation" &&
    status.draft == null &&
    !status.receipt?.materialVersionId &&
    status.failure?.code === "INVALID_INPUT" &&
    status.failure.retryable === false &&
    job?.state === "failed" &&
    job.revision === status.revision &&
    job.attempt === status.attempt
  );
}

export function currentAllowsEnvelopeParentReplacement(
  record: IntakeRecord,
  receipt: IntakeStatus,
): boolean {
  const intent = automaticIntent(record);
  const job = record.status.modelJob;
  const document = record.status.document;
  return (
    !!intent &&
    !intent.revokedAt &&
    !record.draft &&
    !record.status.draft &&
    !record.status.receipt?.materialVersionId &&
    record.status.state === "awaiting_confirmation" &&
    !!record.parsedRevision &&
    record.visualPreparation?.state === "unneeded" &&
    Array.isArray(record.pages) &&
    record.pages.length > 0 &&
    record.pages.length === document?.unitCount &&
    !record.textBatches &&
    !record.visualBatches &&
    envelopeNotSentDraftStatus(receipt) &&
    receipt.intakeId === record.status.intakeId &&
    receipt.attempt === record.status.attempt &&
    receipt.modelJob?.operationId === job?.operationId &&
    (job?.state === "failed" || job?.state === "queued") &&
    (!receipt.receipt ||
      receipt.receipt.serverSha256 === record.original.serverSha256) &&
    provenEnvelopeRefusalReason(record, receipt) != null
  );
}

export function resumableFailedRecognize(record: IntakeRecord): boolean {
  if (record.autoProcess == null) return false;
  const intent = automaticIntent(record);
  const job = record.status.modelJob;
  const imagesReady =
    record.largePdfPreparation?.state === "ready" &&
    Array.isArray(record.largePdfPreparation.images) &&
    record.largePdfPreparation.images.length > 0;
  const checkpoint =
    imagesReady ||
    !!record.visualBatches ||
    !!record.textBatches ||
    (record.pages.length > 0 && !!record.textParse);
  return (
    !!intent &&
    !intent.revokedAt &&
    !record.draft &&
    !record.status.draft &&
    !record.status.receipt?.materialVersionId &&
    checkpoint &&
    (job?.state === "failed" ||
      (job?.state === "unknown" &&
        record.status.failure?.code === "UNSAFE_OUTPUT"))
  );
}

export function resetRestartableAutomaticParse(record: IntakeRecord): void {
  // A restartable record already has no derived manifest. Leaving the field
  // untouched keeps a future caller from dropping objects that are still
  // charged; cas() rejects that drop until the rows are reclaimed.
  delete record.textBatches;
  delete record.visualBatches;
  delete record.pdfAnnotations;
  delete record.failureDiagnostic;
  delete record.sourceWarnings;
  delete record.emptyPageCount;
  delete record.visualPreparation;
  delete record.images;
  delete record.derivedLargePdfVisual;
  delete record.questionRecovery;
  delete record.draftCompletion;
  record.pages = [];
  delete record.textParse;
  if (record.status.document) {
    const document = { ...record.status.document, unitCount: null };
    delete document.visualPageCount;
    record.status.document = document;
  }
}

export function automaticQueueItem(
  record: IntakeRecord,
  now = new Date(),
  selectedCourse?: CourseIdentity,
): UploadQueueItem {
  const intent = automaticIntent(record);
  if (!intent) throw new IntakeError("INVALID_INPUT", 422);
  let state = intent.state;
  let stage = intent.stage;
  let errorCode = intent.errorCode;
  const materialVersionId = record.status.receipt?.materialVersionId ?? null;
  if (record.status.state === "committed" && materialVersionId) {
    state = "archived";
    stage = null;
    errorCode = null;
  } else if (record.status.state === "cancelled") {
    state = "cancelled";
    stage = null;
    errorCode = "CANCELLED";
  } else if (
    ["reclaim_pending", "reclaimed"].includes(record.status.state) &&
    intent.revokedAt
  ) {
    // Reclaim keeps this terminal row so cleanup can finish. A student who
    // already removed it must not see it return as work that still needs action.
    state = "cancelled";
    stage = null;
    errorCode = "CANCELLED";
  } else if (
    ["reclaim_pending", "reclaimed"].includes(record.status.state) ||
    (["queued", "processing", "needs_review"].includes(intent.state) &&
      !["running", "unknown"].includes(record.status.modelJob?.state ?? "") &&
      Date.parse(record.status.retentionUntil) <= now.getTime())
  ) {
    // Read-only projection: expired work cannot advance or confirm its draft.
    // Keep originals and drafts; never alter a retained uncertain model attempt.
    state = "failed";
    stage = null;
    errorCode = "RECLAIMED";
  } else if (intent.revokedAt) {
    state = "paused";
    errorCode = "CANCELLED";
  } else if (record.status.failure?.code === "UNSAFE_OUTPUT") {
    state = "failed";
    errorCode = "UNSAFE_OUTPUT";
  } else if (
    record.status.modelJob?.state === "unknown" ||
    (record.status.modelJob?.state === "running" &&
      record.workDeadline !== null &&
      Date.parse(record.workDeadline) <= now.getTime())
  ) {
    state = "unknown";
    stage = "recognize";
    errorCode = record.status.failure?.code ?? "UNAVAILABLE";
  } else if (
    record.status.state === "failed" ||
    record.status.modelJob?.state === "failed"
  ) {
    state = "failed";
    errorCode = record.status.failure?.code ?? "UNAVAILABLE";
  }
  const derivedReasons =
    state === "needs_review" &&
    record.status.modelJob?.state === "complete" &&
    record.draft
      ? intakeReviewReasons(
          record.draft.value,
          selectedCourse ?? { courseId: intent.courseId },
        )
      : [];
  const reviewReasons =
    state === "needs_review"
      ? [...new Set([...derivedReasons, ...(intent.reviewReasons ?? [])])]
      : derivedReasons;
  // Old workers stored this normal review gate as INVALID_INPUT. Project the
  // known reasons without rewriting the record or hiding other input failures.
  if (reviewReasons.length && errorCode === "INVALID_INPUT") errorCode = null;
  if (["queued", "processing"].includes(state)) {
    if (
      ["staged", "validating", "parsing"].includes(record.status.state) ||
      // A ready scan keeps its text checkpoint during model work. This
      // projection must not treat that checkpoint as a request to parse again.
      (resumableTextParse(record) &&
        !(
          record.status.state === "awaiting_confirmation" &&
          record.largePdfPreparation?.state === "ready" &&
          record.status.modelJob
        )) ||
      (record.visualPreparation?.state === "collecting" &&
        record.autoProcess?.generateExercises !== false)
    )
      stage = "parse";
    else if (
      record.status.modelJob &&
      ["queued", "running", "unknown"].includes(record.status.modelJob.state)
    )
      stage = "recognize";
    else if (record.status.state === "awaiting_confirmation") stage = "archive";
  }
  const facts = intakeRecordFacts(record);
  const plan = record.visualBatches ?? record.textBatches;
  const batches =
    plan &&
    stage === "recognize" &&
    plan.ownerId === record.ownerId &&
    plan.intakeId === record.status.intakeId &&
    plan.parentOperationId === record.status.modelJob?.operationId &&
    Array.isArray(plan.batches) &&
    plan.batches.length <= 2000
      ? plan.batches
      : null;
  return uploadQueueItemSchema.parse({
    intakeId: record.status.intakeId,
    filename: record.filename,
    courseId: intent.courseId,
    courseName: intent.courseName,
    uploadedAt: record.uploadedAt,
    updatedAt: record.touchedAt,
    generateExercises: intent.generateExercises,
    state,
    stage,
    errorCode:
      state === "failed" &&
      errorCode === "UNAVAILABLE" &&
      facts.failureDiagnostic === "parser_timeout"
        ? "PARSER_TIMEOUT"
        : errorCode,
    materialVersionId,
    reviewRequired: intent.reviewRequired,
    reviewReasons,
    ...facts,
    ...(batches?.length
      ? {
          recognitionProgress: {
            kind: record.visualBatches ? "visual" : "text",
            completed: batches.filter((batch) => batch?.state === "complete")
              .length,
            total: batches.length,
          },
        }
      : {}),
    ...(state === "needs_review" && record.draft
      ? { reviewWarningCount: record.draft.value.warnings.length }
      : {}),
    ...(state === "archived" &&
    record.status.modelJob?.intent === "recall_questions"
      ? {
          questionGeneration: {
            state:
              record.status.modelJob.state === "cancelled"
                ? "failed"
                : record.status.modelJob.state === "queued" ||
                    record.status.modelJob.state === "running" ||
                    record.status.modelJob.state === "complete" ||
                    record.status.modelJob.state === "failed" ||
                    record.status.modelJob.state === "unknown"
                  ? record.status.modelJob.state
                  : "unknown",
            ...(record.status.modelJob.state === "complete"
              ? {
                  questionCount:
                    record.draft?.value.recallQuestions?.length ||
                    record.status.generatedQuestions?.questions.length ||
                    undefined,
                }
              : {}),
            ...((record.status.modelJob.state === "failed" ||
              record.status.modelJob.state === "unknown") &&
            record.status.failure?.code
              ? { errorCode: record.status.failure.code }
              : {}),
          },
        }
      : {}),
  });
}

// Durable-object still-work and candidate SQL must treat JSON null the same
// as a missing key. json_type('null') is the string 'null', not SQL NULL.
export const ASSEMBLE_COMPLETED_TEXT_BATCHES_SQL = `(
      state='awaiting_confirmation'
      AND json_type(payload,'$.textBatches')='object'
      AND json_array_length(payload,'$.textBatches.batches')>=1
      AND (json_type(payload,'$.draft') IS NULL OR json_type(payload,'$.draft')='null')
      AND json_extract(payload,'$.status.draft') IS NULL
      AND json_extract(payload,'$.status.receipt.materialVersionId') IS NULL
      AND json_extract(payload,'$.status.modelJob.operationId')=json_extract(payload,'$.textBatches.parentOperationId')
      AND json_extract(payload,'$.status.modelJob.state') IN ('failed','unknown','queued')
      AND NOT EXISTS (
        SELECT 1 FROM json_each(payload,'$.textBatches.batches') AS batch
        WHERE json_extract(batch.value,'$.state')!='complete'
           OR typeof(json_extract(batch.value,'$.outputHash'))!='text'
           OR length(json_extract(batch.value,'$.outputHash'))!=64))`;

export function completedTextBatchesNeedDraft(record: IntakeRecord): boolean {
  const plan = record.textBatches;
  const job = record.status.modelJob;
  return (
    !!plan &&
    plan.batches.length > 0 &&
    plan.batches.every(
      (batch) =>
        batch.state === "complete" &&
        typeof batch.outputHash === "string" &&
        sha256.safeParse(batch.outputHash).success,
    ) &&
    !record.draft &&
    !record.status.draft &&
    !record.status.receipt?.materialVersionId &&
    record.status.state === "awaiting_confirmation" &&
    !!job &&
    job.operationId === plan.parentOperationId &&
    ["failed", "unknown", "queued"].includes(job.state)
  );
}

export function recoverableSingleScan(
  record: IntakeRecord,
  now: Date,
  fenceReady = false,
): boolean {
  const job = record.status.modelJob;
  if (record.status.failure?.code === "UNSAFE_OUTPUT") return false;
  return (
    (fenceReady || parallelIntakeRolloutReady()) &&
    !record.textBatches &&
    !record.visualBatches &&
    (job?.state === "unknown" ||
      (job?.state === "running" &&
        !!record.workDeadline &&
        Date.parse(record.workDeadline) <= now.getTime()))
  );
}

export function automaticClaim(
  record: IntakeRecord,
  now: Date,
  fenceReady = false,
  runnerLeaseUntil?: string,
  leaseTokenLive = true,
): IntakeRecord | null {
  // A task may use the runner's remaining window, but never outlive its fence.
  const runnerExpiry =
    runnerLeaseUntil === undefined ? null : Date.parse(runnerLeaseUntil);
  if (
    runnerExpiry !== null &&
    (!Number.isFinite(runnerExpiry) || runnerExpiry <= now.getTime())
  )
    return null;
  const intent = automaticIntent(record);
  const assembleDraft = completedTextBatchesNeedDraft(record);
  if (record.status.failure?.code === "UNSAFE_OUTPUT" && !assembleDraft)
    return null;
  const resumableBatch =
    recoverableSingleScan(record, now, fenceReady) ||
    (!!(record.textBatches || record.visualBatches) &&
      (record.textBatches ?? record.visualBatches)!.parentOperationId ===
        record.status.modelJob?.operationId &&
      (record.status.modelJob?.state === "unknown" ||
        (record.status.modelJob?.state === "running" &&
          !!record.workDeadline &&
          Date.parse(record.workDeadline) <= now.getTime())));
  if (
    !intent ||
    intent.revokedAt ||
    (!["queued", "processing"].includes(intent.state) &&
      !(resumableBatch && intent.state === "unknown") &&
      !assembleDraft &&
      !(
        ["unknown", "paused"].includes(intent.state) &&
        intent.errorCode !== "CANCELLED" &&
        !intent.revokedAt &&
        (record.status.state === "parsing" ||
          record.status.state === "validating") &&
        resumableTextParse(record)
      )) ||
    [
      "committed",
      "cancelled",
      "failed",
      "reclaim_pending",
      "reclaimed",
    ].includes(record.status.state) ||
    (["running", "unknown"].includes(record.status.modelJob?.state ?? "") &&
      !resumableBatch) ||
    Date.parse(record.status.retentionUntil) <= now.getTime() ||
    (intent.lease !== null &&
      Date.parse(intent.lease.until) > now.getTime() &&
      leaseTokenLive)
  )
    return null;
  const next = structuredClone(record);
  next.touchedAt = now.toISOString();
  next.autoProcess = {
    ...intent,
    state: "processing",
    stage:
      record.status.state === "staged" || resumableTextParse(record)
        ? "parse"
        : record.status.modelJob?.state === "queued" ||
            resumableBatch ||
            assembleDraft
          ? "recognize"
          : "archive",
    lease: {
      token: crypto.randomUUID(),
      until: new Date(
        runnerExpiry === null
          ? now.getTime() + 180000
          : Math.min(runnerExpiry, now.getTime() + 300000),
      ).toISOString(),
    },
  };
  return next;
}

export function automaticConsent(intent: AutomaticUploadIntent): string {
  const {
    state,
    stage,
    errorCode,
    lease,
    revokedAt,
    reviewReasons,
    ...consent
  } = intent;
  void state;
  void stage;
  void errorCode;
  void lease;
  void revokedAt;
  void reviewReasons;
  return JSON.stringify(consent);
}
