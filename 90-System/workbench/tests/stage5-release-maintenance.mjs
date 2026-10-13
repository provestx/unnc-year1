// Only disposable synthetic databases and in-memory backup bytes; no live data.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Miniflare, NoOpLog } from "miniflare";
import { sqliteDriver } from "./fixtures/stage2-runtime-fixture.mjs";
import { stage2SchemaPlan } from "../scripts/stage2-schema-plan.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";
const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-stage5-maintenance-"));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents: 'export * from "./cloud/access/release-maintenance.ts";',
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "a.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const a = await import(pathToFileURL(path.join(temp, "a.mjs")));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const F = "11111111-1111-4111-8111-111111111111";
const D = "22222222-2222-4222-8222-222222222222";
const X = "33333333-3333-4333-8333-333333333333";
const config = {
  mode: "isolated-development",
  syntheticAccountIds: [F, D],
  deploymentRevision: "offline-dev-5",
};
const manifestHash = "a".repeat(64);
const transition = (expectedRevision) => ({
  operationId: crypto.randomUUID(),
  expectedRevision,
  revision: crypto.randomUUID(),
  manifestHash,
});
const safeCode = (expected) => (error) =>
  error instanceof a.ReleaseMaintenanceError && error.code === expected;
async function rawDb(t, runtime) {
  if (runtime === "SQLite") {
    const sql = new DatabaseSync(":memory:");
    sql.exec("PRAGMA foreign_keys=ON");
    t.after(() => sql.close());
    return { db: sqliteDriver(sql), sql };
  }
  const mf = new Miniflare({
    modules: true,
    script:
      "export default {fetch(){return new Response('offline synthetic')}}",
    compatibilityDate: "2026-05-15",
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    d1Databases: { DB: crypto.randomUUID() },
    d1Persist: false,
    outboundService: () => {
      throw Error("External calls forbidden");
    },
  });
  t.after(() => mf.dispose());
  const actual = await mf.getD1Database("DB");
  return {
    db: {
      prepare: actual.prepare.bind(actual),
      batch: actual.batch.bind(actual),
      exec: actual.exec.bind(actual),
    },
  };
}
async function schema(db) {
  const files = [
    "schema.sql",
    "migrations/0002-isolated-account-preview.sql",
    "migrations/0003-owner-task-content.sql",
    "migrations/0004-student-email.sql",
    "migrations/0005-password-reset.sql",
  ];
  for (const source of [
    ...files.map((name) =>
      fs.readFileSync(path.join(app, "cloud", name), "utf8"),
    ),
    ...stage2SchemaPlan().map((step) => step.sql),
  ])
    for (const query of source
      .replace(/--[^\n]*/g, "")
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean))
      await db.prepare(query).run();
  for (const name of [
    "0009-private-learning.sql",
    "0010-owner-material-lifecycle.sql",
    "0011-release-maintenance.sql",
  ])
    for (const query of stage3SchemaPlan(name).statements)
      await db.prepare(query).run();
}
async function fixture(t, runtime = "SQLite", options = {}) {
  const { db: base, sql } = await rawDb(t, runtime);
  await schema(base);
  for (const [id, username, display] of [
    [F, "provestx", "Provestx"],
    [D, "destinyrr", "DestinyRR"],
  ]) {
    await base
      .prepare(
        "INSERT INTO auth_users(id,username,password_hash,role,created_at) VALUES(?,?,'SYNTHETIC_ONLY','user',1)",
      )
      .bind(id, username)
      .run();
    await base
      .prepare("INSERT INTO account_profiles VALUES(?,?)")
      .bind(id, display)
      .run();
  }
  await base
    .prepare(
      "INSERT INTO platform_legacy_owner VALUES(1,'legacy:admin','synthetic-binding',1,?,?,'synthetic:offline-fixture')",
    )
    .bind(F, D)
    .run();
  const hooks = {
    before: null,
    after: null,
    loseResponse: false,
    batchCalls: 0,
  };
  const db = {
    prepare: base.prepare.bind(base),
    async batch(statements) {
      hooks.batchCalls++;
      const before = hooks.before;
      hooks.before = null;
      if (before) await before();
      const result = await base.batch(statements);
      const after = hooks.after;
      hooks.after = null;
      if (after) await after();
      if (hooks.loseResponse) {
        hooks.loseResponse = false;
        throw Error("synthetic response lost");
      }
      return result;
    },
    ...(options.noExec ? {} : { exec: base.exec.bind(base) }),
    withSession() {
      return base;
    },
  };
  a.bindReleaseMaintenance(db, config);
  const controller = a.createReleaseMaintenanceController(db),
    authority = controller.authorize();
  const init = {
    operationId: crypto.randomUUID(),
    revision: crypto.randomUUID(),
    state: options.closed ? "closed" : "open",
    manifestHash: options.closed ? manifestHash : null,
  };
  if (!options.noInitialize) await controller.initialize(authority, init);
  return { db, base, sql, controller, authority, init, hooks };
}
async function count(db, table = "auth_rate_limits") {
  return (await db.prepare(`SELECT count(*) n FROM ${table}`).first()).n;
}
async function close(f) {
  const input = transition((await a.maintenanceSnapshot(f.db)).revision);
  await f.controller.close(f.authority, input);
  return input;
}
async function open(f) {
  const input = transition((await a.maintenanceSnapshot(f.db)).revision);
  await f.controller.open(f.authority, input);
  return input;
}
async function insert(f, id = "synthetic-write") {
  return f.db
    .prepare("INSERT INTO auth_rate_limits VALUES(?,1,1)")
    .bind(id)
    .run();
}
async function dumpDigest(db) {
  const tables = (
    await db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('_cf_METADATA','_cf_KV') ORDER BY name",
      )
      .all()
  ).results;
  const data = [];
  for (const { name } of tables)
    data.push({
      name,
      rows: (await db.prepare(`SELECT * FROM "${name}"`).all()).results
        .map((row) => a.releaseCanonicalJson(row))
        .sort(),
    });
  return a.releaseDigest(a.releaseCanonicalJson(data));
}
async function restoreArtifact(t, runtime, bytes, corrupt = false) {
  const artifact = JSON.parse(new TextDecoder().decode(bytes));
  const { db } = await rawDb(t, runtime);
  for (const item of artifact.schema.filter((item) => item.type === "table"))
    await db.prepare(item.sql).run();
  const remaining = artifact.tables.filter((table) => table.rows.length),
    created = new Set();
  while (remaining.length) {
    let progress = false;
    for (let index = remaining.length - 1; index >= 0; index--) {
      const table = remaining[index];
      const dependencies = (
        await db.prepare(`PRAGMA foreign_key_list("${table.name}")`).all()
      ).results.map((row) => row.table);
      if (
        dependencies.some(
          (parent) =>
            parent !== table.name &&
            remaining.some((row) => row.name === parent) &&
            !created.has(parent),
        )
      )
        continue;
      for (const row of table.rows)
        await db
          .prepare(
            `INSERT INTO "${table.name}"(${table.columns.map((column) => `"${column}"`).join(",")}) VALUES(${table.columns.map(() => "?").join(",")})`,
          )
          .bind(...table.columns.map((column) => row[column]))
          .run();
      remaining.splice(index, 1);
      created.add(table.name);
      progress = true;
    }
    if (!progress)
      throw Error("Synthetic fixture unsupported foreign-key cycle");
  }
  for (const item of artifact.schema.filter((item) => item.type !== "table"))
    await db.prepare(item.sql).run();
  if (corrupt)
    await db
      .prepare(
        "UPDATE auth_users SET password_hash='SYNTHETIC_CORRUPTED' WHERE id=?",
      )
      .bind(F)
      .run();
  // Cleanup is registered with node:test; A also invokes disposal on rejection.
  return { db, dispose: async () => {} };
}
async function provider(t, f, runtime = "SQLite", options = {}) {
  const bytes = await a.captureSyntheticReleaseBackup(
    f.db,
    f.authority,
    "synthetic:stage5-core",
  );
  const holder = { bytes };
  const proof = await a.prepareReleaseBackupProvider(f.db, f.authority, {
    providerId: "actual-isolated-db",
    sourceRef: "synthetic:stage5-core",
    expectedBackupDigest: await a.releaseDigest(bytes),
    readBytes: async () => holder.bytes,
    restore: (bytes) =>
      restoreArtifact(t, runtime, bytes, options.corruptRestore),
  });
  return { proof, holder, summary: a.releaseBackupProviderSummary(proof) };
}

test("SQLite: backup registration requires a closed epoch before reading source freshness", async (t) => {
  const f = await fixture(t, "SQLite");
  const p = await provider(t, f);
  f.hooks.after = async () => {
    await insert(f, "synthetic-after-backup-read");
    await close(f);
  };
  await assert.rejects(
    a.createReleaseBackupPreflight(f.db, f.authority, p.proof, {
      manifestHash,
      schemaHash: p.summary.schemaHash,
      backupDigest: p.summary.backupDigest,
    }),
    safeCode("MAINTENANCE_CLOSED"),
  );
  assert.equal(await count(f.db, "release_backup_evidence"), 0);
  assert.equal(await count(f.db), 0);
  assert.equal((await a.maintenanceSnapshot(f.db)).state, "open");
});

test("SQLite: backup registration rejects close/open/close during source freshness validation", async (t) => {
  const f = await fixture(t, "SQLite");
  const p = await provider(t, f);
  await close(f);
  const original = await a.maintenanceSnapshot(f.db);
  f.hooks.after = async () => {
    await open(f);
    await insert(f, "synthetic-after-backup-read");
    await close(f);
  };
  await assert.rejects(
    a.createReleaseBackupPreflight(f.db, f.authority, p.proof, {
      manifestHash,
      schemaHash: p.summary.schemaHash,
      backupDigest: p.summary.backupDigest,
    }),
    safeCode("MAINTENANCE_CLOSED"),
  );
  assert.equal(await count(f.db, "release_backup_evidence"), 0);
  assert.equal(await count(f.db), 1);
  const current = await a.maintenanceSnapshot(f.db);
  assert.equal(current.state, "closed");
  assert.equal(current.manifestHash, original.manifestHash);
  assert.notEqual(current.revision, original.revision);
  const artifact = JSON.parse(new TextDecoder().decode(p.holder.bytes));
  assert.equal(
    artifact.tables.find((table) => table.name === "auth_rate_limits").rows
      .length,
    0,
  );
});

test("SQLite: backup registration keeps the original closed revision at the final SQL batch", async (t) => {
  const f = await fixture(t, "SQLite");
  const p = await provider(t, f);
  await close(f);
  const original = await a.maintenanceSnapshot(f.db);
  f.hooks.after = async () => {
    f.hooks.before = async () => {
      await open(f);
      await insert(f, "synthetic-before-registration-batch");
      await close(f);
    };
  };
  await assert.rejects(
    a.createReleaseBackupPreflight(f.db, f.authority, p.proof, {
      manifestHash,
      schemaHash: p.summary.schemaHash,
      backupDigest: p.summary.backupDigest,
    }),
    safeCode("UNAVAILABLE"),
  );
  assert.equal(await count(f.db, "release_backup_evidence"), 0);
  assert.equal(await count(f.db), 1);
  const current = await a.maintenanceSnapshot(f.db);
  assert.equal(current.state, "closed");
  assert.equal(current.manifestHash, original.manifestHash);
  assert.notEqual(current.revision, original.revision);
});

for (const runtime of ["SQLite", "D1"]) {
  test(`${runtime}: persisted close/open CAS, immutable receipts and opaque exact-DB authority`, async (t) => {
    const f = await fixture(t, runtime, { noExec: true });
    await insert(f);
    const shut = await close(f);
    await assert.rejects(insert(f, "closed"), safeCode("MAINTENANCE_CLOSED"));
    assert.deepEqual(
      await f.controller.close(f.authority, shut),
      await f.controller.close(f.authority, shut),
    );
    await assert.rejects(
      f.controller.close(f.authority, {
        ...shut,
        manifestHash: "b".repeat(64),
      }),
      safeCode("IDEMPOTENCY_CONFLICT"),
    );
    assert.throws(
      () => a.assertReleaseOfflineAuthority(f.db, { ...f.authority }),
      safeCode("FORBIDDEN"),
    );
    assert.throws(
      () => a.assertReleaseOfflineAuthority({ ...f.db }, f.authority),
      safeCode("FORBIDDEN"),
    );
    assert.throws(() => f.db.withSession(), safeCode("UNAVAILABLE"));
    a.bindReleaseMaintenance(f.db, { ...config });
    a.assertReleaseOfflineAuthority(f.db, f.authority);
    await open(f);
    await insert(f, "reopened");
    assert.equal(await count(f.db), 2);
    const before = await dumpDigest(f.db);
    await assert.rejects(
      f.controller.close(f.authority, {
        ...transition((await a.maintenanceSnapshot(f.db)).revision),
        revision: f.init.revision,
      }),
      safeCode("REVISION_CONFLICT"),
    );
    assert.equal(await dumpDigest(f.db), before);
    a.bindReleaseMaintenance(f.db, {
      ...config,
      deploymentRevision: "new-deployment",
    });
    assert.throws(
      () => a.assertReleaseOfflineAuthority(f.db, f.authority),
      safeCode("FORBIDDEN"),
    );
    await assert.rejects(
      insert(f, "stale-deployment"),
      safeCode("MAINTENANCE_CLOSED"),
    );
  });
  test(`${runtime}: every prepared mutation method and mixed batch fences atomically while reads stay available`, async (t) => {
    const f = await fixture(t, runtime);
    assert.equal(
      (
        await f.db
          .prepare(
            "INSERT INTO auth_rate_limits VALUES('returning',1,1) RETURNING id",
          )
          .first()
      ).id,
      "returning",
    );
    assert.equal(
      (
        await f.db
          .prepare("UPDATE auth_rate_limits SET attempts=2 RETURNING attempts")
          .all()
      ).results[0].attempts,
      2,
    );
    assert.deepEqual(
      await f.db
        .prepare("UPDATE auth_rate_limits SET attempts=3 RETURNING attempts")
        .raw(),
      [[3]],
    );
    await close(f);
    for (const method of ["run", "all", "first", "raw"])
      await assert.rejects(
        f.db
          .prepare(
            "INSERT INTO auth_rate_limits VALUES('blocked',1,1) RETURNING id",
          )
          [method](),
        safeCode("MAINTENANCE_CLOSED"),
      );
    await assert.rejects(
      f.db.batch([
        f.db.prepare("SELECT 1"),
        f.db.prepare("DELETE FROM auth_rate_limits"),
      ]),
      safeCode("MAINTENANCE_CLOSED"),
    );
    await assert.rejects(
      f.db.exec("DELETE FROM auth_rate_limits"),
      safeCode("UNAVAILABLE"),
    );
    assert.equal(
      await f.db
        .prepare("SELECT attempts FROM auth_rate_limits")
        .first("attempts"),
      3,
    );
    assert.deepEqual(
      await f.db
        .prepare("SELECT attempts FROM auth_rate_limits")
        .raw({ columnNames: true }),
      [["attempts"], [3]],
    );
    assert.equal(
      (await f.db.prepare("PRAGMA table_info(auth_users)").all()).success,
      true,
    );
    assert.equal(await count(f.db), 1);
  });
  test(`${runtime}: original request epoch rejects old work after close and reopen`, async (t) => {
    const f = await fixture(t, runtime);
    let resume, captured;
    const ready = new Promise((resolve) => (captured = resolve));
    const paused = new Promise((resolve) => (resume = resolve));
    const pending = a.withMaintenanceEpoch(f.db, async () => {
      const prepared = f.db.prepare(
        "INSERT INTO auth_rate_limits VALUES('old-request',1,1)",
      );
      captured();
      await paused;
      await assert.rejects(
        a.withMaintenanceEpoch(f.db, () => prepared.run()),
        safeCode("MAINTENANCE_CLOSED"),
      );
      await assert.rejects(
        a.assertMaintenanceOpen(f.db),
        safeCode("MAINTENANCE_CLOSED"),
      );
    });
    await ready;
    await close(f);
    await open(f);
    await insert(f, "new-request");
    resume();
    await pending;
    assert.equal(await count(f.db), 1);
  });
  test(`${runtime}: complete backup bytes and actual independent restore issue an immutable read-only proof`, async (t) => {
    const f = await fixture(t, runtime);
    const p = await provider(t, f, runtime);
    await close(f);
    const port = await a.createReleaseBackupPreflight(
      f.db,
      f.authority,
      p.proof,
      {
        manifestHash,
        schemaHash: p.summary.schemaHash,
        backupDigest: p.summary.backupDigest,
      },
    );
    a.assertReleaseBackupPreflight(f.db, port);
    assert.throws(
      () => a.assertReleaseBackupPreflight(f.db, { checks: port.checks }),
      safeCode("FORBIDDEN"),
    );
    const before = await dumpDigest(f.db);
    await f.controller.dryRun(f.authority, p.proof);
    const checks = await port.checks({
      manifestHash,
      backupDigest: p.summary.backupDigest,
    });
    for (const check of checks)
      assert.equal(
        Object.values(
          await f.db
            .prepare(check.sql)
            .bind(...check.bindings)
            .first(),
        )[0],
        1,
      );
    assert.equal(await dumpDigest(f.db), before);
    await assert.rejects(
      port.checks({
        manifestHash: "b".repeat(64),
        backupDigest: p.summary.backupDigest,
      }),
      safeCode("FORBIDDEN"),
    );
    p.holder.bytes = Uint8Array.from(p.holder.bytes);
    p.holder.bytes[0] ^= 1;
    await assert.rejects(
      port.checks({ manifestHash, backupDigest: p.summary.backupDigest }),
      safeCode("BACKUP_INCOMPLETE"),
    );
  });
}

test("missing binding/row/schema never auto-opens; initialize closed cannot reopen incomplete identity schema", async (t) => {
  const unbound = {};
  assert.deepEqual(await a.maintenanceOpenChecks(unbound), []);
  await a.assertMaintenanceOpen(unbound);
  assert.equal(await a.withMaintenanceEpoch(unbound, async () => 42), 42);
  const f = await fixture(t, "SQLite", { noInitialize: true });
  await assert.rejects(a.maintenanceSnapshot(f.db), safeCode("UNAVAILABLE"));
  await assert.rejects(insert(f), safeCode("UNAVAILABLE"));
  await f.base.prepare("DROP TABLE account_lifecycle").run();
  await f.controller.initialize(f.authority, {
    ...f.init,
    state: "closed",
    manifestHash,
  });
  await assert.rejects(open(f), safeCode("UNAVAILABLE"));
});
test("unknown committed response rereads immutable operation; ignored singleton write rolls everything back", async (t) => {
  const f = await fixture(t);
  f.hooks.loseResponse = true;
  const shut = await close(f);
  assert.equal((await a.maintenanceSnapshot(f.db)).revision, shut.revision);
  await f.base
    .prepare(
      "CREATE TRIGGER synthetic_ignore_open BEFORE UPDATE ON release_maintenance WHEN NEW.state='open' BEGIN SELECT RAISE(IGNORE); END",
    )
    .run();
  const input = transition(shut.revision);
  await assert.rejects(
    f.controller.open(f.authority, input),
    safeCode("UNAVAILABLE"),
  );
  assert.equal(await count(f.db, "release_maintenance_operations"), 2);
  assert.equal((await a.maintenanceSnapshot(f.db)).state, "closed");
});
test("last-moment operation/receipt corruption and revision race deny writes", async (t) => {
  const f = await fixture(t);
  f.hooks.before = () =>
    f.base
      .prepare(
        "UPDATE release_maintenance SET receipt=json_set(receipt,'$.action','close')",
      )
      .run();
  await assert.rejects(insert(f), safeCode("MAINTENANCE_CLOSED"));
  assert.equal(await count(f.db), 0);
  await assert.rejects(a.maintenanceSnapshot(f.db), safeCode("UNAVAILABLE"));
  const g = await fixture(t);
  g.hooks.before = () =>
    g.base
      .prepare("UPDATE release_maintenance SET receipt_state='unknown'")
      .run();
  await assert.rejects(insert(g), safeCode("MAINTENANCE_CLOSED"));
  assert.equal(await count(g.db), 0);
});
test("open rejects unsafe alias/unknown native IDs and freezes invariants against same-batch drift", async (t) => {
  const f = await fixture(t);
  await close(f);
  await f.base
    .prepare(
      "UPDATE account_profiles SET display_username='PROVESTX' WHERE user_id=?",
    )
    .bind(F)
    .run();
  await assert.rejects(open(f), safeCode("FORBIDDEN"));
  await f.base
    .prepare(
      "UPDATE account_profiles SET display_username='Provestx' WHERE user_id=?",
    )
    .bind(F)
    .run();
  f.hooks.before = () =>
    f.base
      .prepare(
        "UPDATE account_profiles SET display_username='PROVESTX' WHERE user_id=?",
      )
      .bind(F)
      .run();
  await assert.rejects(open(f), safeCode("UNAVAILABLE"));
  assert.equal((await a.maintenanceSnapshot(f.db)).state, "closed");
  await f.base
    .prepare(
      "INSERT INTO auth_users(id,username,password_hash,role,created_at) VALUES(?,'unknown_demo','SYNTHETIC_ONLY','user',1)",
    )
    .bind(X)
    .run();
  await assert.rejects(
    a.captureSyntheticReleaseBackup(f.db, f.authority, "synthetic:ref"),
    safeCode("FORBIDDEN"),
  );
  assert.throws(
    () => a.assertReleaseSyntheticAccountScope(f.db, f.authority, [X]),
    safeCode("FORBIDDEN"),
  );
});
test("backup rejects incomplete table coverage, false scope/flags and a restore with corrupt private rows", async (t) => {
  const f = await fixture(t);
  await assert.rejects(
    provider(t, f, "SQLite", { corruptRestore: true }),
    safeCode("BACKUP_INCOMPLETE"),
  );
  const original = await a.captureSyntheticReleaseBackup(
    f.db,
    f.authority,
    "synthetic:stage5-core",
  );
  for (const mutate of [
    (value) => value.tables.pop(),
    (value) => (value.scope = "safe_metadata"),
    (value) => (value.rehearsalPassed = true),
  ]) {
    const artifact = JSON.parse(new TextDecoder().decode(original));
    mutate(artifact);
    const bytes = new TextEncoder().encode(JSON.stringify(artifact));
    await assert.rejects(
      a.prepareReleaseBackupProvider(f.db, f.authority, {
        providerId: "actual-isolated-db",
        sourceRef: "synthetic:stage5-core",
        expectedBackupDigest: await a.releaseDigest(bytes),
        readBytes: async () => bytes,
        restore: (bytes) => restoreArtifact(t, "SQLite", bytes),
      }),
      safeCode("BACKUP_INCOMPLETE"),
    );
  }
});
test("backup registration and checks reject schema drift and restored DB corruption without writing", async (t) => {
  const f = await fixture(t);
  const p = await provider(t, f);
  await close(f);
  await f.base
    .prepare("CREATE TABLE synthetic_added(id TEXT PRIMARY KEY)")
    .run();
  const before = await dumpDigest(f.db);
  await assert.rejects(
    a.createReleaseBackupPreflight(f.db, f.authority, p.proof, {
      manifestHash,
      schemaHash: p.summary.schemaHash,
      backupDigest: p.summary.backupDigest,
    }),
    safeCode("BACKUP_INCOMPLETE"),
  );
  assert.equal(await dumpDigest(f.db), before);
  assert.equal(await count(f.db, "release_backup_evidence"), 0);
});
