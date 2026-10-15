// New scoped group: actual local D1, fixed metadata SELECTs, no live connection.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import {
  productionMetadataFixture,
  FORMER,
  DESTINY,
  OTHER,
  PRIVATE,
} from "./fixtures/stage6-production-metadata.mjs";
const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-stage6-metadata-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents: 'export * from "./cloud/release/production-metadata.ts";',
    resolveDir: app,
    loader: "ts",
  },
  outfile: path.join(temp, "inspector.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const api = await import(pathToFileURL(path.join(temp, "inspector.mjs")));
const code = (expected) => (error) =>
  error instanceof api.ProductionMetadataError &&
  error.code === expected &&
  !error.message.includes(PRIVATE);
const inspect = (f) => api.inspectProductionMetadata(f.port, f.expected);
function privateFree(value) {
  const text = JSON.stringify(value);
  for (const marker of [
    PRIVATE,
    "a".repeat(64),
    "'user'",
    "CREATE TABLE",
    "SELECT payload",
  ])
    assert.equal(text.includes(marker), false);
  assert.equal(text.includes('"sql":'), false);
  assert.equal(text.includes('"dflt_value":'), false);
}

test("actual D1 legacy schema: null proposal counts and unchanged proof when private values change", async (t) => {
  const f = await productionMetadataFixture(t, api);
  const first = await inspect(f);
  assert.equal(first.diagnosticOnly, true);
  assert.equal(first.releaseReady, false);
  assert.equal(first.needsMigration, true);
  assert.equal(first.counts.account_profiles, null);
  assert.equal(first.counts.release_backup_evidence, null);
  assert.equal(first.ownerAssessment, "owner-tables-absent-requires-migration");
  assert.equal(first.counts.workbench_snapshot, 1);
  assert.equal(first.counts.auth_sessions, 1);
  assert.deepEqual(
    first.candidates.map((row) => row.id).sort(),
    [FORMER, DESTINY].sort(),
  );
  assert.equal(first.candidates[0].username, "DestinyRR");
  privateFree(first);
  await f.db.batch([
    f.db
      .prepare("UPDATE auth_users SET password_hash=?")
      .bind(PRIVATE + "_CHANGED"),
    f.db
      .prepare("UPDATE workbench_snapshot SET payload=?")
      .bind(PRIVATE + "_CHANGED"),
    f.db
      .prepare("UPDATE user_workbench_snapshots SET payload=?")
      .bind(JSON.stringify({ private: PRIVATE + "_CHANGED" })),
    f.db.prepare("UPDATE auth_sessions SET token_hash=?").bind("b".repeat(64)),
  ]);
  const second = await inspect(f);
  assert.equal(second.metadataHash, first.metadataHash);
  for (const entry of f.trace)
    assert.ok(api.productionMetadataSqlWhitelist().includes(entry.sql));
  assert.ok(f.trace.every((entry) => /^SELECT\b/.test(entry.sql.trim())));
});

test("actual D1 prepared schema: complete columns/index/FK metadata remains diagnostic and hides defaults/DDL", async (t) => {
  const f = await productionMetadataFixture(t, api, { prepared: true });
  const before = await f.applicationDigest();
  const result = await inspect(f);
  const afterChanges = await f.applicationDigest();
  assert.equal(afterChanges, before);
  assert.equal(result.needsMigration, false);
  assert.deepEqual(result.missingProposalTables, []);
  assert.equal(result.ownerAssessment, "requires-separate-owner-review");
  const users = result.schema.tableMetadata.find(
    (row) => row.name === "auth_users",
  );
  assert.equal(users.columns.length, 6);
  assert.ok(
    users.indexes.some(
      (index) =>
        index.is_unique === 1 &&
        index.columns.some(
          (column) => column.name === "username" && column.coll === "NOCASE",
        ),
    ),
  );
  assert.ok(
    result.schema.tableMetadata
      .find((row) => row.name === "auth_sessions")
      .foreignKeys.some(
        (key) =>
          key.referenced_table === "auth_users" &&
          key.source_column === "user_id",
      ),
  );
  assert.match(
    users.columns.find((column) => column.name === "role").defaultHash,
    /^[a-f0-9]{64}$/,
  );
  assert.equal(result.releaseReady, false);
  privateFree(result);
});

test("actual D1 refuses partial proposals, extra auth columns and unreviewed schema fingerprints", async (t) => {
  const f = await productionMetadataFixture(t, api);
  await f.db
    .prepare(
      "CREATE TABLE account_profiles(user_id TEXT PRIMARY KEY,display_username TEXT NOT NULL)",
    )
    .run();
  await assert.rejects(inspect(f), code("SCHEMA_UNREVIEWED"));
  await f.db.prepare("DROP TABLE account_profiles").run();
  await f.db
    .prepare(
      "CREATE TRIGGER sqliteX_metadata AFTER INSERT ON auth_users BEGIN SELECT 1; END",
    )
    .run();
  await assert.rejects(inspect(f), code("SCHEMA_UNREVIEWED"));
  await f.db.prepare("DROP TRIGGER sqliteX_metadata").run();
  await assert.rejects(
    api.inspectProductionMetadata(f.port, {
      ...f.expected,
      schemaRegistry: [
        { ...f.expected.schemaRegistry[0], catalogHash: "f".repeat(64) },
      ],
    }),
    code("SCHEMA_UNREVIEWED"),
  );
  await f.db
    .prepare(
      "ALTER TABLE auth_users ADD COLUMN unexpected_display TEXT DEFAULT 'SYNTHETIC_DDL_PRIVATE_DEFAULT'",
    )
    .run();
  await assert.rejects(inspect(f), code("SCHEMA_UNREVIEWED"));
  assert.ok(
    f.trace.every(
      (entry) =>
        !/SELECT\s+(?:\*|password_hash|payload|token_hash)/i.test(entry.sql),
    ),
  );
});

test("actual D1 refuses name ambiguity, missing/non-UUID candidates and ID evidence mismatch", async (t) => {
  const f = await productionMetadataFixture(t, api);
  await f.db
    .prepare(
      "INSERT INTO auth_users(id,username,password_hash,role,created_at) VALUES(?,'provestx',?,'user',1)",
    )
    .bind(OTHER, PRIVATE)
    .run();
  await assert.rejects(inspect(f), code("IDENTITY_CONFLICT"));
  await f.db.prepare("DELETE FROM auth_users WHERE id=?").bind(OTHER).run();
  await assert.rejects(
    api.inspectProductionMetadata(f.port, {
      ...f.expected,
      expectedNativeIds: {
        ...f.expected.expectedNativeIds,
        formerProvestId: OTHER,
      },
    }),
    code("IDENTITY_CONFLICT"),
  );
  await f.db
    .prepare("UPDATE auth_users SET username='missing_destiny' WHERE id=?")
    .bind(DESTINY)
    .run();
  await assert.rejects(inspect(f), code("IDENTITY_CONFLICT"));
  await f.db
    .prepare(
      "UPDATE auth_users SET username='DestinyRR',id='non-uuid' WHERE id=?",
    )
    .bind(DESTINY)
    .run();
  await assert.rejects(inspect(f), code("IDENTITY_CONFLICT"));
});

test("actual D1 port rejects clones/injected SQL, malformed count, private errors and mid-read DDL drift", async (t) => {
  const f = await productionMetadataFixture(t, api);
  await assert.rejects(
    api.inspectProductionMetadata({ ...f.port }, f.expected),
    code("FORBIDDEN"),
  );
  const initialReads = f.trace.length;
  await assert.rejects(
    api.inspectProductionMetadata(f.port, {
      ...f.expected,
      sql: "SELECT payload FROM workbench_snapshot",
    }),
    code("INVALID_INPUT"),
  );
  await assert.rejects(
    api.inspectProductionMetadata(f.port, {
      ...f.expected,
      resourceRef: "synthetic:other-db",
    }),
    code("FORBIDDEN"),
  );
  assert.equal(f.trace.length, initialReads);
  f.hooks.transform = (sql, result) =>
    sql.includes('COUNT(*) AS n FROM "auth_users"')
      ? { ...result, results: [{ n: "2" }] }
      : result;
  await assert.rejects(inspect(f), code("READ_UNCONFIRMED"));
  f.hooks.transform = null;
  f.hooks.beforeRead = () => {
    throw Error(PRIVATE + " PRIVATE DATABASE ERROR");
  };
  await assert.rejects(inspect(f), code("READ_UNCONFIRMED"));
  let count = 0;
  f.hooks.beforeRead = async (sql) => {
    if (sql.includes("FROM sqlite_schema") && ++count === 2)
      await f.db
        .prepare("CREATE INDEX synthetic_drift_index ON auth_users(created_at)")
        .run();
  };
  await assert.rejects(inspect(f), code("SCHEMA_DRIFT"));
});
