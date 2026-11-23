import { z } from "zod";
import {
  CONTRACT_VERSION,
  aiDraftSchema,
  intakeStates,
  sha256,
  uuid,
  intakeDocumentSchema,
  intakeFailureDiagnosticSchema,
  modelJobSchema,
  type IntakeStatus,
} from "../stage2-contracts";
import { IntakeError } from "./errors";
const revision = z.string().min(1).max(120);
const timestamp = z.string().datetime({ offset: true });
const codes = z.enum([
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
]);
const receipt = z
  .object({
    receiptId: uuid,
    intakeId: uuid,
    accountId: uuid,
    serverSha256: sha256,
    byteLength: z.number().int().min(1).max(100_000_000),
    originalId: uuid,
    verifiedAt: timestamp,
    materialVersionId: uuid.nullable(),
    committedAt: timestamp.nullable(),
  })
  .strict();
export const intakeStatusSchema = z
  .object({
    contractVersion: z.literal(CONTRACT_VERSION),
    intakeId: uuid,
    revision,
    state: z.enum(intakeStates),
    attempt: z.number().int().min(0).max(1000000),
    receipt: receipt.nullable(),
    document: intakeDocumentSchema.optional(),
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
      .object({ code: codes, retryable: z.boolean() })
      .strict()
      .nullable(),
    failureDiagnostic: intakeFailureDiagnosticSchema.optional(),
    retentionUntil: timestamp,
  })
  .strict();
export function validatedStatus(
  raw: unknown,
  ownerId: string,
  intakeId?: string,
): IntakeStatus {
  const result = intakeStatusSchema.safeParse(raw);
  if (
    !result.success ||
    (intakeId && result.data.intakeId !== intakeId) ||
    (result.data.receipt &&
      (result.data.receipt.accountId !== ownerId ||
        result.data.receipt.intakeId !== result.data.intakeId))
  )
    throw new IntakeError("UNAVAILABLE", 503, true);
  const s = result.data;
  if (
    (s.receipt?.materialVersionId === null) !==
      (s.receipt?.committedAt === null) ||
    (s.state === "committed" &&
      (!s.receipt?.materialVersionId || !s.receipt.committedAt)) ||
    (s.draft && !["awaiting_confirmation", "committed"].includes(s.state)) ||
    (s.generatedQuestions &&
      (s.state !== "committed" ||
        s.draft !== null ||
        s.modelJob?.intent !== "recall_questions" ||
        s.modelJob.state !== "complete" ||
        s.modelJob.operationId !== s.generatedQuestions.operationId))
  )
    throw new IntakeError("UNAVAILABLE", 503, true);
  return s;
}
