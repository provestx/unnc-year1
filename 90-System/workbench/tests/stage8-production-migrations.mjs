import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { Miniflare, NoOpLog } from "miniflare";
import { sqliteDriver } from "./fixtures/stage2-runtime-fixture.mjs";
import {
  createReviewedMigrationRunner,
  migrationCatalog,
  migrationDigest,
  migrationSchemaHash,
  reviewedMigrationSteps,
} from "../scripts/production-migration-ledger.mjs";

const sourceRevision = "a".repeat(40);
const resourceId = "synthetic-stage8-migration-db";
const approvalId = "synthetic-stage8-migration-review";
const closedEpoch = {
  state: "closed",
  resourceId,
  revision: "11111111-1111-4111-8111-111111111111",
  manifestHash: "b".repeat(64),
};
async function fixture(t, runtime = "SQLite", partial = false) {
  let base;
  if (runtime === "SQLite") {
    const sql = new DatabaseSync(":memory:");
    sql.exec("PRAGMA foreign_keys=ON");
    t.after(() => sql.close());
    base = sqliteDriver(sql);
  } else {
    const mf = new Miniflare({
      modules: true,
      script:
        "export default {fetch(){return new Response('synthetic migration')}}",
      compatibilityDate: "2026-05-15",
      host: "127.0.0.1",
      port: 0,
      inspectorPort: 0,
      cf: false,
      log: new NoOpLog(),
      d1Databases: { DB: resourceId },
      d1Persist: false,
      outboundService: () => {
        throw Error("External migration IO forbidden");
      },
    });
    t.after(() => mf.dispose());
    base = await mf.getD1Database("DB");
  }
  const db = { prepare: base.prepare.bind(base), batch: base.batch.bind(base) };
  for (const name of [
    "schema.sql",
    "migrations/0002-isolated-account-preview.sql",
    "migrations/0003-owner-task-content.sql",
    "migrations/0004-student-email.sql",
    "migrations/0005-password-reset.sql",
  ]) {
    const source = fs.readFileSync(
      new URL("../cloud/" + name, import.meta.url),
      "utf8",
    );
    for (const statement of source
      .replace(/--[^\n]*/g, "")
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean))
      await db.prepare(statement).run();
  }
  await db
    .prepare(
      "CREATE TABLE synthetic_admission(singleton INTEGER PRIMARY KEY, state TEXT, revision TEXT, manifest_hash TEXT)",
    )
    .run();
  await db
    .prepare("INSERT INTO synthetic_admission VALUES(1,'closed',?,?)")
    .bind(closedEpoch.revision, closedEpoch.manifestHash)
    .run();
  await db
    .prepare(
      "INSERT INTO auth_users VALUES('11111111-1111-4111-8111-111111111111','alice_demo','SYNTHETIC_HASH_ONLY','user',1,NULL)",
    )
    .run();
  await db
    .prepare(
      "INSERT INTO workbench_snapshot VALUES('synthetic-private','{\"unchanged\":true}')",
    )
    .run();
  if (partial) {
    // Reproduce the historical unjournalled prefix through 0011's first table.
    for (const step of reviewedMigrationSteps()) {
      const defs =
        step.id === "0011" ? step.definitions.slice(0, 1) : step.definitions;
      for (const item of defs) await db.prepare(item.sql).run();
    }
  }
  const initialCatalog = await migrationCatalog(db);
  let anchor = {
    schemaVersion: "unnc-reviewed-migrations-v1",
    approvalId,
    resourceId,
    sourceRevision,
    baselineMigration: "0005",
    initialCatalog,
    initialSchemaHash: migrationSchemaHash(initialCatalog),
    migrations: reviewedMigrationSteps().map(({ id, sha256 }) => ({
      id,
      sha256,
    })),
    closedEpoch,
    expiresAt: 1000,
  };
  let rootReads = 0;
  const approvalRoot = {
    async read(id) {
      rootReads++;
      return id === approvalId ? structuredClone(anchor) : null;
    },
  };
  const closedFence = {
    database: db,
    async read() {
      const row = await db
        .prepare("SELECT * FROM synthetic_admission WHERE singleton=1")
        .first();
      return {
        state: row.state,
        resourceId,
        revision: row.revision,
        manifestHash: row.manifest_hash,
      };
    },
    check(epoch) {
      return {
        sql: "SELECT CASE WHEN (SELECT count(*) FROM synthetic_admission)=1 AND EXISTS(SELECT 1 FROM synthetic_admission WHERE singleton=1 AND state='closed' AND revision=? AND manifest_hash=?) THEN 1 ELSE 0 END",
        bindings: [epoch.revision, epoch.manifestHash],
      };
    },
  };
  const runner = () =>
    createReviewedMigrationRunner({
      db,
      resourceId,
      sourceRevision,
      approvalId,
      approvalRoot,
      closedFence,
      now: () => 100,
    });
  return {
    db,
    runner,
    approvalRoot,
    closedFence,
    anchor: () => anchor,
    changeAnchor: (value) => {
      anchor = value;
    },
    rootReads: () => rootReads,
  };
}
async function protectedDigest(db) {
  return migrationDigest([
    (await db.prepare("SELECT * FROM auth_users ORDER BY id").all()).results,
    (await db.prepare("SELECT * FROM workbench_snapshot ORDER BY id").all())
      .results,
  ]);
}
for (const runtime of ["SQLite", "D1"]) {
  test(`${runtime}: all six reviewed steps persist immutable receipts and replay committed response loss without rewriting private rows`, async (t) => {
    const f = await fixture(t, runtime);
    const before = await protectedDigest(f.db);
    const runner = f.runner();
    assert.deepEqual((await runner.inspect()).applied, []);
    const baseBatch = f.db.batch;
    let lost = false;
    f.db.batch = async (statements) => {
      const result = await baseBatch(statements);
      if (
        !lost &&
        (
          await f.db
            .prepare("SELECT count(*) n FROM workbench_migration_journal")
            .first()
        ).n === 1
      ) {
        lost = true;
        throw Error("SYNTHETIC_COMMITTED_RESPONSE_LOST");
      }
      return result;
    };
    for (const step of reviewedMigrationSteps()) {
      const receipt = await runner.applyNext(step.id);
      assert.equal(receipt.migrationId, step.id);
      assert.equal(receipt.sqlHash, step.sha256);
    }
    assert.equal(lost, true);
    assert.equal((await f.runner().inspect()).complete, true);
    assert.equal((await f.runner().applyNext("0011")).migrationId, "0011");
    assert.equal(
      (
        await f.db
          .prepare("SELECT count(*) n FROM workbench_migration_journal")
          .first()
      ).n,
      6,
    );
    assert.equal(await protectedDigest(f.db), before);
    await assert.rejects(
      f.db
        .prepare("UPDATE workbench_migration_journal SET sql_hash=?")
        .bind("c".repeat(64))
        .run(),
      /immutable/,
    );
    await assert.rejects(
      f.db.prepare("DELETE FROM workbench_migration_journal").run(),
      /immutable/,
    );
    assert.equal(
      (await f.db.prepare("PRAGMA foreign_key_check").all()).results.length,
      0,
    );
  });
}
test("an independently approved exact partial 0011 catalog resumes missing DDL instead of recreating existing non-idempotent tables", async (t) => {
  const f = await fixture(t, "SQLite", true);
  const runner = f.runner();
  const before = await protectedDigest(f.db);
  for (const step of reviewedMigrationSteps()) await runner.applyNext(step.id);
  assert.equal((await runner.inspect()).complete, true);
  assert.equal(await protectedDigest(f.db), before);
});
test("missing independent root, wrong source/resource/SQL or expired review rejects before journal creation", async (t) => {
  const f = await fixture(t);
  assert.throws(
    () => createReviewedMigrationRunner({ db: f.db }),
    /independent approval/,
  );
  for (const mutate of [
    (a) => ({ ...a, sourceRevision: "c".repeat(40) }),
    (a) => ({ ...a, resourceId: "another-db" }),
    (a) => ({ ...a, migrations: [{ id: "0006", sha256: "d".repeat(64) }] }),
    (a) => ({ ...a, expiresAt: 100 }),
  ]) {
    const good = f.anchor();
    f.changeAnchor(mutate(good));
    await assert.rejects(f.runner().applyNext("0006"), /approval/);
    f.changeAnchor(good);
  }
  assert.equal(
    (await migrationCatalog(f.db)).some(
      (row) => row.name === "workbench_migration_journal",
    ),
    false,
  );
});
test("atomic fence rejects close-open-close during the actual migration batch without partial DDL or a receipt", async (t) => {
  const f = await fixture(t);
  const runner = f.runner();
  await runner.applyNext("0006");
  const beforeCatalog = migrationSchemaHash(await migrationCatalog(f.db));
  const baseBatch = f.db.batch;
  f.db.batch = async (statements) => {
    await f.db
      .prepare(
        "UPDATE synthetic_admission SET revision='22222222-2222-4222-8222-222222222222' WHERE singleton=1",
      )
      .run();
    return baseBatch(statements);
  };
  await assert.rejects(runner.applyNext("0007"), /epoch|migration-closed/);
  assert.equal(
    migrationSchemaHash(await migrationCatalog(f.db)),
    beforeCatalog,
  );
  assert.equal(
    (
      await f.db
        .prepare("SELECT count(*) n FROM workbench_migration_journal")
        .first()
    ).n,
    1,
  );
});
test("schema drift and independently changed approval are rejected on an existing runner", async (t) => {
  const f = await fixture(t);
  const runner = f.runner();
  await runner.applyNext("0006");
  const good = f.anchor();
  f.changeAnchor({ ...good, expiresAt: 999 });
  await assert.rejects(runner.applyNext("0007"), /approval or epoch changed/);
  f.changeAnchor(good);
  await f.db.prepare("CREATE TABLE unreviewed_drift(x TEXT)").run();
  await assert.rejects(runner.applyNext("0007"), /catalog drift/);
  assert.equal(
    (
      await f.db
        .prepare("SELECT count(*) n FROM workbench_migration_journal")
        .first()
    ).n,
    1,
  );
});

test("catalog drift after reading but before batch rejects before migration DDL and receipt", async (t) => {
  const f = await fixture(t);
  const runner = f.runner();
  await runner.applyNext("0006");
  const baseBatch = f.db.batch;
  f.db.batch = async (statements) => {
    await f.db.prepare("CREATE TABLE late_unreviewed_drift(x TEXT)").run();
    return baseBatch(statements);
  };
  await assert.rejects(runner.applyNext("0007"), /changed|catalog drift/);
  assert.equal(
    (await migrationCatalog(f.db)).some((row) => row.name === "course_catalog"),
    false,
  );
  assert.equal(
    (
      await f.db
        .prepare("SELECT count(*) n FROM workbench_migration_journal")
        .first()
    ).n,
    1,
  );
});

test("same fixed migration ID replays the original receipt after post-commit read failure instead of advancing", async (t) => {
  const f = await fixture(t);
  const runner = f.runner();
  const baseBatch = f.db.batch;
  const baseRead = f.closedFence.read;
  let failNextRead = false;
  f.closedFence.read = async () => {
    if (failNextRead) {
      failNextRead = false;
      throw Error("SYNTHETIC_POST_COMMIT_READ_FAILED");
    }
    return baseRead();
  };
  f.db.batch = async (statements) => {
    const result = await baseBatch(statements);
    if (
      (
        await f.db
          .prepare("SELECT count(*) n FROM workbench_migration_journal")
          .first()
      ).n === 1
    )
      failNextRead = true;
    return result;
  };
  await assert.rejects(runner.applyNext("0006"), /POST_COMMIT_READ_FAILED/);
  const replay = await f.runner().applyNext("0006");
  assert.equal(replay.migrationId, "0006");
  assert.equal((await f.runner().inspect()).next, "0007");
  assert.equal(
    (
      await f.db
        .prepare("SELECT count(*) n FROM workbench_migration_journal")
        .first()
    ).n,
    1,
  );
  await assert.rejects(f.runner().applyNext("0008"), /order mismatch/);
  await assert.rejects(f.runner().applyNext(), /fixed migration ID/);
});
