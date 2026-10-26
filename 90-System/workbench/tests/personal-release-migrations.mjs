import { test } from "node:test";
import assert from "node:assert/strict";
import { personalReleaseFixture } from "./fixtures/personal-release.mjs";
import {
  migrationDataSnapshot,
  migrationCatalog,
} from "../scripts/production-migration-ledger.mjs";
import { createPersonalMigrationRunner } from "../scripts/personal-migration-ledger.mjs";
import {
  reviewedPersonalTransform,
  personalCatalogHash,
  personalSchemaProfiles,
} from "../scripts/personal-materials-transform.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";
import {
  inspectPersonalReleasePrerequisites,
  sourceSchemaQuery,
  restoreSchemaQuery,
} from "../scripts/personal-release-preflight.mjs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { outputFiles } = await build({
  stdin: {
    contents:
      'export {fixedErasure,fixedErasureSetup,fixedErasureTombstoneGuards} from "./cloud/learning/fixed-erasure.ts";',
    resolveDir: new URL("..", import.meta.url).pathname,
  },
  bundle: true,
  platform: "node",
  format: "esm",
  write: false,
});
const erasure = await import(
  "data:text/javascript;base64," +
    Buffer.from(outputFiles[0].contents).toString("base64")
);
async function installExistingErasureSchema(f) {
  for (const sql of [
    ...erasure.fixedErasureSetup,
    ...erasure.fixedErasureTombstoneGuards,
  ])
    await f.db.prepare(sql).run();
  await f.db
    .prepare("DROP TRIGGER private_learning_operations_immutable_update")
    .run();
  await f.db
    .prepare(
      "CREATE TRIGGER private_learning_operations_immutable_update\nBEFORE UPDATE ON private_learning_operations\nBEGIN SELECT RAISE(ABORT, 'private-learning-operation-evidence-is-immutable'); END",
    )
    .run();
  await f.recover();
}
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
      createPersonalMigrationRunner({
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
  test(`${runtime}: fixed-erasure catalog retains its table, guards and receipt data through0013`, async (t) => {
    const f = await personalReleaseFixture(t, { runtime });
    await installExistingErasureSchema(f);
    const profile = personalSchemaProfiles().compatibleCatalogs[0];
    assert.equal(
      personalCatalogHash(await migrationCatalog(f.db)),
      profile.beforeCatalogHash,
    );
    const sourceCatalog = await migrationCatalog(f.db);
    const preflight = await inspectPersonalReleasePrerequisites({
      diagnosticOnly: true,
      read: async (_route, init) => {
        const { sql } = JSON.parse(init.body);
        assert.ok([sourceSchemaQuery, restoreSchemaQuery].includes(sql));
        return [
          {
            success: true,
            results: sql === sourceSchemaQuery ? sourceCatalog : [],
          },
        ];
      },
    });
    assert.equal(preflight.checks.production0012Catalog, true);
    assert.equal(
      preflight.metadata.productionCatalog.matchedProfile,
      profile.id,
    );
    await f.db
      .prepare(
        "INSERT INTO private_learning_fixed_erasure(manifest_sha,owner_id,source_sha,state,created_at,deadline_ms) VALUES(?,?,?,'approved',?,?)",
      )
      .bind(
        erasure.fixedErasure.manifestSha256,
        erasure.fixedErasure.ownerId,
        "a".repeat(40),
        "2026-10-26T00:00:00Z",
        1,
      )
      .run();
    await f.recover();
    const before = await migrationDataSnapshot(f.db);
    const receipt = await f.runner().apply();
    assert.equal(receipt.beforeSchemaHash, profile.beforeCatalogHash);
    assert.equal(receipt.afterSchemaHash, profile.afterCatalogHash);
    assert.equal(
      personalCatalogHash(await migrationCatalog(f.db)),
      profile.afterCatalogHash,
    );
    const after = await migrationDataSnapshot(f.db);
    for (const obj of before.objects.filter(
      (o) =>
        o.name.includes("erasure") ||
        o.name.startsWith("private_learning_erased_"),
    ))
      assert.deepEqual(
        after.objects.find((o) => o.name === obj.name),
        obj,
      );
    assert.deepEqual(
      after.tables.find((o) => o.name === "private_learning_fixed_erasure"),
      before.tables.find((o) => o.name === "private_learning_fixed_erasure"),
    );
    await assert.rejects(
      f.db.prepare("DELETE FROM private_learning_fixed_erasure").run(),
      /immutable/,
    );
    assert.deepEqual(await f.runner().apply(), receipt);
  });
test("fixed-erasure compatibility rejects missing or altered guards and unrelated catalog additions", async (t) => {
  for (const change of [
    ["DROP TRIGGER private_learning_erased_no_delete"],
    [
      "DROP TRIGGER private_learning_erased_no_delete",
      "CREATE TRIGGER private_learning_erased_no_delete BEFORE DELETE ON private_learning_sessions BEGIN SELECT 1; END",
    ],
    ["CREATE TABLE unexpected_extra(value TEXT)"],
  ]) {
    const f = await personalReleaseFixture(t);
    await installExistingErasureSchema(f);
    for (const sql of change) await f.db.prepare(sql).run();
    await f.recover();
    await assert.rejects(f.runner().apply(), /unreviewed terminal catalog/);
    assert.equal(
      (
        await f.db
          .prepare(
            "SELECT count(*) n FROM sqlite_schema WHERE name='material_personal_schema'",
          )
          .first()
      ).n,
      0,
    );
  }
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
    assert.deepEqual(result.recovery, f.options.recovery);
    assert.equal(result.recovery.method, "time-travel-export-local-replay-v1");
    assert.equal(result.recovery.cloudImportRehearsed, false);
    assert.equal(result.recovery.restBatchRollbackProven, false);
    assert.equal(
      result.recovery.snapshotHash,
      result.recovery.replayedSnapshotHash,
    );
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

test("wrong target, missing local replay, fake cloud proof and corrupt recovery reject before DB preparation", async (t) => {
  const f = await personalReleaseFixture(t);
  let prepared = 0;
  const db = {
    prepare() {
      prepared++;
      throw Error("database must not be prepared");
    },
    batch() {
      throw Error("database must not receive a batch");
    },
  };
  for (const change of [
    { resourceId: "wrong" },
    { sourceRevision: "wrong" },
    { recovery: undefined },
    ...[
      (r) => (r.method = "cloud-restore-v1"),
      (r) => delete r.method,
      (r) => (r.databaseId = "wrong"),
      (r) => (r.bookmark = " "),
      (r) => (r.artifactSha256 = "bad"),
      (r) => (r.snapshotHash = "bad"),
      (r) => (r.replayedSnapshotHash = "bad"),
      (r) => (r.replayedSnapshotHash = "f".repeat(64)),
      (r) => delete r.replayedSnapshotHash,
      (r) => (r.cloudImportRehearsed = true),
      (r) => (r.restBatchRollbackProven = true),
      (r) => delete r.cloudImportRehearsed,
      (r) => delete r.restBatchRollbackProven,
      (r) => (r.restoreDatabaseId = r.databaseId),
      (r) => (r.restoredSnapshotHash = r.snapshotHash),
    ].map((mutate) => {
      const recovery = structuredClone(f.options.recovery);
      mutate(recovery);
      return { recovery };
    }),
  ])
    assert.throws(() => f.runner({ ...change, db }), /closed/);
  assert.equal(prepared, 0);
});

test("unknown schema and altered legacy SQL history reject without reinterpretation", async (t) => {
  const f = await personalReleaseFixture(t);
  let delivered = 0;
  f.hooks.batch = (stmts, db) => {
    if (stmts.some((s) => s.query === "PRAGMA defer_foreign_keys=ON"))
      delivered++;
    return db.batch(stmts);
  };
  await f.db
    .prepare("CREATE TABLE workbench_migration_journal_attack(secret TEXT)")
    .run();
  await rejected(f.runner().inspect());
  await rejected(f.runner().apply());
  assert.equal(delivered, 0);
  await f.db.prepare("DROP TABLE workbench_migration_journal_attack").run();
  await assert.rejects(
    f.db.prepare("UPDATE workbench_migration_journal SET sql_hash='bad'").run(),
    /immutable/,
  );
  await f.runner().apply();
});

test("open or missing maintenance and absent, replaced or expired lease reject atomically", async (t) => {
  const f = await personalReleaseFixture(t);
  for (const sql of [
    "DELETE FROM task_sync_state WHERE id='site:maintenance'",
    "UPDATE task_sync_state SET payload='{\"enabled\":false}' WHERE id='site:maintenance'",
    "UPDATE task_sync_state SET payload='{}' WHERE id='site:maintenance'",
    "DELETE FROM study_writer_lease",
    "UPDATE study_writer_lease SET owner='wrong'",
    "UPDATE study_writer_lease SET expires_at=1",
  ]) {
    await f.db.prepare(sql).run();
    await f.recover();
    const before = await migrationDataSnapshot(f.db);
    await rejected(f.runner().apply());
    assert.deepEqual(await migrationDataSnapshot(f.db), before);
    await f.db
      .prepare(
        "INSERT OR REPLACE INTO task_sync_state VALUES('site:maintenance','{\"enabled\":true}')",
      )
      .run();
    await f.db.prepare("DELETE FROM study_writer_lease").run();
    await f.db
      .prepare("INSERT INTO study_writer_lease VALUES('study',?,?)")
      .bind(f.lease.owner, f.lease.expiresAt)
      .run();
  }
  await f.recover();
  await rejected(f.runner({ now: () => f.lease.expiresAt + 1 }).apply());
});

test("data changed after recovery snapshot rejects before transform", async (t) => {
  const f = await personalReleaseFixture(t);
  await f.db
    .prepare("INSERT INTO workbench_snapshot VALUES('late','{}')")
    .run();
  const before = await migrationDataSnapshot(f.db);
  await rejected(f.runner().apply());
  assert.deepEqual(await migrationDataSnapshot(f.db), before);
});

test("matching local replay hashes must bind the actual captured source data", async (t) => {
  const f = await personalReleaseFixture(t);
  const before = await migrationDataSnapshot(f.db);
  let delivered = 0;
  f.hooks.batch = (stmts, db) => {
    if (stmts.some((s) => s.query === "PRAGMA defer_foreign_keys=ON"))
      delivered++;
    return db.batch(stmts);
  };
  await rejected(
    f
      .runner({
        recovery: {
          ...f.options.recovery,
          snapshotHash: "f".repeat(64),
          replayedSnapshotHash: "f".repeat(64),
        },
      })
      .apply(),
  );
  assert.equal(delivered, 0);
  assert.deepEqual(await migrationDataSnapshot(f.db), before);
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

test("recorded retry requires exact current run/source/recovery receipt", async (t) => {
  const f = await personalReleaseFixture(t);
  const receipt = await f.runner().apply();
  assert.deepEqual(
    (await f.runner({ now: () => f.lease.expiresAt + 1 }).inspect()).receipt,
    receipt,
  );
  for (const override of [
    { sourceRevision: "f".repeat(40) },
    { lease: { ...f.lease, runId: "different" } },
    { recovery: { ...f.options.recovery, bookmark: "different" } },
    { recovery: { ...f.options.recovery, artifactSha256: "f".repeat(64) } },
    {
      recovery: {
        ...f.options.recovery,
        snapshotHash: "f".repeat(64),
        replayedSnapshotHash: "f".repeat(64),
      },
    },
  ]) {
    await rejected(f.runner(override).inspect());
    await rejected(f.runner(override).apply());
  }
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
  await f.recover();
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

test("completed journal with missing personal marker is never accepted", async (t) => {
  const f = await personalReleaseFixture(t);
  await f.runner().apply();
  await f.db.prepare("DELETE FROM material_personal_schema").run();
  await rejected(f.runner().inspect());
  await rejected(f.runner().apply());
});

test("a committed late admin write aborts the full snapshot fence before DDL", async (t) => {
  const f = await personalReleaseFixture(t);
  const catalog = await migrationCatalog(f.db);
  let delivered = 0;
  f.hooks.batch = async (stmts, db) => {
    if (stmts.some((s) => s.query === "PRAGMA defer_foreign_keys=ON")) {
      delivered++;
      await db
        .prepare("INSERT INTO workbench_snapshot VALUES('late-admin','{}')")
        .run();
    }
    return db.batch(stmts);
  };
  await rejected(f.runner().apply());
  assert.equal(delivered, 1);
  assert.deepEqual(await migrationCatalog(f.db), catalog);
  assert.equal(
    (
      await f.db
        .prepare(
          "SELECT count(*) n FROM workbench_snapshot WHERE id='late-admin'",
        )
        .first()
    ).n,
    1,
  );
  assert.deepEqual(
    (
      await f.db
        .prepare(
          "SELECT * FROM workbench_migration_journal ORDER BY migration_id",
        )
        .all()
    ).results,
    f.oldJournal,
  );
});

test("fake completion and unknown receipt readback never cause a second mutation delivery", async (t) => {
  const f = await personalReleaseFixture(t);
  let delivered = 0;
  const mutation = (stmts) =>
    stmts.some((s) => s.query === "PRAGMA defer_foreign_keys=ON");
  f.hooks.batch = async (stmts, db) => {
    if (mutation(stmts)) {
      delivered++;
      return stmts.map(() => ({ success: true, results: [] }));
    }
    return db.batch(stmts);
  };
  await rejected(f.runner().apply());
  assert.equal(delivered, 1);
  assert.equal((await f.runner().inspect()).complete, false);
  f.hooks.batch = async (stmts, db) => {
    const results = await db.batch(stmts);
    if (mutation(stmts)) {
      delivered++;
      f.hooks.read = (query) => {
        if (query.startsWith("SELECT * FROM workbench_migration_journal")) {
          f.hooks.read = null;
          throw Error("injected receipt readback unavailable");
        }
      };
      throw Error("injected lost committed response");
    }
    return results;
  };
  const runner = f.runner();
  await rejected(runner.apply());
  assert.equal(delivered, 2);
  const saved = await runner.inspect();
  assert.equal(saved.complete, true);
  assert.deepEqual(await runner.apply(), saved.receipt);
  assert.equal(delivered, 2);
});
