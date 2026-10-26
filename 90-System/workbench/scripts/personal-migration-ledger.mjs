// One exact 0013 transform. Importing performs no IO; no maintenance opening or restore.
import {
  personalMigrationDatabaseId,
  personalMigrationRecoverySchema,
} from "../lib/release/personal-migration-contract.mjs";
import {
  migrationCatalog,
  migrationDataSnapshot,
  migrationDigest,
  reviewedMigrationSteps,
  reviewedMigrationJournalDefinitions,
} from "./production-migration-ledger.mjs";
import {
  reviewedPersonalTransform,
  personalSchemaProfiles,
  personalCatalogHash,
} from "./personal-materials-transform.mjs";
const fail = (reason) => {
  throw Error("Personal migration closed: " + reason);
};
const equal = (a, b) => migrationDigest(a) === migrationDigest(b);
const sha = (v) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const journal = "workbench_migration_journal";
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
const normalize = (s) =>
  s
    .replace(/\bIF\s+NOT\s+EXISTS\b/gi, "")
    .replace(/\s+/g, " ")
    .replace(/;\s*$/, "")
    .trim();
// Preserve the old seven records as historical evidence, without reinterpreting approvals.
function history(entries) {
  const steps = reviewedMigrationSteps();
  if (entries.length !== steps.length) fail("incomplete predecessor");
  for (const [i, step] of steps.entries()) {
    const row = entries[i];
    let receipt;
    try {
      receipt = JSON.parse(row.receipt);
    } catch {
      fail("predecessor receipt");
    }
    if (
      row.migration_id !== step.id ||
      row.sql_hash !== step.sha256 ||
      !sha(row.approval_hash) ||
      !sha(row.operation_hash) ||
      !sha(row.before_schema_hash) ||
      !sha(row.after_schema_hash) ||
      typeof row.closed_revision !== "string" ||
      !row.closed_revision ||
      !equal(
        [
          receipt.migrationId,
          receipt.sqlHash,
          receipt.approvalHash,
          receipt.operationHash,
          receipt.beforeSchemaHash,
          receipt.afterSchemaHash,
          receipt.closedRevision,
        ],
        columns.slice(0, -1).map((key) => row[key]),
      )
    )
      fail("predecessor journal drift");
  }
  return migrationDigest(entries);
}
// Unlike the additive v1 check, this is scoped only to the exact 0013 schema pair.
export function assertPersonalDataPreserved(before, after) {
  if (
    before?.encoding !== "sqlite-storage-values-v1" ||
    after?.encoding !== before.encoding ||
    !Array.isArray(before.tables) ||
    !Array.isArray(after.tables) ||
    !Array.isArray(before.objects) ||
    !Array.isArray(after.objects)
  )
    fail("complete preservation snapshots required");
  for (const row of before.objects) {
    const actual = after.objects.find((x) => x.name === row.name);
    if (row.name === "material_versions") {
      if (!actual || actual.type !== "table") fail("versions missing");
    } else if (!equal(row, actual ?? null)) fail("old object changed");
  }
  for (const row of before.tables) {
    const actual = after.tables.find((x) => x.name === row.name);
    if (!actual) fail("old table missing");
    if (row.name === journal) {
      if (
        row.schemaHash !== actual.schemaHash ||
        actual.rowCount !== row.rowCount + 1
      )
        fail("journal preservation");
    } else if (row.name === "material_versions") {
      if (
        row.rowCount !== actual.rowCount ||
        row.contentHash !== actual.contentHash
      )
        fail("versions rows changed");
    } else if (!equal(row, actual)) fail("old rows changed");
  }
}
export function createPersonalMigrationRunner({
  db,
  resourceId,
  sourceRevision,
  lease,
  recovery,
  readReviewedSql,
  now = Date.now,
} = {}) {
  // The SQL/profile check happens before any database preparation.
  const step = reviewedPersonalTransform(readReviewedSql),
    profiles = personalSchemaProfiles();
  const parsed = personalMigrationRecoverySchema.safeParse(recovery);
  if (
    typeof db?.prepare !== "function" ||
    typeof db.batch !== "function" ||
    resourceId !== personalMigrationDatabaseId ||
    !/^[a-f0-9]{40}$/.test(sourceRevision ?? "") ||
    !parsed.success ||
    parsed.data.snapshotHash !== parsed.data.replayedSnapshotHash ||
    typeof lease?.owner !== "string" ||
    !lease.owner ||
    typeof lease?.runId !== "string" ||
    !lease.runId ||
    !Number.isSafeInteger(lease.expiresAt) ||
    typeof now !== "function"
  )
    fail(
      "fixed target, source, lease and matching locally replayed snapshot required",
    );
  recovery = structuredClone(parsed.data);
  const capturedLease = structuredClone(lease);
  const contractHash = migrationDigest({
    resourceId,
    sourceRevision,
    lease: capturedLease,
    recovery,
  });
  const force = (sql, values = []) =>
    db
      .prepare(
        `SELECT CASE WHEN (${sql})=1 THEN 1 ELSE json('personal-migration-fence-failed') END`,
      )
      .bind(...values);
  function gate() {
    if (capturedLease.expiresAt <= now()) fail("lease expired");
    return force(
      `SELECT EXISTS(SELECT 1 FROM task_sync_state WHERE id='site:maintenance'
      AND CASE WHEN json_valid(payload) THEN json_type(payload,'$.enabled')='true' ELSE 0 END)
      AND (SELECT count(*) FROM study_writer_lease)=1
      AND EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=?
        AND expires_at=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))`,
      [capturedLease.owner, capturedLease.expiresAt],
    );
  }
  async function state() {
    const catalog = await migrationCatalog(db);
    for (const d of reviewedMigrationJournalDefinitions()) {
      const found = catalog.find((r) => r.name === d.name);
      if (
        !found ||
        found.type !== d.type ||
        normalize(found.sql) !== normalize(d.sql)
      )
        fail("partial or changed journal");
    }
    const read = await db
      .prepare(`SELECT * FROM ${journal} ORDER BY migration_id`)
      .all();
    if (read.success !== true || !Array.isArray(read.results))
      fail("journal read");
    const entries = read.results;
    if (entries.length < 7 || entries.length > 8) fail("journal prefix");
    const predecessorDigest = history(entries.slice(0, 7)),
      complete = entries.length === 8;
    const catalogHash = personalCatalogHash(catalog);
    const profile = [profiles, ...(profiles.compatibleCatalogs ?? [])].find(
      (pair) =>
        catalogHash ===
        (complete ? pair.afterCatalogHash : pair.beforeCatalogHash),
    );
    if (!profile) fail("unreviewed terminal catalog");
    const receipt = {
      migrationId: step.id,
      sqlHash: step.sha256,
      contractHash,
      operationHash: migrationDigest({
        contractHash,
        migration: step.id,
        predecessorDigest,
      }),
      beforeSchemaHash: profile.beforeCatalogHash,
      afterSchemaHash: profile.afterCatalogHash,
      predecessorDigest,
      beforeDataHash: recovery.snapshotHash,
      resourceId,
      sourceRevision,
      recovery,
      lease: capturedLease,
      runId: capturedLease.runId,
    };
    if (complete) {
      const marker = await db
        .prepare(
          "SELECT count(*) n FROM material_personal_schema WHERE version=1",
        )
        .first();
      if (marker?.n !== 1) fail("personal marker missing");
      const row = entries[7];
      let parsed;
      try {
        parsed = JSON.parse(row.receipt);
      } catch {
        fail("receipt JSON");
      }
      if (
        !equal(parsed, receipt) ||
        !equal(
          columns.slice(0, -1).map((key) => row[key]),
          [
            step.id,
            step.sha256,
            contractHash,
            receipt.operationHash,
            profile.beforeCatalogHash,
            profile.afterCatalogHash,
            capturedLease.runId,
          ],
        )
      )
        fail("conflicting successor receipt");
    }
    return { catalog, entries, complete, receipt, profile };
  }
  function catalogFence(catalog, entries) {
    const list = catalog
      .filter(
        (r) =>
          !r.name.startsWith("sqlite_") &&
          !["_cf_KV", "_cf_METADATA"].includes(r.name),
      )
      .map(({ name, type, sql }) => ({ name, type, sql }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const rows = entries.map((r) =>
      Object.fromEntries(columns.map((c) => [c, r[c]])),
    );
    return force(
      `SELECT (SELECT json_group_array(json_object('name',name,'type',type,'sql',sql)) FROM (SELECT name,type,sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' ORDER BY name))=? AND (SELECT json_group_array(json_object(${columns.map((c) => `'${c}',${c}`).join(",")})) FROM (SELECT * FROM ${journal} ORDER BY migration_id))=?`,
      [JSON.stringify(list), JSON.stringify(rows)],
    );
  }
  async function inspect() {
    const s = await state();
    return Object.freeze({
      sourceRevision,
      resourceId,
      complete: s.complete,
      next: s.complete ? null : step.id,
      contractHash,
      receipt: s.complete ? s.receipt : null,
    });
  }
  async function apply() {
    const initial = await state();
    if (initial.complete) return Object.freeze(initial.receipt);
    const before = await migrationDataSnapshot(db);
    if (migrationDigest(before) !== recovery.snapshotHash)
      fail("prestate data changed");
    const captured = [];
    for (const table of before.tables) {
      const q = (name) => '"' + name.replaceAll('"', '""') + '"';
      const cols = await db
        .prepare("SELECT * FROM pragma_table_xinfo(?)")
        .bind(table.name)
        .all();
      if (cols.success !== true || !cols.results?.length)
        fail("preservation columns");
      const cell = (name) => {
        const n = q(name);
        return `json_array(typeof(${n}),CASE typeof(${n}) WHEN 'null' THEN NULL WHEN 'integer' THEN CAST(${n} AS TEXT) WHEN 'real' THEN printf('%!.26g',${n}) ELSE hex(${n}) END)`;
      };
      const query = `SELECT json_group_array(v) encoded FROM (SELECT json_array(${cols.results.map((c) => cell(c.name)).join(",")}) v FROM ${q(table.name)} ORDER BY v)`;
      const read = await db.prepare(query).all();
      if (
        read.success !== true ||
        read.results?.length !== 1 ||
        typeof read.results[0].encoded !== "string"
      )
        fail("preservation rows");
      captured.push({
        name: table.name,
        sql: `SELECT (${query})=?`,
        value: read.results[0].encoded,
      });
    }
    if (
      migrationDigest(await migrationDataSnapshot(db)) !== recovery.snapshotHash
    )
      fail("prestate changed during capture");
    const rowFences = (tail) =>
      captured
        .filter((c) => !tail || c.name !== journal)
        .map((c) => force(c.sql, [c.value]));
    const expectedCatalog = initial.catalog.filter(
      (d) => d.name !== "material_versions",
    );
    expectedCatalog.push({
      name: "material_versions",
      type: "table",
      sql: step.statements[2].replace(
        "CREATE TABLE material_versions_personal",
        'CREATE TABLE "material_versions"',
      ),
    });
    for (const [index, name] of [
      [7, "material_personal_schema"],
      [9, "material_display_names"],
      [10, "material_name_operations"],
    ])
      expectedCatalog.push({
        name,
        type: "table",
        sql: step.statements[index],
      });
    if (
      personalCatalogHash(expectedCatalog) !== initial.profile.afterCatalogHash
    )
      fail("compiled post catalog drift");
    const r = initial.receipt;
    // Correlate rows with the in-transaction copy rather than trusting counts only.
    const unchanged =
      "SELECT NOT EXISTS(SELECT * FROM material_versions EXCEPT SELECT * FROM material_versions_snapshot) AND NOT EXISTS(SELECT * FROM material_versions_snapshot EXCEPT SELECT * FROM material_versions)";
    const statements = [];
    for (const [i, sql] of step.statements.entries()) {
      // Check equality while the exact copy still exists, before its DROP.
      if (i === 6) statements.push(force(unchanged));
      statements.push(db.prepare(sql));
    }
    const fk = force(
      "SELECT NOT EXISTS(SELECT 1 FROM pragma_foreign_key_check)",
    );
    const insert = db
      .prepare(`INSERT INTO ${journal} VALUES(?,?,?,?,?,?,?,?)`)
      .bind(
        step.id,
        step.sha256,
        r.contractHash,
        r.operationHash,
        r.beforeSchemaHash,
        r.afterSchemaHash,
        r.runId,
        JSON.stringify(r),
      );
    const expectedEntries = [
      ...initial.entries,
      {
        migration_id: step.id,
        sql_hash: step.sha256,
        approval_hash: r.contractHash,
        operation_hash: r.operationHash,
        before_schema_hash: r.beforeSchemaHash,
        after_schema_hash: r.afterSchemaHash,
        closed_revision: r.runId,
        receipt: JSON.stringify(r),
      },
    ];
    let error;
    try {
      const results = await db.batch([
        gate(),
        catalogFence(initial.catalog, initial.entries),
        ...rowFences(false),
        ...statements,
        ...rowFences(true),
        fk,
        insert,
        ...rowFences(true),
        catalogFence(expectedCatalog, expectedEntries),
        force(
          "SELECT (SELECT count(*) FROM material_personal_schema)=1 AND EXISTS(SELECT 1 FROM material_personal_schema WHERE version=1) AND NOT EXISTS(SELECT 1 FROM material_display_names) AND NOT EXISTS(SELECT 1 FROM material_name_operations)",
        ),
        force("SELECT NOT EXISTS(SELECT 1 FROM pragma_foreign_key_check)"),
        gate(),
      ]);
      if (!Array.isArray(results) || results.some((x) => x.success !== true))
        fail("batch rejected");
    } catch (e) {
      error = e;
    }
    // Unknown response: only read back this exact receipt; never issue another batch.
    const saved = await state();
    if (!saved.complete) {
      if (error) throw error;
      fail("receipt not read back");
    }
    const after = await migrationDataSnapshot(db);
    assertPersonalDataPreserved(before, after);

    return Object.freeze(saved.receipt);
  }
  return Object.freeze({ inspect, apply });
}
