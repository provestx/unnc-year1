import type { Chapter, Plan } from "../../lib/exams/contract";

export function scopeNotes(plan: Plan, gaps: string) {
  const same =
    gaps.trim().replace(/\s+/gu, " ") ===
    plan.unknown.trim().replace(/\s+/gu, " ");
  return [
    [same ? "缺少依据，待核实" : "缺少依据", gaps],
    ["待核实", same ? "" : plan.unknown],
    ["不在范围内", plan.excluded],
  ].filter(([, text]) => text.trim());
}

export function chapterSources(chapter: Chapter) {
  return [
    ...new Set(chapter.concepts.flatMap((c) => c.refs.map((r) => r.source))),
  ].sort((a, b) => a - b);
}
