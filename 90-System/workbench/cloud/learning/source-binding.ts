import { z } from "zod";
import type { LearningModelRequest } from "./ports";

const points = z.array(z.string().trim().min(1).max(300)).max(12).nullable();
const allPoints = z.array(z.string().trim().min(1).max(300)).min(1).max(12).nullable();

// Called only with the current, authorized and source-fingerprint-verified
// request. Stored references identify the original question's source and do
// not assert that the model cited or consulted any particular passage.
export function bindGradeSources(
  value: unknown,
  request: LearningModelRequest,
): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const root = value as Record<string, unknown>;
  if (!Array.isArray(root.items)) return value;
  return {
    ...root,
    items: root.items.map((entry: unknown) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry))
        return entry;
      const item = entry as Record<string, unknown>;
      const answers = request.answers.filter(
        (answer) =>
          answer.answerId === item.answerId &&
          answer.questionId === item.questionId,
      );
      const questions = request.source.questions.filter(
        (question) => question.questionId === item.questionId,
      );
      if (answers.length !== 1 || questions.length !== 1 || !questions[0].sources.length)
        return item;
      // Guided and understanding flows retain their original strict contract.
      if (request.guided || request.understanding) {
        if (Object.hasOwn(item, "sourceOrigin") || Object.hasOwn(item, "sources"))
          return item;
        return { ...item, sources: structuredClone(questions[0].sources) };
      }
      // Only ordinary, uniquely matched feedback is projected. Claimed model
      // sources are ignored; the original authorized references always win.
      const projected: Record<string, unknown> = {};
      for (const key of ["answerId", "questionId", "verdict", "errorKind", "feedback", "nextPrompt"])
        if (Object.hasOwn(item, key)) projected[key] = item[key];
      // Some ordinary feedback supplies supplementary points. Preserve only
      // the valid list and never treat it as complete or as inferred omissions.
      const keyPoints = z.array(z.string().min(1).max(300)).min(1).max(3).safeParse(item.keyPoints);
      if (keyPoints.success) projected.keyPoints = keyPoints.data;
      if (item.report && typeof item.report === "object" && !Array.isArray(item.report)) {
        const report = item.report as Record<string, unknown>;
        // A single string is an unambiguous one-point list. Normalize each
        // field independently; do not invent missing points or truncate data.
        const asList = (value: unknown) =>
          typeof value === "string" ? [value] : value;
        const missing = points.safeParse(asList(report.missingPoints));
        const all = allPoints.safeParse(asList(report.allPoints));
        projected.report = {
          missingPoints: missing.success ? missing.data : null,
          allPoints: all.success ? all.data : null,
          ...(Object.hasOwn(report, "review") ? { review: report.review } : {}),
        };
      }
      projected.sources = structuredClone(questions[0].sources);
      return projected;
    }),
  };
}
