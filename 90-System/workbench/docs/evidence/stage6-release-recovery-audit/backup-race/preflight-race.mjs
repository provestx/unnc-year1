// Only disposable synthetic databases and in-memory backup bytes; no live data.
const cleanup = []; const after = (fn) => cleanup.push(fn);
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const requireDeps = createRequire("/workspace/release-recovery-audit/90-System/workbench/package.json"); const {Miniflare,NoOpLog} = requireDeps("miniflare");
import { sqliteDriver } from "/workspace/release-recovery-audit/90-System/workbench/tests/fixtures/stage2-runtime-fixture.mjs";
import { stage2SchemaPlan } from "/workspace/release-recovery-audit/90-System/workbench/scripts/stage2-schema-plan.mjs";
import { stage3SchemaPlan } from "/workspace/release-recovery-audit/90-System/workbench/scripts/stage3-schema-plan.mjs";
const app = "/workspace/release-recovery-audit/90-System/workbench";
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
  const hooks = { before: null, after: null, loseResponse: false, batchCalls: 0 };
  const db = {
    prepare: base.prepare.bind(base),
    async batch(statements) {
      hooks.batchCalls++;
      const before = hooks.before;
      hooks.before = null;
      if (before) await before();
      const result = await base.batch(statements);
      const postRead = hooks.after; hooks.after = null;
      if (postRead) await postRead();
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


const t = {after: (fn) => cleanup.push(fn)};
try {
  const f = await fixture(t, "SQLite");
  const p = await provider(t, f, "SQLite");
  const scenario = process.argv[2] || "open-start";
  if (scenario === "closed-aba") await close(f);
  const initialRevision = (await a.maintenanceSnapshot(f.db)).revision;
  f.hooks.after = async () => {
    if (scenario === "closed-aba") await open(f);
    await insert(f, "synthetic-concurrent-row");
    await close(f);
  };
  const port = await a.createReleaseBackupPreflight(f.db, f.authority, p.proof, {
    manifestHash, schemaHash:p.summary.schemaHash, backupDigest:p.summary.backupDigest,
  });
  const evidenceCount = await count(f.db, "release_backup_evidence");
  const sourceCount = await count(f.db);
  const artifact = JSON.parse(new TextDecoder().decode(p.holder.bytes));
  const artifactCount = artifact.tables.find(row=>row.name==="auth_rate_limits").rows.length;
  const proofChecks = await port.checks({manifestHash, backupDigest:p.summary.backupDigest});
  assert.equal(sourceCount, 1);
  assert.equal(artifactCount, 0);
  assert.equal(evidenceCount, 1);
  for (const check of proofChecks) {
    const row = await f.db.prepare(check.sql).bind(...check.bindings).first();
    assert.equal(Object.values(row)[0], 1);
  }
  console.log(JSON.stringify({scenario, initialRevision, finalRevision:(await a.maintenanceSnapshot(f.db)).revision, sourceCount, artifactCount, evidenceCount, proofCheckCount:proofChecks.length, maintenanceState:(await a.maintenanceSnapshot(f.db)).state, observed:"stale-backup-preflight-accepted"}));
} finally {
  for (const fn of cleanup.reverse()) await fn();
}
