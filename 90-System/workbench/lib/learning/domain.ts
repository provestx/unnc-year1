import { z } from "zod";
import {
  understandingRequestSchema,
  understandingExplanationSchema,
  type UnderstandingContext,
  type UnderstandingHistory,
} from "./understanding";
import { reviewPlanSchema } from "./review";
import type { LearningHistoryStatus } from "./history-status";
import { uuid, sha256, sourceUnitSchema } from "../stage2-contracts";
import type { InitialQuestionSet, TrustedPrincipal } from "../stage2-contracts";

const revision = z.string().min(1).max(120);
const questionId = z.string().min(1).max(120);
export const selectionSchema = z
  .object({
    materialVersionId: uuid,
    setId: uuid,
    setRevision: revision,
    questionIds: z.array(questionId).min(1).max(20),
  })
  .strict()
  .refine((v) => new Set(v.questionIds).size === v.questionIds.length);
export type Selection = z.infer<typeof selectionSchema>;
export type QuestionSetRef = Omit<Selection, "questionIds">;
export const guidedBasisSchema = z
  .object({ sessionId: uuid, answerId: uuid })
  .strict();
export const guidedSchema = z
  .object({
    basis: guidedBasisSchema,
    questionId,
    prompt: z.string().min(1).max(4000),
    state: z.enum(["answering", "needs_correction", "passed"]),
  })
  .strict();
export type GuidedContext = z.infer<typeof guidedSchema>;
export const reviewLegacyProofSchema = z
  .object({
    taskId: z.string().regex(/^site_[0-9a-f-]{36}$/),
    receiptHash: sha256,
    receiptDigest: sha256,
  })
  .strict();
export const followupCandidateSchema = z
  .object({
    source: selectionSchema,
    basis: guidedBasisSchema,
    questionId,
    prompt: z.string().min(1).max(4000),
    feedback: z.string().min(1).max(2000),
  })
  .strict();
export type FollowupCandidate = z.infer<typeof followupCandidateSchema>;
export const followupCursorSchema = z
  .object({
    ownerId: uuid,
    updatedAt: z.string().min(1).max(64),
    sessionId: uuid,
    answerId: uuid,
    materialVersionId: uuid.nullable(),
  })
  .strict();
export type FollowupCursor = z.infer<typeof followupCursorSchema>;
export const followupHistoryCursorSchema = z
  .object({
    ownerId: uuid,
    materialVersionId: uuid.nullable(),
    updatedAt: z.string().min(1).max(64),
    sessionId: uuid,
  })
  .strict();
export type FollowupHistoryCursor = z.infer<typeof followupHistoryCursorSchema>;
// Old nextPrompt strings are not automatically usable small questions. Retain
// unavailable history instead of mechanically splitting or inventing prompts.
export function usableGuidedPrompt(prompt: string, original: string): boolean {
  const clean = (value: string) =>
    value.normalize("NFKC").replace(/\s+/gu, "").toLowerCase();
  return (
    prompt.length <= 600 &&
    clean(prompt) !== clean(original) &&
    (prompt.match(/[?？]/gu)?.length ?? 0) === 1 &&
    /[?？]\s*$/u.test(prompt) &&
    // Labels introduce answers/hints or lists; mentioning "your answer" inside
    // a question does not. Newlines can format a formula, and 1.5 is no list.
    !/(?:^|[\r\n])\s*(?:\d+[.)、](?=\s)|[①②③④⑤]|(?:参考答案|答案|要点|提示|hint|answer|key points)\s*[:：])/iu.test(
      prompt,
    )
  );
}
export const learningQuestionSchema = z
  .object({
    questionId,
    prompt: z.string().min(1).max(4000),
    rubricPoints: z.array(z.string().min(1).max(300)).min(1).max(5).optional(),
    sources: z
      .array(
        z
          .object({
            page: z.number().int().min(1).max(2000),
            excerptHash: sha256,
            unit: sourceUnitSchema.optional(),
          })
          .strict(),
      )
      .min(1)
      .max(20),
    sourceText: z
      .array(
        z
          .object({
            page: z.number().int().min(1).max(2000),
            excerptHash: sha256,
            unit: sourceUnitSchema.optional(),
            text: z.string().min(1).max(4000),
          })
          .strict(),
      )
      .min(1)
      .max(20)
      .optional(),
  })
  .strict();
export const initialSetSchema = z
  .object({
    setId: uuid,
    materialVersionId: uuid,
    revision,
    provenance: z.enum([
      "existing_verified",
      "generated_verified",
      "private_original",
      "private_ocr",
      "private_pages",
    ]),
    // Private page fragments can cover all 2,000 parsed pages plus up to
    // 1,000,000 / 4,000 additional chunks. Recall question sets stay capped.
    questions: z.array(learningQuestionSchema).min(1).max(2250),
  })
  .strict()
  .refine(
    (v) =>
      (v.provenance === "private_pages" || v.questions.length <= 100) &&
      new Set(v.questions.map((q) => q.questionId)).size === v.questions.length,
  );
export type VerifiedSource = {
  selection: Selection;
  questions: InitialQuestionSet["questions"];
  fingerprint: string;
  qualificationRevision?: string;
};
const mutation = {
  operationId: uuid,
  sessionId: uuid,
  expectedRevision: revision,
};
export const openSchema = z
  .object({
    operationId: uuid,
    source: selectionSchema,
    mode: z.enum(["recall", "drill", "understanding"]).optional(),
    understanding: understandingRequestSchema.optional(),
    basis: guidedBasisSchema.optional(),
    reviewBasis: guidedBasisSchema.optional(),
  })
  .strict()
  .refine(
    (v) =>
      (v.mode === "understanding") === !!v.understanding &&
      (v.mode !== "understanding" || v.source.questionIds.length === 1),
  )
  .refine((v) =>
    v.mode === "drill"
      ? !!v.basis && v.source.questionIds.length === 1
      : !v.basis,
  )
  .refine(
    (v) =>
      !v.reviewBasis ||
      (v.mode === "recall" && v.source.questionIds.length === 1),
  );
// One editable draft per single-question drill. Only a grade admission
// promotes it to an immutable answer. No client-supplied prior text.
export const guidedSubmissionSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("full") }).strict(),
  z.object({ mode: z.literal("supplement"), baseAnswerId: uuid }).strict(),
]);
export type GuidedSubmission = z.infer<typeof guidedSubmissionSchema>;
export const guidedDraftSchema = z
  .object({
    text: z.string().min(1).max(8000),
    target: guidedSubmissionSchema,
    updatedAt: z.string().datetime({ offset: true }),
    paused: z.literal(true).optional(),
  })
  .strict();
export const saveSchema = z
  .object({
    ...mutation,
    questionId,
    answer: z.string().max(8000),
    answerKind: z.enum(["text", "dont_know"]).optional(),
    condition: z.enum(["unknown", "independent", "hinted"]).optional(),
    draft: z.boolean().optional(),
    guidedSubmission: guidedSubmissionSchema.optional(),
  })
  .strict()
  .refine((value) => value.answerKind !== "dont_know" || value.answer === "");
export const mutationSchema = z.object(mutation).strict();
export const gradeRequestSchema = mutationSchema.extend({
  confirmedBaseAnswerId: uuid.optional(),
});
export const gradeFailureSchema = z
  .object({
    answerId: uuid,
    questionId,
    reason: z.enum(["invalid", "missing", "duplicate", "mismatch"]),
    formatRaw: z.string().max(4000).optional(),
    formatTruncated: z.boolean().optional(),
  })
  .strict();
export const gradeSchema = z
  .object({
    schemaVersion: z.literal("unnc-private-grade-v1"),
    items: z
      .array(
        z
          .object({
            answerId: uuid,
            questionId,
            verdict: z.enum(["correct", "partial", "incorrect"]),
            errorKind: z.enum(["none", "minor", "core"]),
            feedback: z.string().min(1).max(2000),
            understanding: understandingExplanationSchema.optional(),
            // A versioned guided response may include a fourth or fifth
            // string. Keep these for inspection, never promote them to a
            // required point. Other flows still enforce three at validation.
            keyPoints: z
              .array(z.string().min(1).max(300))
              .min(1)
              .max(5)
              .optional(),
            keyPointsIncomplete: z.boolean().optional(),
            guidedPoints: z
              .object({
                passed: z.array(z.string().trim().min(1).max(300)).max(5),
                missing: z.array(z.string().trim().min(1).max(300)).max(5),
              })
              .strict()
              .optional(),
            formatIssues: z
              .array(
                z
                  .object({
                    field: z.enum([
                      "keyPoints",
                      "missingPoints",
                      "allPoints",
                      "report",
                      "other",
                    ]),
                    raw: z.string().max(4000),
                    truncated: z.boolean(),
                  })
                  .strict(),
              )
              .max(5)
              .optional(),
            // Optional for stored v1 reports. null means evidence was insufficient;
            // [] explicitly records that no omissions were found.
            report: z
              .object({
                review: reviewPlanSchema.nullable().optional(),
                missingPointsIncomplete: z.boolean().optional(),
                allPointsIncomplete: z.boolean().optional(),
                missingPoints: z
                  .array(z.string().trim().min(1).max(300))
                  .max(12)
                  .nullable(),
                allPoints: z
                  .array(z.string().trim().min(1).max(300))
                  .min(1)
                  .max(12)
                  .nullable(),
              })
              .strict()
              .optional(),
            nextPrompt: z.string().min(1).max(4000),
            sources: z
              .array(
                z
                  .object({
                    page: z.number().int().min(1).max(2000),
                    excerptHash: sha256,
                    unit: sourceUnitSchema.optional(),
                  })
                  .strict(),
              )
              .min(1)
              .max(20),
          })
          .strict()
          .refine(
            (v) =>
              (v.verdict === "correct" && v.errorKind === "none") ||
              (v.verdict === "partial" && v.errorKind !== "none") ||
              (v.verdict === "incorrect" && v.errorKind === "core"),
          ),
      )
      .min(0)
      .max(20),
    failures: z.array(gradeFailureSchema).min(1).max(20).optional(),
    formatUnmatched: z
      .object({ raw: z.string().max(4000), truncated: z.boolean() })
      .strict()
      .optional(),
  })
  .strict();
export type ValidatedGrade = z.infer<typeof gradeSchema>;
export type Answer = {
  answerId: string;
  questionId: string;
  text: string;
  kind?: "text" | "dont_know";
  guidedSubmission?: GuidedSubmission;
  // Independent is a learner report; absent legacy conditions are unknown.
  condition?: "unknown" | "independent" | "hinted";
  savedAt: string;
  grade: ValidatedGrade["items"][number] | null;
};
// Guided practice previously rejected empty text, so this combination is
// reserved for an explicit "not yet" choice and remains readable by old code.
export function isGuidedUnknownAnswer(answer: Answer | undefined): boolean {
  return (
    !!answer &&
    answer.kind === "text" &&
    answer.text === "" &&
    answer.condition === "unknown" &&
    answer.grade === null
  );
}
// Kept outside guided: the prompt and grading context are immutable model evidence.
export const followupStateSchema = z.enum(["paused", "ended"]);
export type FollowupState = z.infer<typeof followupStateSchema>;
export const followupCheckSchema = z
  .object({
    sessionId: uuid,
    operationId: uuid,
    answerId: uuid,
    questionId,
    text: z.string().min(1).max(8000),
    submittedAt: z.string().datetime({ offset: true }),
    usage: z
      .object({
        delivery: z.enum(["not_sent", "answered", "unknown"]),
        accounting: z.enum(["external", "historical", "none", "unknown"]),
        questions: z.number().int().min(0).max(1).nullable(),
      })
      .strict(),
  })
  .strict();
export type FollowupCheck = z.infer<typeof followupCheckSchema>;

export type GradeJob = {
  operationId: string;
  attemptId: string;
  requestHash: string;
  state:
    | "queued"
    | "running"
    | "validated"
    | "complete"
    | "failed"
    | "unknown"
    | "cancelled";
  authorizationRevision?: string;
  failureCode?: string;
  answerIds: readonly string[];
  validatedGrade?: ValidatedGrade;
  delivery?: "not_sent" | "possibly_sent" | "returned";
};
// validated is durable model output awaiting atomic answer projection;
// it becomes complete only after that projection commits. A cancelled job can
// still have uncertain delivery, so its state alone cannot permit archiving.
export function archiveBlockedByGrade(
  job: GradeJob | null | undefined,
): boolean {
  return (
    !!job &&
    (["queued", "running", "validated", "unknown"].includes(job.state) ||
      job.delivery === "possibly_sent")
  );
}
// Same 作答 as an acknowledged-uncertain job. Save always mints a new
// answerId, so identity is questionId + text, not the current row id.
export function sameAnswersAsUncertainJob(
  job: GradeJob | null | undefined,
  latest: readonly { answerId: string; questionId: string; text: string }[],
  recorded: readonly {
    answerId: string;
    questionId: string;
    text: string;
  }[] = latest,
): boolean {
  if (
    !job ||
    job.failureCode !== "GRADE_UNCERTAIN" ||
    job.state !== "failed" ||
    job.answerIds.length === 0
  )
    return false;
  const billed = job.answerIds.map((id) =>
    recorded.find((answer) => answer.answerId === id),
  );
  if (
    billed.some((answer) => !answer) ||
    billed.length !== latest.length ||
    billed.length !== job.answerIds.length
  )
    return false;
  const key = (answer: { questionId: string; text: string }) =>
    `${answer.questionId}\0${answer.text}`;
  return [...billed]
    .map((answer) => key(answer!))
    .sort()
    .every((item, index) => item === [...latest].map(key).sort()[index]);
}
export const learningArchiveBlockedMessage =
  "批改仍在处理或结果待确认，暂不能删除此练习。请刷新当前练习核对状态，待批改完成或明确失败后再删除；状态持续未决时请联系管理员核对原批改，不要重复提交批改。";
export type LearningSession = {
  ownerId: string;
  sessionId: string;
  revision: string;
  source: VerifiedSource;
  mode?: "recall" | "drill" | "understanding";
  understanding?: UnderstandingContext;
  guided?: GuidedContext;
  guidedDraft?: z.infer<typeof guidedDraftSchema>;
  followupState?: FollowupState;
  reviewBasis?: z.infer<typeof guidedBasisSchema>;
  reviewLegacyTask?: z.infer<typeof reviewLegacyProofSchema>;
  answers: Answer[];
  job: GradeJob | null;
  state: "active" | "archived";
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
  retentionUntil: string | null;
  // Response-only: historical verified content remains readable after an epoch change.
  readOnly?: boolean;
};
export type Receipt = {
  status: "saved";
  operationId: string;
  requestHash: string;
  sessionId: string;
  revision: string;
};
export type SqlCheck = {
  sql: string;
  bindings: readonly (string | number | null)[];
};
// Checks must throw in the SAME D1 batch when the exact authenticated session,
// grant revision or source availability is no longer valid. Never accept these
// statements from HTTP input. No permissive/default guard is provided.
export interface LearningCommitGuard {
  checks(
    principal: TrustedPrincipal,
    source: VerifiedSource | null,
    signal?: AbortSignal,
  ): Promise<readonly SqlCheck[]>;
}
export type CommitPlan = {
  ownerId: string;
  route: string;
  operationId: string;
  requestHash: string;
  expectedRevision: string | null;
  session: LearningSession;
  checks: readonly SqlCheck[];
  backgroundExecution?: true;
  reviewTaskCompletion?: {
    expectedPayload: string | null;
    nextPayload: string | null;
    receiptPayload: string | null;
    legacyReceiptPayload?: string;
  };
};
export type LearningHistoryEntry = Pick<
  LearningSession,
  "sessionId" | "revision" | "state" | "createdAt" | "updatedAt" | "mode"
>;
export type LearningHistorySummary = {
  status?: LearningHistoryStatus;
  understandingQuestion?: string;
  understandingHistory?: UnderstandingHistory;
  followupPrompt?: string;
  followupState?: FollowupState;
  incorrectQuestions?: number;
  availableFollowups?: number;
  understandingPage?: number;
  understandingTopic?: string;
  understandingAssistance?: Answer["condition"];
  understandingCheck?: "correct" | "partial" | "incorrect" | "pending";
  basis?: z.infer<typeof guidedBasisSchema>;
  materialVersionId: string;
  materialTitle: string | null;
  answeredQuestions: number;
  dontKnowQuestions?: number;
  gradedQuestions?: number;
  totalQuestions: number;
  hasFeedback: boolean;
  sourceAvailable: boolean;
  readOnly: boolean;
  continuation?: ReturnType<
    typeof import("./continuation").learningContinuation
  >;
  jobOperationId?: string | null;
};
// Internal projection: source evidence stays on the server; no answer body is
// needed by the service to enrich the public recovery list.
export type LearningHistorySnapshot = {
  status?: LearningHistoryStatus;
  understandingQuestion?: string;
  understandingHistory?: UnderstandingHistory;
  followupPrompt?: string;
  followupState?: FollowupState;
  incorrectQuestions?: number;
  availableFollowups?: number;
  understandingPage?: number;
  understandingTopic?: string;
  understandingAssistance?: Answer["condition"];
  understandingCheck?: "correct" | "partial" | "incorrect" | "pending";
  basis?: z.infer<typeof guidedBasisSchema>;
  entry: LearningHistoryEntry;
  source: VerifiedSource;
  answeredQuestions: number;
  dontKnowQuestions?: number;
  gradedQuestions?: number;
  totalQuestions: number;
  hasFeedback: boolean;
  continuation?: ReturnType<
    typeof import("./continuation").learningContinuation
  >;
  jobOperationId?: string | null;
};
export type GradeDelivery = {
  delivery: "not_sent" | "answered" | "unknown";
  accounting: "external" | "historical" | "none" | "unknown";
  questions: number | null;
};
export interface LearningRepository {
  followupOperation?(
    ownerId: string,
    sessionId: string,
    answerId: string,
  ): Promise<string | null>;
  gradeDelivery?(
    ownerId: string,
    sessionId: string,
    operationId: string,
    attempt?: { attemptId: string; requestHash: string; fingerprint: string },
  ): Promise<GradeDelivery>;
  tutorialComplete?(ownerId: string): Promise<boolean>;
  completeTutorial?(
    ownerId: string,
    sessionId: string,
    revision: string,
    checks: readonly SqlCheck[],
    now: string,
  ): Promise<void>;
  taskDeadlineEvidence?(
    ownerId: string,
    taskIds: readonly string[],
  ): Promise<{
    rows: readonly { taskId: string; evidence: string }[];
    limited: boolean;
  }>;
  readReviewPreferences?(
    ownerId: string,
  ): Promise<import("./review-preferences").ReviewPreferences>;
  writeReviewPreferences?(
    ownerId: string,
    input: import("./review-preferences").ReviewPreferencesRequest,
    hash: string,
    checks: readonly SqlCheck[],
    now: string,
  ): Promise<import("./review-preferences").ReviewPreferenceReceipt>;
  reviewWatermark?(ownerId: string): Promise<number>;
  hasActiveFollowup?(
    ownerId: string,
    basis: z.infer<typeof guidedBasisSchema>,
  ): Promise<boolean>;
  activeFollowupSession?(
    ownerId: string,
    basis: z.infer<typeof guidedBasisSchema>,
  ): Promise<string | null>;
  archivedReviewOperationIds?(ownerId: string): Promise<readonly string[]>;
  activeReviewAttempts?(
    ownerId: string,
  ): Promise<readonly { operationId: string; submitted: boolean }[]>;
  legacyReviewReceiptHash?(
    ownerId: string,
    answerId: string,
  ): Promise<{
    requestHash: string;
    receiptDigest: string;
    payload: string;
    task: Record<string, unknown>;
  } | null>;
  legacyReviewCandidates?(
    ownerId: string,
    taskIds: readonly string[],
  ): Promise<readonly import("../../cloud/review-task-link").ReviewTaskLink[]>;
  reviewEvidence?(ownerId: string): Promise<
    readonly {
      order: number;
      route: "save" | "grade.complete";
      sessionId: string;
      selection: Selection;
      fingerprint: string;
      questionId: string;
      answerId: string;
      day: string;
      anchorDay: string;
      result: "dont_know" | "correct" | "partial" | "incorrect";
      condition: "unknown" | "independent" | "hinted";
    }[]
  >;
  calendarActivity?(
    ownerId: string,
    from: string,
    to: string,
  ): Promise<
    Record<string, import("./calendar-provenance").CalendarActivityDay>
  >;
  answerSession?(
    ownerId: string,
    answerId: string,
  ): Promise<LearningSession | null>;
  monitoringSessions?(
    ownerId: string,
    limit: number,
  ): Promise<readonly LearningSession[]>;
  coveredQuestionIds?(
    ownerId: string,
    source: QuestionSetRef,
  ): Promise<readonly string[]>;
  dashboardAnswerFacts?(ownerId: string): Promise<{
    facts: readonly import("./dashboard").DashboardAnswerFact[];
    limited: boolean;
  }>;
  dashboardQuestionCounts?(
    ownerId: string,
  ): Promise<readonly { materialVersionId: string; questionCount: number }[]>;
  session(ownerId: string, sessionId: string): Promise<LearningSession | null>;
  history(
    ownerId: string,
    limit: number,
    kind?: "practice" | "understanding",
    before?: { updatedAt: string; sessionId: string },
  ): Promise<
    readonly Pick<
      LearningSession,
      "sessionId" | "revision" | "state" | "createdAt" | "updatedAt" | "mode"
    >[]
  >;
  historySummaries?(
    ownerId: string,
    limit: number,
    kind?: "practice" | "understanding" | "drill",
    options?: {
      materialVersionId?: string;
      cursor?: FollowupHistoryCursor;
      activeOnly?: boolean;
      includeFollowups?: boolean;
      before?: { updatedAt: string; sessionId: string };
    },
  ): Promise<readonly LearningHistorySnapshot[]>;
  operation(
    ownerId: string,
    route: string,
    operationId: string,
  ): Promise<Receipt | null>;
  operationSnapshot?(
    ownerId: string,
    route: string,
    operationId: string,
  ): Promise<LearningSession | null>;
  commit(plan: CommitPlan): Promise<{ receipt: Receipt; applied: boolean }>;
  passedFollowupAnswerIds?(
    ownerId: string,
    sessionId: string,
  ): Promise<string[]>;
  hasPassedFollowup?(
    ownerId: string,
    basis: z.infer<typeof guidedBasisSchema>,
  ): Promise<boolean>;
  followupBases?(
    ownerId: string,
  ): Promise<readonly z.infer<typeof guidedBasisSchema>[]>;
}
const learningErrorReason = z.string().regex(/^[a-z0-9-]{1,40}$/);
export const learningErrorDetailSchema = z
  .object({
    reason: learningErrorReason.optional(),
    conflictSessionId: uuid.optional(),
  })
  .strict();
export type LearningErrorDetail = z.infer<typeof learningErrorDetailSchema>;
export class LearningError extends Error {
  readonly reason?: string;
  readonly conflictSessionId?: string;
  constructor(
    readonly code:
      | "FORBIDDEN"
      | "NOT_FOUND"
      | "INVALID_INPUT"
      | "REVISION_CONFLICT"
      | "IDEMPOTENCY_CONFLICT"
      | "SOURCE_UNAVAILABLE"
      | "MODEL_DISABLED"
      | "UNSAFE_OUTPUT"
      | "UNAVAILABLE"
      | "GRADE_UNCERTAIN"
      | "ARCHIVE_BLOCKED",
    readonly status = 400,
    readonly retryable = false,
    readonly answerLimit = false,
    detail?: LearningErrorDetail,
  ) {
    super(code);
    this.name = "LearningError";
    const parsed = learningErrorDetailSchema.safeParse(detail ?? {});
    if (parsed.success) {
      this.reason = parsed.data.reason;
      this.conflictSessionId = parsed.data.conflictSessionId;
    }
  }
}
