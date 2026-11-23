import type { z } from "zod";

export const OPTIONAL_RECALL_BOUNDS_WARNING =
  "资料已识别，但自动生成的练习引用长度不符合要求，未保留这些练习。请先确认资料；如需练习，可稍后主动生成。";
export const OPTIONAL_RECALL_EVIDENCE_WARNING =
  "资料已识别，但部分自动生成的练习或引用未通过核对，未保留这些练习。请先确认资料；如需更多练习，可稍后主动生成。";
export const OPTIONAL_ITEM_SCHEMA_WARNING =
  "资料已识别，但部分自动生成的任务或练习格式无效，未保留这些项目，请人工核对。";

export function optionalRecallDiscardedCountWarning(count: number) {
  if (!Number.isSafeInteger(count) || count < 1) return "";
  return `本次生成有 ${count} 道题因核对或数量限制未保留。`;
}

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

// Drop only whole optional array entries whose schema paths identify their
// indices. Required fields and array-level errors still fail the whole draft.
export function withoutInvalidOptionalItems(
  raw: unknown,
  issues: readonly z.ZodIssue[],
): Record<string, unknown> | null {
  if (
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    !issues.length ||
    !issues.every(
      ({ path }) =>
        (path[0] === "tasks" || path[0] === "recallQuestions") &&
        typeof path[1] === "number",
    )
  )
    return null;
  const result = { ...(raw as Record<string, unknown>) };
  if (
    !Array.isArray(result.warnings) ||
    !result.warnings.every((warning) => typeof warning === "string")
  )
    return null;
  for (const field of ["tasks", "recallQuestions"] as const) {
    const indices = new Set(
      issues.filter(({ path }) => path[0] === field).map(({ path }) => path[1]),
    );
    if (!indices.size) continue;
    if (!Array.isArray(result[field])) return null;
    result[field] = result[field].filter((_, index) => !indices.has(index));
  }
  result.warnings = withOptionalRecallWarning(
    result.warnings as string[],
    OPTIONAL_ITEM_SCHEMA_WARNING,
  );
  return result;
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
