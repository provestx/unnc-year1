import {
  understandingContextSchema,
  understandingHistorySchema,
} from "./understanding";
import { validGuidedVersions, sameGuidedTarget } from "./guided-answers";
import { storedRecallModeSchema } from "./legacy-mode";
import { z } from "zod";
import { learningHistoryStatuses } from "./history-status";
import {
  CONTRACT_VERSION,
  sha256,
  uuid,
  type InitialQuestionSet,
  type TrustedPrincipal,
} from "../stage2-contracts";
import {
  gradeSchema,
  isGuidedUnknownAnswer,
  guidedSchema,
  guidedDraftSchema,
  guidedSubmissionSchema,
  followupStateSchema,
  followupCheckSchema,
  guidedBasisSchema,
  reviewLegacyProofSchema,
  followupCandidateSchema,
  followupCursorSchema,
  followupHistoryCursorSchema,
  initialSetSchema,
  gradeRequestSchema,
  mutationSchema,
  openSchema,
  saveSchema,
  selectionSchema,
  type LearningSession,
  type Receipt,
  type FollowupCandidate,
  type FollowupCursor,
  type FollowupHistoryCursor,
} from "./domain";
import { canonical, requestHash } from "../intake/primitives";
import type { FollowupContext } from "./followup-context";
import {
  boundedLearningJson,
  LEARNING_DEFAULT_RESPONSE_MAX_BYTES,
  LEARNING_SESSION_RESPONSE_MAX_BYTES,
} from "./response-capacity";

const timestamp = z.string().datetime({ offset: true });
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const parsed = Date.parse(value + "T00:00:00.000Z");
    return (
      Number.isFinite(parsed) &&
      new Date(parsed).toISOString().slice(0, 10) === value
    );
  });
const questionId = z.string().min(1).max(120);
const sessionSchema = z
  .object({
    ownerId: uuid,
    sessionId: uuid,
    revision: uuid,
    source: z
      .object({
        selection: selectionSchema,
        questions: initialSetSchema.innerType().shape.questions.max(20),
        fingerprint: sha256,
        qualificationRevision: uuid.optional(),
      })
      .strict(),
    mode: z
      .union([storedRecallModeSchema, z.literal("understanding")])
      .optional(),
    guided: guidedSchema.optional(),
    guidedDraft: guidedDraftSchema.optional(),
    followupState: followupStateSchema.optional(),
    reviewBasis: guidedBasisSchema.optional(),
    reviewLegacyTask: reviewLegacyProofSchema.optional(),
    understanding: understandingContextSchema.optional(),
    answers: z
      .array(
        z
          .object({
            answerId: uuid,
            questionId,
            text: z.string().max(8000),
            kind: z.enum(["text", "dont_know"]).optional(),
            condition: z.enum(["unknown", "independent", "hinted"]).optional(),
            savedAt: timestamp,
            grade: gradeSchema.shape.items.element.nullable(),
            guidedSubmission: guidedSubmissionSchema.optional(),
          })
          .strict(),
      )
      .max(100),
    job: z
      .object({
        operationId: uuid,
        attemptId: uuid,
        requestHash: sha256,
        state: z.enum([
          "queued",
          "running",
          "validated",
          "complete",
          "failed",
          "unknown",
          "cancelled",
        ]),
        authorizationRevision: z.string().min(1).max(120).optional(),
        failureCode: z
          .string()
          .regex(/^[A-Z_]{1,40}$/)
          .optional(),
        answerIds: z.array(uuid).min(1).max(20),
        validatedGrade: gradeSchema.optional(),
        delivery: z.enum(["not_sent", "possibly_sent", "returned"]).optional(),
      })
      .strict()
      .nullable(),
    state: z.enum(["active", "archived"]),
    createdAt: timestamp,
    updatedAt: timestamp,
    archivedAt: timestamp.nullable(),
    retentionUntil: timestamp.nullable(),
    readOnly: z.boolean().optional(),
  })
  .strict();
const receiptSchema = z
  .object({
    status: z.literal("saved"),
    operationId: uuid,
    requestHash: sha256,
    sessionId: uuid,
    revision: uuid,
  })
  .strict();
const historyEntry = z
  .object({
    sessionId: uuid,
    revision: uuid,
    state: z.enum(["active", "archived"]),
    createdAt: timestamp,
    updatedAt: timestamp,
    mode: z
      .union([storedRecallModeSchema, z.literal("understanding")])
      .optional(),
    summary: z
      .object({
        materialVersionId: uuid,
        materialTitle: z.string().trim().min(1).max(200).nullable(),
        answeredQuestions: z.number().int().min(0).max(20),
        dontKnowQuestions: z.number().int().min(0).max(20).optional(),
        gradedQuestions: z.number().int().min(0).max(20).optional(),
        totalQuestions: z.number().int().min(1).max(20),
        hasFeedback: z.boolean(),
        status: z.enum(learningHistoryStatuses).optional(),
        understandingQuestion: z.string().trim().min(1).max(2000).optional(),
        understandingHistory: understandingHistorySchema.optional(),
        followupPrompt: z.string().min(1).max(360).optional(),
        followupState: followupStateSchema.optional(),
        incorrectQuestions: z.number().int().min(0).max(20).optional(),
        availableFollowups: z.number().int().min(0).max(20).optional(),
        understandingPage: z.number().int().positive().max(2000).optional(),
        understandingTopic: z.string().max(240).optional(),
        understandingAssistance: z
          .enum(["independent", "hinted", "unknown"])
          .optional(),
        understandingCheck: z
          .enum(["correct", "partial", "incorrect", "pending"])
          .optional(),
        basis: guidedBasisSchema.optional(),
        sourceAvailable: z.boolean(),
        readOnly: z.boolean(),
        continuation: z
          .object({
            status: z.enum(learningHistoryStatuses),
            label: z.string().min(1).max(120),
            detail: z.string().min(1).max(200),
            position: z.string().max(120).nullable(),
            action: z.enum(["history", "report", "resume"]),
            actionLabel: z.string().min(1).max(120),
          })
          .strict()
          .optional(),
        jobOperationId: uuid.nullable().optional(),
      })
      .strict()
      .refine(
        (summary) =>
          summary.answeredQuestions <= summary.totalQuestions &&
          summary.answeredQuestions + (summary.dontKnowQuestions ?? 0) <=
            summary.totalQuestions &&
          (summary.gradedQuestions ?? 0) <= summary.answeredQuestions &&
          (summary.availableFollowups ?? 0) <= summary.totalQuestions &&
          (!summary.hasFeedback ||
            summary.answeredQuestions === summary.totalQuestions) &&
          (!["graded", "needs_correction"].includes(summary.status ?? "") ||
            summary.hasFeedback) &&
          (summary.sourceAvailable || summary.readOnly),
      )
      .optional(),
  })
  .strict();
export const practiceRemainingSchema = z
  .object({
    day,
    month: z
      .string()
      .regex(/^\d{4}-\d{2}$/)
      .optional(),
    questions: z.number().int().min(0).max(100),
    temporaryUnlimitedUntil: z.string().datetime({ offset: true }).optional(),
    practiceCostMicros: z.number().int().min(0).max(100_000_000),
    dailyCostMicros: z.number().int().min(0).max(10_000_000),
    monthlyCostMicros: z.number().int().min(0).max(100_000_000).optional(),
    totalCostMicros: z.number().int().min(0).max(100_000_000),
  })
  .strict();
export type PracticeRemaining = z.infer<typeof practiceRemainingSchema>;
const followupDisplaySchema = z
  .object({
    basis: guidedBasisSchema,
    question: z.string().min(1).max(8000),
    answer: z.string().max(8000),
    feedback: z.string().min(1).max(2000),
    prompt: z.string().min(1).max(4000),
    candidate: followupCandidateSchema.nullable(),
  })
  .strict();
const envelope = {
  contractVersion: z.literal(CONTRACT_VERSION),
  remaining: practiceRemainingSchema.nullable().optional(),
};
const receiptEnvelope = z
  .object({
    ...envelope,
    receipt: receiptSchema,
    session: sessionSchema.optional(),
  })
  .strict();
const errorEnvelope = z
  .object({
    ...envelope,
    error: z
      .object({
        code: z.enum([
          "AUTH_REQUIRED",
          "FORBIDDEN",
          "NOT_FOUND",
          "INVALID_INPUT",
          "REVISION_CONFLICT",
          "IDEMPOTENCY_CONFLICT",
          "SOURCE_UNAVAILABLE",
          "UPLOAD_REQUIRED",
          "MODEL_DISABLED",
          "UNSAFE_OUTPUT",
          "UNAVAILABLE",
          "GRADE_UNCERTAIN",
          "ARCHIVE_BLOCKED",
          "USAGE_LIMIT",
          "ATTEMPT_REPLAY",
          "DAY_CHANGED",
        ]),
        retryable: z.boolean(),
        requestId: uuid,
        reason: z
          .string()
          .regex(/^[a-z0-9-]{1,40}$/)
          .optional(),
        conflictSessionId: uuid.optional(),
      })
      .strict(),
  })
  .strict();

export class LearningClientError extends Error {
  constructor(
    readonly code: string,
    readonly status?: number,
    readonly retryable?: boolean,
    readonly conflictSessionId?: string,
    readonly reason?: string,
  ) {
    super(code);
    this.name = "LearningClientError";
  }
}
export class LearningIdentityMismatchError extends LearningClientError {
  constructor() {
    super("INVALID_RESPONSE");
    this.name = "LearningIdentityMismatchError";
  }
}
export class ConfirmedUnsentGrade extends LearningClientError {
  constructor(readonly session: LearningSession) {
    super("GRADE_NOT_SENT");
  }
}
export class RejectedUnsentGrade extends LearningClientError {
  constructor(code: "MODEL_DISABLED" | "INVALID_INPUT", status: number) {
    super(code, status);
  }
}
// Only request() creates this after validating an actual HTTP error envelope.
// A fetch/network exception carrying the same public error fields is unknown.
class LearningResponseError extends LearningClientError {}
const invalid = () => new LearningClientError("INVALID_RESPONSE");
export function canUsePrivateLearning(principal: TrustedPrincipal): boolean {
  return (
    principal.kind === "account" &&
    uuid.safeParse(principal.accountId).success &&
    principal.dataOwner === principal.accountId &&
    principal.capabilities.includes("own:learning:read") &&
    principal.capabilities.includes("own:learning:write")
  );
}

// No response is rendered before both its schema and authenticated ownership
// have been checked. Private answer text is rendered by React as escaped text.
export function validatedLearningSession(
  value: unknown,
  accountId: string,
  expectedSessionId: string,
): LearningSession {
  const parsed = z.object({ ...envelope, session: sessionSchema }).strict();
  const result = parsed.safeParse(value);
  if (!result.success) throw invalid();
  const session = result.data.session;
  if (session.ownerId !== accountId) throw new LearningIdentityMismatchError();
  const questions = new Map(
    session.source.questions.map((q) => [q.questionId, q]),
  );
  const answers = new Map(session.answers.map((a) => [a.answerId, a]));
  const validGrade = (item: z.infer<typeof gradeSchema>["items"][number]) => {
    const answer = answers.get(item.answerId);
    const question = questions.get(item.questionId);
    return (
      answer?.questionId === item.questionId &&
      answer.kind !== "dont_know" &&
      Boolean(answer.text.trim()) &&
      !!question &&
      item.sources.every((s) =>
        question.sources.some((q) => canonical(q) === canonical(s)),
      )
    );
  };
  if (
    session.sessionId !== expectedSessionId ||
    (session.mode === "understanding") !== !!session.understanding ||
    (session.understanding &&
      (session.source.questions.length !== 1 || session.guided)) ||
    (session.mode === "drill") !== !!session.guided ||
    !validGuidedVersions(session) ||
    (!!session.followupState && !session.guided) ||
    (session.reviewLegacyTask &&
      (!session.reviewBasis ||
        session.reviewLegacyTask.taskId !==
          "site_" + session.reviewBasis.answerId)) ||
    (session.reviewBasis &&
      (session.mode !== "recall" ||
        session.guided ||
        session.source.questions.length !== 1)) ||
    (session.guided &&
      (session.source.questions.length !== 1 ||
        session.guided.questionId !==
          session.source.questions[0].questionId)) ||
    questions.size !== session.source.questions.length ||
    questions.size !== session.source.selection.questionIds.length ||
    session.source.selection.questionIds.some((id) => !questions.has(id)) ||
    answers.size !== session.answers.length ||
    session.answers.some(
      (a) =>
        !questions.has(a.questionId) ||
        (a.kind === "dont_know" && (a.text !== "" || a.grade !== null)) ||
        (a.grade && (!validGrade(a.grade) || a.grade.answerId !== a.answerId)),
    ) ||
    (session.job &&
      (new Set(session.job.answerIds).size !== session.job.answerIds.length ||
        session.job.answerIds.some((id) => !answers.has(id)) ||
        (session.job.validatedGrade &&
          (session.job.validatedGrade.items.length +
            (session.job.validatedGrade.failures?.length ?? 0) !==
            session.job.answerIds.length ||
            new Set([
              ...session.job.validatedGrade.items.map((item) => item.answerId),
              ...(session.job.validatedGrade.failures ?? []).map(
                (item) => item.answerId,
              ),
            ]).size !== session.job.answerIds.length ||
            session.job.validatedGrade.items.some(
              (item) =>
                !session.job!.answerIds.includes(item.answerId) ||
                !validGrade(item),
            ) ||
            session.job.validatedGrade.failures?.some(
              (item) =>
                !session.job!.answerIds.includes(item.answerId) ||
                answers.get(item.answerId)?.questionId !== item.questionId ||
                answers.get(item.answerId)?.kind === "dont_know" ||
                !answers.get(item.answerId)?.text.trim(),
            ))))) ||
    (session.state === "active" &&
      (session.archivedAt !== null || session.retentionUntil !== null)) ||
    (session.state === "archived" &&
      (!session.archivedAt || !session.retentionUntil))
  )
    throw invalid();
  return session;
}

async function boundedJson(
  response: Response,
  limit = LEARNING_DEFAULT_RESPONSE_MAX_BYTES,
): Promise<unknown> {
  try {
    return await boundedLearningJson(response, limit);
  } catch {
    throw invalid();
  }
}
export type LearningHistory = z.infer<typeof historyEntry>[];
export type LearningRoute =
  | "open"
  | "answer"
  | "grade"
  | "cancel"
  | "archive"
  | "restore"
  | "pause"
  | "end"
  | "resume";
type Open = z.infer<typeof openSchema>;
type Save = z.infer<typeof saveSchema>;
type Mutation = z.infer<typeof gradeRequestSchema>;
export type LearningMutationInput =
  | Omit<Open, "operationId">
  | Omit<Save, "operationId">
  | Omit<Mutation, "operationId">;
type Payload = Open | Save | Mutation;

export function createLearningClient(options: {
  accountId: string;
  csrfToken: string;
  signal: AbortSignal;
  fetch?: typeof fetch;
  onRemaining?: (remaining: PracticeRemaining | null) => void;
}) {
  if (!uuid.safeParse(options.accountId).success || !options.csrfToken)
    throw new LearningClientError("FORBIDDEN");
  const send = options.fetch ?? globalThis.fetch.bind(globalThis);
  let remainingRead = 0;
  const request = async (
    path: string,
    body?: unknown,
    responseLimit = LEARNING_DEFAULT_RESPONSE_MAX_BYTES,
    includeSession = false,
    backgroundGrade = false,
    understandingHistory = false,
    readSignal?: AbortSignal,
    includeFollowups = false,
  ): Promise<unknown> => {
    const signal = readSignal
      ? AbortSignal.any([options.signal, readSignal])
      : options.signal;
    if (signal.aborted) throw new LearningClientError("ABORTED");
    // Initial questions and their coverage do not carry quota and must
    // not suppress a concurrent history/session quota update.
    const read =
      path.startsWith("learning/") &&
      !path.startsWith("learning/history?coverage=")
        ? ++remainingRead
        : 0;
    let response: Response;
    try {
      response = await send("/api/local/v2/" + path, {
        credentials: "same-origin",
        cache: "no-store",
        signal,
        ...(path === "learning/history" || path.startsWith("learning/history?")
          ? {
              headers: {
                "X-Learning-History": understandingHistory
                  ? "understanding-summary"
                  : "summary",
                "X-Learning-Continuation": "1",
                ...(!understandingHistory && includeFollowups
                  ? { "X-Learning-Followups": "1" }
                  : {}),
              },
            }
          : {}),
        ...(body === undefined
          ? {}
          : {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "X-Workbench-CSRF": options.csrfToken,
                "X-Guided-Answer-Contract": "2",
                ...(includeSession ? { "X-Learning-Readback": "session" } : {}),
                ...(backgroundGrade
                  ? { "X-Learning-Execution": "background" }
                  : {}),
              },
              body: JSON.stringify({
                contractVersion: CONTRACT_VERSION,
                ...(body as object),
              }),
            }),
      });
    } catch (error) {
      if (
        signal.aborted ||
        (error instanceof DOMException &&
          (error.name === "AbortError" || error.name === "TimeoutError"))
      )
        throw new LearningClientError("ABORTED");
      throw error;
    }
    let value: unknown;
    try {
      value = await boundedJson(
        response,
        response.ok ? responseLimit : LEARNING_DEFAULT_RESPONSE_MAX_BYTES,
      );
    } catch (error) {
      if (response.status === 401 || response.status === 403)
        throw new LearningClientError(
          response.status === 401 ? "AUTH_REQUIRED" : "FORBIDDEN",
          response.status,
          false,
        );
      throw error;
    }
    if (signal.aborted) throw new LearningClientError("ABORTED");
    const remaining = practiceRemainingSchema
      .nullable()
      .safeParse((value as { remaining?: unknown } | null)?.remaining);
    if (remaining.success && read > 0 && read === remainingRead)
      options.onRemaining?.(remaining.data);
    if (!response.ok) {
      const parsed = errorEnvelope.safeParse(value);
      throw parsed.success
        ? new LearningResponseError(
            parsed.data.error.code === "INVALID_INPUT" &&
              response.headers.get("X-Learning-Answer-Limit") === "1"
              ? "ANSWER_LIMIT"
              : parsed.data.error.code,
            response.status,
            parsed.data.error.retryable,
            parsed.data.error.conflictSessionId,
            parsed.data.error.reason,
          )
        : response.status === 401 || response.status === 403
          ? new LearningResponseError(
              response.status === 401 ? "AUTH_REQUIRED" : "FORBIDDEN",
              response.status,
              false,
            )
          : invalid();
    }
    return value;
  };
  const mutateWithSession = async (
    route: LearningRoute,
    payload: Payload,
    backgroundGrade = false,
  ): Promise<{ receipt: Receipt; session?: LearningSession }> => {
    const schema =
      route === "open"
        ? openSchema
        : route === "answer"
          ? saveSchema
          : route === "grade"
            ? gradeRequestSchema
            : mutationSchema;
    const input = schema.parse(payload);
    const hash = await requestHash(input);
    let value: unknown;
    try {
      value = await request(
        "learning/" + route,
        input,
        LEARNING_SESSION_RESPONSE_MAX_BYTES,
        true,
        backgroundGrade,
      );
    } catch (error) {
      if (
        !(error instanceof LearningResponseError) ||
        error.code !== "SOURCE_UNAVAILABLE" ||
        !["open", "answer", "grade"].includes(route)
      )
        throw error;
      const query = new URLSearchParams({
        route,
        operationId: input.operationId,
      });
      const found = z
        .object({ ...envelope, receipt: receiptSchema.nullable() })
        .strict()
        .parse(await request("learning/operation-receipt?" + query));
      if (!found.receipt) throw error;
      value = { contractVersion: CONTRACT_VERSION, receipt: found.receipt };
    }
    const parsed = receiptEnvelope.safeParse(value);
    if (
      !parsed.success ||
      parsed.data.receipt.operationId !== input.operationId ||
      parsed.data.receipt.requestHash !== hash ||
      ("sessionId" in input &&
        parsed.data.receipt.sessionId !== input.sessionId)
    )
      throw invalid();
    const { receipt, session: embedded } = parsed.data;
    if (!embedded) return { receipt };
    const session = validatedLearningSession(
      { contractVersion: CONTRACT_VERSION, session: embedded },
      options.accountId,
      receipt.sessionId,
    );
    const saved = route === "answer" ? saveSchema.parse(input) : undefined;
    if (
      saved &&
      session.guided &&
      saved.draft &&
      saved.answerKind !== "dont_know"
    ) {
      const draft = session.guidedDraft;
      if (
        !draft ||
        draft.paused ||
        draft.text !== saved.answer ||
        session.guided.questionId !== saved.questionId ||
        !sameGuidedTarget(
          draft.target,
          saved.guidedSubmission ?? { mode: "full" },
        )
      )
        throw invalid();
    } else if (saved) {
      const answer = session.answers.findLast(
        (item) => item.questionId === saved.questionId,
      );
      const unknown =
        session.mode === "drill" &&
        saved.answerKind === "dont_know" &&
        isGuidedUnknownAnswer(answer);
      if (
        answer?.text !== saved.answer ||
        (!unknown && (answer.kind ?? "text") !== (saved.answerKind ?? "text"))
      )
        throw invalid();
    }
    // A grade receipt acknowledges acceptance; its job may already have advanced
    // through settlement/completion. Every other embedded snapshot must be the
    // exact committed revision. Later concurrent revisions use GET recovery.
    if (
      (route === "grade"
        ? session.job?.operationId !== receipt.operationId
        : session.revision !== receipt.revision) ||
      ("source" in input &&
        canonical(session.source.selection) !== canonical(input.source))
    )
      throw invalid();
    return { receipt, session };
  };
  return {
    async initial(
      materialVersionId: string,
      purpose?: "understanding",
    ): Promise<InitialQuestionSet | null> {
      uuid.parse(materialVersionId);
      const value = await request(
        "materials/initial-questions?materialVersionId=" +
          encodeURIComponent(materialVersionId) +
          (purpose === "understanding" ? "&purpose=understanding" : ""),
        undefined,
        purpose === "understanding"
          ? LEARNING_SESSION_RESPONSE_MAX_BYTES
          : LEARNING_DEFAULT_RESPONSE_MAX_BYTES,
      );
      if (value === null) return null;
      const parsed = initialSetSchema.safeParse(value);
      if (
        !parsed.success ||
        parsed.data.materialVersionId !== materialVersionId
      )
        throw invalid();
      return parsed.data;
    },
    async coveredQuestions(set: InitialQuestionSet, signal: AbortSignal) {
      const query = new URLSearchParams({
        coverage: "1",
        materialVersionId: uuid.parse(set.materialVersionId),
      });
      const result = z
        .object({
          ...envelope,
          coverage: z
            .object({
              ownerId: z.literal(options.accountId),
              materialVersionId: z.literal(set.materialVersionId),
              setId: z.literal(set.setId),
              setRevision: z.literal(set.revision),
              questionIds: z.array(questionId).max(100),
            })
            .strict(),
        })
        .strict()
        .safeParse(
          await request(
            "learning/history?" + query,
            undefined,
            LEARNING_DEFAULT_RESPONSE_MAX_BYTES,
            false,
            false,
            false,
            AbortSignal.any([signal, AbortSignal.timeout(15000)]),
          ),
        );
      if (!result.success) throw invalid();
      const ids = new Set(result.data.coverage.questionIds);
      if (
        ids.size !== result.data.coverage.questionIds.length ||
        set.questions.filter((q) => ids.has(q.questionId)).length !== ids.size
      )
        throw invalid();
      return ids;
    },
    async quota() {
      const result = z
        .object({ ...envelope, remaining: practiceRemainingSchema.nullable() })
        .strict()
        .safeParse(await request("learning/history?quotaOnly=1"));
      if (!result.success) throw invalid();
      return result.data.remaining;
    },
    async history(
      understanding = false,
      before?: { updatedAt: string; sessionId: string },
      cancel?: AbortSignal,
      includeFollowups = false,
    ): Promise<LearningHistory> {
      const parsed = z
        .object({ ...envelope, history: z.array(historyEntry).max(100) })
        .strict()
        .safeParse(
          await request(
            before
              ? "learning/history?" +
                  new URLSearchParams({
                    beforeUpdatedAt: before.updatedAt,
                    beforeSessionId: before.sessionId,
                  }).toString()
              : "learning/history",
            undefined,
            LEARNING_DEFAULT_RESPONSE_MAX_BYTES,
            false,
            false,
            understanding,
            cancel
              ? AbortSignal.any([cancel, AbortSignal.timeout(15000)])
              : AbortSignal.timeout(15000),
            includeFollowups,
          ),
        );
      if (
        !parsed.success ||
        new Set(parsed.data.history.map((s) => s.sessionId)).size !==
          parsed.data.history.length
      )
        throw invalid();
      return parsed.data.history;
    },
    async followupRound(sourceSessionId: string, materialVersionId?: string) {
      uuid.parse(sourceSessionId);
      const query = new URLSearchParams({ sourceSessionId, round: "1" });
      if (materialVersionId)
        query.set("materialVersionId", uuid.parse(materialVersionId));
      const parsed = z
        .object({
          ...envelope,
          candidates: z.array(followupCandidateSchema).max(20),
          passedAnswerIds: z.array(uuid).max(100),
          completedAnswerIds: z.array(uuid).max(20).optional(),
        })
        .strict()
        .safeParse(
          await request(
            "learning/followups?" + query,
            undefined,
            LEARNING_SESSION_RESPONSE_MAX_BYTES,
          ),
        );
      if (
        !parsed.success ||
        parsed.data.candidates.some(
          (candidate) =>
            candidate.basis.sessionId !== sourceSessionId ||
            (materialVersionId &&
              candidate.source.materialVersionId !== materialVersionId) ||
            candidate.source.questionIds.length !== 1 ||
            candidate.source.questionIds[0] !== candidate.questionId,
        )
      )
        throw invalid();
      const { candidates, passedAnswerIds, completedAnswerIds } = parsed.data;
      const completed = completedAnswerIds ?? passedAnswerIds;
      if (
        new Set(completed).size !== completed.length ||
        completed.some((id) => !passedAnswerIds.includes(id)) ||
        candidates.some((candidate) =>
          passedAnswerIds.includes(candidate.basis.answerId),
        ) ||
        new Set(candidates.map((candidate) => candidate.questionId)).size !==
          candidates.length ||
        completed.length + candidates.length > 20
      )
        throw invalid();
      return { candidates, passedAnswerIds, completedAnswerIds: completed };
    },
    async followups(
      materialVersionId?: string,
      sourceSessionId?: string,
    ): Promise<FollowupCandidate[]> {
      if (materialVersionId) uuid.parse(materialVersionId);
      if (sourceSessionId) uuid.parse(sourceSessionId);
      const query = new URLSearchParams();
      if (materialVersionId) query.set("materialVersionId", materialVersionId);
      if (sourceSessionId) query.set("sourceSessionId", sourceSessionId);
      const parsed = z
        .object({
          ...envelope,
          candidates: z.array(followupCandidateSchema).max(100),
        })
        .strict()
        .safeParse(
          await request(
            "learning/followups" + (query.size ? "?" + query.toString() : ""),
            undefined,
            LEARNING_SESSION_RESPONSE_MAX_BYTES,
          ),
        );
      if (
        !parsed.success ||
        parsed.data.candidates.some(
          (candidate) =>
            (materialVersionId &&
              candidate.source.materialVersionId !== materialVersionId) ||
            (sourceSessionId &&
              candidate.basis.sessionId !== sourceSessionId) ||
            candidate.source.questionIds.length !== 1 ||
            candidate.source.questionIds[0] !== candidate.questionId,
        )
      )
        throw invalid();
      return parsed.data.candidates;
    },
    async followupHistoryPage(
      materialVersionId?: string,
      cursor?: FollowupHistoryCursor,
    ) {
      if (materialVersionId) uuid.parse(materialVersionId);
      if (
        cursor &&
        (!followupHistoryCursorSchema.safeParse(cursor).success ||
          cursor.ownerId !== options.accountId ||
          cursor.materialVersionId !== (materialVersionId ?? null))
      )
        throw invalid();
      const query = new URLSearchParams({ followupPage: "1" });
      if (materialVersionId) query.set("materialVersionId", materialVersionId);
      if (cursor) query.set("cursor", JSON.stringify(cursor));
      const parsed = z
        .object({
          ...envelope,
          history: z.array(historyEntry).max(20),
          nextCursor: followupHistoryCursorSchema.nullable(),
        })
        .strict()
        .safeParse(
          await request(
            "learning/history?" + query.toString(),
            undefined,
            LEARNING_DEFAULT_RESPONSE_MAX_BYTES,
          ),
        );
      if (
        !parsed.success ||
        parsed.data.history.some(
          (entry) =>
            entry.mode !== "drill" ||
            entry.state !== "active" ||
            !entry.summary ||
            (materialVersionId &&
              entry.summary.materialVersionId !== materialVersionId),
        ) ||
        new Set(parsed.data.history.map((entry) => entry.sessionId)).size !==
          parsed.data.history.length ||
        (parsed.data.nextCursor &&
          (parsed.data.nextCursor.ownerId !== options.accountId ||
            parsed.data.nextCursor.materialVersionId !==
              (materialVersionId ?? null) ||
            (cursor &&
              canonical(parsed.data.nextCursor) === canonical(cursor))))
      )
        throw invalid();
      return parsed.data;
    },
    async followupsPage(materialVersionId?: string, cursor?: FollowupCursor) {
      if (materialVersionId) uuid.parse(materialVersionId);
      if (
        cursor &&
        (!followupCursorSchema.safeParse(cursor).success ||
          cursor.ownerId !== options.accountId ||
          cursor.materialVersionId !== (materialVersionId ?? null))
      )
        throw invalid();
      const query = new URLSearchParams({ page: "1" });
      if (materialVersionId) query.set("materialVersionId", materialVersionId);
      if (cursor) query.set("cursor", JSON.stringify(cursor));
      const parsed = z
        .object({
          ...envelope,
          candidates: z.array(followupCandidateSchema).max(20),
          nextCursor: followupCursorSchema.nullable(),
        })
        .strict()
        .safeParse(
          await request(
            "learning/followups?" + query.toString(),
            undefined,
            LEARNING_SESSION_RESPONSE_MAX_BYTES,
          ),
        );
      if (
        !parsed.success ||
        parsed.data.candidates.some(
          (candidate) =>
            (materialVersionId &&
              candidate.source.materialVersionId !== materialVersionId) ||
            candidate.source.questionIds.length !== 1 ||
            candidate.source.questionIds[0] !== candidate.questionId,
        ) ||
        (parsed.data.nextCursor &&
          (parsed.data.nextCursor.ownerId !== options.accountId ||
            parsed.data.nextCursor.materialVersionId !==
              (materialVersionId ?? null) ||
            (cursor &&
              canonical(parsed.data.nextCursor) === canonical(cursor))))
      )
        throw invalid();
      return parsed.data;
    },
    async readFollowupContext(
      sessionId: string,
      answerId: string,
      readSignal?: AbortSignal,
    ): Promise<FollowupContext | null> {
      uuid.parse(sessionId);
      uuid.parse(answerId);
      const parsed = z
        .object({
          ...envelope,
          context: followupDisplaySchema.nullable(),
        })
        .strict()
        .safeParse(
          await request(
            "learning/followup-context?sessionId=" +
              encodeURIComponent(sessionId) +
              "&answerId=" +
              encodeURIComponent(answerId),
            undefined,
            LEARNING_DEFAULT_RESPONSE_MAX_BYTES,
            false,
            false,
            false,
            readSignal,
          ),
        );
      if (!parsed.success) throw invalid();
      return parsed.data.context;
    },
    async session(
      sessionId: string,
      readSignal?: AbortSignal,
    ): Promise<LearningSession> {
      uuid.parse(sessionId);
      return validatedLearningSession(
        await request(
          "learning/session?sessionId=" + encodeURIComponent(sessionId),
          undefined,
          LEARNING_SESSION_RESPONSE_MAX_BYTES,
          false,
          false,
          false,
          readSignal,
        ),
        options.accountId,
        sessionId,
      );
    },
    async followupCheck(
      sessionId: string,
      answer: Pick<
        LearningSession["answers"][number],
        "answerId" | "text" | "questionId"
      >,
      operationId?: string,
    ) {
      const query = new URLSearchParams({
        sessionId: uuid.parse(sessionId),
        answerId: uuid.parse(answer.answerId),
      });
      if (operationId) query.set("operationId", uuid.parse(operationId));
      const response = await request(
        "learning/followup-check?" + query,
        undefined,
        LEARNING_DEFAULT_RESPONSE_MAX_BYTES,
        false,
        false,
        false,
        AbortSignal.timeout(15000),
      );
      const parsed = z
        .object({ ...envelope, check: followupCheckSchema.nullable() })
        .strict()
        .safeParse(response);
      if (!parsed.success) throw invalid();
      const check = parsed.data.check;
      if (
        check &&
        (check.sessionId !== sessionId ||
          (operationId && check.operationId !== operationId) ||
          check.answerId !== answer.answerId ||
          check.questionId !== answer.questionId ||
          check.text !== answer.text ||
          (check.usage.delivery === "not_sent" &&
            (check.usage.questions !== 0 || check.usage.accounting !== "none")))
      )
        throw invalid();
      return check;
    },
    async originalGrade(
      sessionId: string,
      operationId: string,
    ): Promise<LearningSession | null> {
      uuid.parse(sessionId);
      uuid.parse(operationId);
      const query = new URLSearchParams({ sessionId, operationId });
      const value = await request(
        "learning/grade-report?" + query,
        undefined,
        LEARNING_SESSION_RESPONSE_MAX_BYTES,
      );
      const parsed = z
        .object({ ...envelope, session: sessionSchema.nullable() })
        .strict()
        .safeParse(value);
      if (!parsed.success) throw invalid();
      if (!parsed.data.session) return null;
      const session = validatedLearningSession(
        value,
        options.accountId,
        sessionId,
      );
      if (
        !session.readOnly ||
        session.job?.operationId !== operationId ||
        session.job.state !== "complete"
      )
        throw invalid();
      return session;
    },
    async recoverGrade(
      sessionId: string,
      operationId: string,
    ): Promise<LearningSession> {
      uuid.parse(sessionId);
      uuid.parse(operationId);
      const value = await request(
        "learning/recover-grade",
        { sessionId, operationId },
        LEARNING_SESSION_RESPONSE_MAX_BYTES,
      );
      const session = validatedLearningSession(
        value,
        options.accountId,
        sessionId,
      );
      if (session.job?.operationId !== operationId) throw invalid();
      return session;
    },
    async mutate(route: LearningRoute, payload: Payload): Promise<Receipt> {
      return (await mutateWithSession(route, payload)).receipt;
    },
    mutateWithSession,
  };
}
type Client = ReturnType<typeof createLearningClient>;

// In-memory only. A missing/invalid reply retains the exact operation and body.
// A proven answer revision rejection permits GET-only recovery, never automatic
// resubmission. Both paths require an owned current session before clearing.
export class LearningMutationQueue {
  private pending: {
    route: LearningRoute;
    payload: Payload;
    receipt?: Receipt;
    conflict?: boolean;
    gradeInputRejected?: boolean;
    backgroundGrade?: boolean;
    recovery?: boolean;
    attempts: number;
    onAccepted?: (receipt: Receipt) => void;
    acceptedNotified?: boolean;
  } | null = null;
  private inFlight = false;
  constructor(private readonly client: Client) {}
  get hasPending() {
    return this.pending !== null;
  }
  get pendingOperationId(): string | null {
    return this.pending?.payload.operationId ?? null;
  }
  get pendingRoute(): LearningRoute | null {
    return this.pending?.route ?? null;
  }
  get pendingSessionId(): string | null {
    const payload = this.pending?.payload;
    return payload && "sessionId" in payload ? payload.sessionId : null;
  }
  exportPending() {
    if (!this.pending) return null;
    const { onAccepted: _onAccepted, ...rest } = this.pending;
    return structuredClone(rest);
  }
  adoptPending(
    value: {
      route: LearningRoute;
      payload: Payload;
      receipt?: Receipt;
      conflict?: boolean;
      gradeInputRejected?: boolean;
      backgroundGrade?: boolean;
      recovery?: boolean;
      attempts: number;
      acceptedNotified?: boolean;
    } | null,
  ) {
    if (!value || this.pending || this.inFlight) return;
    this.pending = { ...value, attempts: value.attempts ?? 0 };
  }
  releasePending() {
    if (this.inFlight) return false;
    this.pending = null;
    return true;
  }
  get hasConflict() {
    return this.pending?.conflict === true;
  }
  async confirmPendingGrade(): Promise<LearningSession | null> {
    const pending = this.pending;
    if (
      !pending ||
      pending.route !== "grade" ||
      !("sessionId" in pending.payload) ||
      this.inFlight
    )
      return null;
    this.inFlight = true;
    try {
      const session = await this.client.session(
        pending.payload.sessionId,
        AbortSignal.timeout(15000),
      );
      if (session.job?.operationId !== pending.payload.operationId) return null;
      if (this.pending !== pending) return null;
      this.pending = null;
      return session;
    } finally {
      this.inFlight = false;
    }
  }
  perform(
    route: LearningRoute,
    input: LearningMutationInput,
    options?: {
      backgroundGrade?: boolean;
      onAccepted?: (receipt: Receipt) => void;
      operationId?: string;
      recovery?: boolean;
    },
  ) {
    if (options?.backgroundGrade && route !== "grade")
      throw new LearningClientError("INVALID_INPUT");
    if (this.pending || this.inFlight)
      throw new LearningClientError("PENDING_OPERATION");
    const schema =
      route === "open"
        ? openSchema
        : route === "answer"
          ? saveSchema
          : route === "grade"
            ? gradeRequestSchema
            : mutationSchema;
    this.pending = {
      route,
      backgroundGrade: options?.backgroundGrade,
      recovery: options?.recovery,
      attempts: 0,
      onAccepted: options?.onAccepted,
      payload: schema.parse({
        ...structuredClone(input),
        operationId: options?.operationId ?? crypto.randomUUID(),
      }),
    };
    return this.retry();
  }
  async retry(): Promise<{ receipt: Receipt; session: LearningSession }> {
    if (!this.pending || this.inFlight)
      throw new LearningClientError("PENDING_OPERATION");
    if (this.pending.conflict)
      throw new LearningClientError("CONFLICT_REQUIRES_REFRESH");
    this.inFlight = true;
    const pending = this.pending;
    const readRejectedGrade = async (): Promise<never> => {
      if (pending.route !== "grade" || !("sessionId" in pending.payload))
        throw invalid();
      const current = await this.client.session(pending.payload.sessionId);
      if (
        current.job?.operationId === pending.payload.operationId &&
        current.job.state === "failed" &&
        current.job.delivery === "not_sent"
      ) {
        this.pending = null;
        throw new ConfirmedUnsentGrade(current);
      }
      throw new LearningClientError("PENDING_OPERATION");
    };
    try {
      // A lost proof read retries only GET, never repeats the rejected POST.
      if (pending.gradeInputRejected) await readRejectedGrade();
      let receipt = pending.receipt;
      let confirmedSession: LearningSession | undefined;
      if (!receipt) {
        const initialAttempt = pending.attempts++ === 0 && !pending.recovery;
        try {
          const confirmed = await this.client.mutateWithSession(
            pending.route,
            structuredClone(pending.payload),
            pending.backgroundGrade,
          );
          receipt = confirmed.receipt;
          confirmedSession = confirmed.session;
        } catch (error) {
          // Background grade admission checks model availability before the
          // operation is committed. Only the validated HTTP response proves it.
          if (
            initialAttempt &&
            pending.route === "grade" &&
            pending.backgroundGrade &&
            error instanceof LearningResponseError &&
            ((error.code === "MODEL_DISABLED" && error.status === 503) ||
              (error.code === "INVALID_INPUT" && error.status === 422))
          ) {
            this.pending = null;
            throw new RejectedUnsentGrade(
              error.code as "MODEL_DISABLED" | "INVALID_INPUT",
              error.status!,
            );
          }
          // This exact server rejection precedes archive commit. It rejects
          // only this archive, never cancels/retries/refunds the grading job.
          if (
            pending.route === "archive" &&
            error instanceof LearningResponseError &&
            error.code === "ARCHIVE_BLOCKED" &&
            error.status === 409 &&
            error.retryable === false
          )
            this.pending = null;
          // An HTTP input rejection alone is not delivery evidence. Only a
          // current, owner-validated GET for this exact grade operation may
          // release the pending request after the server proves not_sent.
          if (
            pending.route === "grade" &&
            "sessionId" in pending.payload &&
            error instanceof LearningResponseError &&
            error.code === "INVALID_INPUT" &&
            error.retryable === false
          ) {
            pending.gradeInputRejected = true;
            try {
              await readRejectedGrade();
            } catch (proofFailure) {
              if (proofFailure instanceof ConfirmedUnsentGrade)
                throw proofFailure;
            }
          }
          // A definite answer/archive revision rejection authorizes GET-only
          // recovery. Unknown delivery retains the exact operation and body.
          if (
            (pending.route === "answer" ||
              pending.route === "archive" ||
              ["cancel", "pause", "end", "resume", "restore"].includes(
                pending.route,
              ) ||
              (pending.route === "grade" && pending.backgroundGrade)) &&
            error instanceof LearningResponseError &&
            ((error.code === "REVISION_CONFLICT" && error.status === 409) ||
              (pending.route === "answer" &&
                error.code === "ANSWER_LIMIT" &&
                error.status === 422)) &&
            error.retryable === false
          )
            pending.conflict = true;
          // A definite open conflict is a rejected creation, not an unknown
          // delivery. Release only this confirmed rejection so the user can
          // browse existing sessions and choose the one to continue.
          if (
            pending.route === "open" &&
            error instanceof LearningResponseError &&
            error.code === "REVISION_CONFLICT" &&
            error.status === 409 &&
            error.retryable === false
          )
            this.pending = null;
          throw error;
        }
        pending.receipt = receipt;
      }
      if (!pending.acceptedNotified && pending.onAccepted) {
        pending.acceptedNotified = true;
        pending.onAccepted(receipt);
      }
      // Once the receipt is confirmed, retry only its readback. Never repeat a
      // POST just because a subsequent GET response was lost or invalid.
      const session =
        confirmedSession ?? (await this.client.session(receipt.sessionId));
      if (
        pending.route === "grade" &&
        session.job?.operationId !== receipt.operationId
      )
        throw invalid();
      if (
        "source" in pending.payload &&
        canonical(session.source.selection) !==
          canonical(pending.payload.source)
      )
        throw invalid();
      this.pending = null;
      return { receipt, session };
    } finally {
      this.inFlight = false;
    }
  }
  async recoverConflict(): Promise<LearningSession> {
    if (!this.pending?.conflict || this.inFlight)
      throw new LearningClientError("PENDING_OPERATION");
    const pending = this.pending;
    if (
      (pending.route !== "answer" &&
        pending.route !== "archive" &&
        !["cancel", "pause", "end", "resume", "restore"].includes(
          pending.route,
        ) &&
        !(pending.route === "grade" && pending.backgroundGrade)) ||
      !("sessionId" in pending.payload)
    )
      throw invalid();
    this.inFlight = true;
    try {
      const session = await this.client.session(pending.payload.sessionId);
      // The retained draft must never silently become an answer to another
      // question. Archived/read-only state is returned for the UI to explain.
      if (pending.route === "answer") {
        if (!("questionId" in pending.payload)) throw invalid();
        const questionId = pending.payload.questionId;
        if (!session.source.questions.some((q) => q.questionId === questionId))
          throw invalid();
      }
      this.pending = null;
      return session;
    } finally {
      this.inFlight = false;
    }
  }
}
