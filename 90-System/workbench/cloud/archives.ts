import type { ArchiveCapability } from "../lib/workbench-types";
import { inspectArchiveSchema } from "../lib/archive-schema.mjs";
import { runSiteWrite } from "./access/site-writes";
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
// History visibility only. Formal evidence/reviews and learning statistics stay intact.
export async function archivePractice(
  db: D1Database,
  input: {
    id?: string;
    opId?: string;
    updatedAt?: string;
    archiveVersion?: string;
    archived?: boolean;
  },
) {
  if (
    typeof input.id !== "string" ||
    !/^[a-f0-9-]{36}$/.test(input.id) ||
    typeof input.opId !== "string" ||
    !/^[a-f0-9-]{36}$/.test(input.opId) ||
    typeof input.archived !== "boolean"
  )
    throw new Error("归档请求无效");
  const session = await db
    .prepare(
      "SELECT s.updated_at,r.status review_status FROM cloud_sessions s LEFT JOIN cloud_reviews r ON r.session_id=s.id WHERE s.id=? AND s.owner IN ('admin','personal')",
    )
    .bind(input.id)
    .first<{ updated_at: string; review_status: string | null }>();
  if (!session) throw new Error("记录不存在");
  const old = await db
    .prepare("SELECT * FROM practice_archives WHERE session_id=?")
    .bind(input.id)
    .first<{ op_id: string; version: string; restored_at: string | null }>();
  if (old?.op_id === input.opId) {
    if ((old.restored_at === null) !== input.archived)
      throw new Error("同一操作不能改变内容");
    return { version: old.version, archived: input.archived };
  }
  if (
    session.updated_at !== input.updatedAt ||
    (old?.version || "") !== (input.archiveVersion || "")
  )
    throw new Error("记录已在其他页面改变，请重新打开");
  if (session.review_status === "grading")
    throw new Error("批改期间不能归档，请等待结束");
  const version = new Date(
    Math.max(Date.now(), (Date.parse(old?.version || "") || 0) + 1),
  ).toISOString();
  const result = await runSiteWrite(
    db,
    db
      .prepare(
        "INSERT INTO practice_archives(session_id,archived_at,restored_at,version,op_id) SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM cloud_sessions s LEFT JOIN cloud_reviews r ON r.session_id=s.id WHERE s.id=? AND s.updated_at=? AND s.owner IN ('admin','personal') AND COALESCE(r.status,'')!='grading') ON CONFLICT(session_id) DO UPDATE SET archived_at=CASE WHEN excluded.restored_at IS NULL THEN excluded.archived_at ELSE practice_archives.archived_at END,restored_at=excluded.restored_at,version=excluded.version,op_id=excluded.op_id WHERE practice_archives.version=?",
      )
      .bind(
        input.id,
        version,
        input.archived ? null : version,
        version,
        input.opId,
        input.id,
        input.updatedAt,
        old?.version || "",
      ),
  );
  if (!result.meta.changes) throw new Error("归档状态已改变，请刷新");
  return { version, archived: input.archived };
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
