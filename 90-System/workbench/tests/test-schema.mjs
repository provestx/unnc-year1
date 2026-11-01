import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { Miniflare, NoOpLog } from "miniflare";
import {
  createTestSchema,
  TEST_SCHEMA_VERSION,
} from "./fixtures/test-schema.mjs";
import { personalMaterialsSchemaPlan } from "../scripts/personal-materials-schema-plan.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";
import {
  personalCatalogHash,
  personalSchemaProfiles,
} from "../scripts/personal-materials-transform.mjs";

const catalog = (db) =>
  db
    .prepare(
      "SELECT name,type,sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name",
    )
    .all();
const table = (db, name) =>
  db
    .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?")
    .get(name);
const catalogAt0013 = (rows) =>
  rows.filter(
    (row) =>
      !row.name.startsWith("private_learning_review_preference") &&
      row.name !== "task_manual_material_links",
  );
test("0014 adds only preference tables and immutable receipt triggers without changing existing data", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys=ON");
    db.exec(createTestSchema({ profile: "before-0014" }).sql);
    db.prepare(
      "INSERT INTO workbench_snapshot VALUES('synthetic','retained')",
    ).run();
    const before = catalog(db);
    db.exec(stage3SchemaPlan("0014-review-preferences.sql").sql);
    const after = catalog(db);
    assert.deepEqual(
      after.filter((entry) => before.some((old) => old.name === entry.name)),
      before,
    );
    assert.deepEqual(
      after
        .filter((entry) => !before.some((old) => old.name === entry.name))
        .map(({ name, type }) => ({ name, type })),
      [
        { name: "private_learning_review_preference_ops", type: "table" },
        {
          name: "private_learning_review_preference_ops_no_delete",
          type: "trigger",
        },
        {
          name: "private_learning_review_preference_ops_no_replace",
          type: "trigger",
        },
        {
          name: "private_learning_review_preference_ops_no_update",
          type: "trigger",
        },
        { name: "private_learning_review_preferences", type: "table" },
      ],
    );
    assert.equal(
      db
        .prepare("SELECT payload FROM workbench_snapshot WHERE id='synthetic'")
        .get().payload,
      "retained",
    );
    assert.equal(
      db
        .prepare(
          "SELECT count(*) AS n FROM private_learning_review_preferences",
        )
        .get().n,
      0,
    );
    assert.equal(
      db
        .prepare(
          "SELECT count(*) AS n FROM private_learning_review_preference_ops",
        )
        .get().n,
      0,
    );
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    db.close();
  }
});
test("current disposable schema matches the application's pinned complete contract and every migration is accounted for", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys=ON");
    const plan = createTestSchema();
    db.exec(plan.sql);
    assert.equal(plan.version, TEST_SCHEMA_VERSION);
    assert.equal(
      personalCatalogHash(catalogAt0013(catalog(db))),
      personalSchemaProfiles().afterCatalogHash,
    );
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    assert.equal(
      db.prepare("PRAGMA integrity_check").get().integrity_check,
      "ok",
    );
    const expectedFiles = fs
      .readdirSync(new URL("../cloud/migrations/", import.meta.url))
      .filter(
        (name) => /^\d{4}-.*\.sql$/.test(name) && !name.startsWith("0001-"),
      );
    assert.deepEqual(
      plan.files
        .slice(1)
        .map((name) => name.replace(/^migrations\//, ""))
        .sort(),
      expectedFiles.sort(),
      "A new migration must be added once to the shared versioned plan",
    );
    for (const name of [
      "material_display_names",
      "material_name_operations",
      "ai_daily_usage",
      "private_learning_sessions",
      "release_maintenance",
      "private_learning_review_preferences",
      "private_learning_review_preference_ops",
      "task_manual_material_links",
    ])
      assert.ok(table(db, name), name);
    assert.throws(
      () =>
        db
          .prepare(
            "INSERT INTO material_display_names VALUES('missing','missing','name','revision','now')",
          )
          .run(),
      /FOREIGN KEY/,
    );
  } finally {
    db.close();
  }
});
test("before-0015 retains the previous schema while current creates the manual links table", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const before = createTestSchema({ profile: "before-0015" });
    assert.equal(before.version, "0014");
    assert.equal(
      before.files.some((name) => name.startsWith("0015-")),
      false,
    );
    db.exec(before.sql);
    assert.equal(table(db, "task_manual_material_links"), undefined);
    db.exec(stage3SchemaPlan("0015-task-manual-material.sql").sql);
    assert.ok(table(db, "task_manual_material_links"));
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    db.close();
  }
});
test("before-0013 is frozen and upgrades to the same current catalog without losing rows", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys=ON");
    const old = createTestSchema({ profile: "before-0013" });
    db.exec(old.sql);
    assert.equal(table(db, "material_display_names"), undefined);
    assert.ok(!old.files.some((name) => name.startsWith("0013-")));
    assert.equal(
      personalCatalogHash(catalog(db)),
      personalSchemaProfiles().beforeCatalogHash,
    );
    db.prepare(
      "INSERT INTO workbench_snapshot VALUES('synthetic','retained')",
    ).run();
    const payload = JSON.stringify({
      version: {
        materialVersionId: "synthetic-version",
        materialId: "synthetic-series",
        courseId: "synthetic-course",
        serverSha256: "a".repeat(64),
        revision: "v1",
      },
    });
    db.prepare(
      `INSERT INTO course_catalog VALUES('synthetic-course','{"courseId":"synthetic-course","academicYear":"2026-2027"}')`,
    ).run();
    db.prepare(
      "INSERT INTO material_versions VALUES('synthetic-version','synthetic-series','synthetic-course',?,'v1',?)",
    ).run("a".repeat(64), payload);
    db.exec("BEGIN");
    db.exec(personalMaterialsSchemaPlan().sql);
    db.exec("COMMIT");
    assert.equal(
      db
        .prepare("SELECT payload FROM workbench_snapshot WHERE id='synthetic'")
        .get().payload,
      "retained",
    );
    assert.equal(
      db
        .prepare(
          "SELECT payload FROM material_versions WHERE version_id='synthetic-version'",
        )
        .get().payload,
      payload,
    );
    assert.equal(
      personalCatalogHash(catalog(db)),
      personalSchemaProfiles().afterCatalogHash,
    );
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    db.close();
  }
});
test("same current plan initializes disposable D1 including trigger bodies and rejects unknown profiles", async (t) => {
  assert.throws(() => createTestSchema({ profile: "latest-ish" }), /Unknown/);
  const mf = new Miniflare({
    modules: true,
    script: 'export default {fetch(){return new Response("local")}}',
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
  const db = await mf.getD1Database("DB");
  await db.batch(createTestSchema().statements.map((sql) => db.prepare(sql)));
  const rows = (
    await db
      .prepare(
        "SELECT name,type,sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name",
      )
      .all()
  ).results;
  assert.equal(
    personalCatalogHash(catalogAt0013(rows)),
    personalSchemaProfiles().afterCatalogHash,
  );
  assert.deepEqual(
    (await db.prepare("PRAGMA foreign_key_check").all()).results,
    [],
  );
});
