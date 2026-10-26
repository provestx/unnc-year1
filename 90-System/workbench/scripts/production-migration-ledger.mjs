// Server-only reviewed runner; no CLI, remote discovery, credentials or defaults.
// The six immutable SQL proposals remain unchanged. A separately approved root
// and a same-database closed fence are mandatory before any statement is built.
import fs from "node:fs";
import { createHash } from "node:crypto";
import { ORDERED_REVIEW_MIGRATIONS } from "./stage6-production-package.mjs";
import { stage3SchemaPlan } from "./stage3-schema-plan.mjs";

const sha = /^[a-f0-9]{64}$/;
const commit = /^[a-f0-9]{40}$/;
const symbol = /^[A-Za-z0-9:._-]{1,200}$/;
const journalName = "workbench_migration_journal";
const journalSql = `CREATE TABLE workbench_migration_journal (
 migration_id TEXT PRIMARY KEY, sql_hash TEXT NOT NULL,
 approval_hash TEXT NOT NULL, operation_hash TEXT NOT NULL UNIQUE,
 before_schema_hash TEXT NOT NULL, after_schema_hash TEXT NOT NULL,
 closed_revision TEXT NOT NULL, receipt TEXT NOT NULL CHECK(json_valid(receipt))
)`;
const journalTriggers = ["UPDATE", "DELETE", "INSERT"].map((action) => ({
  name: `workbench_migration_journal_${action.toLowerCase()}_immutable`,
  type: "trigger",
  sql: `CREATE TRIGGER workbench_migration_journal_${action.toLowerCase()}_immutable
 BEFORE ${action} ON workbench_migration_journal
 ${action === "INSERT" ? "WHEN EXISTS(SELECT 1 FROM workbench_migration_journal WHERE migration_id=NEW.migration_id OR operation_hash=NEW.operation_hash)" : ""}
 BEGIN SELECT RAISE(ABORT,'migration-journal-is-immutable'); END`,
}));
const internalObjects = [
  { name: journalName, type: "table", sql: journalSql },
  ...journalTriggers,
];
const unavailable = (reason) => {
  throw new Error(`Reviewed migration closed: ${reason}`);
};
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    );
  return value;
}
export const migrationDigest = (value) =>
  createHash("sha256")
    .update(JSON.stringify(canonical(value)))
    .digest("hex");
const ddl = (sql) =>
  sql
    .replace(/\bIF\s+NOT\s+EXISTS\b/gi, "")
    .replace(/\s+/g, " ")
    .replace(/;\s*$/, "")
    .trim();
const same = (a, b) => migrationDigest(a) === migrationDigest(b);

export function reviewedMigrationSteps(readReviewedSql) {
  return ORDERED_REVIEW_MIGRATIONS.map((item) => {
    const sql =
      readReviewedSql === undefined
        ? fs.readFileSync(new URL("../" + item.path, import.meta.url), "utf8")
        : readReviewedSql(item);
    if (createHash("sha256").update(sql).digest("hex") !== item.sha256)
      unavailable("immutable SQL hash drift");
    const statements =
      Number(item.id) < 9
        ? sql
            .replace(/--[^\n]*/g, "")
            .split(";")
            .map((s) => s.trim())
            .filter(Boolean)
        : stage3SchemaPlan(item.path.split("/").at(-1), sql).statements;
    const definitions = statements.map((statement) => {
      const match = statement.match(
        /^CREATE\s+(?:UNIQUE\s+)?(TABLE|INDEX|TRIGGER)\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-z_][a-z0-9_]*)\b/i,
      );
      if (!match) unavailable("unexpected additive statement");
      return Object.freeze({
        name: match[2],
        type: match[1].toLowerCase(),
        sql: statement,
      });
    });
    if (new Set(definitions.map((row) => row.name)).size !== definitions.length)
      unavailable("duplicate migration object");
    return Object.freeze({ ...item, definitions: Object.freeze(definitions) });
  });
}
function catalogShape(rows) {
  return rows
    .filter(
      (row) =>
        !row.name.startsWith("sqlite_") &&
        !row.name.startsWith("_cf_") &&
        !internalObjects.some((x) => x.name === row.name),
    )
    .map(({ name, type, sql }) => ({ name, type, sql: ddl(sql) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
const catalogSql =
  "SELECT name,type,sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name";
export async function migrationCatalog(db) {
  const result = await db.prepare(catalogSql).all();
  if (result.success === false || !Array.isArray(result.results))
    unavailable("catalog read failed");
  return result.results;
}
export const migrationSchemaHash = (rows) =>
  migrationDigest(catalogShape(rows));

// Explicit read port only; summaries contain no private cells or lease writes.
export async function migrationDataSnapshot(
  db,
  { runningStudyLeaseOwner } = {},
) {
  if (typeof db?.prepare !== "function" || typeof db.batch !== "function")
    unavailable("explicit snapshot database required");
  if (
    runningStudyLeaseOwner !== undefined &&
    (typeof runningStudyLeaseOwner !== "string" ||
      !/^publish-[a-f0-9]{40}$/.test(runningStudyLeaseOwner))
  )
    unavailable("exact reviewed migration lease owner required");
  const catalog = await migrationCatalog(db);
  const application = ({ name }) =>
    !name.startsWith("sqlite_") && !["_cf_KV", "_cf_METADATA"].includes(name);
  const tables = catalog.filter(
    (row) => row.type === "table" && application(row),
  );
  const quote = (name) => '"' + name.replaceAll('"', '""') + '"';
  const columns = await db.batch(
    tables.map(({ name }) =>
      db.prepare("SELECT * FROM pragma_table_xinfo(?)").bind(name),
    ),
  );
  const valid = (rows, count) => {
    if (
      !Array.isArray(rows) ||
      rows.length !== count ||
      rows.some((row) => row?.success !== true || !Array.isArray(row?.results))
    )
      unavailable("preservation read failed");
  };
  valid(columns, tables.length);
  const cell = (name) => {
    const q = quote(name);
    return `json_array(typeof(${q}),CASE typeof(${q}) WHEN 'null' THEN NULL WHEN 'integer' THEN CAST(${q} AS TEXT) WHEN 'real' THEN printf('%!.26g',${q}) ELSE hex(${q}) END)`;
  };
  const reads = tables.map(({ name }, i) => {
    if (!columns[i].results.length) unavailable("missing table columns");
    const runningLease =
      name === "study_writer_lease" && runningStudyLeaseOwner !== undefined;
    const statement = db.prepare(
      `SELECT count(*) n,json_group_array(json_array(${columns[i].results.map((row) => cell(row.name)).join(",")})) encoded FROM ${quote(name)}${runningLease ? " WHERE id IS NOT 'study' OR owner IS NOT ?" : ""}`,
    );
    return runningLease ? statement.bind(runningStudyLeaseOwner) : statement;
  });
  const result = await db.batch([
    db.prepare(catalogSql),
    ...reads,
    db.prepare(catalogSql),
  ]);
  valid(result, tables.length + 2);
  if (
    !same(catalog, result[0].results) ||
    !same(catalog, result.at(-1).results)
  )
    unavailable("preservation schema changed");
  let bytes = 0;
  return Object.freeze({
    encoding: "sqlite-storage-values-v1",
    schemaHash: migrationSchemaHash(catalog),
    objects: Object.freeze(
      catalog
        .filter(application)
        .map(({ name, type, sql }) =>
          Object.freeze({ name, type, sqlHash: migrationDigest(sql) }),
        ),
    ),
    tables: Object.freeze(
      tables.map((table, i) => {
        const data = result[i + 1].results;
        if (
          data.length !== 1 ||
          typeof data[0].encoded !== "string" ||
          (bytes += data[0].encoded.length) > 8 * 1024 * 1024
        )
          unavailable("preservation data unsupported or too large");
        let rows;
        try {
          rows = JSON.parse(data[0].encoded);
        } catch {
          unavailable("preservation data truncated");
        }
        if (
          !Array.isArray(rows) ||
          !Number.isSafeInteger(data[0].n) ||
          data[0].n !== rows.length
        )
          unavailable("preservation row count mismatch");
        return Object.freeze({
          name: table.name,
          rowCount: rows.length,
          schemaHash: migrationDigest({
            sql: table.sql,
            columns: columns[i].results,
          }),
          contentHash: migrationDigest(
            rows.map((row) => JSON.stringify(row)).sort(),
          ),
        });
      }),
    ),
  });
}

export function assertMigrationDataPreserved(before, after) {
  if (
    before?.encoding !== "sqlite-storage-values-v1" ||
    after?.encoding !== before.encoding
  )
    unavailable("complete preservation snapshots required");
  for (const key of ["objects", "tables"]) {
    if (!Array.isArray(before[key]) || !Array.isArray(after[key]))
      unavailable("complete preservation snapshots required");
    const names = after[key].map((row) => row.name);
    if (
      new Set(names).size !== names.length ||
      new Set(before[key].map((row) => row.name)).size !== before[key].length ||
      before[key].some((row) => {
        const actual = after[key].find((item) => item.name === row.name);
        const temporaryAuthRows =
          key === "tables" &&
          [
            "auth_rate_limits",
            "auth_form_tokens",
            "auth_sessions",
            "login_attempts",
            "auth_password_reset_tokens",
          ].includes(row.name);
        return !same(
          temporaryAuthRows
            ? { name: row.name, schemaHash: row.schemaHash }
            : row,
          temporaryAuthRows && actual
            ? { name: actual.name, schemaHash: actual.schemaHash }
            : (actual ?? null),
        );
      })
    )
      unavailable("old table rows or schema changed");
  }
}
function validateDefinitions(rows, expected, requireAll) {
  for (const item of expected) {
    const actual = rows.find((row) => row.name === item.name);
    if (!actual) {
      if (requireAll) unavailable("missing schema object " + item.name);
      continue;
    }
    if (
      actual.type !== item.type ||
      typeof actual.sql !== "string" ||
      ddl(actual.sql) !== ddl(item.sql)
    )
      unavailable("schema object drift " + item.name);
  }
}
function freeze(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

export function createReviewedMigrationRunner({
  db,
  resourceId,
  sourceRevision,
  approvalId,
  approvalRoot,
  closedFence,
  firstInstall,
  readReviewedSql,
  now = Date.now,
} = {}) {
  if (
    !db ||
    typeof db.prepare !== "function" ||
    typeof db.batch !== "function" ||
    !symbol.test(resourceId ?? "") ||
    !commit.test(sourceRevision ?? "") ||
    !symbol.test(approvalId ?? "") ||
    typeof approvalRoot?.read !== "function" ||
    closedFence?.database !== db ||
    typeof closedFence.read !== "function" ||
    typeof closedFence.check !== "function" ||
    typeof now !== "function"
  )
    unavailable("independent approval and same-database fence required");
  const steps = reviewedMigrationSteps(readReviewedSql);
  let approved,
    anchorHash,
    capturedEpoch,
    initialProfile,
    profiles,
    initialPlan,
    firstPhase;
  const fenceIndex = steps.findIndex((step) => step.id === "0011");
  const fenceStep = steps[fenceIndex];
  const fenceTables = fenceStep.definitions
    .filter((row) => row.type === "table")
    .map((row) => row.name);
  const force = (check) =>
    db
      .prepare(
        `SELECT CASE WHEN (${check.sql})=1 THEN 1 ELSE json('migration-closed-epoch-changed') END`,
      )
      .bind(...check.bindings);

  async function gate() {
    const anchor = await approvalRoot.read(approvalId);
    if (
      !anchor ||
      anchor.schemaVersion !== "unnc-reviewed-migrations-v1" ||
      anchor.approvalId !== approvalId ||
      anchor.resourceId !== resourceId ||
      anchor.sourceRevision !== sourceRevision ||
      anchor.baselineMigration !== "0005" ||
      !sha.test(anchor.initialSchemaHash ?? "") ||
      !Array.isArray(anchor.initialCatalog) ||
      migrationSchemaHash(anchor.initialCatalog) !== anchor.initialSchemaHash ||
      !Number.isSafeInteger(anchor.expiresAt) ||
      anchor.expiresAt <= now() ||
      !same(
        anchor.migrations,
        steps.map(({ id, sha256 }) => ({ id, sha256 })),
      )
    )
      unavailable("missing, expired or mismatched independent approval");
    const expected = anchor.closedEpoch;
    if (
      !expected ||
      expected.state !== "closed" ||
      expected.resourceId !== resourceId ||
      !/^[a-f0-9-]{36}$/.test(expected.revision ?? "") ||
      !sha.test(expected.manifestHash ?? "")
    )
      unavailable("closed epoch mismatch");
    if (approved && migrationDigest(anchor) !== anchorHash)
      unavailable("approval or epoch changed");
    if (!approved) {
      approved = freeze(structuredClone(anchor));
      anchorHash = migrationDigest(approved);
      capturedEpoch = freeze(structuredClone(expected));
      initialProfile = catalogShape(approved.initialCatalog);
      validateDefinitions(
        approved.initialCatalog,
        steps.flatMap((s) => s.definitions),
        false,
      );
      let profile = structuredClone(initialProfile);
      profiles = steps.map((step) => {
        const beforeHash = migrationDigest(profile);
        for (const item of step.definitions)
          if (!profile.some((row) => row.name === item.name))
            profile.push({
              name: item.name,
              type: item.type,
              sql: ddl(item.sql),
            });
        profile.sort((a, b) => a.name.localeCompare(b.name));
        return { beforeHash, afterHash: migrationDigest(profile) };
      });
    }
    let check;
    if (approved.firstInstall) {
      const init = approved.firstInstall;
      if (
        !symbol.test(init.approvalId ?? "") ||
        init.input?.state !== "closed" ||
        init.input.revision !== expected.revision ||
        init.input.manifestHash !== expected.manifestHash ||
        !symbol.test(init.deploymentRevision ?? "") ||
        init.deploymentRevision !== expected.deploymentRevision ||
        fenceStep.definitions.some((item) =>
          approved.initialCatalog.some((row) => row.name === item.name),
        )
      )
        unavailable(
          "first-install approval or same-database initializer mismatch",
        );
      const state = await rows();
      const present = fenceTables.filter((name) =>
        state.catalog.some((row) => row.name === name),
      );
      firstPhase = present.length === 0;
      if (
        present.length &&
        (present.length !== fenceTables.length ||
          state.entries.length < fenceIndex + 1)
      )
        unavailable("existing fence forbids first-install mode");
      validateHistory(state.catalog, state.entries);
      if (firstPhase) {
        if (
          firstInstall?.database !== db ||
          typeof firstInstall.prepare !== "function"
        )
          unavailable("same-database initializer required");
        if (!initialPlan) initialPlan = await firstInstall.prepare(init);
        if (
          initialPlan?.database !== db ||
          !same(initialPlan.input, init.input) ||
          !same(initialPlan.snapshot, {
            state: "closed",
            revision: expected.revision,
            manifestHash: expected.manifestHash,
            deploymentRevision: init.deploymentRevision,
          }) ||
          typeof initialPlan.revalidate !== "function"
        )
          unavailable("initialization plan mismatch");
        await initialPlan.revalidate();

        check = {
          sql: `SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM sqlite_schema WHERE name IN (${fenceTables.map(() => "?").join(",")})) THEN 1 ELSE 0 END`,
          bindings: fenceTables,
        };
      }
    }
    if (!firstPhase) {
      const current = await closedFence.read();
      if (!same(current, capturedEpoch)) unavailable("closed epoch mismatch");
      check = closedFence.check(capturedEpoch);
      if (initialPlan) {
        if (!same(await initialPlan.read(), initialPlan.snapshot))
          unavailable("persistent initialization not read back");
        check = {
          sql: `SELECT (${check.sql})=1 AND (${initialPlan.check.sql})=1`,
          bindings: [...check.bindings, ...initialPlan.check.bindings],
        };
        initialPlan = null;
      }
    }
    if (
      !check ||
      typeof check.sql !== "string" ||
      !/^\s*SELECT\b/i.test(check.sql) ||
      !Array.isArray(check.bindings)
    )
      unavailable("atomic database fence required");
    return force(check);
  }

  async function rows() {
    const catalog = await migrationCatalog(db);
    validateDefinitions(catalog, internalObjects, false);
    const has = catalog.some((row) => row.name === journalName);
    if (
      !has &&
      internalObjects.some((item) =>
        catalog.some((row) => row.name === item.name),
      )
    )
      unavailable("partial journal schema");
    if (!has) return { catalog, entries: [] };
    validateDefinitions(catalog, internalObjects, true);
    const result = await db
      .prepare(`SELECT * FROM ${journalName} ORDER BY migration_id`)
      .all();
    if (result.success === false || !Array.isArray(result.results))
      unavailable("journal read failed");
    return { catalog, entries: result.results };
  }
  function validateHistory(catalog, entries) {
    if (entries.length > steps.length) unavailable("unknown journal entry");
    for (const [i, row] of entries.entries()) {
      const step = steps[i],
        profile = profiles[i];
      const operationHash = migrationDigest({
        approvalHash: anchorHash,
        migration: step.id,
      });
      let receipt;
      try {
        receipt = JSON.parse(row.receipt);
      } catch {
        unavailable("invalid receipt");
      }
      if (
        row.migration_id !== step.id ||
        row.sql_hash !== step.sha256 ||
        row.approval_hash !== anchorHash ||
        row.operation_hash !== operationHash ||
        row.before_schema_hash !== profile.beforeHash ||
        row.after_schema_hash !== profile.afterHash ||
        row.closed_revision !== capturedEpoch.revision ||
        !same(receipt, {
          migrationId: step.id,
          sqlHash: step.sha256,
          approvalHash: anchorHash,
          operationHash,
          beforeSchemaHash: profile.beforeHash,
          afterSchemaHash: profile.afterHash,
          closedRevision: capturedEpoch.revision,
          ...(approved.firstInstall
            ? { fenceState: step.id >= "0011" ? "closed" : "first-install" }
            : {}),
        })
      )
        unavailable("journal or receipt drift");
      validateDefinitions(catalog, step.definitions, true);
    }
    const expected = entries.length
      ? profiles[entries.length - 1].afterHash
      : migrationDigest(initialProfile);
    if (migrationSchemaHash(catalog) !== expected)
      unavailable("unreviewed catalog drift");
  }
  function snapshotCheck(catalog, entries = null) {
    const expectedCatalog = JSON.stringify(
      catalog
        .filter(
          (row) =>
            !row.name.startsWith("sqlite_") && !row.name.startsWith("_cf_"),
        )
        .map(({ name, type, sql }) => ({ name, type, sql })),
    );
    const catalogSql = `(SELECT json_group_array(json_object('name',name,'type',type,'sql',sql)) FROM
      (SELECT name,type,sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' ORDER BY name))`;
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
    const journalSqlCheck =
      entries === null
        ? ""
        : ` AND (SELECT json_group_array(json_object(${columns.map((key) => `'${key}',${key}`).join(",")})) FROM (SELECT * FROM ${journalName} ORDER BY migration_id))=?`;
    const values = [expectedCatalog];
    if (entries !== null)
      values.push(
        JSON.stringify(
          entries.map((row) =>
            Object.fromEntries(columns.map((key) => [key, row[key]])),
          ),
        ),
      );
    return db
      .prepare(
        `SELECT CASE WHEN ${catalogSql}=?${journalSqlCheck} THEN 1 ELSE json('migration-schema-or-journal-changed') END`,
      )
      .bind(...values);
  }
  async function initializeJournal() {
    const check = await gate();
    const { catalog, entries } = await rows();
    validateHistory(catalog, entries);
    if (catalog.some((row) => row.name === journalName)) return;
    try {
      const result = await db.batch([
        check,
        snapshotCheck(catalog),
        ...internalObjects.map((row) => db.prepare(row.sql)),
        await gate(),
      ]);
      if (result.some((row) => row.success === false))
        unavailable("journal batch rejected");
    } catch (error) {
      await gate();
      const saved = await rows();
      if (!saved.catalog.some((row) => row.name === journalName)) throw error;
      validateHistory(saved.catalog, saved.entries);
    }
    await gate();
    validateDefinitions(await migrationCatalog(db), internalObjects, true);
  }
  async function inspect() {
    await gate();
    const state = await rows();
    validateHistory(state.catalog, state.entries);
    await gate();
    return Object.freeze({
      sourceRevision,
      resourceId,
      approvalHash: anchorHash,
      closedRevision: capturedEpoch.revision,
      ...(approved.firstInstall
        ? { fenceState: firstPhase ? "first-install" : "closed" }
        : {}),
      applied: state.entries.map((row) => row.migration_id),
      next: steps[state.entries.length]?.id ?? null,
      complete: state.entries.length === steps.length,
    });
  }
  async function applyNext(expectedMigrationId) {
    const index = steps.findIndex((step) => step.id === expectedMigrationId);
    if (index < 0) unavailable("fixed migration ID required");
    await gate();
    const initial = await rows();
    validateHistory(initial.catalog, initial.entries);
    if (index < initial.entries.length) {
      await gate();
      return Object.freeze(JSON.parse(initial.entries[index].receipt));
    }
    if (index !== initial.entries.length)
      unavailable("migration order mismatch");
    await initializeJournal();
    const before = await rows();
    validateHistory(before.catalog, before.entries);
    if (index < before.entries.length) {
      await gate();
      return Object.freeze(JSON.parse(before.entries[index].receipt));
    }
    const step = steps[index];
    const profile = profiles[index];
    const operationHash = migrationDigest({
      approvalHash: anchorHash,
      migration: step.id,
    });
    const receipt = {
      migrationId: step.id,
      sqlHash: step.sha256,
      approvalHash: anchorHash,
      operationHash,
      beforeSchemaHash: profile.beforeHash,
      afterSchemaHash: profile.afterHash,
      closedRevision: capturedEpoch.revision,
      ...(approved.firstInstall
        ? { fenceState: step.id >= "0011" ? "closed" : "first-install" }
        : {}),
    };
    const missing = step.definitions.filter(
      (row) => !before.catalog.some((old) => old.name === row.name),
    );
    const check = await gate();
    const absent = db
      .prepare(
        `SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM ${journalName} WHERE migration_id=?) THEN 1 ELSE json('migration-already-committed') END`,
      )
      .bind(step.id);
    const insert = db
      .prepare(`INSERT INTO ${journalName} VALUES(?,?,?,?,?,?,?,?)`)
      .bind(
        step.id,
        step.sha256,
        anchorHash,
        operationHash,
        profile.beforeHash,
        profile.afterHash,
        capturedEpoch.revision,
        JSON.stringify(receipt),
      );
    try {
      const result = await db.batch([
        check,
        snapshotCheck(before.catalog, before.entries),
        absent,
        ...missing.map((row) => db.prepare(row.sql)),
        ...(firstPhase && step.id === "0011" ? initialPlan.statements : []),
        insert,
        firstPhase && step.id === "0011"
          ? force(initialPlan.check)
          : await gate(),
      ]);
      if (result.some((row) => row.success === false))
        unavailable("migration batch rejected");
    } catch (error) {
      await gate();
      const saved = await rows();
      validateHistory(saved.catalog, saved.entries);
      if (!saved.entries.some((row) => row.operation_hash === operationHash))
        throw error;
    }
    if (step.id === "0011" && initialPlan) {
      if (!same(await initialPlan.read(), initialPlan.snapshot))
        unavailable("persistent initialization not read back");
      initialPlan = null;
    }
    await gate();
    const saved = await rows();
    validateHistory(saved.catalog, saved.entries);
    if (!saved.entries.some((row) => row.operation_hash === operationHash))
      unavailable("receipt not read back");
    const fk = await db.prepare("PRAGMA foreign_key_check").all();
    if (fk.success === false || !Array.isArray(fk.results) || fk.results.length)
      unavailable("foreign-key verification failed");
    await gate();
    return Object.freeze(receipt);
  }
  return Object.freeze({ inspect, applyNext });
}

// Detached copies for the successor verifier; the v1 runner remains frozen.
export function reviewedMigrationJournalDefinitions() {
  return structuredClone(internalObjects);
}
