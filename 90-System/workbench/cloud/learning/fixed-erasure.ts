// One frozen privacy-erasure operation. No HTTP route, SQL input, model calls,
// permission changes or credential discovery. Execution needs a separate,
// reviewed workflow command and native D1 batch atomicity.
import manifest from "./fixed-erasure-manifest.json" with { type: "json" };

export const fixedErasure = Object.freeze({
  ownerId: manifest.ownerId,
  manifestSha256: manifest.manifestSha256,
  sessionIds: Object.freeze(manifest.sessions.map((s) => s.sessionId)),
});
const commandTable = "private_learning_fixed_erasure";
export const fixedErasureSchemaQuery =
  "SELECT name,sql FROM sqlite_schema WHERE name IN ('private_learning_fixed_erasure','private_learning_fixed_erasure_no_delete','private_learning_fixed_erasure_no_replace','private_learning_fixed_erasure_complete_only','private_learning_operations_immutable_update','private_learning_operations_immutable_delete','private_learning_operations_immutable_replace','private_learning_erased_no_update','private_learning_erased_no_delete','private_learning_erased_no_replace') ORDER BY name";
export const fixedErasureCommandQuery = `SELECT manifest_sha,owner_id,source_sha,state,deadline_ms,receipt FROM ${commandTable} WHERE manifest_sha=? AND owner_id=?`;
export const fixedErasureCommandInsert = `INSERT INTO ${commandTable}(manifest_sha,owner_id,source_sha,state,created_at,deadline_ms,completed_at,receipt) VALUES(?,?,?,'approved',?,?,NULL,NULL)`;
const quote = (s: string) => "'" + s.replaceAll("'", "''") + "'";
const idList = manifest.sessions.map((s) => quote(s.sessionId)).join(",");
const owner = quote(manifest.ownerId),
  digest = quote(manifest.manifestSha256);
const normalize = (s: string) =>
  s
    .replace(/\bIF\s+NOT\s+EXISTS\b/gi, "")
    .replace(/\s+/g, " ")
    .replace(/\s*([(),=])\s*/g, "$1")
    .replace(/;\s*$/, "")
    .trim();
const originalUpdate = `CREATE TRIGGER private_learning_operations_immutable_update
BEFORE UPDATE ON private_learning_operations
BEGIN SELECT RAISE(ABORT, 'private-learning-operation-evidence-is-immutable'); END`;
const commandCreate = `CREATE TABLE ${commandTable} (
 manifest_sha TEXT PRIMARY KEY NOT NULL CHECK(manifest_sha=${digest}),
 owner_id TEXT NOT NULL CHECK(owner_id=${owner}),
 source_sha TEXT NOT NULL CHECK(length(source_sha)=40),
 state TEXT NOT NULL CHECK(state IN ('approved','complete')),
 created_at TEXT NOT NULL,
 deadline_ms INTEGER NOT NULL CHECK(deadline_ms>0),
 completed_at TEXT,
 receipt TEXT CHECK(receipt IS NULL OR json_valid(receipt)),
 CHECK((state='approved' AND completed_at IS NULL AND receipt IS NULL) OR
       (state='complete' AND completed_at IS NOT NULL AND receipt IS NOT NULL))
)`;
const commandTriggers = [
  `CREATE TRIGGER private_learning_fixed_erasure_no_delete BEFORE DELETE ON ${commandTable}
   BEGIN SELECT RAISE(ABORT,'erasure-receipt-is-immutable'); END`,
  `CREATE TRIGGER private_learning_fixed_erasure_no_replace BEFORE INSERT ON ${commandTable}
   WHEN EXISTS(SELECT 1 FROM ${commandTable}) OR NEW.state<>'approved' OR NEW.completed_at IS NOT NULL OR NEW.receipt IS NOT NULL
   BEGIN SELECT RAISE(ABORT,'erasure-receipt-is-immutable'); END`,
  `CREATE TRIGGER private_learning_fixed_erasure_complete_only BEFORE UPDATE ON ${commandTable}
   WHEN COALESCE((OLD.state='approved' AND NEW.state='complete' AND NEW.manifest_sha IS OLD.manifest_sha
     AND NEW.owner_id IS OLD.owner_id AND NEW.source_sha IS OLD.source_sha AND NEW.created_at IS OLD.created_at AND NEW.deadline_ms IS OLD.deadline_ms
     AND NEW.completed_at IS NOT NULL AND json_extract(NEW.receipt,'$.manifestSha256')=${digest}
     AND json_extract(NEW.receipt,'$.ownerId')=${owner} AND json_extract(NEW.receipt,'$.sessions')=17),0)<>1
   BEGIN SELECT RAISE(ABORT,'erasure-receipt-is-immutable'); END`,
];
export const fixedErasureSetup = Object.freeze([
  commandCreate,
  ...commandTriggers,
]);
const sessionGuardCondition = `OLD.owner_id=${owner} AND OLD.session_id IN (${idList}) AND json_extract(OLD.payload,'$.erased')=1`;
export const fixedErasureTombstoneGuards = Object.freeze([
  `CREATE TRIGGER private_learning_erased_no_update BEFORE UPDATE ON private_learning_sessions WHEN ${sessionGuardCondition} BEGIN SELECT RAISE(ABORT,'learning-content-was-erased'); END`,
  `CREATE TRIGGER private_learning_erased_no_delete BEFORE DELETE ON private_learning_sessions WHEN ${sessionGuardCondition} BEGIN SELECT RAISE(ABORT,'learning-content-was-erased'); END`,
  `CREATE TRIGGER private_learning_erased_no_replace BEFORE INSERT ON private_learning_sessions WHEN EXISTS(SELECT 1 FROM private_learning_sessions old WHERE old.owner_id=${owner} AND old.session_id=NEW.session_id AND old.session_id IN (${idList}) AND json_extract(old.payload,'$.erased')=1) BEGIN SELECT RAISE(ABORT,'learning-content-was-erased'); END`,
]);

type Statement = { sql: string; params: Array<string | number | null> };
const checkpoint = (
  condition: string,
  params: Statement["params"] = [],
): Statement => ({
  sql: `SELECT CASE WHEN (${condition}) THEN 1 ELSE json('fixed-erasure-precondition-failed') END AS ok`,
  params,
});
const evidenceHeader = `json_object('version',1,'session',json_object('ownerId',owner_id,'sessionId',session_id,'revision',revision,'erased',json('true')))`;
const safeCode = (code: string) => Object.assign(new Error(code), { code });

async function schema(db: D1Database) {
  const result = await db
    .prepare(fixedErasureSchemaQuery)
    .all<{ name: string; sql: string }>();
  if (!result.success || !Array.isArray(result.results))
    throw safeCode("ERASURE_SCHEMA_UNAVAILABLE");
  return new Map(result.results.map((r) => [r.name, normalize(r.sql)]));
}
export async function verifyFixedErasureSetup(
  db: D1Database,
): Promise<boolean> {
  const actual = await schema(db);
  const expected = [commandCreate, ...commandTriggers];
  for (const sql of expected) {
    const name = sql.match(/^CREATE (?:TABLE|TRIGGER) ([a-z_]+)/)?.[1];
    if (!name || actual.get(name) !== normalize(sql)) return false;
  }
  return (
    actual.get("private_learning_operations_immutable_update") ===
      normalize(originalUpdate) &&
    actual.get("private_learning_operations_immutable_delete") ===
      normalize(
        "CREATE TRIGGER private_learning_operations_immutable_delete BEFORE DELETE ON private_learning_operations BEGIN SELECT RAISE(ABORT, 'private-learning-operation-evidence-is-immutable'); END",
      ) &&
    actual.get("private_learning_operations_immutable_replace") ===
      normalize(
        `CREATE TRIGGER private_learning_operations_immutable_replace BEFORE INSERT ON private_learning_operations WHEN EXISTS ( SELECT 1 FROM private_learning_operations WHERE owner_id = NEW.owner_id AND ( (route = NEW.route AND operation_id = NEW.operation_id) OR (session_id = NEW.session_id AND revision = NEW.revision) ) ) BEGIN SELECT RAISE(ABORT, 'private-learning-operation-evidence-is-immutable'); END`,
      )
  );
}

export function fixedErasureBatch(sourceSha: string, now: string): Statement[] {
  if (
    !/^[a-f0-9]{40}$/.test(sourceSha) ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(now)
  )
    throw safeCode("ERASURE_INPUT_INVALID");
  const sqlNow =
    "(CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER))";
  const createdMs =
    "(CAST(strftime('%s',created_at) AS INTEGER)*1000+CAST(substr(strftime('%f',created_at),4,3) AS INTEGER))";
  const command = `EXISTS(SELECT 1 FROM ${commandTable} WHERE manifest_sha=${digest} AND owner_id=${owner} AND source_sha=${quote(sourceSha)} AND state='approved' AND deadline_ms>${sqlNow} AND deadline_ms<=${createdMs}+120000 AND ${createdMs}<=${sqlNow}+5000 AND ${createdMs}>=${sqlNow}-120000)`;
  const statements: Statement[] = [
    checkpoint(command),
    checkpoint(
      "NOT EXISTS(SELECT 1 FROM task_sync_state WHERE id='site:maintenance') OR EXISTS(SELECT 1 FROM task_sync_state WHERE id='site:maintenance' AND CASE WHEN json_valid(payload) THEN json_type(payload,'$.enabled')='false' ELSE 0 END)",
    ),
    checkpoint(
      `NOT EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND expires_at>${sqlNow})`,
    ),
    checkpoint(
      `EXISTS(SELECT 1 FROM auth_users WHERE id=${owner} AND username='provestx' COLLATE NOCASE)`,
    ),
    checkpoint("(SELECT COUNT(*) FROM pragma_foreign_key_check)=0"),
  ];
  for (const session of manifest.sessions) {
    // Every predicate is evaluated again inside the atomic batch. Read-only
    // preflight alone cannot authorize writes against a changed revision.
    const mode =
      session.category === "drill"
        ? "json_extract(s.payload,'$.mode')='drill'"
        : "json_type(s.payload,'$.mode') IS NULL";
    const job =
      session.jobState === "none"
        ? "(json_type(s.payload,'$.job') IS NULL OR json_type(s.payload,'$.job')='null')"
        : `json_extract(s.payload,'$.job.state')=${quote(session.jobState)}`;
    const condition = `EXISTS(SELECT 1 FROM private_learning_sessions s WHERE s.owner_id=? AND s.session_id=? AND s.revision=?
      AND s.state=? AND ${mode} AND ${job} AND julianday(s.created_at)<=julianday(?)
      AND json_type(s.payload,'$.answers')='array' AND json_array_length(s.payload,'$.answers')=?
      AND (SELECT COUNT(*) FROM json_each(s.payload,'$.answers') a WHERE a.type='object' AND json_type(a.value,'$.grade.report')='object')=?
      AND (SELECT COUNT(*) FROM private_learning_operations o WHERE o.owner_id=s.owner_id AND o.session_id=s.session_id)=?
      AND (SELECT COUNT(*) FROM private_learning_mastery p WHERE p.owner_id=s.owner_id AND p.session_id=s.session_id)=?
      AND (SELECT COUNT(*) FROM private_learning_model_calls c WHERE c.owner_id=s.owner_id AND c.session_id=s.session_id)=?
      AND NOT EXISTS(SELECT 1 FROM private_learning_model_calls c WHERE c.owner_id=s.owner_id AND c.session_id=s.session_id AND c.state='pending')
      AND (SELECT COUNT(*) FROM private_learning_model_calls c WHERE c.owner_id=s.owner_id AND c.session_id=s.session_id AND c.state='unknown')=?
      AND NOT EXISTS(SELECT 1 FROM private_learning_sessions d WHERE d.owner_id=s.owner_id AND d.session_id NOT IN (${idList}) AND json_extract(d.payload,'$.mode')='drill' AND json_extract(d.payload,'$.guided.basis.sessionId')=s.session_id)
      AND NOT EXISTS(SELECT 1 FROM workbench_snapshot w,json_each(w.payload,'$.tasks') t,json_each(s.payload,'$.answers') a
        WHERE w.id='site-tasks:'||s.owner_id AND t.type='object' AND a.type='object' AND json_extract(t.value,'$.id')='site_'||json_extract(a.value,'$.answerId')))`;
    statements.push(
      checkpoint(condition, [
        manifest.ownerId,
        session.sessionId,
        session.revision,
        session.active ? "active" : "archived",
        manifest.originalSnapshot,
        session.answers,
        session.reports,
        session.operationSnapshots,
        session.masteryProjections,
        session.modelCalls,
        session.unknownModelCalls,
      ]),
    );
  }
  // DELETE and INSERT/REPLACE guards remain untouched. The UPDATE guard is
  // atomically replaced only for exact evidence→header redaction, then restored
  // before commit. Other writers never observe an unguarded database.
  statements.push({
    sql: "DROP TRIGGER private_learning_operations_immutable_update",
    params: [],
  });
  statements.push({
    sql: `CREATE TRIGGER private_learning_operations_immutable_update BEFORE UPDATE ON private_learning_operations
    WHEN NOT (OLD.owner_id=${owner} AND OLD.session_id IN (${idList}) AND ${command}
      AND NEW.owner_id IS OLD.owner_id AND NEW.route IS OLD.route AND NEW.operation_id IS OLD.operation_id
      AND NEW.request_hash IS OLD.request_hash AND NEW.session_id IS OLD.session_id AND NEW.revision IS OLD.revision AND NEW.receipt IS OLD.receipt
      AND NEW.evidence=json_object('version',1,'session',json_object('ownerId',OLD.owner_id,'sessionId',OLD.session_id,'revision',OLD.revision,'erased',json('true'))))
    BEGIN SELECT RAISE(ABORT,'private-learning-operation-evidence-is-immutable'); END`,
    params: [],
  });
  statements.push({
    sql: `UPDATE private_learning_operations SET evidence=${evidenceHeader} WHERE owner_id=${owner} AND session_id IN (${idList})`,
    params: [],
  });
  statements.push(checkpoint("changes()=102"));
  statements.push({
    sql: `DELETE FROM private_learning_mastery WHERE owner_id=${owner} AND session_id IN (${idList})`,
    params: [],
  });
  statements.push(checkpoint("changes()=19"));
  for (const session of manifest.sessions) {
    const revision = crypto.randomUUID();
    statements.push({
      sql: `UPDATE private_learning_sessions SET revision=?,state='archived',updated_at=?,payload=json_object('ownerId',owner_id,'sessionId',session_id,'revision',?,'state','archived','createdAt',created_at,'updatedAt',?,'erased',json('true')) WHERE owner_id=? AND session_id=? AND revision=?`,
      params: [
        revision,
        now,
        revision,
        now,
        manifest.ownerId,
        session.sessionId,
        session.revision,
      ],
    });
    statements.push(checkpoint("changes()=1"));
  }
  statements.push(
    {
      sql: "DROP TRIGGER private_learning_operations_immutable_update",
      params: [],
    },
    { sql: originalUpdate, params: [] },
  );
  statements.push(
    checkpoint(
      `(SELECT COUNT(*) FROM private_learning_sessions WHERE owner_id=${owner} AND session_id IN (${idList}) AND json_extract(payload,'$.erased')=1)=17`,
    ),
  );
  statements.push(
    checkpoint(
      `(SELECT COUNT(*) FROM private_learning_operations WHERE owner_id=${owner} AND session_id IN (${idList}) AND evidence=${evidenceHeader})=102`,
    ),
  );
  statements.push(
    checkpoint(
      `(SELECT COUNT(*) FROM private_learning_model_calls WHERE owner_id=${owner} AND session_id IN (${idList}))=13`,
    ),
  );
  statements.push(
    checkpoint("(SELECT COUNT(*) FROM pragma_foreign_key_check)=0"),
  );
  for (const sql of fixedErasureTombstoneGuards)
    statements.push({ sql, params: [] });
  const receipt = {
    version: 1,
    status: "erased",
    ownerId: manifest.ownerId,
    manifestSha256: manifest.manifestSha256,
    sessions: 17,
    answers: 34,
    reports: 9,
    redactedEvidence: 102,
    removedMasteryProjections: 19,
    preservedModelCalls: 13,
    unknownModelCalls: 2,
    erasedAt: now,
    sourceSha,
  };
  statements.push({
    sql: `UPDATE ${commandTable} SET state='complete',completed_at=?,receipt=? WHERE manifest_sha=? AND source_sha=? AND state='approved'`,
    params: [now, JSON.stringify(receipt), manifest.manifestSha256, sourceSha],
  });
  statements.push(checkpoint("changes()=1"));
  return statements;
}

export async function runFixedErasure(
  db: D1Database,
  sourceSha: string,
  now = () => new Date().toISOString(),
) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(manifest.sessions)),
  );
  const calculated = [...new Uint8Array(bytes)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  if (
    calculated !== manifest.manifestSha256 ||
    manifest.sessions.length !== 17 ||
    manifest.sessions.some((s) =>
      ["queued", "running", "validated", "unrecognized"].includes(s.jobState),
    )
  )
    throw safeCode("ERASURE_MANIFEST_INVALID");
  const exists = await db
    .prepare(
      "SELECT COUNT(*) AS n FROM sqlite_schema WHERE type='table' AND name='private_learning_fixed_erasure'",
    )
    .first<{ n: number }>();
  if (exists?.n !== 1) return { status: "not-requested" } as const;
  if (!(await verifyFixedErasureSetup(db)))
    throw safeCode("ERASURE_SCHEMA_MISMATCH");
  const read = () =>
    db
      .prepare(
        `SELECT source_sha,state,receipt FROM ${commandTable} WHERE manifest_sha=? AND owner_id=?`,
      )
      .bind(manifest.manifestSha256, manifest.ownerId)
      .first<{ source_sha: string; state: string; receipt: string | null }>();
  const command = await read();
  if (!command) return { status: "not-requested" } as const;
  if (command.state === "complete") {
    const actual = await schema(db);
    if (
      !fixedErasureTombstoneGuards.every(
        (sql) =>
          actual.get(sql.match(/^CREATE TRIGGER ([a-z_]+)/)![1]) ===
          normalize(sql),
      )
    )
      throw safeCode("ERASURE_TOMBSTONE_GUARDS_UNCONFIRMED");
    return { status: "already-erased" } as const;
  }
  if (command.state !== "approved" || command.source_sha !== sourceSha)
    throw safeCode("ERASURE_SOURCE_MISMATCH");
  const statements = fixedErasureBatch(sourceSha, now());
  try {
    const results = await db.batch(
      statements.map((s) => db.prepare(s.sql).bind(...s.params)),
    );
    if (results.length !== statements.length || results.some((r) => !r.success))
      throw safeCode("ERASURE_BATCH_UNCONFIRMED");
  } catch {
    // Resolve an uncertain outcome by reading the stable receipt. Never build
    // a different target set, rotate the operation or send any model request.
    const result = await read();
    if (result?.state !== "complete") throw safeCode("ERASURE_NOT_CONFIRMED");
  }
  if (!(await verifyFixedErasureSetup(db)))
    throw safeCode("ERASURE_GUARD_RESTORE_UNCONFIRMED");
  if ((await read())?.state !== "complete")
    throw safeCode("ERASURE_NOT_CONFIRMED");
  return {
    status: "erased",
    sessions: 17,
    manifestSha256: manifest.manifestSha256,
  } as const;
}
