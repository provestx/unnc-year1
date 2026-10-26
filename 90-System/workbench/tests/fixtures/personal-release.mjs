// Disposable local databases only, including when using the fixed production IDs.
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { Miniflare, NoOpLog } from "miniflare";
import { sqliteDriver } from "./stage2-runtime-fixture.mjs";
import {
  migrationDataSnapshot,
  migrationDigest,
  migrationCatalog,
  reviewedMigrationSteps,
  reviewedMigrationJournalDefinitions,
} from "../../scripts/production-migration-ledger.mjs";
import { createPersonalMigrationRunner } from "../../scripts/personal-migration-ledger.mjs";
import { personalMigrationDatabaseId } from "../../lib/release/personal-migration-contract.mjs";
export async function personalReleaseFixture(
  t,
  { runtime = "SQLite", database, databaseWrapper } = {},
) {
  let base;
  if (database) {
    base = database.db ? sqliteDriver(database.db) : database;
  } else if (runtime === "SQLite") {
    const sql = new DatabaseSync(":memory:");
    sql.exec("PRAGMA foreign_keys=ON");
    t.after(() => sql.close());
    base = sqliteDriver(sql);
  } else {
    const mf = new Miniflare({
      modules: true,
      script: 'export default{fetch(){return new Response("local")}}',
      compatibilityDate: "2026-05-15",
      host: "127.0.0.1",
      port: 0,
      inspectorPort: 0,
      cf: false,
      log: new NoOpLog(),
      d1Databases: { DB: crypto.randomUUID() },
      d1Persist: false,
      outboundService() {
        throw Error("External IO forbidden");
      },
    });
    t.after(() => mf.dispose());
    base = await mf.getD1Database("DB");
  }
  const hooks = { batch: null, read: null };
  const wrap = (native, query) => ({
    query,
    native,
    bind(...values) {
      return wrap(native.bind(...values), query);
    },
    all() {
      if (hooks.read) hooks.read(query);
      return native.all();
    },
    first: (...args) => native.first(...args),
    run: () => native.run(),
  });
  const local = {
    prepare: (query) => wrap(base.prepare(query), query),
    batch: (stmts) => base.batch(stmts.map((s) => s.native ?? s)),
  };
  const localDb = {
    prepare: local.prepare,
    batch: (stmts) =>
      hooks.batch ? hooks.batch(stmts, local) : local.batch(stmts),
  };
  let db = localDb;
  if (!database)
    for (const name of [
      "schema.sql",
      ...[
        "0001-task-sync-and-practice-archives",
        "0002-isolated-account-preview",
        "0003-owner-task-content",
        "0004-student-email",
        "0005-password-reset",
      ].map((n) => "migrations/" + n + ".sql"),
    ]) {
      const sql = fs.readFileSync(
        new URL("../../cloud/" + name, import.meta.url),
        "utf8",
      );
      for (const statement of sql
        .replace(/--[^\n]*/g, "")
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean))
        await db.prepare(statement).run();
    }
  const installed = new Set((await migrationCatalog(db)).map((d) => d.name));
  for (const d of [
    ...reviewedMigrationSteps().flatMap((step) => step.definitions),
    ...reviewedMigrationJournalDefinitions(),
  ]) {
    if (!installed.has(d.name)) await db.prepare(d.sql).run();
  }
  // Synthetic historical rows retain the legacy format; no live approval is created.
  for (const step of reviewedMigrationSteps()) {
    if (
      await db
        .prepare(
          "SELECT 1 FROM workbench_migration_journal WHERE migration_id=?",
        )
        .bind(step.id)
        .first()
    )
      continue;
    const receipt = {
      migrationId: step.id,
      sqlHash: step.sha256,
      approvalHash: "a".repeat(64),
      operationHash: migrationDigest(step.id),
      beforeSchemaHash: "b".repeat(64),
      afterSchemaHash: "c".repeat(64),
      closedRevision: "expired-historical-revision",
    };
    await db
      .prepare(
        "INSERT INTO workbench_migration_journal VALUES(?,?,?,?,?,?,?,?)",
      )
      .bind(
        step.id,
        step.sha256,
        receipt.approvalHash,
        receipt.operationHash,
        receipt.beforeSchemaHash,
        receipt.afterSchemaHash,
        receipt.closedRevision,
        JSON.stringify(receipt),
      )
      .run();
  }
  const oldJournal = (
    await db
      .prepare(
        "SELECT * FROM workbench_migration_journal ORDER BY migration_id",
      )
      .all()
  ).results;
  const lease = {
    owner: "publish-123456-1",
    runId: "123456-1",
    expiresAt: Date.now() + 600000,
  };
  await db
    .prepare("INSERT OR REPLACE INTO study_writer_lease VALUES('study',?,?)")
    .bind(lease.owner, lease.expiresAt)
    .run();
  await db
    .prepare(
      "INSERT OR REPLACE INTO task_sync_state VALUES('site:maintenance',?)",
    )
    .bind(JSON.stringify({ enabled: true }))
    .run();
  if (databaseWrapper) db = await databaseWrapper(localDb);
  const options = {
    db,
    resourceId: personalMigrationDatabaseId,
    sourceRevision: "d".repeat(40),
    lease,
  };
  async function recover() {
    const snapshotHash = migrationDigest(await migrationDataSnapshot(db));
    options.recovery = {
      method: "time-travel-export-local-replay-v1",
      databaseId: personalMigrationDatabaseId,
      bookmark: "local-frozen-bookmark",
      artifactSha256: "e".repeat(64),
      snapshotHash,
      replayedSnapshotHash: snapshotHash,
      cloudImportRehearsed: false,
      restBatchRollbackProven: false,
    };
  }
  await recover();
  return {
    db,
    hooks,
    options,
    lease,
    oldJournal,
    recover,
    runner: (overrides = {}) =>
      createPersonalMigrationRunner({ ...options, ...overrides }),
  };
}
