import { calendarProvenanceSchema } from "../../lib/learning/calendar-provenance";
import type { OwnedMaterial } from "../../lib/materials/display";
import { LearningError } from "../../lib/learning/domain";
// Read-only display projection. No task, session, source or audit record is erased.
export async function readCalendarProvenance(
  db: D1Database,
  ownerId: string,
  loadMaterials: (ids: readonly string[]) => Promise<readonly OwnedMaterial[]>,
) {
  const [sessions, links] = await Promise.all([
    db
      .prepare(
        "SELECT session_id,json_extract(payload,'$.source.selection.materialVersionId') AS material_version_id FROM private_learning_sessions WHERE owner_id=? AND state='active' AND json_extract(payload,'$.erased') IS NOT 1 ORDER BY session_id LIMIT 10001",
      )
      .bind(ownerId)
      .all<{ session_id: string; material_version_id: string }>(),
    db
      .prepare(
        "SELECT task_id,material_version_id FROM material_task_links WHERE owner_id=? ORDER BY task_id,material_version_id LIMIT 10001",
      )
      .bind(ownerId)
      .all<{ task_id: string; material_version_id: string }>(),
  ]);
  if (
    !sessions.success ||
    !links.success ||
    sessions.results.length > 10000 ||
    links.results.length > 10000
  )
    throw new LearningError("UNAVAILABLE", 503);
  const grouped = new Map<string, Set<string>>();
  for (const row of links.results) {
    const ids = grouped.get(row.task_id) ?? new Set<string>();
    ids.add(row.material_version_id);
    grouped.set(row.task_id, ids);
  }
  const ids = [
    ...new Set([
      ...sessions.results.map((s) => s.material_version_id),
      ...links.results.map((l) => l.material_version_id),
    ]),
  ];
  if (ids.length > 10000) throw new LearningError("UNAVAILABLE", 503);
  const materials = await loadMaterials(ids);
  const parsed = calendarProvenanceSchema.safeParse({
    ownerId,
    materials: materials.map((m) => ({
      materialVersionId: m.materialVersionId,
      title: m.displayName ?? m.filename,
      courseId: m.courseId ?? null,
    })),
    activeSessionIds: sessions.results.map((s) => s.session_id),
    taskSources: [...grouped].map(([taskId, ids]) => ({
      taskId,
      materialVersionIds: [...ids],
    })),
  });
  if (!parsed.success) throw new LearningError("UNAVAILABLE", 503);
  return parsed.data;
}
