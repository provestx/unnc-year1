import { z } from "zod";

// This context is persisted with the learning session and bound into every
// model hash/egress check. It can never be supplied as an independent grade.
export const understandingRequestSchema = z
  .object({
    question: z.string().trim().min(1).max(2000),
    excerpt: z.string().trim().min(1).max(4000).optional(),
  })
  .strict();
export const understandingContextSchema = understandingRequestSchema
  .extend({
    checkPrompt: z.string().trim().min(1).max(600).optional(),
  })
  .strict();
export type UnderstandingContext = z.infer<typeof understandingContextSchema>;
export const understandingExplanationSchema = z
  .object({
    explanation: z.string().trim().min(1).max(1800),
    example: z.string().trim().max(800).optional(),
    limitation: z.string().trim().min(1).max(500),
  })
  .strict();
export const normalizeUnderstandingWhitespace = (value: string) =>
  value.replace(/\s+/gu, " ").trim();

export function understandingHasExcerpt(
  context: UnderstandingContext,
  questions: readonly { sourceText?: readonly { text: string }[] }[],
) {
  return (
    !context.excerpt ||
    questions.some((q) =>
      q.sourceText?.some(
        (s) =>
          s.text.includes(context.excerpt!) ||
          normalizeUnderstandingWhitespace(s.text).includes(
            normalizeUnderstandingWhitespace(context.excerpt!),
          ),
      ),
    )
  );
}
