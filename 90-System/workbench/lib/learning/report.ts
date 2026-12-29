import { validGuidedVersions } from "./guided-answers";
import { recordedDontKnow } from "./history-status";
import { followupStateSchema } from "./domain";
import { storedRecallModeSchema } from "./legacy-mode";
import { hasConfirmedGrade } from "./completion";
import type { Answer, LearningSession } from "./domain";
import {
  guidedSubmissionSchema,
  guidedBasisSchema,
  gradeSchema,
  gradeFailureSchema,
  type ValidatedGrade,
} from "./domain";
import { recoverEncodedGradeDisplay } from "./decode-grade-json";
import { z } from "zod";
import { uuid, sourceUnitSchema } from "../stage2-contracts";

// Uses the identity-bound ViewReadCache. The shared device-cache implementation
// can persist this one versioned read model; no source pages or credentials.
export const GRADING_REPORT_CACHE_KEY = "learning:reports:v1";
const reviewOrigin = guidedBasisSchema.extend({
  setId: uuid,
  setRevision: z.string().min(1).max(120),
});
export type GradingReport = {
  reviewOrigin?: z.infer<typeof reviewOrigin>;
  ownerId: string;
  materialVersionId?: string;
  sourceKind?: "ocr";
  sessionId: string;
  revision: string;
  updatedAt: string;
  state: LearningSession["state"];
  readOnly: boolean;
  mode: "recall" | "drill" | "understanding";
  followupState?: LearningSession["followupState"];
  jobOperationId?: string;
  jobDelivery?: NonNullable<LearningSession["job"]>["delivery"];
  jobAnswerIds?: readonly string[];
  failureCode?: string;
  jobState: NonNullable<LearningSession["job"]>["state"] | null;
  failures?: ValidatedGrade["failures"];
  formatUnmatched?: ValidatedGrade["formatUnmatched"];
  questions: {
    questionId: string;
    prompt: string;
    sources?: { page: number; unit?: z.infer<typeof sourceUnitSchema> }[];
    answers: Answer[];
  }[];
};
export type GradingReportCache = Record<string, GradingReport>;
const reportSchema = z
  .object({
    ownerId: uuid,
    reviewOrigin: reviewOrigin.optional(),
    materialVersionId: uuid.optional(),
    sourceKind: z.literal("ocr").optional(),
    sessionId: uuid,
    revision: uuid,
    updatedAt: z.string().datetime({ offset: true }),
    state: z.enum(["active", "archived"]),
    readOnly: z.boolean(),
    mode: z.union([storedRecallModeSchema, z.literal("understanding")]),
    followupState: followupStateSchema.optional(),
    jobOperationId: uuid.optional(),
    jobDelivery: z.enum(["not_sent", "possibly_sent", "returned"]).optional(),
    jobAnswerIds: z.array(uuid).min(1).max(20).optional(),
    failures: z.array(gradeFailureSchema).min(1).max(20).optional(),
    formatUnmatched: z
      .object({ raw: z.string().max(4000), truncated: z.boolean() })
      .strict()
      .optional(),
    failureCode: z
      .string()
      .regex(/^[A-Z_]{1,40}$/)
      .optional(),
    jobState: z
      .enum([
        "queued",
        "running",
        "validated",
        "complete",
        "failed",
        "unknown",
        "cancelled",
      ])
      .nullable(),
    questions: z
      .array(
        z
          .object({
            questionId: z.string().min(1).max(120),
            prompt: z.string().min(1).max(4000),
            sources: z
              .array(
                z
                  .object({
                    page: z.number().int().min(1).max(2000),
                    unit: sourceUnitSchema.optional(),
                  })
                  .strict(),
              )
              .min(1)
              .max(20)
              .optional(),
            answers: z
              .array(
                z
                  .object({
                    answerId: uuid,
                    questionId: z.string().min(1).max(120),
                    text: z.string().max(8000),
                    kind: z.enum(["text", "dont_know"]).optional(),
                    condition: z
                      .enum(["unknown", "independent", "hinted"])
                      .optional(),
                    savedAt: z.string().datetime({ offset: true }),
                    grade: gradeSchema.shape.items.element.nullable(),
                    guidedSubmission: guidedSubmissionSchema.optional(),
                  })
                  .strict(),
              )
              .max(100),
          })
          .strict(),
      )
      .min(1)
      .max(20),
  })
  .strict();
// Hydrated device data is a display hint, never an authorization decision.
// Validate its versioned shape and answer/grade binding before showing it.
export function cachedGradingReport(
  cache: unknown,
  accountId: string,
  sessionId: string,
): GradingReport | null {
  if (!cache || typeof cache !== "object" || !Object.hasOwn(cache, sessionId))
    return null;
  const parsed = reportSchema.safeParse(
    (cache as Record<string, unknown>)[sessionId],
  );
  if (!parsed.success) return null;
  const value = parsed.data;
  if (
    value.ownerId !== accountId ||
    value.sessionId !== sessionId ||
    new Set(value.questions.map((q) => q.questionId)).size !==
      value.questions.length ||
    value.questions.reduce((n, q) => n + q.answers.length, 0) > 100 ||
    value.questions.some(
      (q) =>
        !validGuidedVersions({
          answers: q.answers,
          guided:
            value.mode === "drill" ? { questionId: q.questionId } : undefined,
        }) ||
        q.answers.some(
          (a) =>
            a.questionId !== q.questionId ||
            (a.kind === "dont_know" && (a.text !== "" || a.grade !== null)) ||
            (a.grade &&
              (!a.text.trim() ||
                a.grade.answerId !== a.answerId ||
                a.grade.questionId !== q.questionId)),
        ),
    ) ||
    (value.failures &&
      (new Set(value.failures.map((item) => item.answerId)).size !==
        value.failures.length ||
        value.failures.some(
          (item) =>
            !value.jobAnswerIds?.includes(item.answerId) ||
            !value.questions.some(
              (q) =>
                q.questionId === item.questionId &&
                q.answers.some(
                  (a) =>
                    a.answerId === item.answerId &&
                    a.kind !== "dont_know" &&
                    Boolean(a.text.trim()) &&
                    !a.grade,
                ),
            ),
        )))
  )
    return null;
  return value;
}
export function gradingReport(session: LearningSession): GradingReport {
  session = recoverEncodedGradeDisplay(session);
  const answersByQuestion = new Map<string, LearningSession["answers"]>();
  for (const answer of session.answers) {
    const answers = answersByQuestion.get(answer.questionId) ?? [];
    // Normalize the legacy guided sentinel for display only. Never rewrite evidence.
    answers.push(
      session.guided && recordedDontKnow(answer, true)
        ? { ...answer, kind: "dont_know" }
        : answer,
    );
    answersByQuestion.set(answer.questionId, answers);
  }
  return {
    ownerId: session.ownerId,
    ...(session.reviewBasis
      ? {
          reviewOrigin: {
            ...session.reviewBasis,
            setId: session.source.selection.setId,
            setRevision: session.source.selection.setRevision,
          },
        }
      : {}),
    materialVersionId: session.source.selection.materialVersionId,
    ...(session.source.selection.setRevision.startsWith("private-ocr-v1:")
      ? { sourceKind: "ocr" as const }
      : {}),
    sessionId: session.sessionId,
    revision: session.revision,
    updatedAt: session.updatedAt,
    state: session.state,
    readOnly: Boolean(session.readOnly),
    mode: session.mode || "recall",
    ...(session.followupState ? { followupState: session.followupState } : {}),
    jobState: session.job?.state ?? null,
    ...(session.job
      ? {
          jobOperationId: session.job.operationId,
          jobAnswerIds: [...session.job.answerIds],
          ...(session.job.validatedGrade?.formatUnmatched
            ? { formatUnmatched: session.job.validatedGrade.formatUnmatched }
            : {}),
          ...(session.job.validatedGrade?.failures?.length
            ? { failures: session.job.validatedGrade.failures }
            : {}),
          ...(session.job.delivery
            ? { jobDelivery: session.job.delivery }
            : {}),
          ...(session.job.failureCode
            ? { failureCode: session.job.failureCode }
            : {}),
        }
      : {}),
    questions: session.source.questions.map((question) => ({
      questionId: question.questionId,
      // Guided sessions snapshot the actual question separately from its basis.
      prompt: session.guided?.prompt || question.prompt,
      sources: question.sources.map(({ page, unit }) => ({
        page,
        ...(unit ? { unit } : {}),
      })),
      answers: answersByQuestion.get(question.questionId) ?? [],
    })),
  };
}
export function rememberGradingReport(
  cache: GradingReportCache,
  report: GradingReport,
): GradingReportCache {
  if (!cache || typeof cache !== "object" || Array.isArray(cache)) cache = {};
  return Object.fromEntries(
    [
      [report.sessionId, report],
      ...Object.entries(cache).filter(([id]) => id !== report.sessionId),
    ].slice(0, 5),
  );
}
// A later autosave must not replace the answer that received this feedback.
export function reportedAnswer(question: GradingReport["questions"][number]) {
  return (
    question.answers.findLast((answer) => answer.grade) ??
    question.answers.at(-1)
  );
}

// Keep the summary and each question bound to the same saved submission.
export function reportAnswer(
  report: GradingReport,
  question: GradingReport["questions"][number],
  operationId?: string,
  answerId?: string,
) {
  const selected =
    answerId && question.answers.find((a) => a.answerId === answerId);
  if (selected) return selected;
  const latest = question.answers.at(-1);
  if (report.mode === "drill" && !operationId) return latest;
  if (operationId && report.jobOperationId !== operationId)
    return latest && { ...latest, grade: null };
  if (report.jobAnswerIds?.length) {
    const target = question.answers.findLast((a) =>
      report.jobAnswerIds!.includes(a.answerId),
    );
    // A later partial retry only targets unresolved answers. Feedback already
    // saved for a different question remains part of this round's result.
    const targetsQuestion = question.answers.some((a) =>
      report.jobAnswerIds!.includes(a.answerId),
    );
    return (
      target ??
      (targetsQuestion ? latest && { ...latest, grade: null } : latest)
    );
  }
  return reportedAnswer(question);
}

export function reportOverview(report: GradingReport, operationId?: string) {
  const rows = report.questions.map((question, index) => ({
    question,
    index,
    answer: reportAnswer(report, question, operationId),
  }));
  // First bind each question to the submitted attempt. Only then filter out
  // malformed feedback so an earlier successful grade cannot replace it.
  const confirmed = rows.filter(({ answer }) => hasConfirmedGrade(answer));
  const graded = confirmed.length;
  return {
    rows,
    graded,
    pending: rows.length - graded,
    missingUnknown: rows.filter(
      ({ answer }) =>
        !hasConfirmedGrade(answer) || !answer?.grade?.report?.missingPoints,
    ).length,
    gaps: confirmed
      .flatMap(({ question, index, answer }) =>
        (answer?.grade?.report?.missingPoints ?? []).map((point) => ({
          questionId: question.questionId,
          index,
          point,
        })),
      )
      .slice(0, 3),
  };
}
