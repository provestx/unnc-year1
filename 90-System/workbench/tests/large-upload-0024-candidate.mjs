// Disposable synthetic SQLite only. The runner's two fixed historical pins are
// substituted to match this fabricated predecessor; production pins remain in
// the unmodified release source and require a separate read-only verification.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { sqliteDriver } from "./fixtures/stage2-runtime-fixture.mjs";
import { stage2Api } from "./fixtures/stage2-api.mjs";
import {
  fixedErasure,
  fixedErasureSetup,
  fixedErasureTombstoneGuards,
} from "../cloud/learning/fixed-erasure.ts";
import {
  migrationCatalog,
  migrationDigest,
  migrationSchemaHash,
  reviewedMigrationJournalDefinitions,
} from "../scripts/production-migration-ledger.mjs";
import { migrateLargeUploads as pinnedMigrateLargeUploads } from "../scripts/large-upload-0024.mjs";
const app = path.resolve(import.meta.dirname, ".."),
  require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const before22 =
  "74fc1d3af305d9b3366f8bc7c83501c22e733be22b5d4f8698f3d7648099d909";
const hash22 =
    "2b1988ebb15cbece03247c33d75def953bead597549f91d2b2f8e2df3abf435f",
  hash23 = "9422955c9ee260c71ee179edba0c32c8089aef075ad19e4954e05cb9a2756873";
async function fixture(t, { erasureBefore23 = false } = {}) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(
    "CREATE TABLE auth_users(id TEXT PRIMARY KEY); INSERT INTO auth_users VALUES('synthetic-preserved'); CREATE TABLE study_writer_lease(id TEXT PRIMARY KEY,owner TEXT,expires_at INTEGER); INSERT INTO study_writer_lease VALUES('study','synthetic-lease',9999999999999)",
  );
  for (const definition of reviewedMigrationJournalDefinitions())
    sql.exec(definition.sql);
  sql.exec(
    "CREATE TABLE workbench_snapshot(id TEXT PRIMARY KEY,payload TEXT); CREATE TABLE ai_daily_usage(attempt_id TEXT, state TEXT, request_hash TEXT, principal_key TEXT)",
  );
  sql.exec(`CREATE TABLE private_learning_operations(owner_id TEXT,route TEXT,operation_id TEXT,session_id TEXT,revision TEXT,evidence TEXT);
    CREATE TABLE private_learning_sessions(owner_id TEXT,session_id TEXT,payload TEXT);
    CREATE TRIGGER private_learning_operations_immutable_update BEFORE UPDATE ON private_learning_operations BEGIN SELECT RAISE(ABORT, 'private-learning-operation-evidence-is-immutable'); END;
    CREATE TRIGGER private_learning_operations_immutable_delete BEFORE DELETE ON private_learning_operations BEGIN SELECT RAISE(ABORT, 'private-learning-operation-evidence-is-immutable'); END;
    CREATE TRIGGER private_learning_operations_immutable_replace BEFORE INSERT ON private_learning_operations WHEN EXISTS ( SELECT 1 FROM private_learning_operations WHERE owner_id = NEW.owner_id AND ( (route = NEW.route AND operation_id = NEW.operation_id) OR (session_id = NEW.session_id AND revision = NEW.revision) ) ) BEGIN SELECT RAISE(ABORT, 'private-learning-operation-evidence-is-immutable'); END;`);
  if (erasureBefore23) installCompletedErasure({ sql });
  const db = sqliteDriver(sql),
    before23 = migrationSchemaHash(await migrationCatalog(db));
  const ocr = fs.readFileSync(
    path.join(
      app,
      "cloud/migrations/stage3-drafts/0023-archived-ocr-revisions.sql",
    ),
    "utf8",
  );
  sql.exec(ocr);
  const after23 = migrationSchemaHash(await migrationCatalog(db)),
    revision = "b".repeat(40);
  for (const [id, hash, before, after] of [
    ["0022", hash22, before22, before23],
    ["0023", hash23, before23, after23],
  ]) {
    const operation = migrationDigest({
      migration: id,
      sourceRevision: revision,
      sqlHash: hash,
      before,
      after,
    });
    const receipt = JSON.stringify({
      migrationId: id,
      sqlHash: hash,
      sourceRevision: revision,
      beforeSchemaHash: before,
      afterSchemaHash: after,
      operationHash: operation,
    });
    sql
      .prepare(
        "INSERT INTO workbench_migration_journal VALUES(?,?,?,?,?,?,?,?)",
      )
      .run(
        id,
        hash,
        operation,
        operation,
        before,
        after,
        "synthetic-previous",
        receipt,
      );
  }
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-0024-synthetic-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  fs.mkdirSync(path.join(temp, "scripts"), { recursive: true });
  for (const name of [
    "stage2-drafts/0024-large-upload.sql",
    "stage3-drafts/0023-archived-ocr-revisions.sql",
  ]) {
    const target = path.join(temp, "cloud/migrations", name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(app, "cloud/migrations", name), target);
  }
  const original = fs.readFileSync(
    path.join(app, "scripts/large-upload-0024.mjs"),
    "utf8",
  );
  const source = original
    .replace(
      "68960595a80e174fd72b9b49976aaa45d9eb17fdb304fa309af6b38fa3269965",
      migrationDigest([]),
    )
    .replace(
      "211c9ad5b0b9c2a4f7675ecfc72c7b57156722d952e9b564571836f29a28afc7",
      before23,
    );
  assert.notEqual(source, original);
  const output = path.join(temp, "scripts/runner.mjs");
  await build({
    stdin: {
      contents: source,
      resolveDir: path.join(app, "scripts"),
      sourcefile: "large-upload-0024.mjs",
      loader: "js",
    },
    outfile: output,
    bundle: true,
    platform: "node",
    format: "esm",
  });
  const { migrateLargeUploads } = await import(pathToFileURL(output));
  return {
    sql,
    db,
    migrateLargeUploads,
    options: { leaseOwner: "synthetic-lease", sourceRevision: "a".repeat(40) },
  };
}
test("0024 candidate applies once with lease, preserved data, receipt and exact readback", async (t) => {
  const f = await fixture(t),
    result = await f.migrateLargeUploads(f.db, f.options);
  assert.equal(result.state, "applied-readback-confirmed");
  assert.equal(
    f.sql.prepare("SELECT id FROM auth_users").get().id,
    "synthetic-preserved",
  );
  assert.equal(
    f.sql
      .prepare(
        "SELECT count(*) n FROM sqlite_schema WHERE name='material_large_upload_operations'",
      )
      .get().n,
    1,
  );
  assert.equal(
    (await f.migrateLargeUploads(f.db, f.options)).state,
    "already-applied-readback-confirmed",
  );
});
test("initial-only workflow refuses an existing 0024 and does not dispatch a new batch", async (t) => {
  const f = await fixture(t);
  await f.migrateLargeUploads(f.db, f.options);
  let batches = 0;
  const observed = {
    prepare: f.db.prepare,
    async batch(ops) {
      batches++;
      return f.db.batch(ops);
    },
  };
  await assert.rejects(
    f.migrateLargeUploads(observed, { ...f.options, requireNew: true }),
    /outcome unconfirmed/,
  );
  assert.equal(batches, 0);
  assert.equal(
    f.sql.prepare("SELECT id FROM auth_users").get().id,
    "synthetic-preserved",
  );
});
test("read-only verification never applies a missing migration", async (t) => {
  const f = await fixture(t);
  let batches = 0;
  const observed = {
    prepare: f.db.prepare,
    async batch(ops) {
      batches++;
      return f.db.batch(ops);
    },
  };
  await assert.rejects(
    f.migrateLargeUploads(observed, { ...f.options, readOnly: true }),
    /outcome unconfirmed/,
  );
  assert.equal(batches, 0);
  await f.migrateLargeUploads(f.db, f.options);
  assert.equal(
    (await f.migrateLargeUploads(observed, { ...f.options, readOnly: true }))
      .state,
    "already-applied-readback-confirmed",
  );
  assert.equal(batches, 0);
  const { checkRangeActivationReadiness } =
    await import("../scripts/range-activation-readiness.mjs");
  const readiness = await checkRangeActivationReadiness({
    db: observed,
    ...f.options,
    inspectMigration: f.migrateLargeUploads,
    async assertLease(owner) {
      assert.equal(
        f.sql
          .prepare(
            "SELECT owner FROM study_writer_lease WHERE id='study' AND expires_at > ?",
          )
          .get(Date.now())?.owner,
        owner,
      );
    },
  });
  assert.equal(readiness.migration0024Verified, true);
  assert.equal(readiness.activationAuthorized, false);
  assert.equal(batches, 0);
});
test("0024 candidate rejects a bad lease, changed schema and predecessor receipt", async (t) => {
  const f = await fixture(t);
  await assert.rejects(
    f.migrateLargeUploads(f.db, { ...f.options, leaseOwner: "other" }),
    /outcome unconfirmed/,
  );
  assert.equal(
    f.sql
      .prepare(
        "SELECT count(*) n FROM sqlite_schema WHERE name='material_large_upload_operations'",
      )
      .get().n,
    0,
  );
  f.sql.exec("CREATE TABLE unexpected_schema(id TEXT)");
  await assert.rejects(
    f.migrateLargeUploads(f.db, f.options),
    /outcome unconfirmed/,
  );
  f.sql.exec(
    "DROP TABLE unexpected_schema; DROP TRIGGER workbench_migration_journal_update_immutable; UPDATE workbench_migration_journal SET operation_hash='wrong' WHERE migration_id='0023'",
  );
  f.sql.exec(
    reviewedMigrationJournalDefinitions().find(
      (d) => d.name === "workbench_migration_journal_update_immutable",
    ).sql,
  );
  await assert.rejects(
    f.migrateLargeUploads(f.db, f.options),
    /outcome unconfirmed/,
  );
  assert.equal(
    f.sql
      .prepare(
        "SELECT count(*) n FROM sqlite_schema WHERE name='material_large_upload_operations'",
      )
      .get().n,
    0,
  );
});
test("unmodified 0024 candidate rejects the fabricated predecessor without writes", async (t) => {
  const f = await fixture(t);
  let calls = 0;
  const observed = {
    prepare: f.db.prepare,
    async batch(ops) {
      calls++;
      return f.db.batch(ops);
    },
  };
  await assert.rejects(
    pinnedMigrateLargeUploads(observed, f.options),
    /outcome unconfirmed/,
  );
  assert.equal(calls, 0);
});
test("0024 candidate reads back a lost response without repeating the batch", async (t) => {
  const f = await fixture(t);
  let calls = 0;
  const uncertain = {
    prepare: f.db.prepare,
    async batch(ops) {
      calls++;
      await f.db.batch(ops);
      throw Error("synthetic lost response");
    },
  };
  assert.equal(
    (await f.migrateLargeUploads(uncertain, f.options)).state,
    "applied-readback-confirmed",
  );
  assert.equal(calls, 1);
  assert.equal(
    (await f.migrateLargeUploads(uncertain, f.options)).state,
    "already-applied-readback-confirmed",
  );
  assert.equal(calls, 1);
});
test("0024 candidate fails closed when the catalog changes before its transaction", async (t) => {
  const f = await fixture(t);
  let calls = 0;
  const concurrent = {
    prepare: f.db.prepare,
    async batch(ops) {
      calls++;
      f.sql.exec("CREATE TABLE concurrent_change(id TEXT)");
      return f.db.batch(ops);
    },
  };
  await assert.rejects(
    f.migrateLargeUploads(concurrent, f.options),
    /outcome unconfirmed/,
  );
  assert.equal(calls, 1);
  assert.equal(
    f.sql
      .prepare(
        "SELECT count(*) n FROM sqlite_schema WHERE name='material_large_upload_operations'",
      )
      .get().n,
    0,
  );
  assert.equal(
    f.sql
      .prepare(
        "SELECT count(*) n FROM workbench_migration_journal WHERE migration_id='0024'",
      )
      .get().n,
    0,
  );
});

function installCompletedErasure(f) {
  for (const sql of fixedErasureSetup) f.sql.exec(sql);
  const sourceSha = "c".repeat(40),
    now = "2026-10-25T00:00:00.000Z";
  f.sql
    .prepare(
      "INSERT INTO private_learning_fixed_erasure(manifest_sha,owner_id,source_sha,state,created_at,deadline_ms,completed_at,receipt) VALUES(?,?,?,'approved',?,1,NULL,NULL)",
    )
    .run(fixedErasure.manifestSha256, fixedErasure.ownerId, sourceSha, now);
  const receipt = JSON.stringify({
    status: "erased",
    ownerId: fixedErasure.ownerId,
    manifestSha256: fixedErasure.manifestSha256,
    sessions: fixedErasure.sessionIds.length,
    sourceSha,
  });
  f.sql
    .prepare(
      "UPDATE private_learning_fixed_erasure SET state='complete',completed_at=?,receipt=?",
    )
    .run(now, receipt);
  for (const sql of fixedErasureTombstoneGuards) f.sql.exec(sql);
}
test("0024 accepts only the exact completed fixed erasure profile and preserves it", async (t) => {
  const f = await fixture(t);
  const historical = f.sql
    .prepare(
      "SELECT after_schema_hash FROM workbench_migration_journal WHERE migration_id='0023'",
    )
    .get().after_schema_hash;
  installCompletedErasure(f);
  const actualBefore = migrationSchemaHash(await migrationCatalog(f.db));
  assert.notEqual(actualBefore, historical);
  const result = await f.migrateLargeUploads(f.db, f.options);
  assert.equal(result.state, "applied-readback-confirmed");
  assert.equal(
    f.sql
      .prepare(
        "SELECT before_schema_hash FROM workbench_migration_journal WHERE migration_id='0024'",
      )
      .get().before_schema_hash,
    actualBefore,
  );
  assert.equal(
    f.sql
      .prepare(
        "SELECT count(*) n FROM sqlite_schema WHERE name LIKE 'private_learning_erased_no_%'",
      )
      .get().n,
    3,
  );
  assert.equal(
    f.sql.prepare("SELECT state FROM private_learning_fixed_erasure").get()
      .state,
    "complete",
  );
});
test("0024 rejects a tampered or incomplete fixed erasure profile without writes", async (t) => {
  const f = await fixture(t);
  installCompletedErasure(f);
  f.sql.exec(
    "DROP TRIGGER private_learning_erased_no_update; CREATE TRIGGER private_learning_erased_no_update BEFORE UPDATE ON private_learning_sessions BEGIN SELECT 1; END",
  );
  await assert.rejects(
    f.migrateLargeUploads(f.db, f.options),
    /unavailable or outcome unconfirmed/,
  );
  assert.equal(
    f.sql
      .prepare(
        "SELECT count(*) n FROM sqlite_schema WHERE name='material_large_upload_operations'",
      )
      .get().n,
    0,
  );
});

test("0024 rejects partial erasure setup and other unreviewed schema", async (t) => {
  const f = await fixture(t);
  installCompletedErasure(f);
  f.sql.exec("DROP TRIGGER private_learning_erased_no_delete");
  await assert.rejects(
    f.migrateLargeUploads(f.db, f.options),
    /unavailable or outcome unconfirmed/,
  );
  assert.equal(
    f.sql
      .prepare(
        "SELECT count(*) n FROM sqlite_schema WHERE name='material_large_upload_operations'",
      )
      .get().n,
    0,
  );
  f.sql.exec(
    fixedErasureTombstoneGuards.find((sql) =>
      sql.includes("private_learning_erased_no_delete"),
    ),
  );
  f.sql.exec("CREATE TABLE unexpected_schema(id TEXT)");
  await assert.rejects(
    f.migrateLargeUploads(f.db, f.options),
    /unavailable or outcome unconfirmed/,
  );
  assert.equal(
    f.sql
      .prepare(
        "SELECT count(*) n FROM sqlite_schema WHERE name='material_large_upload_operations'",
      )
      .get().n,
    0,
  );
});

test("0024 rejects missing or modified migration journal definitions", async (t) => {
  for (const change of [
    "DROP TRIGGER workbench_migration_journal_delete_immutable",
    "DROP TRIGGER workbench_migration_journal_update_immutable; CREATE TRIGGER workbench_migration_journal_update_immutable BEFORE UPDATE ON workbench_migration_journal BEGIN SELECT 1; END",
    "ALTER TABLE workbench_migration_journal ADD COLUMN unexpected TEXT",
  ]) {
    const f = await fixture(t);
    f.sql.exec(change);
    await assert.rejects(
      f.migrateLargeUploads(f.db, f.options),
      /outcome unconfirmed/,
    );
    assert.equal(
      f.sql
        .prepare(
          "SELECT count(*) n FROM sqlite_schema WHERE name='material_large_upload_operations'",
        )
        .get().n,
      0,
    );
  }
});
test("0024 rejects a journal trigger changed after preflight", async (t) => {
  const f = await fixture(t);
  let batches = 0;
  const concurrent = {
    prepare: f.db.prepare,
    async batch(ops) {
      batches++;
      f.sql.exec("DROP TRIGGER workbench_migration_journal_delete_immutable");
      return f.db.batch(ops);
    },
  };
  await assert.rejects(
    f.migrateLargeUploads(concurrent, f.options),
    /outcome unconfirmed/,
  );
  assert.equal(batches, 1);
  assert.equal(
    f.sql
      .prepare(
        "SELECT count(*) n FROM sqlite_schema WHERE name='material_large_upload_operations'",
      )
      .get().n,
    0,
  );
});

test("0024 retains fixed erasure objects already included in the 0023 baseline", async (t) => {
  const f = await fixture(t, { erasureBefore23: true });
  const expected = f.sql
    .prepare(
      "SELECT after_schema_hash FROM workbench_migration_journal WHERE migration_id='0023'",
    )
    .get().after_schema_hash;
  assert.equal(migrationSchemaHash(await migrationCatalog(f.db)), expected);
  assert.equal(
    (await f.migrateLargeUploads(f.db, f.options)).state,
    "applied-readback-confirmed",
  );
  assert.equal(
    f.sql
      .prepare(
        "SELECT before_schema_hash FROM workbench_migration_journal WHERE migration_id='0024'",
      )
      .get().before_schema_hash,
    expected,
  );
});

function installEmptyWranglerLedger(f) {
  f.sql.exec(`CREATE TABLE d1_migrations(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT UNIQUE,
    applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
  )`);
}
test("0024 preserves the exact empty Wrangler ledger added after 0023", async (t) => {
  const f = await fixture(t, { erasureBefore23: true });
  const historical = f.sql
    .prepare(
      "SELECT after_schema_hash FROM workbench_migration_journal WHERE migration_id='0023'",
    )
    .get().after_schema_hash;
  installEmptyWranglerLedger(f);
  const current = migrationSchemaHash(await migrationCatalog(f.db));
  assert.notEqual(current, historical);
  assert.equal(
    (await f.migrateLargeUploads(f.db, f.options)).state,
    "applied-readback-confirmed",
  );
  assert.equal(
    f.sql.prepare("SELECT count(*) n FROM d1_migrations").get().n,
    0,
  );
  assert.equal(
    f.sql
      .prepare(
        "SELECT before_schema_hash FROM workbench_migration_journal WHERE migration_id='0024'",
      )
      .get().before_schema_hash,
    current,
  );
});
test("0024 rejects a populated or altered Wrangler ledger without modifying it", async (t) => {
  const a = await fixture(t);
  installEmptyWranglerLedger(a);
  a.sql.exec("INSERT INTO d1_migrations(name) VALUES('unrelated.sql')");
  await assert.rejects(
    a.migrateLargeUploads(a.db, a.options),
    /outcome unconfirmed/,
  );
  assert.equal(
    a.sql.prepare("SELECT count(*) n FROM d1_migrations").get().n,
    1,
  );
  const b = await fixture(t);
  b.sql.exec("CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY,name TEXT)");
  await assert.rejects(
    b.migrateLargeUploads(b.db, b.options),
    /outcome unconfirmed/,
  );
});
test("0024 rejects a Wrangler ledger changed between preflight and transaction", async (t) => {
  const f = await fixture(t);
  installEmptyWranglerLedger(f);
  let batches = 0;
  const concurrent = {
    prepare: f.db.prepare,
    async batch(ops) {
      batches++;
      f.sql.exec("INSERT INTO d1_migrations(name) VALUES('changed.sql')");
      return f.db.batch(ops);
    },
  };
  await assert.rejects(
    f.migrateLargeUploads(concurrent, f.options),
    /outcome unconfirmed/,
  );
  assert.equal(batches, 1);
  assert.equal(
    f.sql
      .prepare(
        "SELECT count(*) n FROM sqlite_schema WHERE name='material_large_upload_operations'",
      )
      .get().n,
    0,
  );
});

async function installSyntheticDispatchFence(t, f) {
  const { DISPATCH_FENCE_TRIGGERS } = await stage2Api(t, {
    additionalExports:
      'export {DISPATCH_FENCE_TRIGGERS} from "./cloud/intake/dispatch-cutover.ts";',
  });
  for (const sql of Object.values(DISPATCH_FENCE_TRIGGERS)) f.sql.exec(sql);
  f.sql
    .prepare("INSERT INTO workbench_snapshot VALUES(?,?)")
    .run("model-dispatch-fence:v1", JSON.stringify({ version: 1 }));
}
test("0024 readback accepts only the exact later dispatch fence", async (t) => {
  const f = await fixture(t);
  await f.migrateLargeUploads(f.db, f.options);
  await installSyntheticDispatchFence(t, f);
  assert.equal(
    (await f.migrateLargeUploads(f.db, { ...f.options, readOnly: true })).state,
    "already-applied-readback-confirmed",
  );
  f.sql.exec(
    "DROP TRIGGER model_dispatch_fence_insert; CREATE TRIGGER model_dispatch_fence_insert BEFORE INSERT ON ai_daily_usage BEGIN SELECT 1; END",
  );
  await assert.rejects(
    f.migrateLargeUploads(f.db, { ...f.options, readOnly: true }),
    /outcome unconfirmed/,
  );
});
test("0024 rejects partial fence and never applies an initial migration behind a fence", async (t) => {
  const a = await fixture(t);
  await installSyntheticDispatchFence(t, a);
  await assert.rejects(
    a.migrateLargeUploads(a.db, a.options),
    /outcome unconfirmed/,
  );
  assert.equal(
    a.sql
      .prepare(
        "SELECT count(*) n FROM sqlite_schema WHERE name='material_large_upload_operations'",
      )
      .get().n,
    0,
  );
  const b = await fixture(t);
  await b.migrateLargeUploads(b.db, b.options);
  await installSyntheticDispatchFence(t, b);
  b.sql.exec("DROP TRIGGER model_dispatch_fence_insert");
  await assert.rejects(
    b.migrateLargeUploads(b.db, { ...b.options, readOnly: true }),
    /outcome unconfirmed/,
  );
});
