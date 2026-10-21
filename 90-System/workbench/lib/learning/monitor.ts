import { z } from "zod";
import { uuid } from "../stage2-contracts";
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
