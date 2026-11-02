import { z } from "zod";
import { uuid } from "../stage2-contracts";
import type { Task } from "../workbench-types";
import { taskRouteId } from "../workbench-state.mjs";
export const activityCountersSchema = z.object({
  answered: z.number().int().nonnegative(),
  dontKnow: z.number().int().nonnegative(),
  pending: z.number().int().nonnegative(),
  guidedAnswered: z.number().int().nonnegative(),
  guidedPending: z.number().int().nonnegative(),
});
export type ActivityCounters = z.infer<typeof activityCountersSchema>;
export const activitySourceSchema = activityCountersSchema.extend({
  materialVersionId: uuid,
  sessionId: uuid,
});
export const calendarProvenanceSchema = z
  .object({
    ownerId: uuid,
    materials: z
      .array(
        z.object({
          materialVersionId: uuid,
          title: z.string().min(1).max(200),
          courseId: uuid.nullable(),
        }),
      )
      .max(10000),
    activeSessionIds: z.array(uuid).max(10000),
    taskSources: z
      .array(
        z.object({
          taskId: z.string().min(1).max(120),
          materialVersionIds: z.array(uuid).max(100),
        }),
      )
      .max(10000),
    taskManualSources: z
      .array(
        z.object({
          taskId: z.string().min(1).max(120),
          materialVersionIds: z.array(uuid).max(100),
        }),
      )
      .max(10000)
      .optional(),
    truncatedTaskSources: z
      .array(z.string().min(1).max(120))
      .max(10000)
      .optional(),
  })
  .superRefine((value, context) => {
    if (
      [...value.taskSources, ...(value.taskManualSources ?? [])].reduce(
        (sum, row) => sum + row.materialVersionIds.length,
        0,
      ) > 10000
    )
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Calendar source links exceed the bounded projection",
      });
  });
// Covers the bounded 10k metadata/link projection, escaped titles and activity.
export const CALENDAR_RESPONSE_MAX_BYTES = 24 * 1024 * 1024;
export type CalendarProvenance = z.infer<typeof calendarProvenanceSchema>;
export type ActivitySource = z.infer<typeof activitySourceSchema>;
export type CalendarActivityDay = ActivityCounters & {
  sources?: ActivitySource[];
};
export const emptyActivity = (): ActivityCounters => ({
  answered: 0,
  dontKnow: 0,
  pending: 0,
  guidedAnswered: 0,
  guidedPending: 0,
});
export function projectCalendarActivity(
  activity: Record<string, CalendarActivityDay>,
  provenance: CalendarProvenance,
) {
  const materials = new Set(
      provenance.materials.map((m) => m.materialVersionId),
    ),
    sessions = new Set(provenance.activeSessionIds),
    result: Record<string, CalendarActivityDay> = {};
  for (const [date, day] of Object.entries(activity)) {
    // An aggregate without source ids cannot prove whether archived/deleted
    // evidence is still included. Do not present it as verified activity.
    if (!day.sources) continue;
    const sources = day.sources.filter(
      (s) => materials.has(s.materialVersionId) && sessions.has(s.sessionId),
    );
    if (!sources.length) continue;
    const totals = emptyActivity();
    for (const source of sources)
      for (const key of Object.keys(totals) as (keyof ActivityCounters)[])
        totals[key] += source[key];
    result[date] = { ...totals, sources };
  }
  return result;
}
export function calendarSourceIndex(provenance?: CalendarProvenance) {
  return {
    titles: new Map(
      provenance?.materials.map((m) => [m.materialVersionId, m.title]),
    ),
    sessions: new Set(provenance?.activeSessionIds),
    taskSources: new Map(
      provenance?.taskSources.map((s) => [s.taskId, s.materialVersionIds]),
    ),
    taskManualSources: new Map(
      provenance?.taskManualSources?.map((s) => [
        s.taskId,
        s.materialVersionIds,
      ]),
    ),
    truncatedTaskSources: new Set(provenance?.truncatedTaskSources),
  };
}
export function calendarTaskSource(
  task: Task,
  provenance?: CalendarProvenance,
  index?: ReturnType<typeof calendarSourceIndex>,
): { visible: boolean; label: string } {
  if (!provenance) return { visible: false, label: "来源待确认" };
  const autoIds = index
    ? (index.taskSources.get(taskRouteId(task)) ?? [])
    : (provenance.taskSources.find((s) => s.taskId === taskRouteId(task))
        ?.materialVersionIds ?? []);
  const manualIds = index
    ? (index.taskManualSources.get(taskRouteId(task)) ?? [])
    : (provenance.taskManualSources?.find((s) => s.taskId === taskRouteId(task))
        ?.materialVersionIds ?? []);
  const ids = [
    ...new Set(
      task.reviewLink
        ? [task.reviewLink.materialVersionId, ...manualIds]
        : [...autoIds, ...manualIds],
    ),
  ];
  if (
    task.reviewLink &&
    !(index
      ? index.sessions.has(task.reviewLink.sessionId)
      : provenance.activeSessionIds.includes(task.reviewLink.sessionId))
  )
    return { visible: false, label: "练习已归档或删除" };
  const titles = ids.flatMap(
    (id) =>
      (index
        ? index.titles.get(id)
        : provenance.materials.find((m) => m.materialVersionId === id)
            ?.title) ?? [],
  );
  const truncated = index
    ? index.truncatedTaskSources.has(taskRouteId(task))
    : provenance.truncatedTaskSources?.includes(taskRouteId(task));
  if (ids.length)
    return {
      visible: (!task.reviewLink && autoIds.length === 0) || titles.length > 0,
      label:
        (titles.length ? `来源：${titles.join("、")}` : "来源资料已不可用") +
        (truncated ? "（仅显示部分来源）" : ""),
    };
  return {
    visible: true,
    label: task.notion ? "外部任务 · 未关联资料" : "手动添加 · 无关联资料",
  };
}
