// Fixed, additive 0023 migration; only the two reviewed OCR tables, indexes and receipt.
import fs from "node:fs";
import { createHash } from "node:crypto";
import {
  migrationCatalog,
  migrationDigest,
  migrationSchemaHash,
} from "./production-migration-ledger.mjs";
const SQL_HASH =
  "9422955c9ee260c71ee179edba0c32c8089aef075ad19e4954e05cb9a2756873";
const JOURNAL_HASH =
  "68960595a80e174fd72b9b49976aaa45d9eb17fdb304fa309af6b38fa3269965";
const BEFORE =
  "211c9ad5b0b9c2a4f7675ecfc72c7b57156722d952e9b564571836f29a28afc7";
const fail = () => {
  throw Error(
    "0023 migration unavailable or outcome unconfirmed; do not blindly retry",
  );
};
const guard = (db, sql, args = []) =>
  db
    .prepare(
      `SELECT CASE WHEN (${sql}) THEN 1 ELSE json('0023-guard-failed') END`,
    )
    .bind(...args);
export async function migrateArchivedOcr(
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
      "../cloud/migrations/stage3-drafts/0023-archived-ocr-revisions.sql",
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
  if (statements.length !== 5) fail();
  const expectedObjects = [
    ["material_ocr_revisions", "table"],
    ["material_ocr_revisions_source", "index"],
    ["material_ocr_revisions_source_once", "index"],
    ["material_ocr_artifacts", "table"],
    ["material_ocr_artifacts_owner_day", "index"],
  ];
  const definitions = statements.map((sql, i) => {
    const match = sql.match(
      /^CREATE\s+(?:UNIQUE\s+)?(TABLE|INDEX)\s+([a-z_][a-z0-9_]*)\b/i,
    );
    if (
      !match ||
      match[2] !== expectedObjects[i][0] ||
      match[1].toLowerCase() !== expectedObjects[i][1]
    )
      fail();
    return { name: match[2], type: match[1].toLowerCase(), sql };
  });
  const result = await db
    .prepare("SELECT * FROM workbench_migration_journal ORDER BY migration_id")
    .all();
  if (!result.success || !Array.isArray(result.results)) fail();
  const entries = result.results,
    done = entries.find((r) => r.migration_id === "0023");
  const original = entries.filter((r) => r.migration_id < "0022");
  const previous = entries.find((r) => r.migration_id === "0022");
  let previousReceipt;
  try {
    previousReceipt = JSON.parse(previous.receipt);
  } catch {
    fail();
  }
  const previousOp = migrationDigest({
    migration: "0022",
    sourceRevision: previousReceipt.sourceRevision,
    sqlHash: "2b1988ebb15cbece03247c33d75def953bead597549f91d2b2f8e2df3abf435f",
    before: "74fc1d3af305d9b3366f8bc7c83501c22e733be22b5d4f8698f3d7648099d909",
    after: BEFORE,
  });
  if (
    previous.sql_hash !==
      "2b1988ebb15cbece03247c33d75def953bead597549f91d2b2f8e2df3abf435f" ||
    previous.operation_hash !== previousOp ||
    previous.approval_hash !== previousOp ||
    previous.before_schema_hash !==
      "74fc1d3af305d9b3366f8bc7c83501c22e733be22b5d4f8698f3d7648099d909" ||
    previous.after_schema_hash !== BEFORE ||
    previousReceipt.migrationId !== "0022" ||
    previousReceipt.sqlHash !== previous.sql_hash ||
    previousReceipt.operationHash !== previousOp ||
    previousReceipt.beforeSchemaHash !== previous.before_schema_hash ||
    previousReceipt.afterSchemaHash !== BEFORE ||
    !/^[a-f0-9]{40}$/.test(previousReceipt.sourceRevision ?? "")
  )
    fail();
  if (
    migrationDigest(
      original.map(({ migration_id, sql_hash }) => ({
        migration_id,
        sql_hash,
      })),
    ) !== JOURNAL_HASH ||
    entries.some((r) => r.migration_id > "0023")
  )
    fail();
  const catalog = await migrationCatalog(db),
    schema = migrationSchemaHash(catalog);
  const baseline = catalog.filter(
    (row) => !expectedObjects.some(([name]) => row.name === name),
  );
  if (migrationSchemaHash(baseline) !== BEFORE) fail();
  const AFTER = migrationSchemaHash([...baseline, ...definitions]);
  if (done) {
    let receipt;
    try {
      receipt = JSON.parse(done.receipt);
    } catch {
      fail();
    }
    const op = migrationDigest({
      migration: "0023",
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
      receipt.migrationId !== "0023" ||
      receipt.beforeSchemaHash !== done.before_schema_hash ||
      receipt.afterSchemaHash !== done.after_schema_hash ||
      !/^[a-f0-9]{40}$/.test(receipt.sourceRevision ?? "")
    )
      fail();
    return {
      state: "already-applied-readback-confirmed",
      migration: "0023",
      sourceRevision: receipt.sourceRevision,
    };
  }
  if (
    schema !== BEFORE ||
    catalog.some((r) => expectedObjects.some(([name]) => name === r.name))
  )
    fail();
  const operation = migrationDigest({
    migration: "0023",
    sourceRevision,
    sqlHash: SQL_HASH,
    before: BEFORE,
    after: AFTER,
  });
  const receipt = JSON.stringify({
    migrationId: "0023",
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
      "NOT EXISTS(SELECT 1 FROM workbench_migration_journal WHERE migration_id>='0023')",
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
        "0023",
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
      "SELECT * FROM workbench_migration_journal WHERE migration_id='0023'",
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
    migration: "0023",
    sourceRevision,
  };
}
