import type { z } from "zod";

export const OPTIONAL_RECALL_BOUNDS_WARNING =
  "资料已识别，但自动生成的练习引用长度不符合要求，未保留这些练习。请先确认资料；如需练习，可稍后主动生成。";
export const OPTIONAL_RECALL_EVIDENCE_WARNING =
  "资料已识别，但部分自动生成的练习或引用未通过核对，未保留这些练习。请先确认资料；如需更多练习，可稍后主动生成。";

export function withOptionalRecallWarning(warnings: string[], warning: string) {
  if (warnings.includes(warning)) return warnings;
  if (warnings.length < 20) return [...warnings, warning];
  const combined = [...warnings];
  const index = combined.findIndex(
    (item) => item.length + warning.length + 1 <= 500,
  );
  if (index !== -1) {
    combined[index] += `\n${warning}`;
    return combined;
  }
  // Do not reject a reliable material merely to make room for this notice.
  // Disclose the omitted model warning instead of silently hiding truncation.
  return [...warnings.slice(0, 19), `${warning}（另有1条识别提示未展示。）`];
}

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
  if (!Array.isArray(recallQuestions) || !Array.isArray(material.warnings))
    return null;
  const rejected = new Set(issues.map((issue) => issue.path[1]));
  const retained = recallQuestions.filter((_, index) => !rejected.has(index));
  return {
    ...material,
    ...(retained.length ? { recallQuestions: retained } : {}),
    warnings: withOptionalRecallWarning(
      material.warnings,
      OPTIONAL_RECALL_BOUNDS_WARNING,
    ),
  };
}
