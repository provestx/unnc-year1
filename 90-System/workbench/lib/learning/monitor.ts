import { z } from "zod";
import { uuid } from "../stage2-contracts";
export const learningEvidenceSchema = z
  .object({
    sessionId: uuid,
    answerId: uuid,
    questionId: z.string().min(1).max(120),
    savedAt: z.string().datetime({ offset: true }),
    kind: z.enum(["text", "dont_know"]).optional(),
    state: z.enum([
      "graded",
      "awaiting_grade",
      "grading",
      "failed",
      "unknown",
      "cancelled",
    ]),
    verdict: z.enum(["correct", "partial", "incorrect"]).nullable(),
    feedback: z.string().max(300).nullable(),
    missingPoints: z.array(z.string().max(300)).max(3).nullable(),
    omissionsLimited: z.boolean(),
  })
  .strict();
export type LearningEvidence = z.infer<typeof learningEvidenceSchema>;
export const monitorPointSchema = z
  .object({
    questionId: z.string().min(1).max(120),
    prompt: z.string().max(180),
    state: z.enum(["untested", "pending", "review", "initial", "unknown"]),
    pending: z.boolean(),
    sessionId: uuid.nullable(),
    answerId: uuid.nullable(),
    reviewAnswerIds: z.array(uuid).max(10000),
    lastAt: z.string().nullable(),
    feedback: z.string().max(300).nullable(),
    sources: z
      .array(
        z
          .object({ page: z.number().int(), unit: z.string().optional() })
          .strict(),
      )
      .max(20),
  })
  .strict();
export const monitorSchema = z
  .object({
    materials: z
      .array(
        z
          .object({
            materialVersionId: uuid,
            title: z.string().max(200),
            courseId: uuid.nullable(),
            available: z.boolean(),
            evidence: z.array(learningEvidenceSchema).max(20),
            evidenceLimited: z.boolean(),
            sourceExcluded: z.boolean(),
            points: z.array(monitorPointSchema).max(100),
          })
          .strict(),
      )
      .max(100),
    historyLimited: z.boolean(),
    materialsLimited: z.boolean(),
    updatedAt: z.string(),
  })
  .strict();
export type CourseMonitoring = z.infer<typeof monitorSchema>;
