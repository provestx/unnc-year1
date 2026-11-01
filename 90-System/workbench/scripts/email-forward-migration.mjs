// Fixed additive 0016 migration. Caller supplies the existing D1 port, closed
// maintenance and lease; this module has no credentials or network access.
import { emailVerificationSchemaPlan } from "./email-verification-schema-plan.mjs";
import { stage3SchemaPlan } from "./stage3-schema-plan.mjs";
import {
  migrationCatalog,
  migrationDigest,
  migrationSchemaHash,
} from "./production-migration-ledger.mjs";
import { verifyExistingReviewTaskSchema } from "./review-task-migration-ledger.mjs";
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
  if (entries.results.some((row) => row.migration_id > "0016")) fail();
  const catalog = await migrationCatalog(db),
    actual = migrationSchemaHash(catalog),
    done = entries.results.find((row) => row.migration_id === "0016");
  const priorCatalog = done
    ? catalog.filter(
        (row) => !definitions.some((item) => item.name === row.name),
      )
    : catalog;
  await verifyExistingReviewTaskSchema(db, {
    catalog: priorCatalog,
    entries: entries.results.filter((row) => row.migration_id !== "0016"),
  });
  if (done) {
    if (
      done.sql_hash !== plan.sha256 ||
      done.before_schema_hash !== migrationSchemaHash(priorCatalog) ||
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
  if (definitions.some((d) => catalog.some((c) => c.name === d.name))) fail();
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
    "NOT EXISTS(SELECT 1 FROM workbench_migration_journal WHERE migration_id >= '0016')",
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
  const phases = [
    "lease-before",
    "predecessor-guard",
    ...sameCatalog.map(() => "schema-guard"),
    ...sameJournal.map(() => "journal-guard"),
    "personal-marker-guard",
    ...definitions.map((definition) => `ddl:${definition.name}`),
    "foreign-key-guard",
    "journal-insert",
    "lease-after",
  ];
  // Only known, fixed-format metadata can cross into logs.
  const safeDiagnostic = (error, fallbackPhase) => {
    const value = error?.migrationDiagnostic;
    const d = {
      phase: fallbackPhase,
      statement: "unknown",
      outcome: "unknown",
    };
    if (!value || typeof value !== "object") return d;
    if (
      Number.isInteger(value.statementIndex) &&
      value.statementIndex >= 0 &&
      value.statementIndex < phases.length &&
      fallbackPhase === "migration-batch"
    )
      d.statement = phases[value.statementIndex];
    if (
      typeof value.providerCode === "string" &&
      /^7[5-9]\d{2}$/.test(value.providerCode)
    )
      d.providerCode = value.providerCode;
    if (
      typeof value.sqliteCode === "string" &&
      /^(?:SQLITE_(?:ERROR|CONSTRAINT(?:_(?:FOREIGNKEY|UNIQUE|PRIMARYKEY|NOTNULL|CHECK))?|BUSY|LOCKED|TOOBIG|RANGE|AUTH|IOERR|CORRUPT|FULL|READONLY|INTERRUPT|MISMATCH)|D1_ERROR)$/.test(
        value.sqliteCode,
      )
    )
      d.sqliteCode = value.sqliteCode;
    if (
      [
        "ETIMEDOUT",
        "ENOENT",
        "E2BIG",
        "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
      ].includes(value.processCode)
    )
      d.processCode = value.processCode;
    if (
      Number.isInteger(value.exitCode) &&
      value.exitCode >= 0 &&
      value.exitCode <= 255
    )
      d.exitCode = value.exitCode;
    if (
      Number.isInteger(value.httpStatus) &&
      value.httpStatus >= 400 &&
      value.httpStatus <= 599
    )
      d.httpStatus = value.httpStatus;
    return d;
  };
  let batchError;
  try {
    const results = await db.batch(operations);
    if (
      !Array.isArray(results) ||
      results.length !== operations.length ||
      results.some((r) => r.success !== true)
    )
      fail();
  } catch (error) {
    // Keep only safe codes until readback establishes whether it committed.
    batchError = safeDiagnostic(error, "migration-batch");
  }
  let confirmed;
  try {
    confirmed = await db
      .prepare(
        "SELECT * FROM workbench_migration_journal WHERE migration_id='0016'",
      )
      .first();
  } catch (error) {
    throw Error(
      "Email migration unconfirmed: " +
        JSON.stringify({
          readback: safeDiagnostic(error, "receipt-read"),
          ...(batchError ? { batch: batchError } : {}),
        }),
    );
  }
  let actualAfter;
  if (confirmed) {
    try {
      actualAfter = migrationSchemaHash(await migrationCatalog(db));
    } catch (error) {
      throw Error(
        "Email migration unconfirmed: " +
          JSON.stringify({
            readback: safeDiagnostic(error, "schema-read"),
            ...(batchError ? { batch: batchError } : {}),
          }),
      );
    }
  }
  if (
    !confirmed ||
    confirmed.sql_hash !== plan.sha256 ||
    confirmed.operation_hash !== op ||
    confirmed.before_schema_hash !== actual ||
    confirmed.after_schema_hash !== afterHash ||
    actualAfter !== afterHash
  )
    throw Error(
      "Email migration unconfirmed: " +
        JSON.stringify(
          batchError ?? {
            phase: "receipt-or-schema-verification",
            statement: "unknown",
            outcome: "unknown",
          },
        ),
    );
  return { state: "confirmed", migration: "0016", sqlHash: plan.sha256 };
}
