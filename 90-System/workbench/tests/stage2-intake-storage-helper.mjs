import { DatabaseSync } from "node:sqlite";

// Proposed integration shape, not a migration. All rows are synthetic and local.
export const fixtureSchema = `
CREATE TABLE course_catalog(course_id TEXT PRIMARY KEY,payload TEXT NOT NULL);
CREATE TABLE material_intakes(intake_id TEXT PRIMARY KEY,owner_id TEXT NOT NULL,state TEXT NOT NULL,revision TEXT NOT NULL,attempt INTEGER NOT NULL,retention_until TEXT NOT NULL,payload TEXT NOT NULL,confirm_gate TEXT);
CREATE TABLE material_ocr_artifacts(owner_id TEXT NOT NULL,byte_length INTEGER NOT NULL,created_at TEXT NOT NULL);
CREATE TABLE material_intake_operations(actor_id TEXT NOT NULL,route TEXT NOT NULL,operation_id TEXT NOT NULL,request_hash TEXT NOT NULL,state TEXT NOT NULL,receipt TEXT,intake_id TEXT,PRIMARY KEY(actor_id,route,operation_id));
CREATE TABLE material_intake_artifacts(artifact_id TEXT PRIMARY KEY,intake_id TEXT,owner_id TEXT NOT NULL,private_ref TEXT NOT NULL,retention_until TEXT NOT NULL,state TEXT NOT NULL,formal_ref TEXT);
CREATE TABLE material_versions(version_id TEXT PRIMARY KEY,material_id TEXT NOT NULL,course_id TEXT NOT NULL,server_hash TEXT NOT NULL,revision TEXT NOT NULL,payload TEXT NOT NULL);
CREATE TABLE material_personal_schema(version INTEGER PRIMARY KEY CHECK(version=1));
INSERT INTO material_personal_schema VALUES(1);
CREATE TABLE material_initial_questions(version_id TEXT NOT NULL,revision TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(version_id,revision));
CREATE TABLE material_originals(original_id TEXT PRIMARY KEY,owner_id TEXT NOT NULL,intake_id TEXT NOT NULL,revision TEXT NOT NULL,payload TEXT NOT NULL);
CREATE TABLE material_upload_receipts(receipt_id TEXT PRIMARY KEY,owner_id TEXT NOT NULL,intake_id TEXT NOT NULL,original_id TEXT NOT NULL,version_id TEXT,committed_at TEXT,revoked_at TEXT,payload TEXT NOT NULL);
CREATE TABLE material_model_calls(attempt_id TEXT PRIMARY KEY,intake_id TEXT NOT NULL,state TEXT NOT NULL,payload TEXT NOT NULL);
CREATE TABLE material_contributors(version_id TEXT PRIMARY KEY,account_id TEXT NOT NULL,receipt_id TEXT NOT NULL,committed_at TEXT NOT NULL,display_name TEXT NOT NULL);
CREATE TABLE material_task_links(owner_id TEXT NOT NULL,task_id TEXT NOT NULL,version_id TEXT NOT NULL,PRIMARY KEY(owner_id,task_id,version_id));
CREATE TABLE workbench_snapshot(id TEXT PRIMARY KEY,payload TEXT NOT NULL);
`;
export function sqliteD1(db = new DatabaseSync(":memory:")) {
  const prepare = (sql, args = []) => ({
    sql,
    args,
    bind(...next) {
      return prepare(sql, next);
    },
    async first() {
      return db.prepare(sql).get(...args) || null;
    },
    async all() {
      return { success: true, results: db.prepare(sql).all(...args) };
    },
    async run() {
      const r = db.prepare(sql).run(...args);
      return { success: true, meta: { changes: r.changes } };
    },
  });
  return {
    db,
    prepare,
    async batch(statements) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const results = statements.map(({ sql, args }) => {
          const s = db.prepare(sql);
          if (/^\s*(SELECT|WITH)\b/i.test(sql))
            return { success: true, results: s.all(...args) };
          const r = s.run(...args);
          return { success: true, meta: { changes: r.changes } };
        });
        db.exec("COMMIT");
        return results;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
export const aliceId = "11111111-1111-4111-8111-111111111111";
export const bobId = "22222222-2222-4222-8222-222222222222";
export const courseId = "33333333-3333-4333-8333-333333333333";
export const draftTaskId = "44444444-4444-4444-8444-444444444444";
export const principal = (id = aliceId) => ({
  kind: "account",
  accountId: id,
  dataOwner: id,
  username: id === aliceId ? "Alice_1" : "Bob_2",
  role: "user",
  capabilities: ["own:uploads:write", "own:intake:confirm", "own:tasks:write"],
  grantRevision: "grant-v1",
});
export const course = {
  courseId,
  academicYear: "2026-2027",
  term: "semester_1",
  name: "Synthetic economics",
  code: "ECON",
  aliases: [],
};
export const source =
  "SYNTHETIC_SOURCE_ONLY. Review the source. Deadline 2026-10-20T12:00:00Z.";
export const draft = (tasks = true) => ({
  schemaVersion: "unnc-stage2-v1",
  classification: {
    courseId,
    academicYear: "2026-2027",
    term: "semester_1",
    officialWeek: null,
    materialType: "lecture",
    title: "Synthetic lecture",
    confidence: "medium",
    evidence: [{ page: 1, excerpt: "SYNTHETIC_SOURCE_ONLY" }],
  },
  tasks: tasks
    ? [
        {
          draftTaskId,
          title: "Review source",
          kind: "preparation",
          deadline: { value: "2026-10-20T12:00:00Z", basis: "source" },
          body: "Synthetic preparation",
          evidence: [{ page: 1, excerpt: "Deadline 2026-10-20T12:00:00Z." }],
        },
      ]
    : [],
  warnings: [],
});
export const pdfBytes = new TextEncoder().encode(
  "%PDF-1.7\nSYNTHETIC_PDF_ONLY\n%%EOF",
);
export function memoryStorage() {
  const objects = new Map();
  let deletes = 0;
  return {
    objects,
    get deletes() {
      return deletes;
    },
    async put(key, bytes) {
      objects.set(key, Uint8Array.from(bytes));
    },
    async get(key) {
      const b = objects.get(key);
      return b ? Uint8Array.from(b) : null;
    },
    async remove(key) {
      deletes++;
      objects.delete(key);
    },
  };
}
export function taskAdapter(db, { failVerify = false, stale = false } = {}) {
  return {
    async prepare(p, operationId, requestHash, tasks) {
      const key = "site-tasks:" + p.accountId;
      const existing = db
        .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
        .get(key);
      const old = existing
        ? JSON.parse(existing.payload)
        : { revision: "initial", tasks: [] };
      const nextStateRevision = crypto.randomUUID();
      const payload = JSON.stringify({
        revision: nextStateRevision,
        ownerId: p.accountId,
        tasks: [...old.tasks, ...tasks],
      });
      return {
        ownerId: p.accountId,
        operationId,
        requestHash,
        expectedStateRevision: old.revision,
        nextStateRevision,
        taskIds: tasks.map((t) => t.draftTaskId),
        statements: tasks.length
          ? [
              {
                sql: "INSERT INTO workbench_snapshot(id,payload) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload WHERE json_extract(workbench_snapshot.payload,'$.revision')=?",
                bindings: [
                  key,
                  payload,
                  stale ? "wrong-revision" : old.revision,
                ],
              },
            ]
          : [],
      };
    },
    async verify(plan) {
      if (failVerify) throw new Error("synthetic readback failure");
      if (plan.taskIds.length) {
        const row = db
          .prepare("SELECT payload FROM workbench_snapshot WHERE id=?")
          .get("site-tasks:" + plan.ownerId);
        if (
          JSON.parse(row?.payload || "{}").revision !== plan.nextStateRevision
        )
          throw new Error("task readback mismatch");
      }
    },
    checks(plan) {
      return plan.taskIds.length
        ? [
            {
              sql: "SELECT CASE WHEN EXISTS(SELECT 1 FROM workbench_snapshot WHERE id=? AND json_extract(payload,'$.revision')=?) THEN 1 ELSE json('task-assertion-failed') END AS guarded",
              bindings: ["site-tasks:" + plan.ownerId, plan.nextStateRevision],
            },
          ]
        : [];
    },
  };
}
