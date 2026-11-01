// Fixed additive 0017 only. The caller supplies the same fixed D1 JSON port,
// closed maintenance and lease as 0016. No historical rows are rewritten.
import { invitationVerificationSchemaPlan } from "./invitation-verification-schema-plan.mjs";
import { emailVerificationSchemaPlan } from "./email-verification-schema-plan.mjs";
import { stage3SchemaPlan } from "./stage3-schema-plan.mjs";
import {
  migrationCatalog,
  migrationDigest,
  migrationSchemaHash,
} from "./production-migration-ledger.mjs";
import { verifyExistingReviewTaskSchema } from "./review-task-migration-ledger.mjs";
const fail = () => {
  throw Error("Invitation migration unavailable or unconfirmed");
};
const guard = (db, sql, args = []) =>
  db
    .prepare(
      `SELECT CASE WHEN (${sql}) THEN 1 ELSE json('invitation-migration-guard-failed') END`,
    )
    .bind(...args);
const invite17Sql = `CREATE TABLE registration_email_invites ( id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, email TEXT NOT NULL COLLATE NOCASE, created_by TEXT NOT NULL REFERENCES auth_users(id), created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, revoked_at INTEGER, revocation_id TEXT, claimed_by TEXT UNIQUE, claimed_at INTEGER, verified_at INTEGER, verification_challenge_id TEXT, verification_code_digest TEXT, verification_issued_at INTEGER, verification_expires_at INTEGER, verification_attempts INTEGER NOT NULL DEFAULT 0, verification_proof_digest TEXT, verification_proof_expires_at INTEGER, CHECK(expires_at>created_at), CHECK((claimed_by IS NULL AND claimed_at IS NULL) OR (claimed_by IS NOT NULL AND claimed_at IS NOT NULL)) )`;
export async function migrateInvitationForward(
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
  const plan = invitationVerificationSchemaPlan(),
    emailPlan = emailVerificationSchemaPlan();
  const emailDefinitions = stage3SchemaPlan(
    "0016-email-verification.sql",
    emailPlan.sql,
  ).statements.map((sql) => {
    const m = /^CREATE (TABLE|TRIGGER)\s+([a-z_][a-z0-9_]*)/i.exec(sql);
    if (!m) fail();
    return { type: m[1].toLowerCase(), name: m[2], sql };
  });
  const result = await db
    .prepare("SELECT * FROM workbench_migration_journal ORDER BY migration_id")
    .all();
  if (
    !result.success ||
    !Array.isArray(result.results) ||
    result.results.some((r) => r.migration_id > "0017")
  )
    fail();
  const entries = result.results,
    prior = entries.find((r) => r.migration_id === "0016"),
    done = entries.find((r) => r.migration_id === "0017");
  if (!prior || prior.sql_hash !== emailPlan.sha256) fail();
  const catalog = await migrationCatalog(db),
    names = new Set(emailDefinitions.map((d) => d.name));
  const base = catalog.filter((row) => !names.has(row.name));
  await verifyExistingReviewTaskSchema(db, {
    catalog: base,
    entries: entries.filter((r) => r.migration_id < "0016"),
  });
  const priorCatalog = [...base, ...emailDefinitions],
    beforeHash = migrationSchemaHash(priorCatalog);
  let receipt16;
  try {
    receipt16 = JSON.parse(prior.receipt);
  } catch {
    fail();
  }
  const expected16 = migrationDigest({
    migration: "0016",
    sourceRevision: receipt16?.sourceRevision,
    sqlHash: emailPlan.sha256,
    before: migrationSchemaHash(base),
    after: beforeHash,
  });
  if (
    !/^[a-f0-9]{40}$/.test(receipt16?.sourceRevision ?? "") ||
    prior.before_schema_hash !== migrationSchemaHash(base) ||
    prior.after_schema_hash !== beforeHash ||
    prior.operation_hash !== expected16 ||
    prior.approval_hash !== expected16 ||
    receipt16.migrationId !== "0016" ||
    receipt16.sqlHash !== emailPlan.sha256 ||
    receipt16.beforeSchemaHash !== prior.before_schema_hash ||
    receipt16.afterSchemaHash !== beforeHash ||
    receipt16.operationHash !== expected16
  )
    fail();
  const afterCatalog = priorCatalog.map((row) =>
      row.name === "registration_email_invites"
        ? { ...row, sql: invite17Sql }
        : row,
    ),
    afterHash = migrationSchemaHash(afterCatalog),
    actual = migrationSchemaHash(catalog);
  if (done) {
    if (
      done.sql_hash !== plan.sha256 ||
      done.before_schema_hash !== beforeHash ||
      done.after_schema_hash !== afterHash ||
      actual !== afterHash
    )
      fail();
    return {
      state: "already-applied",
      migration: "0017",
      sqlHash: plan.sha256,
    };
  }
  if (actual !== beforeHash) fail();
  const op = migrationDigest({
    migration: "0017",
    sourceRevision,
    sqlHash: plan.sha256,
    before: beforeHash,
    after: afterHash,
  });
  const receipt = JSON.stringify({
    migrationId: "0017",
    sqlHash: plan.sha256,
    sourceRevision,
    beforeSchemaHash: beforeHash,
    afterSchemaHash: afterHash,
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
  const catalogGuards = [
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
  const journalGuards = [
    guard(db, "(SELECT COUNT(*) FROM workbench_migration_journal)=?", [
      entries.length,
    ]),
    ...entries.map((row) =>
      guard(
        db,
        `EXISTS(SELECT 1 FROM workbench_migration_journal WHERE ${columns.map((n) => `${n} IS ?`).join(" AND ")})`,
        columns.map((n) => row[n]),
      ),
    ),
  ];
  const operations = [
    fence(),
    guard(
      db,
      "NOT EXISTS(SELECT 1 FROM workbench_migration_journal WHERE migration_id>='0017')",
    ),
    ...catalogGuards,
    ...journalGuards,
    guard(
      db,
      "(SELECT count(*) FROM material_personal_schema WHERE version=1)=1",
    ),
    ...plan.statements.map((sql) => db.prepare(sql)),
    guard(db, "NOT EXISTS(SELECT 1 FROM pragma_foreign_key_check)"),
    db
      .prepare(
        "INSERT INTO workbench_migration_journal VALUES(?,?,?,?,?,?,?,?)",
      )
      .bind(
        "0017",
        plan.sha256,
        op,
        op,
        beforeHash,
        afterHash,
        leaseOwner,
        receipt,
      ),
    fence(),
  ];
  let diagnostic;
  try {
    const applied = await db.batch(operations);
    if (
      !Array.isArray(applied) ||
      applied.length !== operations.length ||
      applied.some((r) => r.success !== true)
    )
      fail();
  } catch (error) {
    const d = error?.migrationDiagnostic;
    diagnostic = {
      phase: "migration-batch",
      outcome: "unknown",
      ...(typeof d?.providerCode === "string" &&
      /^7[5-9]\d{2}$/.test(d.providerCode)
        ? { providerCode: d.providerCode }
        : {}),
      ...(typeof d?.httpStatus === "number" &&
      d.httpStatus >= 400 &&
      d.httpStatus <= 599
        ? { httpStatus: d.httpStatus }
        : {}),
    };
  }
  let confirmed;
  try {
    confirmed = await db
      .prepare(
        "SELECT * FROM workbench_migration_journal WHERE migration_id='0017'",
      )
      .first();
  } catch {
    throw Error(
      "Invitation migration receipt read unavailable; outcome unknown",
    );
  }
  if (
    !confirmed ||
    confirmed.sql_hash !== plan.sha256 ||
    confirmed.operation_hash !== op ||
    confirmed.before_schema_hash !== beforeHash ||
    confirmed.after_schema_hash !== afterHash ||
    migrationSchemaHash(await migrationCatalog(db)) !== afterHash
  )
    throw Error(
      "Invitation migration unconfirmed: " +
        JSON.stringify(diagnostic ?? { phase: "readback", outcome: "unknown" }),
    );
  return { state: "confirmed", migration: "0017", sqlHash: plan.sha256 };
}
