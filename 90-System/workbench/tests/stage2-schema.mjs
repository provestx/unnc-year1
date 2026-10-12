// Isolated DDL-draft verification: in-memory SQLite and synthetic rows only.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { stage2Api } from "./fixtures/stage2-api.mjs";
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
  db.prepare("INSERT OR IGNORE INTO course_catalog VALUES(?,?)").run(
    course,
    JSON.stringify({ courseId: course, academicYear: "2026-2027" }),
  );
  db.prepare("INSERT INTO material_versions VALUES(?,?,?,?,?,?)").run(
    version,
    "synthetic-series",
    course,
    hash,
    "v1",
    JSON.stringify({
      version: {
        materialVersionId: version,
        materialId: "synthetic-series",
        courseId: course,
        serverSha256: hash,
        revision: "v1",
      },
    }),
  );
  db.prepare("INSERT INTO material_originals VALUES(?,?,?,?,?)").run(
    original,
    owner,
    "synthetic-intake",
    "o1",
    JSON.stringify({
      intakeId: "synthetic-intake",
      revision: "o1",
      original: { originalId: original, ownerId: owner },
    }),
  );
  const value = {
    receiptId: receipt,
    accountId: owner,
    intakeId: "synthetic-intake",
    originalId: original,
    materialVersionId: version,
    committedAt: "commit",
    revokedAt: null,
  };
  db.prepare(
    "INSERT INTO material_upload_receipts VALUES(?,?,?,?,?,'commit',NULL,?)",
  ).run(
    receipt,
    owner,
    "synthetic-intake",
    original,
    version,
    JSON.stringify(value),
  );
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
  assert.equal(newNames.length, 20);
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
    db.exec("INSERT INTO account_profiles VALUES('missing','Valid_1')"),
  );
  assert.throws(() =>
    db
      .prepare("INSERT INTO account_profiles VALUES(?,?)")
      .run(alice, "四个中文用户名"),
  );
  db.prepare("INSERT INTO account_profiles VALUES(?,'Alice_1')").run(alice);
  assert.equal(
    db.prepare("SELECT display_username FROM account_profiles").get()
      .display_username,
    "Alice_1",
  );
  assert.throws(() =>
    db.prepare("INSERT INTO account_profiles VALUES(?,'alice_1')").run(bob),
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
      .prepare("INSERT INTO course_catalog VALUES(?,?)")
      .run(
        course,
        JSON.stringify({ courseId: course, academicYear: "2026-2028" }),
      ),
  );
  seedMaterial(db);
  assert.throws(() =>
    db
      .prepare(
        "INSERT INTO material_versions VALUES('another','series',?, ?,'v1',?)",
      )
      .run(
        course,
        "a".repeat(64),
        JSON.stringify({
          version: {
            materialVersionId: "another",
            materialId: "series",
            courseId: course,
            serverSha256: "a".repeat(64),
            revision: "v1",
          },
        }),
      ),
  );
  assert.throws(() =>
    db
      .prepare(
        "INSERT INTO material_versions VALUES('another','series',?, ?,'v1',?)",
      )
      .run(
        course,
        "FAKE_HASH",
        JSON.stringify({
          version: {
            materialVersionId: "another",
            materialId: "series",
            courseId: course,
            serverSha256: "FAKE_HASH",
            revision: "v1",
          },
        }),
      ),
  );
});
test("receipt cannot bind another owner's private original or become half committed", (t) => {
  const { db } = fixture(t);
  apply(db);
  seedMaterial(db);
  assert.throws(() =>
    db
      .prepare(
        "INSERT INTO material_upload_receipts VALUES('forged',?,'synthetic-intake','synthetic-original','synthetic-version','commit',NULL,?)",
      )
      .run(
        bob,
        JSON.stringify({
          receiptId: "forged",
          accountId: bob,
          intakeId: "synthetic-intake",
          originalId: "synthetic-original",
          materialVersionId: "synthetic-version",
          committedAt: "commit",
          revokedAt: null,
        }),
      ),
  );
  assert.throws(() =>
    db
      .prepare(
        "INSERT INTO material_upload_receipts VALUES('partial',?,'synthetic-intake','synthetic-original','synthetic-version',NULL,NULL,?)",
      )
      .run(
        alice,
        JSON.stringify({
          receiptId: "partial",
          accountId: alice,
          intakeId: "synthetic-intake",
          originalId: "synthetic-original",
          materialVersionId: "synthetic-version",
          committedAt: null,
          revokedAt: null,
        }),
      ),
  );
});
test("contributor is unique per version and tied to that owner's committed receipt", (t) => {
  const { db } = fixture(t);
  apply(db);
  seedMaterial(db);
  assert.throws(() =>
    db
      .prepare(
        "INSERT INTO material_contributors VALUES('synthetic-version',?,'synthetic-receipt','commit','Synthetic')",
      )
      .run(bob),
  );
  db.prepare(
    "INSERT INTO material_contributors VALUES('synthetic-version',?,'synthetic-receipt','commit','Synthetic')",
  ).run(alice);
  assert.throws(() =>
    db
      .prepare(
        "INSERT INTO material_contributors VALUES('synthetic-version',?,'synthetic-receipt','later','Synthetic')",
      )
      .run(alice),
  );
  assert.equal(
    db.prepare("SELECT account_id FROM material_contributors").get().account_id,
    alice,
  );
});
test("JSON manifest authority rejects failed-page original fallback and missing verified clean refs", async (t) => {
  const { validateCleanManifest } = await stage2Api(t);
  const version = {
    materialVersionId: "55555555-5555-4555-8555-555555555555",
    revision: "m1",
    pageCount: 2,
  };
  const manifest = {
    materialVersionId: version.materialVersionId,
    revision: "m1",
    sanitizerVersion: "san1",
    state: "partial",
    pages: [
      {
        page: 1,
        state: "verified",
        cleanRef: `clean/${version.materialVersionId}/m1/1/${"a".repeat(64)}`,
        reason: null,
      },
      {
        page: 2,
        state: "blocked",
        cleanRef: null,
        reason: "synthetic-flat-notes",
      },
    ],
  };
  assert.deepEqual(validateCleanManifest(manifest, version), manifest);
  const bad = structuredClone(manifest);
  bad.pages[1] = {
    page: 2,
    state: "failed",
    cleanRef: "synthetic-original",
    reason: "failed",
  };
  assert.throws(() => validateCleanManifest(bad, version));
  bad.pages[1] = manifest.pages[1];
  bad.pages[0].cleanRef = null;
  assert.throws(() => validateCleanManifest(bad, version));
});
test("intake operation enforces own scope and actor+route+operation receipt uniqueness", (t) => {
  const { db } = fixture(t);
  apply(db);
  db.prepare(
    "INSERT INTO material_intakes VALUES('synthetic-intake',?,'awaiting_confirmation','i1',1,'future',?,NULL)",
  ).run(
    alice,
    JSON.stringify({
      ownerId: alice,
      status: {
        intakeId: "synthetic-intake",
        state: "awaiting_confirmation",
        revision: "i1",
        attempt: 1,
        retentionUntil: "future",
      },
    }),
  );
  assert.throws(() =>
    db
      .prepare(
        "INSERT INTO material_intake_operations VALUES(?,'confirm','op',?,'complete','{}','synthetic-intake')",
      )
      .run(bob, "a".repeat(64)),
  );
  db.prepare(
    "INSERT INTO material_intake_operations VALUES(?,'confirm','op',?,'complete','{}','synthetic-intake')",
  ).run(alice, "a".repeat(64));
  assert.throws(() =>
    db
      .prepare(
        "INSERT INTO material_intake_operations VALUES(?,'confirm','op',?,'complete','{}','synthetic-intake')",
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
