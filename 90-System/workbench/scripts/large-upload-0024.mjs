// Fixed additive candidate for the coordinated release workflow. This module
// does not open a database, acquire a lease, capture a backup or run by itself.
import { largeUploadSchemaPlan } from "./large-upload-schema-plan.mjs";
import {
  migrationCatalog,
  migrationDigest,
  migrationSchemaHash,
  reviewedMigrationJournalDefinitions,
} from "./production-migration-ledger.mjs";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dispatchFenceDefinitionHashes } from "./confirm-scan-cutover.mjs";
import {
  fixedErasure,
  fixedErasureSetup,
  fixedErasureTombstoneGuards,
  verifyFixedErasureSetup,
} from "../cloud/learning/fixed-erasure.ts";
const JOURNAL_HASH =
  "68960595a80e174fd72b9b49976aaa45d9eb17fdb304fa309af6b38fa3269965";
const HASH_22 =
  "2b1988ebb15cbece03247c33d75def953bead597549f91d2b2f8e2df3abf435f";
const BEFORE_22 =
  "74fc1d3af305d9b3366f8bc7c83501c22e733be22b5d4f8698f3d7648099d909";
const BEFORE_23 =
  "211c9ad5b0b9c2a4f7675ecfc72c7b57156722d952e9b564571836f29a28afc7";
const HASH_23 =
  "9422955c9ee260c71ee179edba0c32c8089aef075ad19e4954e05cb9a2756873";
const fail = () => {
  throw Error(
    "0024 migration unavailable or outcome unconfirmed; do not blindly retry",
  );
};
const guard = (db, sql, args = []) =>
  db
    .prepare(
      `SELECT CASE WHEN (${sql}) THEN 1 ELSE json('0024-guard-failed') END`,
    )
    .bind(...args);
function verifiedReceipt(row, id, hash, before, after) {
  if (!row) return fail();
  let receipt;
  try {
    receipt = JSON.parse(row.receipt);
  } catch {
    return fail();
  }
  if (!receipt || !/^[a-f0-9]{40}$/.test(receipt.sourceRevision ?? ""))
    return fail();
  const operation = migrationDigest({
    migration: id,
    sourceRevision: receipt.sourceRevision,
    sqlHash: hash,
    before,
    after,
  });
  if (
    row.migration_id !== id ||
    row.sql_hash !== hash ||
    row.before_schema_hash !== before ||
    row.after_schema_hash !== after ||
    row.operation_hash !== operation ||
    row.approval_hash !== operation ||
    receipt.migrationId !== id ||
    receipt.sqlHash !== hash ||
    receipt.beforeSchemaHash !== before ||
    receipt.afterSchemaHash !== after ||
    receipt.operationHash !== operation
  )
    return fail();
  return receipt;
}
// The approved fixed erasure adds seven permanent audit/tombstone objects
// without a numbered migration. Validate every definition and the completed
// erasure receipt before reconstructing the earlier 0023 catalog. The actual
// current catalog remains the guard and before-hash for the 0024 transaction.
export async function priorCatalogForFixedErasure(db, catalog) {
  const definitions = [
    ...fixedErasureSetup,
    ...fixedErasureTombstoneGuards,
  ].map((sql) => {
    const m = sql.match(/^CREATE\s+(TABLE|TRIGGER)\s+([a-z_][a-z0-9_]*)\b/i);
    if (!m) return fail();
    return { name: m[2], type: m[1].toLowerCase(), sql };
  });
  const names = new Set(definitions.map((x) => x.name));
  const present = catalog.filter((row) => names.has(row.name));
  if (!present.length) return catalog;
  if (
    present.length !== definitions.length ||
    new Set(present.map((x) => x.name)).size !== definitions.length ||
    !(await verifyFixedErasureSetup(db))
  )
    return fail();
  for (const definition of definitions) {
    const actual = present.find((row) => row.name === definition.name);
    if (
      !actual ||
      migrationSchemaHash([actual]) !== migrationSchemaHash([definition])
    )
      return fail();
  }
  const row = await db
    .prepare(
      "SELECT state, receipt FROM private_learning_fixed_erasure WHERE manifest_sha=? AND owner_id=?",
    )
    .bind(fixedErasure.manifestSha256, fixedErasure.ownerId)
    .first();
  let receipt;
  try {
    receipt = JSON.parse(row?.receipt ?? "null");
  } catch {
    return fail();
  }
  if (
    row?.state !== "complete" ||
    receipt?.status !== "erased" ||
    receipt?.ownerId !== fixedErasure.ownerId ||
    receipt?.manifestSha256 !== fixedErasure.manifestSha256 ||
    receipt?.sessions !== fixedErasure.sessionIds.length ||
    !/^[a-f0-9]{40}$/.test(receipt?.sourceSha ?? "")
  )
    return fail();
  return catalog.filter((row) => !names.has(row.name));
}
// Wrangler's empty bookkeeping table may have been created after 0023.
// It is never dropped or modified: only the exact table and empty contents may
// be omitted from the historical comparison, and the live transaction fences it.
async function priorCatalogWithoutEmptyWrangler(db, catalog) {
  const rows = catalog.filter((row) => row.name === "d1_migrations");
  if (rows.length !== 1 || rows[0].type !== "table") return null;
  const expected = {
    name: "d1_migrations",
    type: "table",
    sql: `CREATE TABLE d1_migrations(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT UNIQUE,
    applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
  )`,
  };
  if (migrationSchemaHash(rows) !== migrationSchemaHash([expected]))
    return null;
  const count = await db
    .prepare("SELECT COUNT(*) AS n FROM d1_migrations")
    .first();
  if (count?.n !== 0) return null;
  return catalog.filter((row) => row.name !== "d1_migrations");
}
export async function migrateLargeUploads(
  db,
  { leaseOwner, sourceRevision, requireNew = false, readOnly = false } = {},
) {
  if (
    !db ||
    typeof db.prepare !== "function" ||
    typeof db.batch !== "function" ||
    !/^[a-zA-Z0-9_:.-]{1,120}$/.test(leaseOwner ?? "") ||
    !/^[a-f0-9]{40}$/.test(sourceRevision ?? "")
  )
    fail();
  const plan = largeUploadSchemaPlan(),
    journal = await db
      .prepare(
        "SELECT * FROM workbench_migration_journal ORDER BY migration_id",
      )
      .all();
  if (!journal.success || !Array.isArray(journal.results)) fail();
  const entries = journal.results,
    original = entries.filter((row) => row.migration_id < "0022");
  if (
    migrationDigest(
      original.map(({ migration_id, sql_hash }) => ({
        migration_id,
        sql_hash,
      })),
    ) !== JOURNAL_HASH ||
    entries.some((row) => row.migration_id > "0024") ||
    entries.filter((row) => row.migration_id === "0022").length !== 1 ||
    entries.filter((row) => row.migration_id === "0023").length !== 1 ||
    entries.filter((row) => row.migration_id === "0024").length > 1
  )
    fail();
  verifiedReceipt(
    entries.find((row) => row.migration_id === "0022"),
    "0022",
    HASH_22,
    BEFORE_22,
    BEFORE_23,
  );
  const catalog = await migrationCatalog(db);
  // The history hash intentionally omits these internal objects. Validate
  // them separately, then the transaction's complete catalog guards bind
  // every exact observed definition before any migration statement.
  const normalizeJournal = (sql) =>
    typeof sql === "string"
      ? sql
          .replace(/\bIF\s+NOT\s+EXISTS\b/gi, "")
          .replace(/\s+/g, " ")
          .replace(/;\s*$/, "")
          .trim()
      : "";
  for (const definition of reviewedMigrationJournalDefinitions()) {
    const matches = catalog.filter((row) => row.name === definition.name);
    if (
      matches.length !== 1 ||
      matches[0].type !== definition.type ||
      normalizeJournal(matches[0].sql) !== normalizeJournal(definition.sql)
    )
      return fail();
  }
  const done = entries.find((row) => row.migration_id === "0024");
  const fenceNames = Object.keys(dispatchFenceDefinitionHashes);
  const fenceObjects = catalog.filter((row) => fenceNames.includes(row.name));
  const fenceMarker = await db
    .prepare(
      "SELECT payload FROM workbench_snapshot WHERE id='model-dispatch-fence:v1'",
    )
    .first();
  let receiptCatalog = catalog;
  if (fenceObjects.length || fenceMarker) {
    // Only an already-applied migration may be read back with a later,
    // fully verified dispatch fence. Initial migration never accepts one.
    if (
      !done ||
      !readOnly ||
      requireNew ||
      fenceObjects.length !== fenceNames.length ||
      fenceMarker?.payload !== JSON.stringify({ version: 1 })
    )
      return fail();
    for (const item of fenceObjects) {
      if (
        item.type !== "trigger" ||
        typeof item.sql !== "string" ||
        createHash("sha256")
          .update(item.sql.replace(/\s+/g, " ").replace(/;\s*$/, "").trim())
          .digest("hex") !== dispatchFenceDefinitionHashes[item.name]
      )
        return fail();
    }
    receiptCatalog = catalog.filter((row) => !fenceNames.includes(row.name));
  }
  const baseline = receiptCatalog.filter((row) => row.name !== plan.table),
    before = migrationSchemaHash(baseline);
  const predecessor23 = entries.find((row) => row.migration_id === "0023");
  let historicalBaseline = baseline,
    omittedWrangler = false;
  if (
    migrationSchemaHash(historicalBaseline) !== predecessor23.after_schema_hash
  ) {
    const noWrangler = await priorCatalogWithoutEmptyWrangler(db, baseline);
    if (
      noWrangler &&
      migrationSchemaHash(noWrangler) === predecessor23.after_schema_hash
    ) {
      historicalBaseline = noWrangler;
      omittedWrangler = true;
    } else {
      const noErasure = await priorCatalogForFixedErasure(db, baseline);
      if (migrationSchemaHash(noErasure) === predecessor23.after_schema_hash)
        historicalBaseline = noErasure;
      else if (noWrangler) {
        historicalBaseline = await priorCatalogForFixedErasure(db, noWrangler);
        omittedWrangler = true;
      }
    }
  }
  const historicalHash = migrationSchemaHash(historicalBaseline);
  if (historicalHash !== predecessor23.after_schema_hash) return fail();
  const ocrSql = readFileSync(
    new URL(
      "../cloud/migrations/stage3-drafts/0023-archived-ocr-revisions.sql",
      import.meta.url,
    ),
    "utf8",
  );
  if (createHash("sha256").update(ocrSql).digest("hex") !== HASH_23) fail();
  const ocrObjects = [
    ["material_ocr_revisions", "table"],
    ["material_ocr_revisions_source", "index"],
    ["material_ocr_revisions_source_once", "index"],
    ["material_ocr_artifacts", "table"],
    ["material_ocr_artifacts_owner_day", "index"],
  ];
  const ocrStatements = ocrSql
    .replace(/--[^\n]*/g, "")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  if (ocrStatements.length !== ocrObjects.length) fail();
  const ocrDefinitions = ocrStatements.map((sql, index) => {
    const match = sql.match(
      /^CREATE\s+(?:UNIQUE\s+)?(TABLE|INDEX)\s+([a-z_][a-z0-9_]*)\b/i,
    );
    if (
      !match ||
      match[2] !== ocrObjects[index][0] ||
      match[1].toLowerCase() !== ocrObjects[index][1]
    )
      fail();
    return { name: match[2], type: match[1].toLowerCase(), sql };
  });
  const beforeOcr = historicalBaseline.filter(
    (row) => !ocrObjects.some(([name]) => name === row.name),
  );
  if (
    migrationSchemaHash(beforeOcr) !== BEFORE_23 ||
    migrationSchemaHash([...beforeOcr, ...ocrDefinitions]) !== historicalHash
  )
    fail();
  verifiedReceipt(
    entries.find((row) => row.migration_id === "0023"),
    "0023",
    HASH_23,
    BEFORE_23,
    historicalHash,
  );
  const after = migrationSchemaHash([
    ...baseline,
    { name: plan.table, type: "table", sql: plan.statements[0] },
  ]);
  if (done) {
    // The initial release uses a D1-only backup: do not treat it as a backup
    // of any large uploads that might already exist on a later invocation.
    if (requireNew) fail();
    if (migrationSchemaHash(receiptCatalog) !== after) fail();
    const receipt = verifiedReceipt(done, "0024", plan.sha256, before, after);
    return {
      state: "already-applied-readback-confirmed",
      migration: "0024",
      sourceRevision: receipt.sourceRevision,
    };
  }
  if (
    readOnly ||
    migrationSchemaHash(catalog) !== before ||
    catalog.some((row) => row.name === plan.table)
  )
    fail();
  const operation = migrationDigest({
    migration: "0024",
    sourceRevision,
    sqlHash: plan.sha256,
    before,
    after,
  });
  const receipt = JSON.stringify({
    migrationId: "0024",
    sqlHash: plan.sha256,
    sourceRevision,
    beforeSchemaHash: before,
    afterSchemaHash: after,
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
    ...(omittedWrangler
      ? [guard(db, "(SELECT COUNT(*) FROM d1_migrations)=0")]
      : []),
    guard(
      db,
      "NOT EXISTS(SELECT 1 FROM workbench_migration_journal WHERE migration_id>='0024')",
    ),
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
    guard(db, "(SELECT COUNT(*) FROM workbench_migration_journal)=?", [
      entries.length,
    ]),
    ...entries.map((row) =>
      guard(
        db,
        `EXISTS(SELECT 1 FROM workbench_migration_journal WHERE ${cols.map((name) => `${name} IS ?`).join(" AND ")})`,
        cols.map((name) => row[name]),
      ),
    ),
    ...plan.statements.map((statement) => db.prepare(statement)),
    db
      .prepare(
        "INSERT INTO workbench_migration_journal VALUES(?,?,?,?,?,?,?,?)",
      )
      .bind(
        "0024",
        plan.sha256,
        operation,
        operation,
        before,
        after,
        leaseOwner,
        receipt,
      ),
    ...(omittedWrangler
      ? [guard(db, "(SELECT COUNT(*) FROM d1_migrations)=0")]
      : []),
    fence(),
  ];
  try {
    const results = await db.batch(ops);
    if (
      !Array.isArray(results) ||
      results.length !== ops.length ||
      results.some((row) => row.success !== true)
    )
      fail();
  } catch {
    /* A lost response is resolved only by the durable receipt readback. */
  }
  const confirmed = await db
    .prepare(
      "SELECT * FROM workbench_migration_journal WHERE migration_id='0024'",
    )
    .first();
  if (
    !confirmed ||
    confirmed.receipt !== receipt ||
    migrationSchemaHash(await migrationCatalog(db)) !== after
  )
    fail();
  verifiedReceipt(confirmed, "0024", plan.sha256, before, after);
  return {
    state: "applied-readback-confirmed",
    migration: "0024",
    sourceRevision,
  };
}
