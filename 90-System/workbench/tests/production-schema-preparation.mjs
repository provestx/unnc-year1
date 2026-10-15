import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import {
  migrationCatalog,
  migrationSchemaHash,
  reviewedMigrationSteps,
} from "../scripts/production-migration-ledger.mjs";
import {
  expectedMigratedProductionSchema,
  assertMigratedProductionSchemaHash,
} from "../scripts/production-schema-preparation.mjs";

let api;
const cleanup = [];
before(async () => {
  api = await stage2Api(
    { after: (fn) => cleanup.push(fn) },
    {
      additionalExports:
        'export {productionSchemaHash} from "./cloud/production-assembly.ts";',
    },
  );
});
after(async () => {
  for (const fn of cleanup.reverse()) await fn();
});

async function fixture(t) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  for (const name of [
    "schema.sql",
    "migrations/0002-isolated-account-preview.sql",
    "migrations/0003-owner-task-content.sql",
    "migrations/0004-student-email.sql",
    "migrations/0005-password-reset.sql",
  ])
    sql.exec(
      fs.readFileSync(new URL("../cloud/" + name, import.meta.url), "utf8"),
    );
  const db = {
    prepare: (query) => ({
      all: async () => ({ success: true, results: sql.prepare(query).all() }),
    }),
  };
  const initialCatalog = await migrationCatalog(db);
  const migration = {
    baselineMigration: "0005",
    initialCatalog,
    initialSchemaHash: migrationSchemaHash(initialCatalog),
    migrations: reviewedMigrationSteps().map(({ id, sha256 }) => ({
      id,
      sha256,
    })),
  };
  const apply = (steps = reviewedMigrationSteps()) => {
    for (const step of steps)
      sql.exec(
        fs.readFileSync(new URL("../" + step.path, import.meta.url), "utf8"),
      );
  };
  return { sql, db, migration, apply };
}
const predict = (migration) =>
  expectedMigratedProductionSchema(migration, {
    productionSchemaHash: api.productionSchemaHash,
  });
const checkHash = (migration, schemaHash) =>
  assertMigratedProductionSchemaHash({
    migration,
    schemaHash,
    productionSchemaHash: api.productionSchemaHash,
  });

test("predicted production schema equals real SQLite after all seven immutable migrations", async (t) => {
  const f = await fixture(t);
  const unchanged = JSON.stringify(f.migration);
  const expected = await predict(f.migration);
  f.apply();
  const actual = await api.productionSchemaHash(f.db);
  assert.equal(expected.schemaHash, actual);
  assert.equal(JSON.stringify(f.migration), unchanged);
  assert.equal((await checkHash(f.migration, actual)).schemaHash, actual);
  assert.ok(expected.catalog.some((row) => row.name === "ai_daily_usage"));
});

test("baseline hash, missing 0012 and a wrong hash are refused", async (t) => {
  const f = await fixture(t);
  await assert.rejects(
    checkHash(f.migration, await api.productionSchemaHash(f.db)),
    /schema unavailable/,
  );
  await assert.rejects(
    checkHash(f.migration, f.migration.initialSchemaHash),
    /schema unavailable/,
  );
  await assert.rejects(
    checkHash(f.migration, "0".repeat(64)),
    /schema unavailable/,
  );
  f.apply(reviewedMigrationSteps().slice(0, -1));
  await assert.rejects(
    checkHash(f.migration, await api.productionSchemaHash(f.db)),
    /schema unavailable/,
  );
});

test("baseline checksum and immutable migration list are independently enforced", async (t) => {
  const f = await fixture(t);
  for (const invalid of [
    { ...f.migration, initialSchemaHash: "0".repeat(64) },
    { ...f.migration, migrations: f.migration.migrations.slice(0, -1) },
    {
      ...f.migration,
      migrations: f.migration.migrations.map((m, i) =>
        i ? m : { ...m, sha256: "0".repeat(64) },
      ),
    },
    { ...f.migration, baselineMigration: "0004" },
  ])
    await assert.rejects(predict(invalid), /schema unavailable/);
});

test("preexisting migration objects must match the reviewed DDL", async (t) => {
  const f = await fixture(t);
  const definition = reviewedMigrationSteps()[0].definitions.find(
    (row) => row.type === "table",
  );
  const drifted = structuredClone(f.migration);
  drifted.initialCatalog.push({
    name: definition.name,
    type: "table",
    sql: `CREATE TABLE ${definition.name} (unexpected TEXT)`,
  });
  drifted.initialSchemaHash = migrationSchemaHash(drifted.initialCatalog);
  await assert.rejects(predict(drifted), /schema unavailable/);
  f.sql.exec(definition.sql);
  f.migration.initialCatalog = await migrationCatalog(f.db);
  f.migration.initialSchemaHash = migrationSchemaHash(
    f.migration.initialCatalog,
  );
  f.apply();
  assert.equal(
    (await predict(f.migration)).schemaHash,
    await api.productionSchemaHash(f.db),
  );
});

test("catalog order and permitted DDL whitespace do not change prediction", async (t) => {
  const f = await fixture(t);
  const expected = await predict(f.migration);
  const changed = structuredClone(f.migration);
  changed.initialCatalog.reverse();
  changed.initialCatalog[0].sql =
    "\n " + changed.initialCatalog[0].sql + " ;\n";
  assert.equal(
    migrationSchemaHash(changed.initialCatalog),
    changed.initialSchemaHash,
  );
  assert.equal((await predict(changed)).schemaHash, expected.schemaHash);
});

test("real production filtering excludes all journal prefixes but preserves business triggers", async (t) => {
  const f = await fixture(t);
  const expected = await predict(f.migration);
  f.apply();
  f.sql.exec(
    "CREATE TABLE workbench_migration_journal (id TEXT); CREATE TABLE workbench_migration_journal_extra (id TEXT)",
  );
  for (const action of ["insert", "update", "delete"])
    f.sql.exec(
      `CREATE TRIGGER workbench_migration_journal_${action}_immutable BEFORE ${action.toUpperCase()} ON workbench_migration_journal BEGIN SELECT RAISE(ABORT,'synthetic'); END`,
    );
  assert.equal(await api.productionSchemaHash(f.db), expected.schemaHash);
  assert.notEqual(
    migrationSchemaHash(await migrationCatalog(f.db)),
    expected.schemaHash,
  );
  f.sql.exec(
    "CREATE TRIGGER synthetic_business_guard BEFORE DELETE ON auth_users BEGIN SELECT RAISE(ABORT,'synthetic'); END",
  );
  await assert.rejects(
    checkHash(f.migration, await api.productionSchemaHash(f.db)),
    /schema unavailable/,
  );
});
