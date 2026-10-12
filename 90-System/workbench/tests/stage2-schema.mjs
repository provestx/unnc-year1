// Isolated DDL-draft verification: in-memory SQLite and synthetic rows only.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import {
  stage2SchemaPlan,
  inspectStage2DraftCatalog,
} from "../scripts/stage2-schema-plan.mjs";

const alice = "11111111-1111-4111-8111-111111111111";
const bob = "22222222-2222-4222-8222-222222222222";
const course = "33333333-3333-4333-8333-333333333333";
function fixture(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec("PRAGMA foreign_keys=ON");
  for (const file of [
    "schema.sql",
    "migrations/0002-isolated-account-preview.sql",
    "migrations/0003-owner-task-content.sql",
    "migrations/0004-student-email.sql",
    "migrations/0005-password-reset.sql",
  ])
    db.exec(
      fs.readFileSync(new URL("../cloud/" + file, import.meta.url), "utf8"),
    );
  for (const [id, name] of [
    [alice, "alice_demo"],
    [bob, "bob_demo"],
  ]) {
    db.prepare("INSERT INTO auth_users VALUES(?,?,?,'user',1,?)").run(
      id,
      name,
      "SYNTHETIC_HASH",
      name + "@example.invalid",
    );
    db.prepare("INSERT INTO user_workbench_snapshots VALUES(?,?)").run(
      id,
      JSON.stringify({ marker: "SYNTHETIC_" + name }),
    );
  }
  db.prepare("INSERT INTO workbench_snapshot VALUES('personal',?)").run(
    JSON.stringify({ marker: "SYNTHETIC_LEGACY_UNCHANGED" }),
  );
  db.prepare(
    "INSERT INTO cloud_sessions VALUES('synthetic-old','personal','before','before','draft',?)",
  ).run(JSON.stringify({ answer: "SYNTHETIC_PRIVATE_ANSWER" }));
  db.prepare(
    "INSERT INTO auth_sessions VALUES('synthetic-token',?,'user',1,2,3)",
  ).run(alice);
  const oldNames = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
    .all()
    .map((r) => r.name);
  const oldSnapshot = () =>
    oldNames.map((name) => ({
      name,
      ddl: db.prepare("SELECT sql FROM sqlite_master WHERE name=?").get(name)
        .sql,
      columns: db.prepare(`PRAGMA table_info("${name}")`).all(),
      rows: db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all(),
    }));
  return { db, oldNames, oldSnapshot };
}
function apply(db) {
  const catalog = () =>
    db.prepare("SELECT name,type,sql FROM sqlite_master").all();
  inspectStage2DraftCatalog(catalog());
  db.exec("BEGIN");
  try {
    for (const step of stage2SchemaPlan()) db.exec(step.sql);
    inspectStage2DraftCatalog(catalog(), { requireAll: true });
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
function seedMaterial(
  db,
  {
    version = "synthetic-version",
    owner = alice,
    receipt = "synthetic-receipt",
    original = "synthetic-original",
    hash = "a".repeat(64),
  } = {},
) {
  db.prepare(
    "INSERT OR IGNORE INTO course_catalog VALUES(?,'2026-2027','semester_1','Synthetic course','SYN','c1')",
  ).run(course);
  db.prepare(
    "INSERT INTO material_versions VALUES(?,?,?, ?,NULL,100,'application/pdf',2,'v1')",
  ).run(version, "synthetic-series", course, hash);
  db.prepare("INSERT INTO material_originals VALUES(?,?,?,?)").run(
    original,
    owner,
    hash,
    "synthetic-private-key",
  );
  db.prepare(
    "INSERT INTO material_upload_receipts VALUES(?,?,?,?,?,100,'verified',?,'committed',NULL)",
  ).run(receipt, "synthetic-intake", owner, original, hash, version);
}

test("draft migrations are additive/replayable and preserve every old row and column", (t) => {
  const { db, oldNames, oldSnapshot } = fixture(t);
  const before = oldSnapshot();
  apply(db);
  assert.deepEqual(oldSnapshot(), before);
  const newNames = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
    .all()
    .map((r) => r.name)
    .filter((n) => !oldNames.includes(n));
  assert.equal(newNames.length, 19);
  for (const name of newNames)
    assert.equal(
      db.prepare(`SELECT count(*) total FROM "${name}"`).get().total,
      0,
    );
  const schema = db
    .prepare("SELECT name,sql FROM sqlite_master ORDER BY name")
    .all();
  apply(db);
  assert.deepEqual(
    db.prepare("SELECT name,sql FROM sqlite_master ORDER BY name").all(),
    schema,
  );
  assert.deepEqual(oldSnapshot(), before);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
});
test("schema failure rolls back all earlier draft objects", (t) => {
  const { db, oldSnapshot } = fixture(t);
  const before = oldSnapshot();
  db.exec("BEGIN");
  assert.throws(() => {
    db.exec(stage2SchemaPlan()[0].sql);
    db.exec(
      "CREATE TABLE synthetic_invalid (x REFERENCES missing_table(x), CHECK())",
    );
  });
  db.exec("ROLLBACK");
  assert.equal(
    db
      .prepare("SELECT name FROM sqlite_master WHERE name='account_profiles'")
      .get(),
    undefined,
  );
  assert.deepEqual(oldSnapshot(), before);
});
test("owner singleton, display constraints and foreign keys reject invalid assignments", (t) => {
  const { db } = fixture(t);
  apply(db);
  db.prepare("INSERT INTO platform_owner VALUES(1,?,'g1')").run(alice);
  assert.throws(() =>
    db.prepare("INSERT INTO platform_owner VALUES(1,?,'g2')").run(bob),
  );
  assert.throws(() =>
    db.prepare("INSERT INTO platform_owner VALUES(2,?,'g2')").run(bob),
  );
  assert.throws(() =>
    db.exec("INSERT INTO account_profiles VALUES('missing','Valid_1','p1')"),
  );
  assert.throws(() =>
    db
      .prepare("INSERT INTO account_profiles VALUES(?,?,'p1')")
      .run(alice, "四个中文用户名"),
  );
  db.prepare("INSERT INTO account_profiles VALUES(?,'Alice_1','p1')").run(
    alice,
  );
  assert.equal(
    db.prepare("SELECT display_username FROM account_profiles").get()
      .display_username,
    "Alice_1",
  );
  assert.throws(() =>
    db
      .prepare("INSERT INTO account_profiles VALUES(?,'alice_1','p2')")
      .run(bob),
  );
  assert.equal(
    db.prepare("SELECT role FROM auth_users WHERE id=?").get(alice).role,
    "user",
  );
  assert.equal(
    db.prepare("SELECT count(*) n FROM account_capability_grants").get().n,
    0,
  );
});
test("conflicting draft schema is rejected before any other Stage 2 DDL", (t) => {
  const { db, oldSnapshot } = fixture(t);
  const before = oldSnapshot();
  db.exec("CREATE TABLE account_profiles (id TEXT PRIMARY KEY)");
  assert.throws(
    () => apply(db),
    /Incompatible Stage 2 draft object: account_profiles/,
  );
  assert.equal(
    db
      .prepare("SELECT name FROM sqlite_master WHERE name='platform_owner'")
      .get(),
    undefined,
  );
  assert.deepEqual(oldSnapshot(), before);
});
test("version dedup is course+server hash and invalid academic years are rejected", (t) => {
  const { db } = fixture(t);
  apply(db);
  assert.throws(() =>
    db
      .prepare(
        "INSERT INTO course_catalog VALUES(?,'2026-2028','semester_1','Synthetic','SYN','c1')",
      )
      .run(course),
  );
  seedMaterial(db);
  assert.throws(() =>
    db
      .prepare(
        "INSERT INTO material_versions VALUES('another','series',?, ?,NULL,100,'application/pdf',2,'v1')",
      )
      .run(course, "a".repeat(64)),
  );
  assert.throws(() =>
    db
      .prepare(
        "INSERT INTO material_versions VALUES('another','series',?, ?,NULL,100,'application/pdf',2,'v1')",
      )
      .run(course, "FAKE_HASH"),
  );
});
test("receipt cannot bind another owner's private original or become half committed", (t) => {
  const { db } = fixture(t);
  apply(db);
  seedMaterial(db);
  assert.throws(() =>
    db
      .prepare(
        "INSERT INTO material_upload_receipts VALUES('forged','intake',?,'synthetic-original',?,100,'verified','synthetic-version','committed',NULL)",
      )
      .run(bob, "a".repeat(64)),
  );
  assert.throws(() =>
    db
      .prepare(
        "INSERT INTO material_upload_receipts VALUES('partial','intake',?,'synthetic-original',?,100,'verified','synthetic-version',NULL,NULL)",
      )
      .run(alice, "a".repeat(64)),
  );
});
test("contributor is unique per version and tied to that owner's committed receipt", (t) => {
  const { db } = fixture(t);
  apply(db);
  seedMaterial(db);
  assert.throws(() =>
    db
      .prepare(
        "INSERT INTO material_contributors VALUES('synthetic-version',?,'synthetic-receipt','commit')",
      )
      .run(bob),
  );
  db.prepare(
    "INSERT INTO material_contributors VALUES('synthetic-version',?,'synthetic-receipt','commit')",
  ).run(alice);
  assert.throws(() =>
    db
      .prepare(
        "INSERT INTO material_contributors VALUES('synthetic-version',?,'synthetic-receipt','later')",
      )
      .run(alice),
  );
  assert.equal(
    db.prepare("SELECT account_id FROM material_contributors").get().account_id,
    alice,
  );
});
test("blocked/failed pages cannot store shared refs and verified pages require a clean ref", (t) => {
  const { db } = fixture(t);
  apply(db);
  seedMaterial(db);
  db.exec(
    "INSERT INTO material_clean_pages VALUES('synthetic-version','m1','san1',1,'verified','synthetic-clean',NULL)",
  );
  db.exec(
    "INSERT INTO material_clean_pages VALUES('synthetic-version','m1','san1',2,'blocked',NULL,'synthetic-flat-notes')",
  );
  assert.throws(() =>
    db.exec(
      "INSERT INTO material_clean_pages VALUES('synthetic-version','m2','san1',2,'failed','synthetic-original','failed')",
    ),
  );
  assert.throws(() =>
    db.exec(
      "INSERT INTO material_clean_pages VALUES('synthetic-version','m2','san1',1,'verified',NULL,NULL)",
    ),
  );
});
test("intake operation enforces own scope and actor+route+operation receipt uniqueness", (t) => {
  const { db } = fixture(t);
  apply(db);
  db.prepare(
    "INSERT INTO material_intakes(intake_id,owner_id,state,revision,attempt,retention_until) VALUES('synthetic-intake',?,'awaiting_confirmation','i1',1,'future')",
  ).run(alice);
  assert.throws(() =>
    db
      .prepare(
        "INSERT INTO material_intake_operations VALUES(?,'confirm','op','synthetic-intake',?,'{}')",
      )
      .run(bob, "a".repeat(64)),
  );
  db.prepare(
    "INSERT INTO material_intake_operations VALUES(?,'confirm','op','synthetic-intake',?,'{}')",
  ).run(alice, "a".repeat(64));
  assert.throws(() =>
    db
      .prepare(
        "INSERT INTO material_intake_operations VALUES(?,'confirm','op','synthetic-intake',?,'{}')",
      )
      .run(alice, "b".repeat(64)),
  );
});
test("draft loader and router are not registered in production entrypoints or migrator", () => {
  assert.equal(stage2SchemaPlan().length, 3);
  for (const step of stage2SchemaPlan())
    assert.match(step.sha256, /^[a-f0-9]{64}$/);
  for (const file of [
    "cloud/handler.ts",
    "cloud/worker.ts",
    "scripts/migrate-cloud.mjs",
    "scripts/publish-cloud.mjs",
    "scripts/prepare-cloud.mjs",
  ]) {
    const source = fs.readFileSync(
      new URL("../" + file, import.meta.url),
      "utf8",
    );
    assert.doesNotMatch(
      source,
      /stage2-router|stage2-schema-plan|stage2-drafts/,
    );
  }
});
