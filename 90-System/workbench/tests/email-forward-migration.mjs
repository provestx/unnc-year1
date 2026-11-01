import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { sqliteDriver } from "./fixtures/stage2-runtime-fixture.mjs";
import { createTestSchema } from "./fixtures/test-schema.mjs";
import { migrateEmailForward } from "../scripts/email-forward-migration.mjs";
import {
  migrationCatalog,
  migrationSchemaHash,
} from "../scripts/production-migration-ledger.mjs";
import { TASK_MATERIAL_MIGRATION } from "../scripts/task-material-schema-plan.mjs";
const sha = "a".repeat(40),
  owner = "synthetic-lease";
async function fixture(t) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(createTestSchema().sql);
  sql.exec(
    `CREATE TABLE workbench_migration_journal(migration_id TEXT PRIMARY KEY,sql_hash TEXT,approval_hash TEXT,operation_hash TEXT,before_schema_hash TEXT,after_schema_hash TEXT,closed_revision TEXT,receipt TEXT)`,
  );
  const db = sqliteDriver(sql),
    hash = migrationSchemaHash(await migrationCatalog(db));
  sql
    .prepare("INSERT INTO workbench_migration_journal VALUES(?,?,?,?,?,?,?,?)")
    .run(
      "0015",
      TASK_MATERIAL_MIGRATION.sha256,
      "x",
      "y",
      "z",
      hash,
      "fixture",
      JSON.stringify({
        migrationId: "0015",
        sqlHash: TASK_MATERIAL_MIGRATION.sha256,
        beforeSchemaHash: "z",
        afterSchemaHash: hash,
        operationHash: "y",
        contractHash: "x",
        resourceId: "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6",
      }),
    );
  sql
    .prepare("INSERT INTO study_writer_lease VALUES(?,?,?)")
    .run("study", owner, Date.now() + 600000);
  sql
    .prepare("INSERT INTO task_sync_state VALUES(?,?)")
    .run("site:maintenance", JSON.stringify({ enabled: true }));
  return { sql, db };
}
test("0016 fixed additive migration commits once and is idempotent", async (t) => {
  const f = await fixture(t);
  assert.equal(
    (
      await migrateEmailForward(f.db, {
        leaseOwner: owner,
        sourceRevision: sha,
      })
    ).state,
    "confirmed",
  );
  assert.equal(
    (
      await migrateEmailForward(f.db, {
        leaseOwner: owner,
        sourceRevision: sha,
      })
    ).state,
    "already-applied",
  );
  assert.equal(
    f.sql
      .prepare(
        "SELECT count(*) n FROM sqlite_master WHERE name='verified_account_emails'",
      )
      .get().n,
    1,
  );
});
test("0016 refuses changed schema, absent maintenance or wrong lease", async (t) => {
  for (const mode of ["schema", "maintenance", "lease"]) {
    const f = await fixture(t);
    if (mode === "schema") f.sql.exec("CREATE TABLE unknown_shape(id TEXT)");
    if (mode === "maintenance")
      f.sql.exec("DELETE FROM task_sync_state WHERE id='site:maintenance'");
    if (mode === "lease") f.sql.exec("DELETE FROM study_writer_lease");
    await assert.rejects(
      migrateEmailForward(f.db, { leaseOwner: owner, sourceRevision: sha }),
    );
    assert.equal(
      f.sql
        .prepare(
          "SELECT count(*) n FROM sqlite_master WHERE name='verified_account_emails'",
        )
        .get().n,
      0,
    );
  }
});

test("lost response is confirmed by journal and partial migration is rejected", async (t) => {
  const f = await fixture(t);
  const original = f.db.batch;
  f.db.batch = async (...args) => {
    await original(...args);
    throw Error("synthetic response lost");
  };
  assert.equal(
    (
      await migrateEmailForward(f.db, {
        leaseOwner: owner,
        sourceRevision: sha,
      })
    ).state,
    "confirmed",
  );
  f.sql.exec("DROP TRIGGER email_codes_legacy_delete");
  await assert.rejects(
    migrateEmailForward(f.db, { leaseOwner: owner, sourceRevision: sha }),
  );
});

test("local D1 executes the fixed migration with its same-database fence", async (t) => {
  const { Miniflare, NoOpLog } = await import("miniflare");
  const mf = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('fixture')}}",
    compatibilityDate: "2026-05-15",
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    d1Databases: { DB: "synthetic-email-migration" },
    d1Persist: false,
    outboundService: () => {
      throw Error("external access forbidden");
    },
  });
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  for (const step of createTestSchema().steps)
    await db.batch(step.statements.map((s) => db.prepare(s)));
  await db
    .prepare(
      "CREATE TABLE workbench_migration_journal(migration_id TEXT PRIMARY KEY,sql_hash TEXT,approval_hash TEXT,operation_hash TEXT,before_schema_hash TEXT,after_schema_hash TEXT,closed_revision TEXT,receipt TEXT)",
    )
    .run();
  const hash = migrationSchemaHash(await migrationCatalog(db));
  await db
    .prepare("INSERT INTO workbench_migration_journal VALUES(?,?,?,?,?,?,?,?)")
    .bind(
      "0015",
      TASK_MATERIAL_MIGRATION.sha256,
      "x",
      "y",
      "z",
      hash,
      "fixture",
      JSON.stringify({
        migrationId: "0015",
        sqlHash: TASK_MATERIAL_MIGRATION.sha256,
        beforeSchemaHash: "z",
        afterSchemaHash: hash,
        operationHash: "y",
        contractHash: "x",
        resourceId: "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6",
      }),
    )
    .run();
  await db
    .prepare("INSERT INTO study_writer_lease VALUES(?,?,?)")
    .bind("study", owner, Date.now() + 600000)
    .run();
  await db
    .prepare("INSERT INTO task_sync_state VALUES(?,?)")
    .bind("site:maintenance", JSON.stringify({ enabled: true }))
    .run();
  assert.equal(
    (await migrateEmailForward(db, { leaseOwner: owner, sourceRevision: sha }))
      .state,
    "confirmed",
  );
});
