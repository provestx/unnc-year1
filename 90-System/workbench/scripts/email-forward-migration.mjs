// Fixed additive 0016 migration. Caller supplies the existing D1 port, closed
// maintenance and lease; this module has no credentials or network access.
import { emailVerificationSchemaPlan } from "./email-verification-schema-plan.mjs";
import { stage3SchemaPlan } from "./stage3-schema-plan.mjs";
import {
  migrationCatalog,
  migrationDigest,
  migrationSchemaHash,
} from "./production-migration-ledger.mjs";
import { TASK_MATERIAL_MIGRATION } from "./task-material-schema-plan.mjs";
import { verifyCompletedReviewTaskPredecessor } from "./review-task-migration-ledger.mjs";
const fail = () => {
  throw Error("Email migration unavailable or unconfirmed");
};
const guard = (db, sql, args = []) =>
  db
    .prepare(
      `SELECT CASE WHEN (${sql}) THEN 1 ELSE json('email-migration-guard-failed') END`,
    )
    .bind(...args);
export async function migrateEmailForward(
  db,
  { leaseOwner, sourceRevision } = {},
) {
  if (
    !db ||
    typeof db.prepare !== "function" ||
    typeof db.batch !== "function" ||
    !/^[a-zA-Z0-9_:.-]{1,120}$/.test(leaseOwner ?? "") ||
    !/^[a-f0-9]{40}$/.test(sourceRevision ?? "")
  )
    fail();
  const plan = emailVerificationSchemaPlan(),
    statements = stage3SchemaPlan(
      "0016-email-verification.sql",
      plan.sql,
    ).statements;
  const definitions = statements.map((sql) => {
    const match = /^CREATE (TABLE|TRIGGER)\s+([a-z_][a-z0-9_]*)/i.exec(sql);
    if (!match) fail();
    return { type: match[1].toLowerCase(), name: match[2], sql };
  });
  const entries = await db
    .prepare("SELECT * FROM workbench_migration_journal ORDER BY migration_id")
    .all();
  if (!entries.success || !Array.isArray(entries.results)) fail();
  const prev = entries.results.find((row) => row.migration_id === "0015");
  if (
    !prev ||
    prev.sql_hash !== TASK_MATERIAL_MIGRATION.sha256 ||
    entries.results.some((row) => row.migration_id > "0016")
  )
    fail();
  let previousReceipt;
  try {
    previousReceipt = JSON.parse(prev.receipt);
  } catch {
    fail();
  }
  if (
    previousReceipt?.migrationId !== "0015" ||
    previousReceipt.sqlHash !== prev.sql_hash ||
    previousReceipt.beforeSchemaHash !== prev.before_schema_hash ||
    previousReceipt.afterSchemaHash !== prev.after_schema_hash ||
    previousReceipt.operationHash !== prev.operation_hash ||
    previousReceipt.contractHash !== prev.approval_hash ||
    previousReceipt.resourceId !== "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6"
  )
    fail();
  const catalog = await migrationCatalog(db),
    actual = migrationSchemaHash(catalog),
    done = entries.results.find((row) => row.migration_id === "0016");
  const priorCatalog = done
    ? catalog.filter(
        (row) => !definitions.some((item) => item.name === row.name),
      )
    : catalog;
  await verifyCompletedReviewTaskPredecessor(db, {
    catalog: priorCatalog,
    entries: entries.results.filter((row) => row.migration_id !== "0016"),
  });
  if (done) {
    if (
      done.sql_hash !== plan.sha256 ||
      done.before_schema_hash !== prev.after_schema_hash ||
      done.after_schema_hash !== actual ||
      migrationSchemaHash([...priorCatalog, ...definitions]) !== actual
    )
      fail();
    return {
      state: "already-applied",
      migration: "0016",
      sqlHash: plan.sha256,
    };
  }
  if (
    actual !== prev.after_schema_hash ||
    definitions.some((d) => catalog.some((c) => c.name === d.name))
  )
    fail();
  const afterHash = migrationSchemaHash([...catalog, ...definitions]);
  const op = migrationDigest({
    migration: "0016",
    sourceRevision,
    sqlHash: plan.sha256,
    before: actual,
    after: afterHash,
  });
  const receipt = JSON.stringify({
    migrationId: "0016",
    sqlHash: plan.sha256,
    sourceRevision,
    beforeSchemaHash: actual,
    afterSchemaHash: afterHash,
    operationHash: op,
  });
  const fence = () =>
    guard(
      db,
      "EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER)) AND EXISTS(SELECT 1 FROM task_sync_state WHERE id='site:maintenance' AND CASE WHEN json_valid(payload) THEN json_type(payload,'$.enabled')='true' ELSE 0 END)",
      [leaseOwner],
    );
  const sameCatalog = [
    guard(db, "(SELECT COUNT(*) FROM sqlite_schema WHERE sql IS NOT NULL)=?", [
      catalog.length,
    ]),
    ...catalog.map((row) =>
      guard(
        db,
        "EXISTS(SELECT 1 FROM sqlite_schema WHERE name=? AND type=? AND sql=?)",
        [row.name, row.type, row.sql],
      ),
    ),
  ];
  const pre = guard(
    db,
    "EXISTS(SELECT 1 FROM workbench_migration_journal WHERE migration_id='0015' AND sql_hash=? AND after_schema_hash=?) AND NOT EXISTS(SELECT 1 FROM workbench_migration_journal WHERE migration_id>='0016')",
    [TASK_MATERIAL_MIGRATION.sha256, actual],
  );
  // The verified journal must still be identical in the transaction. Its
  // immutable triggers prevent changes to existing rows, but do not by
  // themselves prevent inserting a different new migration ID.
  const journalColumns = [
    "migration_id",
    "sql_hash",
    "approval_hash",
    "operation_hash",
    "before_schema_hash",
    "after_schema_hash",
    "closed_revision",
    "receipt",
  ];
  const sameJournal = [
    guard(db, "(SELECT COUNT(*) FROM workbench_migration_journal)=?", [
      entries.results.length,
    ]),
    ...entries.results.map((row) =>
      guard(
        db,
        `EXISTS(SELECT 1 FROM workbench_migration_journal WHERE ${journalColumns.map((name) => `${name} IS ?`).join(" AND ")})`,
        journalColumns.map((name) => row[name]),
      ),
    ),
  ];
  const operations = [
    fence(),
    pre,
    ...sameCatalog,
    ...sameJournal,
    guard(
      db,
      "(SELECT count(*) FROM material_personal_schema WHERE version=1)=1",
    ),
    ...statements.map((sql) => db.prepare(sql)),
    guard(db, "NOT EXISTS(SELECT 1 FROM pragma_foreign_key_check)"),
    db
      .prepare(
        "INSERT INTO workbench_migration_journal VALUES(?,?,?,?,?,?,?,?)",
      )
      .bind(
        "0016",
        plan.sha256,
        op,
        op,
        actual,
        afterHash,
        leaseOwner,
        receipt,
      ),
    fence(),
  ];
  try {
    const results = await db.batch(operations);
    if (
      !Array.isArray(results) ||
      results.length !== operations.length ||
      results.some((r) => r.success !== true)
    )
      fail();
  } catch {
    /* Read back; an uncertain response must never trigger replay. */
  }
  const confirmed = await db
    .prepare(
      "SELECT * FROM workbench_migration_journal WHERE migration_id='0016'",
    )
    .first();
  if (
    !confirmed ||
    confirmed.sql_hash !== plan.sha256 ||
    confirmed.operation_hash !== op ||
    confirmed.before_schema_hash !== actual ||
    confirmed.after_schema_hash !== afterHash ||
    migrationSchemaHash(await migrationCatalog(db)) !== afterHash
  )
    fail();
  return { state: "confirmed", migration: "0016", sqlHash: plan.sha256 };
}
