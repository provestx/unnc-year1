// Fixed additive successor to 0018. No historical user rows are rewritten.
import { registrationEmailSchemaPlan } from "./registration-email-schema-plan.mjs";
import { tutorialCompletionSchemaPlan } from "./tutorial-completion-schema-plan.mjs";
import { migrateTutorialCompletionForward } from "./tutorial-completion-forward-migration.mjs";
import {
  migrationCatalog,
  migrationDigest,
  migrationSchemaHash,
} from "./production-migration-ledger.mjs";
const fail = () => {
  throw Error("Registration migration unavailable or unconfirmed");
};
const guard = (db, sql, args = []) =>
  db
    .prepare(
      `SELECT CASE WHEN (${sql}) THEN 1 ELSE json('registration-migration-guard-failed') END`,
    )
    .bind(...args);
export async function migrateRegistrationEmailForward(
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
  const plan = registrationEmailSchemaPlan();
  let result = await db
    .prepare("SELECT * FROM workbench_migration_journal ORDER BY migration_id")
    .all();
  if (
    !result.success ||
    !Array.isArray(result.results) ||
    result.results.some((r) => r.migration_id > "0019")
  )
    fail();
  if (!result.results.some((r) => r.migration_id === "0018")) fail();
  if (!result.results.some((r) => r.migration_id === "0019")) {
    const priorResult = await migrateTutorialCompletionForward(db, {
      leaseOwner,
      sourceRevision,
    });
    if (priorResult.state !== "already-applied") fail();
    result = await db
      .prepare(
        "SELECT * FROM workbench_migration_journal ORDER BY migration_id",
      )
      .all();
    if (!result.success || !Array.isArray(result.results)) fail();
  }
  const entries = result.results,
    prior = entries.find((r) => r.migration_id === "0018"),
    done = entries.find((r) => r.migration_id === "0019");
  const catalog = await migrationCatalog(db);
  const beforeCatalog = catalog.filter(
    (r) => r.name !== "registration_email_challenges",
  );
  const before = migrationSchemaHash(beforeCatalog);
  const after = migrationSchemaHash([
    ...beforeCatalog,
    {
      name: "registration_email_challenges",
      type: "table",
      sql: plan.statements[0],
    },
  ]);
  let priorReceipt;
  try {
    priorReceipt = JSON.parse(prior?.receipt);
  } catch {
    fail();
  }
  const priorOp = migrationDigest({
    migration: "0018",
    sourceRevision: priorReceipt?.sourceRevision,
    sqlHash: tutorialCompletionSchemaPlan().sha256,
    before: prior?.before_schema_hash,
    after: before,
  });
  if (
    !prior ||
    !/^[a-f0-9]{40}$/.test(priorReceipt?.sourceRevision ?? "") ||
    prior.sql_hash !== tutorialCompletionSchemaPlan().sha256 ||
    prior.after_schema_hash !== before ||
    prior.operation_hash !== priorOp ||
    prior.approval_hash !== priorOp ||
    priorReceipt.migrationId !== "0018" ||
    priorReceipt.sqlHash !== prior.sql_hash ||
    priorReceipt.beforeSchemaHash !== prior.before_schema_hash ||
    priorReceipt.afterSchemaHash !== before ||
    priorReceipt.operationHash !== priorOp
  )
    fail();
  const actual = migrationSchemaHash(catalog);
  if (done) {
    let receipt;
    try {
      receipt = JSON.parse(done.receipt);
    } catch {
      fail();
    }
    const op = migrationDigest({
      migration: "0019",
      sourceRevision: receipt?.sourceRevision,
      sqlHash: plan.sha256,
      before,
      after,
    });
    if (
      !/^[a-f0-9]{40}$/.test(receipt?.sourceRevision ?? "") ||
      done.sql_hash !== plan.sha256 ||
      done.before_schema_hash !== before ||
      done.after_schema_hash !== after ||
      done.operation_hash !== op ||
      done.approval_hash !== op ||
      receipt.migrationId !== "0019" ||
      receipt.sqlHash !== plan.sha256 ||
      receipt.beforeSchemaHash !== before ||
      receipt.afterSchemaHash !== after ||
      receipt.operationHash !== op ||
      actual !== after
    )
      fail();
    return {
      state: "already-applied",
      migration: "0019",
      sqlHash: plan.sha256,
    };
  }
  if (actual !== before) fail();
  const op = migrationDigest({
    migration: "0019",
    sourceRevision,
    sqlHash: plan.sha256,
    before,
    after,
  });
  const receipt = JSON.stringify({
    migrationId: "0019",
    sqlHash: plan.sha256,
    sourceRevision,
    beforeSchemaHash: before,
    afterSchemaHash: after,
    operationHash: op,
  });
  const fence = () =>
    guard(
      db,
      "EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER)) AND EXISTS(SELECT 1 FROM task_sync_state WHERE id='site:maintenance' AND CASE WHEN json_valid(payload) THEN json_type(payload,'$.enabled')='true' ELSE 0 END)",
      [leaseOwner],
    );
  const columns = [
    "migration_id",
    "sql_hash",
    "approval_hash",
    "operation_hash",
    "before_schema_hash",
    "after_schema_hash",
    "closed_revision",
    "receipt",
  ];
  const operations = [
    fence(),
    guard(
      db,
      "NOT EXISTS(SELECT 1 FROM workbench_migration_journal WHERE migration_id>='0019')",
    ),
    guard(db, "(SELECT COUNT(*) FROM sqlite_schema WHERE sql IS NOT NULL)=?", [
      catalog.length,
    ]),
    ...catalog.map((r) =>
      guard(
        db,
        "EXISTS(SELECT 1 FROM sqlite_schema WHERE name=? AND type=? AND sql=?)",
        [r.name, r.type, r.sql],
      ),
    ),
    guard(db, "(SELECT COUNT(*) FROM workbench_migration_journal)=?", [
      entries.length,
    ]),
    ...entries.map((r) =>
      guard(
        db,
        `EXISTS(SELECT 1 FROM workbench_migration_journal WHERE ${columns.map((n) => `${n} IS ?`).join(" AND ")})`,
        columns.map((n) => r[n]),
      ),
    ),
    db.prepare(plan.statements[0]),
    guard(db, "NOT EXISTS(SELECT 1 FROM pragma_foreign_key_check)"),
    db
      .prepare(
        "INSERT INTO workbench_migration_journal VALUES(?,?,?,?,?,?,?,?)",
      )
      .bind("0019", plan.sha256, op, op, before, after, leaseOwner, receipt),
    fence(),
  ];
  try {
    const applied = await db.batch(operations);
    if (
      !Array.isArray(applied) ||
      applied.length !== operations.length ||
      applied.some((r) => r.success !== true)
    )
      fail();
  } catch {
    /* confirm by durable receipt; outcome may be unknown */
  }
  let confirmed;
  try {
    confirmed = await db
      .prepare(
        "SELECT * FROM workbench_migration_journal WHERE migration_id='0019'",
      )
      .first();
  } catch {
    throw Error(
      "Registration migration receipt read unavailable; outcome unknown",
    );
  }
  if (
    !confirmed ||
    confirmed.sql_hash !== plan.sha256 ||
    confirmed.operation_hash !== op ||
    confirmed.approval_hash !== op ||
    confirmed.before_schema_hash !== before ||
    confirmed.after_schema_hash !== after ||
    migrationSchemaHash(await migrationCatalog(db)) !== after
  )
    throw Error("Registration migration unconfirmed; outcome unknown");
  return { state: "confirmed", migration: "0019", sqlHash: plan.sha256 };
}
