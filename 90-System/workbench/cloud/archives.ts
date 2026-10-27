import type { ArchiveCapability } from "../lib/workbench-types";
import { inspectArchiveSchema } from "../lib/archive-schema.mjs";
export async function archiveCapability(
  db: D1Database,
): Promise<ArchiveCapability> {
  return (await inspectArchiveSchema({
    all: async (sql: string) => {
      const r = await db.prepare(sql).all();
      if (r.success !== true) throw new Error("Archive schema probe failed");
      return r.results;
    },
  })) as ArchiveCapability;
}
// All readers and guards share the complete schema contract. Missing tables
// retain pre-migration compatibility; partial/unknown schemas cannot authorize
// editing a possibly archived record.
export async function isArchived(db: D1Database, id: string) {
  const c = await archiveCapability(db);
  if (c.state !== "ready") {
    if (c.reason === "missing-table") return false;
    throw new Error("暂时无法确认回收站状态，请稍后重试");
  }
  return !!(await db
    .prepare(
      "SELECT session_id FROM practice_archives WHERE session_id=? AND restored_at IS NULL",
    )
    .bind(id)
    .first());
}
export async function archiveGuard(db: D1Database, column: string) {
  const c = await archiveCapability(db);
  if (c.state !== "ready") {
    if (c.reason === "missing-table") return "";
    throw new Error("暂时无法确认回收站状态，请稍后重试");
  }
  return ` AND NOT EXISTS(SELECT 1 FROM practice_archives a WHERE a.session_id=${column} AND a.restored_at IS NULL)`;
}
