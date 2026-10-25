import { test } from "node:test";
import assert from "node:assert/strict";
import { personalReleaseFixture } from "./fixtures/personal-release.mjs";
import {
  migrationDataSnapshot,
  migrationCatalog,
} from "../scripts/production-migration-ledger.mjs";
import { createReviewedPersonalMigrationRunner } from "../scripts/personal-migration-ledger.mjs";
import {
  reviewedPersonalTransform,
  personalCatalogHash,
  personalSchemaProfiles,
} from "../scripts/personal-materials-transform.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";
const rejected = (p) =>
  assert.rejects(
    p,
    /closed|drift|injected|UNIQUE|constraint|malformed|immutable/i,
  );

test("0013 is exact hash only and never widens CREATE-only or prepares drifted SQL", () => {
  assert.throws(
    () => stage3SchemaPlan("0013-personal-materials.sql"),
    /Unknown/,
  );
  let prepared = 0;
  assert.throws(
    () =>
      createReviewedPersonalMigrationRunner({
        db: {
          prepare() {
            prepared++;
          },
        },
        readReviewedSql: () => "DROP TABLE auth_users",
      }),
    /hash drift/,
  );
  assert.equal(prepared, 0);
  assert.equal(reviewedPersonalTransform().statements.length, 11);
});
for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: successor keeps expired predecessor bytes and replays exact receipt after lost commit response`, async (t) => {
    const f = await personalReleaseFixture(t, { runtime });
    const before = await migrationDataSnapshot(f.db);
    assert.equal((await f.runner().inspect()).next, "0013");
    let batches = 0;
    f.hooks.batch = async (stmts, db) => {
      const writes = stmts.some(
        (s) => s.query === "PRAGMA defer_foreign_keys=ON",
      );
      const r = await db.batch(stmts);
      if (writes && ++batches === 1)
        throw Error("injected lost committed response");
      return r;
    };
    const result = await f.runner().apply();
    f.hooks.batch = null;
    assert.equal(result.migrationId, "0013");
    assert.equal((await f.runner().inspect()).complete, true);
    assert.deepEqual(await f.runner().apply(), result);
    const journal = (
      await f.db
        .prepare(
          "SELECT * FROM workbench_migration_journal ORDER BY migration_id",
        )
        .all()
    ).results;
    assert.deepEqual(journal.slice(0, 7), f.oldJournal);
    assert.equal(journal.length, 8);
    assert.equal(
      personalCatalogHash(await migrationCatalog(f.db)),
      personalSchemaProfiles().afterCatalogHash,
    );
    assert.equal(
      before.tables.find((t) => t.name === "auth_users").contentHash,
      (await migrationDataSnapshot(f.db)).tables.find(
        (t) => t.name === "auth_users",
      ).contentHash,
    );
  });

test("each exact transform statement failure rolls back complete prestate and original retry succeeds", async (t) => {
  const f = await personalReleaseFixture(t);
  const before = await migrationDataSnapshot(f.db),
    step = reviewedPersonalTransform();
  for (const target of step.statements) {
    f.hooks.batch = async (stmts, db) => {
      const index = stmts.findIndex((s) => s.query === target);
      if (index >= 0)
        stmts.splice(
          index + 1,
          0,
          db.prepare("SELECT json('injected-transform-failure')"),
        );
      return db.batch(stmts);
    };
    await rejected(f.runner().apply());
    assert.deepEqual(await migrationDataSnapshot(f.db), before);
  }
  f.hooks.batch = null;
  await f.runner().apply();
});

test("unknown same-prefix schema, wrong root/source/SQL/history and missing/replaced/expired lease reject", async (t) => {
  const f = await personalReleaseFixture(t),
    saved = structuredClone(f.roots.get("synthetic:personal"));
  for (const mutate of [
    (a) => (a.sourceRevision = "c".repeat(40)),
    (a) => (a.assemblyApprovalId = "wrong"),
    (a) => (a.predecessor.terminalDigest = "f".repeat(64)),
    (a) => (a.predecessor.approvalHash = "f".repeat(64)),
    (a) => (a.migration.statementHashes = ["f".repeat(64)]),
    (a) => (a.expiresAt = 0),
    (a) => (a.closedEpoch.revision = crypto.randomUUID()),
  ]) {
    const bad = structuredClone(saved);
    mutate(bad);
    f.roots.set(bad.approvalId, bad);
    await rejected(f.runner().inspect());
  }
  f.roots.set(saved.approvalId, saved);
  await f.db
    .prepare("CREATE TABLE workbench_migration_journal_attack(secret TEXT)")
    .run();
  await rejected(f.runner().inspect());
  await f.db.prepare("DROP TABLE workbench_migration_journal_attack").run();
  for (const sql of [
    "DELETE FROM study_writer_lease",
    "UPDATE study_writer_lease SET owner='wrong'",
    "UPDATE study_writer_lease SET expires_at=1",
  ]) {
    await f.db.prepare(sql).run();
    await rejected(f.runner().apply());
    await f.db.prepare("DELETE FROM study_writer_lease").run();
    await f.db
      .prepare("INSERT INTO study_writer_lease VALUES('study',?,?)")
      .bind(f.lease.owner, f.lease.expiresAt)
      .run();
  }
});

test("last-moment typed-row drift or tail constraint failure cannot commit transform or receipt", async (t) => {
  const f = await personalReleaseFixture(t);
  const before = await migrationDataSnapshot(f.db);
  f.hooks.batch = async (stmts, db) => {
    if (stmts.some((s) => s.query === "PRAGMA defer_foreign_keys=ON"))
      stmts.splice(
        1,
        0,
        db.prepare("INSERT INTO workbench_snapshot VALUES('injected','{}')"),
      );
    return db.batch(stmts);
  };
  await rejected(f.runner().apply());
  assert.deepEqual(await migrationDataSnapshot(f.db), before);
  f.hooks.batch = async (stmts, db) => {
    if (stmts.some((s) => s.query === "PRAGMA defer_foreign_keys=ON"))
      stmts.splice(
        stmts.length - 1,
        0,
        db.prepare("SELECT json('injected-tail-failure')"),
      );
    return db.batch(stmts);
  };
  await rejected(f.runner().apply());
  assert.deepEqual(await migrationDataSnapshot(f.db), before);
});

test("concurrent same-epoch execution has one immutable receipt and no partial schema", async (t) => {
  const f = await personalReleaseFixture(t);
  const results = await Promise.allSettled([
    f.runner().apply(),
    f.runner().apply(),
  ]);
  assert.ok(results.some((r) => r.status === "fulfilled"));
  assert.equal(
    (
      await f.db
        .prepare(
          "SELECT COUNT(*) n FROM workbench_migration_journal WHERE migration_id='0013'",
        )
        .first()
    ).n,
    1,
  );
  assert.equal((await f.runner().inspect()).complete, true);
});

test("strict root, independent proof refusal and swapped run close receipt stay closed", async (t) => {
  const f = await personalReleaseFixture(t),
    saved = structuredClone(f.roots.get("synthetic:personal"));
  for (const mutate of [
    (a) => (a.extra = true),
    (a) => (a.protection.targetResourceId = a.resourceId),
    (a) => (a.approvedAt = Date.now() + 100000),
    (a) => (a.closeOperationId = crypto.randomUUID()),
    (a) => (a.lease.runId = "different"),
  ]) {
    const bad = structuredClone(saved);
    mutate(bad);
    f.roots.set(saved.approvalId, bad);
    await rejected(f.runner().apply());
  }
  f.roots.set(saved.approvalId, saved);
  for (const port of ["assembly", "protection"]) {
    const options = {
      ...f.options,
      verification: { ...f.options.verification, [port]: async () => false },
    };
    await rejected(createReviewedPersonalMigrationRunner(options).apply());
  }
  await f.db.prepare("CREATE TABLE _cf_application_evil(x TEXT)").run();
  await rejected(f.runner().inspect());
  await f.db.prepare("DROP TABLE _cf_application_evil").run();
  assert.equal(
    (
      await f.db
        .prepare(
          "SELECT count(*) n FROM workbench_migration_journal WHERE migration_id='0013'",
        )
        .first()
    ).n,
    0,
  );
});

for (const runtime of ["SQLite", "D1"])
  test(`${runtime}: final catalog/receipt and FK guards roll back injected tail schema and foreign rows`, async (t) => {
    const f = await personalReleaseFixture(t, { runtime }),
      before = await migrationDataSnapshot(f.db);
    for (const sql of [
      "CREATE TABLE workbench_migration_journal_attack(x TEXT)",
      "DELETE FROM material_personal_schema",
      "UPDATE workbench_migration_journal SET receipt='{}' WHERE migration_id='0013'",
      "INSERT INTO material_display_names VALUES('missing-owner','missing-version','bad','bad','bad')",
    ]) {
      f.hooks.batch = async (stmts, db) => {
        if (stmts.some((s) => s.query === "PRAGMA defer_foreign_keys=ON")) {
          const i = stmts.findIndex((s) =>
            s.query.startsWith("INSERT INTO workbench_migration_journal"),
          );
          stmts.splice(i + 1, 0, db.prepare(sql));
        }
        return db.batch(stmts);
      };
      await rejected(f.runner().apply());
      assert.deepEqual(await migrationDataSnapshot(f.db), before);
    }
  });

test("nonempty versions preserve exact JSON bytes and child references; new same-hash IDs coexist only after 0013", async (t) => {
  const f = await personalReleaseFixture(t),
    course = crypto.randomUUID(),
    version = crypto.randomUUID(),
    material = crypto.randomUUID();
  await f.db
    .prepare("INSERT INTO course_catalog VALUES(?,?)")
    .bind(
      course,
      JSON.stringify({ courseId: course, academicYear: "2026-2027" }),
    )
    .run();
  const payload = (id) =>
    JSON.stringify({
      version: {
        materialVersionId: id,
        materialId: material,
        courseId: course,
        serverSha256: "a".repeat(64),
        revision: "preserved",
      },
      note: "  raw whitespace  ",
    });
  const insert = (id) =>
    f.db
      .prepare("INSERT INTO material_versions VALUES(?,?,?,?,?,?)")
      .bind(id, material, course, "a".repeat(64), "preserved", payload(id));
  await insert(version).run();
  await f.db
    .prepare("INSERT INTO material_initial_questions VALUES(?,?,?)")
    .bind(
      version,
      "preserved",
      JSON.stringify({
        materialVersionId: version,
        revision: "preserved",
        raw: "  intact  ",
      }),
    )
    .run();
  await assert.rejects(insert(crypto.randomUUID()).run(), /UNIQUE/);
  await f.approve();
  const before = await migrationDataSnapshot(f.db);
  await f.runner().apply();
  const after = await migrationDataSnapshot(f.db);
  assert.equal(
    before.tables.find((r) => r.name === "material_versions").contentHash,
    after.tables.find((r) => r.name === "material_versions").contentHash,
  );
  assert.equal(
    before.tables.find((r) => r.name === "material_initial_questions")
      .contentHash,
    after.tables.find((r) => r.name === "material_initial_questions")
      .contentHash,
  );
  await insert(crypto.randomUUID()).run();
  assert.equal(
    (await f.db.prepare("SELECT count(*) n FROM material_versions").first()).n,
    2,
  );
});

test("existing migration dispatch uses explicit personal kind without first-install or legacy assertion fallback", async (t) => {
  const f = await personalReleaseFixture(t);
  const { migrateStage2Schema } = await import("../scripts/migrate-cloud.mjs");
  const { prepareReviewedPersonalMigrationExecution } =
    await import("../scripts/reviewed-migration-execution.mjs");
  const prepared = await prepareReviewedPersonalMigrationExecution(f.options);
  assert.equal((await prepared.inspect()).complete, false);
  const result = await migrateStage2Schema({
    ...f.options,
    kind: "personal-materials-rebuild-v1",
    assertLease: () => {
      throw Error("legacy lease fallback must not run");
    },
    verifyPreservation: () => {
      throw Error("legacy preservation must not reinterpret 0013");
    },
  });
  assert.equal(result.receipts.length, 1);
  assert.equal(result.schema.complete, true);
});

test("successor registry is separate and covers immutable transform and proof implementations", async () => {
  const {
    ORDERED_REVIEW_MIGRATIONS,
    PERSONAL_REVIEW_MIGRATION,
    PERSONAL_REVIEW_INPUT_PATHS,
  } = await import("../scripts/stage6-production-package.mjs");
  assert.deepEqual(
    ORDERED_REVIEW_MIGRATIONS.map((s) => s.id),
    ["0006", "0007", "0008", "0009", "0010", "0011", "0012"],
  );
  assert.equal(
    PERSONAL_REVIEW_MIGRATION.sha256,
    reviewedPersonalTransform().sha256,
  );
  assert.equal(PERSONAL_REVIEW_MIGRATION.dependsOn, "0012");
  for (const path of [
    "scripts/personal-migration-ledger.mjs",
    "scripts/personal-schema-profiles.json",
    "cloud/release/personal-release-verification.ts",
    "cloud/production-backup-projection.ts",
  ])
    assert.ok(PERSONAL_REVIEW_INPUT_PATHS.includes(path));
});

test("completed journal with missing personal marker is never accepted", async (t) => {
  const f = await personalReleaseFixture(t);
  await f.runner().apply();
  await f.db.prepare("DELETE FROM material_personal_schema").run();
  await rejected(f.runner().inspect());
  await rejected(f.runner().apply());
});
