import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { sqliteDriver } from "./fixtures/stage2-runtime-fixture.mjs";
import { createTestSchema } from "./fixtures/test-schema.mjs";
import { personalReleaseFixture } from "./fixtures/personal-release.mjs";
import { migrateEmailForward } from "../scripts/email-forward-migration.mjs";
import {
  migrationCatalog,
  migrationSchemaHash,
  migrationDataSnapshot,
  migrationDigest,
} from "../scripts/production-migration-ledger.mjs";
import {
  inspectReviewTaskPredecessor,
  TASK_MATERIAL_MIGRATION,
} from "../scripts/task-material-schema-plan.mjs";
import { createReviewTaskMigrationRunner } from "../scripts/review-task-migration-ledger.mjs";
const sha = "a".repeat(40);
async function fixture(t, runtime = "SQLite") {
  const f = await personalReleaseFixture(t, { runtime });
  await f.runner().apply();
  await f.recover();
  const initialDataSnapshot = await migrationDataSnapshot(f.db);
  const predecessor = await inspectReviewTaskPredecessor({
    db: f.db,
    resourceId: f.options.resourceId,
    sourceRevision: f.options.sourceRevision,
  });
  const entries = (
    await f.db
      .prepare(
        "SELECT * FROM workbench_migration_journal ORDER BY migration_id",
      )
      .all()
  ).results;
  const approval = {
    schemaVersion: "unnc-review-task-successor-v1",
    approvalId: "synthetic-successor",
    resourceId: f.options.resourceId,
    sourceRevision: f.options.sourceRevision,
    lease: f.lease,
    expiresAt: f.lease.expiresAt - 1,
    recovery: f.options.recovery,
    initialDataSnapshot,
    predecessorJournalDigest: migrationDigest(entries),
    profiles: predecessor.profiles,
  };
  const runner = createReviewTaskMigrationRunner({
    db: f.db,
    resourceId: f.options.resourceId,
    sourceRevision: f.options.sourceRevision,
    lease: f.lease,
    approvalId: approval.approvalId,
    approvalRoot: { read: async () => structuredClone(approval) },
    databaseIdentity: {
      database: f.db,
      read: async () => ({ resourceId: f.options.resourceId }),
    },
  });
  await runner.apply();
  return { ...f, args: { leaseOwner: f.lease.owner, sourceRevision: sha } };
}
const count = async (db) =>
  (
    await db
      .prepare(
        "SELECT count(*) n FROM sqlite_master WHERE name='verified_account_emails'",
      )
      .first()
  ).n;
test("0016 fixed additive migration commits once and is idempotent", async (t) => {
  const f = await fixture(t);
  assert.equal((await migrateEmailForward(f.db, f.args)).state, "confirmed");
  assert.equal(
    (await migrateEmailForward(f.db, f.args)).state,
    "already-applied",
  );
  assert.equal(await count(f.db), 1);
});
test("0016 refuses changed schema, absent maintenance or wrong lease", async (t) => {
  for (const mode of ["schema", "maintenance", "lease"]) {
    const f = await fixture(t);
    if (mode === "schema")
      await f.db.prepare("CREATE TABLE unknown_shape(id TEXT)").run();
    if (mode === "maintenance")
      await f.db
        .prepare("DELETE FROM task_sync_state WHERE id='site:maintenance'")
        .run();
    if (mode === "lease")
      await f.db.prepare("DELETE FROM study_writer_lease").run();
    await assert.rejects(migrateEmailForward(f.db, f.args));
    assert.equal(await count(f.db), 0);
  }
});
test("lost response is confirmed by journal and partial migration is rejected", async (t) => {
  const f = await fixture(t);
  f.hooks.batch = async (statements, db) => {
    await db.batch(statements);
    throw Error("synthetic response lost");
  };
  assert.equal((await migrateEmailForward(f.db, f.args)).state, "confirmed");
  await f.db.prepare("DROP TRIGGER email_codes_legacy_delete").run();
  await assert.rejects(migrateEmailForward(f.db, f.args));
});
test("local D1 executes the fixed migration with its same-database fence", async (t) => {
  const f = await fixture(t, "D1");
  assert.equal((await migrateEmailForward(f.db, f.args)).state, "confirmed");
});
test("self-consistent fake 0015 on 0014 schema is rejected", async (t) => {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(createTestSchema({ profile: "before-0015" }).sql);
  sql.exec(
    "CREATE TABLE workbench_migration_journal(migration_id TEXT PRIMARY KEY,sql_hash TEXT,approval_hash TEXT,operation_hash TEXT,before_schema_hash TEXT,after_schema_hash TEXT,closed_revision TEXT,receipt TEXT)",
  );
  const db = sqliteDriver(sql),
    hash = migrationSchemaHash(await migrationCatalog(db));
  const receipt = {
    migrationId: "0015",
    sqlHash: TASK_MATERIAL_MIGRATION.sha256,
    beforeSchemaHash: "z",
    afterSchemaHash: hash,
    operationHash: "y",
    contractHash: "x",
    resourceId: "9ff1205b-a4b4-4462-8b10-1c04bdb70fe6",
  };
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
      JSON.stringify(receipt),
    );
  await assert.rejects(
    migrateEmailForward(db, { leaseOwner: "fixture", sourceRevision: sha }),
  );
  assert.equal(await count(db), 0);
});
test("missing journal entries, forged receipts and missing immutable trigger are rejected", async (t) => {
  for (const mode of ["missing", "forged", "trigger"]) {
    const f = await fixture(t);
    const trigger = "workbench_migration_journal_delete_immutable";
    const original = (
      await f.db
        .prepare("SELECT sql FROM sqlite_master WHERE name=?")
        .bind(trigger)
        .first()
    ).sql;
    await f.db.prepare(`DROP TRIGGER ${trigger}`).run();
    if (mode === "missing")
      await f.db
        .prepare(
          "DELETE FROM workbench_migration_journal WHERE migration_id='0009'",
        )
        .run();
    if (mode === "forged") {
      await f.db
        .prepare(
          "DELETE FROM workbench_migration_journal WHERE migration_id='0014'",
        )
        .run();
      await f.db
        .prepare(
          "INSERT INTO workbench_migration_journal VALUES('0014','fake','fake','fake','fake','fake','fake','{}')",
        )
        .run();
    }
    if (mode !== "trigger") await f.db.prepare(original).run();
    await assert.rejects(migrateEmailForward(f.db, f.args));
    assert.equal(await count(f.db), 0);
  }
});

test("journal change after preflight is rejected inside the migration batch", async (t) => {
  const f = await fixture(t);
  f.hooks.batch = async (statements, db) => {
    await db
      .prepare(
        "INSERT INTO workbench_migration_journal VALUES('0015a','x','x','x','x','x','x','{}')",
      )
      .run();
    return db.batch(statements);
  };
  await assert.rejects(migrateEmailForward(f.db, f.args));
  assert.equal(await count(f.db), 0);
});
