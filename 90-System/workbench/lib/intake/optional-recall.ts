import type { z } from "zod";

export const OPTIONAL_RECALL_BOUNDS_WARNING =
  "资料已识别，但自动生成的练习引用长度不符合要求，未保留这些练习。请先确认资料；如需练习，可稍后主动生成。";

// Called only after the complete output passes text/size/getter guards.
// Do not trim quotations or retain questions with incomplete source evidence.
export function withoutOutOfBoundsRecall(
  raw: unknown,
  issues: readonly z.ZodIssue[],
): Record<string, unknown> | null {
  if (
    !issues.length ||
    !issues.every(
      (issue) =>
        (issue.code === "too_big" || issue.code === "too_small") &&
        issue.type === "string" &&
        issue.path.length === 5 &&
        issue.path[0] === "recallQuestions" &&
        typeof issue.path[1] === "number" &&
        issue.path[2] === "sources" &&
        typeof issue.path[3] === "number" &&
        issue.path[4] === "excerpt",
    ) ||
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw)
  )
    return null;
  const { recallQuestions, ...material } = raw as Record<string, unknown>;
  if (
    !Array.isArray(recallQuestions) ||
    !Array.isArray(material.warnings) ||
    material.warnings.length >= 20
  )
    return null;
  return {
    ...material,
    warnings: [...material.warnings, OPTIONAL_RECALL_BOUNDS_WARNING],
  };
}
