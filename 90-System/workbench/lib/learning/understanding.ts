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

// Existing follow-ups store their limited context in the question. Only unpack
// an unambiguous envelope; otherwise display the original text unchanged.
export function unpackUnderstandingFollowup(raw: string) {
  const header = /^针对上次讲解继续追问（长度(\d+)）：/u.exec(raw);
  if (header) {
    const start = header[0].length;
    const end = start + Number(header[1]);
    const priorHeader = /^\n上次问题摘要（长度(\d+)）：/u.exec(raw.slice(end));
    if (!priorHeader || end > raw.length) return null;
    const priorStart = end + priorHeader[0].length;
    const priorEnd = priorStart + Number(priorHeader[1]);
    const marker = "\n上次讲解摘要（仅供上下文）：";
    if (priorEnd > raw.length || !raw.startsWith(marker, priorEnd)) return null;
    return {
      question: raw.slice(start, end),
      previousQuestion: raw.slice(priorStart, priorEnd),
      previousExplanation: raw.slice(priorEnd + marker.length),
    };
  }
  const prefix = "针对上次讲解继续追问：";
  const questionMarker = "\n上次问题摘要：";
  const explanationMarker = "\n上次讲解摘要（仅供上下文）：";
  const q = raw.indexOf(questionMarker);
  const e = raw.indexOf(explanationMarker);
  if (
    !raw.startsWith(prefix) ||
    q < prefix.length ||
    e <= q ||
    q !== raw.lastIndexOf(questionMarker) ||
    e !== raw.lastIndexOf(explanationMarker)
  )
    return null;
  return {
    question: raw.slice(prefix.length, q),
    previousQuestion: raw.slice(q + questionMarker.length, e),
    previousExplanation: raw.slice(e + explanationMarker.length),
  };
}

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
