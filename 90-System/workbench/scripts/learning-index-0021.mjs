// Fixed, additive 0021 migration; only the two reviewed indexes and receipt.
import fs from "node:fs";
import { createHash } from "node:crypto";
import {
  migrationCatalog,
  migrationDigest,
  migrationSchemaHash,
} from "./production-migration-ledger.mjs";
const SQL_HASH =
  "fcf05ba0fb1a150cb413b9f878da56cc215434857d32e18da4e0e456c4ac4796";
const JOURNAL_HASH =
  "d5a48847e1a626d8dcca114cf775349b2cb4c7b013d3542a73ed7a43dd4c031f";
const BEFORE =
  "ca3973bc62cd03e75ccf29eba9aecc9294355e51c9e7f2261cee5d8385bd0c94";
const AFTER =
  "74fc1d3af305d9b3366f8bc7c83501c22e733be22b5d4f8698f3d7648099d909";
const fail = () => {
  throw Error(
    "0021 migration unavailable or outcome unconfirmed; do not blindly retry",
  );
};
const guard = (db, sql, args = []) =>
  db
    .prepare(
      `SELECT CASE WHEN (${sql}) THEN 1 ELSE json('0021-guard-failed') END`,
    )
    .bind(...args);
export async function migrateLearningIndexes(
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
  const sql = fs.readFileSync(
    new URL(
      "../cloud/migrations/stage3-drafts/0021-learning-operation-and-lifecycle-indexes.sql",
      import.meta.url,
    ),
    "utf8",
  );
  if (createHash("sha256").update(sql).digest("hex") !== SQL_HASH) fail();
  const statements = sql
    .replace(/--[^\n]*/g, "")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  if (statements.length !== 2) fail();
  const result = await db
    .prepare("SELECT * FROM workbench_migration_journal ORDER BY migration_id")
    .all();
  if (!result.success || !Array.isArray(result.results)) fail();
  const entries = result.results,
    done = entries.find((r) => r.migration_id === "0021");
  const original = entries.filter((r) => r.migration_id !== "0021");
  if (
    migrationDigest(
      original.map(({ migration_id, sql_hash }) => ({
        migration_id,
        sql_hash,
      })),
    ) !== JOURNAL_HASH ||
    entries.some((r) => r.migration_id > "0021")
  )
    fail();
  const catalog = await migrationCatalog(db),
    schema = migrationSchemaHash(catalog);
  if (done) {
    let receipt;
    try {
      receipt = JSON.parse(done.receipt);
    } catch {
      fail();
    }
    const op = migrationDigest({
      migration: "0021",
      sourceRevision: receipt.sourceRevision,
      sqlHash: SQL_HASH,
      before: BEFORE,
      after: AFTER,
    });
    if (
      schema !== AFTER ||
      done.sql_hash !== SQL_HASH ||
      done.before_schema_hash !== BEFORE ||
      done.after_schema_hash !== AFTER ||
      done.operation_hash !== op ||
      done.approval_hash !== op ||
      receipt.operationHash !== op ||
      receipt.sqlHash !== SQL_HASH ||
      receipt.migrationId !== "0021" ||
      receipt.beforeSchemaHash !== done.before_schema_hash ||
      receipt.afterSchemaHash !== done.after_schema_hash ||
      !/^[a-f0-9]{40}$/.test(receipt.sourceRevision ?? "")
    )
      fail();
    return {
      state: "already-applied-readback-confirmed",
      migration: "0021",
      sourceRevision: receipt.sourceRevision,
    };
  }
  if (
    schema !== BEFORE ||
    catalog.some((r) =>
      [
        "private_learning_ops_owner_session_route",
        "material_lifecycle_trash_cursor",
      ].includes(r.name),
    )
  )
    fail();
  const operation = migrationDigest({
    migration: "0021",
    sourceRevision,
    sqlHash: SQL_HASH,
    before: BEFORE,
    after: AFTER,
  });
  const receipt = JSON.stringify({
    migrationId: "0021",
    sqlHash: SQL_HASH,
    sourceRevision,
    beforeSchemaHash: BEFORE,
    afterSchemaHash: AFTER,
    operationHash: operation,
  });
  const fence = () =>
    guard(
      db,
      "EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))",
      [leaseOwner],
    );
  const cols = [
    "migration_id",
    "sql_hash",
    "approval_hash",
    "operation_hash",
    "before_schema_hash",
    "after_schema_hash",
    "closed_revision",
    "receipt",
  ];
  const ops = [
    fence(),
    guard(
      db,
      "NOT EXISTS(SELECT 1 FROM workbench_migration_journal WHERE migration_id>='0021')",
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
        `EXISTS(SELECT 1 FROM workbench_migration_journal WHERE ${cols.map((n) => `${n} IS ?`).join(" AND ")})`,
        cols.map((n) => r[n]),
      ),
    ),
    ...statements.map((s) => db.prepare(s)),
    db
      .prepare(
        "INSERT INTO workbench_migration_journal VALUES(?,?,?,?,?,?,?,?)",
      )
      .bind(
        "0021",
        SQL_HASH,
        operation,
        operation,
        BEFORE,
        AFTER,
        leaseOwner,
        receipt,
      ),
    fence(),
  ];
  try {
    const results = await db.batch(ops);
    if (
      !Array.isArray(results) ||
      results.length !== ops.length ||
      results.some((r) => r.success !== true)
    )
      fail();
  } catch {
    /* Read the durable receipt; never replay an unknown write. */
  }
  const confirmed = await db
    .prepare(
      "SELECT * FROM workbench_migration_journal WHERE migration_id='0021'",
    )
    .first();
  if (
    !confirmed ||
    confirmed.receipt !== receipt ||
    confirmed.sql_hash !== SQL_HASH ||
    confirmed.operation_hash !== operation ||
    confirmed.approval_hash !== operation ||
    confirmed.before_schema_hash !== BEFORE ||
    confirmed.after_schema_hash !== AFTER ||
    migrationSchemaHash(await migrationCatalog(db)) !== AFTER
  )
    fail();
  return {
    state: "applied-readback-confirmed",
    migration: "0021",
    sourceRevision,
  };
}
