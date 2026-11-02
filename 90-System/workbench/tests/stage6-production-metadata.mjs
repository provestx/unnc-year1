// New scoped group: actual local D1, fixed metadata SELECTs, no live connection.
import { test, after } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { sqliteD1 } from "./stage2-intake-storage-helper.mjs";
import { createTestSchema } from "./fixtures/test-schema.mjs";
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
import { personalSchemaProfiles } from "../scripts/personal-materials-transform.mjs";
import { reviewedMigrationJournalDefinitions } from "../scripts/production-migration-ledger.mjs";
import { stage2SchemaPlan } from "../scripts/stage2-schema-plan.mjs";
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
  assert.equal(first.needsPersonalMigration, true);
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
  assert.equal(result.needsPersonalMigration, true);
  assert.equal(result.schema.phase, "prepared");
  assert.equal(result.counts.ai_daily_usage, null);
  assert.equal(result.counts.material_personal_schema, null);
  assert.equal(result.counts.workbench_migration_journal, null);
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

// These fingerprints are pinned by personal-materials-transform, generated
// offline from repository DDL, and never replaced with a D1 observation.
const reviewedProfiles = personalSchemaProfiles().metadata;
for (const profile of reviewedProfiles)
  test(`actual D1 matches fixed ${profile.profileId} catalog and structure hashes`, async (t) => {
    const f = await productionMetadataFixture(t, api, {
      profile: profile.profileId,
    });
    assert.deepEqual(f.expected.schemaRegistry, [profile]);
    assert.equal(f.schema.catalogHash, profile.catalogHash);
    assert.equal(f.schema.structureHash, profile.structureHash);
    assert.deepEqual(f.schema.tables, profile.tables);
    const before = await f.applicationDigest();
    const result = await inspect(f);
    assert.equal(await f.applicationDigest(), before);
    assert.equal(result.schemaProfileId, profile.profileId);
    assert.equal(result.schema.phase, profile.phase);
    assert.equal(result.needsMigration, profile.phase === "legacy");
    assert.equal(result.needsPersonalMigration, profile.phase !== "personal");
    assert.equal(
      result.counts.workbench_migration_journal,
      profile.journal ? 0 : null,
    );
    assert.equal(
      result.counts.material_personal_schema,
      profile.phase === "personal" ? 1 : null,
    );
    assert.equal(result.diagnosticOnly, true);
    assert.equal(result.releaseReady, false);
    privateFree(result);
    assert.ok(f.trace.every((entry) => /^SELECT\b/.test(entry.sql.trim())));
    assert.ok(
      f.trace.every(
        (entry) =>
          !/SELECT\s+(?:\*|password_hash|payload|token_hash|receipt)/i.test(
            entry.sql,
          ),
      ),
    );
  });

test("actual D1 personal schema cannot use old profiles or a fabricated phase/table expectation", async (t) => {
  const f = await productionMetadataFixture(t, api, { profile: "personal-v1" });
  await assert.rejects(
    api.inspectProductionMetadata(f.port, {
      ...f.expected,
      schemaRegistry: reviewedProfiles.filter((profile) =>
        ["legacy", "prepared", "daily"].includes(profile.phase),
      ),
    }),
    code("SCHEMA_UNREVIEWED"),
  );
  for (const changed of [
    { phase: "prepared" },
    { phase: "daily" },
    { journal: true },
    { tables: [...f.fixedProfile.tables, f.fixedProfile.tables[0]] },
    {
      tables: f.fixedProfile.tables.filter((name) => name !== "ai_daily_usage"),
    },
  ]) {
    const reads = f.trace.length;
    await assert.rejects(
      api.inspectProductionMetadata(f.port, {
        ...f.expected,
        schemaRegistry: [{ ...f.fixedProfile, ...changed }],
      }),
      code("INVALID_INPUT"),
    );
    assert.equal(f.trace.length, reads);
  }
});

test("actual D1 requires the complete optional journal and refuses unexpected triggers/tables", async (t) => {
  const f = await productionMetadataFixture(t, api, {
    profile: "personal-v1-journal",
  });
  for (const definition of reviewedMigrationJournalDefinitions().filter(
    (item) => item.type === "trigger",
  )) {
    await f.db.prepare(`DROP TRIGGER "${definition.name}"`).run();
    await assert.rejects(inspect(f), code("SCHEMA_UNREVIEWED"));
    await assert.rejects(
      api.readProductionSchemaMetadata(f.port),
      code("SCHEMA_UNREVIEWED"),
    );
    await f.db.prepare(definition.sql).run();
  }
  for (const [create, drop] of [
    [
      "CREATE TRIGGER unexpected_personal_trigger AFTER INSERT ON material_personal_schema BEGIN SELECT 1; END",
      "DROP TRIGGER unexpected_personal_trigger",
    ],
    [
      "CREATE TRIGGER unexpected_journal_trigger AFTER INSERT ON workbench_migration_journal BEGIN SELECT 1; END",
      "DROP TRIGGER unexpected_journal_trigger",
    ],
    [
      "CREATE TABLE unexpected_personal_table(id TEXT PRIMARY KEY)",
      "DROP TABLE unexpected_personal_table",
    ],
  ]) {
    await f.db.prepare(create).run();
    await assert.rejects(inspect(f), code("SCHEMA_UNREVIEWED"));
    await f.db.prepare(drop).run();
  }
  assert.equal((await inspect(f)).schemaProfileId, "personal-v1-journal");
  await f.db.prepare("DROP TABLE workbench_migration_journal").run();
  await f.db.prepare("CREATE TABLE workbench_migration_journal(id TEXT)").run();
  await assert.rejects(inspect(f), code("SCHEMA_UNREVIEWED"));
});

test("actual D1 rejects partial personal tables and personal tables without 0012", async (t) => {
  const f = await productionMetadataFixture(t, api, { profile: "personal-v1" });
  const definition = await f.db
    .prepare(
      "SELECT sql FROM sqlite_schema WHERE name='material_name_operations'",
    )
    .first("sql");
  await f.db.prepare("DROP TABLE material_name_operations").run();
  await assert.rejects(inspect(f), code("SCHEMA_UNREVIEWED"));
  await f.db.prepare(definition).run();
  await f.db.prepare("DROP TABLE ai_daily_usage").run();
  await assert.rejects(inspect(f), code("SCHEMA_UNREVIEWED"));
});

test("actual D1 personal fingerprint rejects restored legacy UNIQUE and column/FK/index drift", async (t) => {
  const f = await productionMetadataFixture(t, api, { profile: "personal-v1" });
  const originalNames = await f.db
    .prepare(
      "SELECT sql FROM sqlite_schema WHERE name='material_display_names'",
    )
    .first("sql");
  for (const [create, drop] of [
    [
      "CREATE UNIQUE INDEX restored_legacy_material_unique ON material_versions(course_id,server_hash)",
      "DROP INDEX restored_legacy_material_unique",
    ],
    [
      "CREATE INDEX unexpected_personal_index ON material_display_names(display_name)",
      "DROP INDEX unexpected_personal_index",
    ],
  ]) {
    await f.db.prepare(create).run();
    await assert.rejects(inspect(f), code("SCHEMA_UNREVIEWED"));
    await f.db.prepare(drop).run();
    assert.equal((await inspect(f)).schemaProfileId, "personal-v1");
  }
  await f.db
    .prepare(
      "ALTER TABLE material_display_names ADD COLUMN unexpected_column TEXT",
    )
    .run();
  await assert.rejects(inspect(f), code("SCHEMA_UNREVIEWED"));
  await f.db.prepare("DROP TABLE material_display_names").run();
  await f.db.prepare(originalNames).run();
  assert.equal((await inspect(f)).schemaProfileId, "personal-v1");
  await f.db.prepare("DROP TABLE material_display_names").run();
  await f.db
    .prepare(
      originalNames.replace(
        "REFERENCES auth_users(id)",
        "REFERENCES course_catalog(course_id)",
      ),
    )
    .run();
  await assert.rejects(inspect(f), code("SCHEMA_UNREVIEWED"));
  await f.db.prepare("DROP TABLE material_display_names").run();
  await f.db.prepare(originalNames).run();
  assert.equal((await inspect(f)).schemaProfileId, "personal-v1");
  const legacyVersions = stage2SchemaPlan()
    .flatMap((step) =>
      step.sql
        .replace(/--[^\n]*/g, "")
        .split(";")
        .map((sql) => sql.trim()),
    )
    .find((sql) => /^CREATE TABLE IF NOT EXISTS material_versions\b/.test(sql));
  assert.ok(legacyVersions.includes("UNIQUE(course_id,server_hash)"));
  await f.db.prepare("DROP TABLE material_versions").run();
  await f.db.prepare(legacyVersions).run();
  const schema = await api.readProductionSchemaMetadata(f.port);
  assert.equal(schema.phase, "personal");
  assert.notEqual(schema.catalogHash, f.fixedProfile.catalogHash);
  assert.notEqual(schema.structureHash, f.fixedProfile.structureHash);
  await assert.rejects(inspect(f), code("SCHEMA_UNREVIEWED"));
});

test("metadata recognizes explicitly declared course preference tables without widening older profiles", async (t) => {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(createTestSchema({ profile: "before-0014" }).sql);
  sql.exec(
    fs.readFileSync(
      path.join(
        app,
        "cloud/migrations/stage3-drafts/private-course-preferences.sql",
      ),
      "utf8",
    ),
  );
  sql
    .prepare(
      "INSERT INTO auth_users(id,username,password_hash,role,created_at) VALUES(?,'ProVest','synthetic','user',1)",
    )
    .run(FORMER);
  sql
    .prepare(
      "INSERT INTO auth_users(id,username,password_hash,role,created_at) VALUES(?,'DestinyRR','synthetic','user',1)",
    )
    .run(DESTINY);
  const binding = {
    sourceRevision: "a".repeat(40),
    resourceRef: "synthetic:course-metadata",
  };
  const port = api.createProductionMetadataReadPort(sqliteD1(sql), binding);
  const schema = await api.readProductionSchemaMetadata(port);
  assert(schema.tables.includes("private_course_preferences"));
  assert(schema.tables.includes("private_course_preference_receipts"));
  const candidate = {
    profileId: "synthetic-course-preferences",
    phase: "personal",
    catalogHash: schema.catalogHash,
    structureHash: schema.structureHash,
    tables: schema.tables,
    coursePreferences: true,
  };
  const expected = {
    ...binding,
    identityEvidenceRef: "synthetic:test",
    expectedNativeIds: { formerProvestId: FORMER, destinyId: DESTINY },
    schemaRegistry: [candidate],
  };
  const result = await api.inspectProductionMetadata(port, expected);
  assert.equal(result.schemaProfileId, candidate.profileId);
  assert.equal(result.counts.private_course_preferences, 0);
  assert.equal(result.counts.private_course_preference_receipts, 0);
  await assert.rejects(
    api.inspectProductionMetadata(port, {
      ...expected,
      schemaRegistry: [{ ...candidate, coursePreferences: false }],
    }),
    code("INVALID_INPUT"),
  );
});
