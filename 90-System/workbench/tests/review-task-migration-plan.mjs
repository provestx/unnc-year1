// Disposable local SQLite only. No production discovery or execution.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createTestSchema } from "./fixtures/test-schema.mjs";
import {
  reviewTaskSuccessorPlans,
  inspectReviewTaskPredecessor,
} from "../scripts/task-material-schema-plan.mjs";
import { personalReleaseFixture } from "./fixtures/personal-release.mjs";
import {
  migrationCatalog,
  migrationSchemaHash,
} from "../scripts/production-migration-ledger.mjs";
import { stage3SchemaPlan } from "../scripts/stage3-schema-plan.mjs";

test("fixed 0014 and 0015 proposals apply in order on disposable 0013 and preserve existing data", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(createTestSchema({ profile: "before-0014" }).sql);
    db.prepare(
      "INSERT INTO auth_users(id,username,password_hash,role,created_at) VALUES(?,?,?,'user',1)",
    ).run(
      "11111111-1111-4111-8111-111111111111",
      "synthetic",
      "synthetic-hash",
    );
    const before = db.prepare("SELECT * FROM auth_users").all();
    const [review, manual] = reviewTaskSuccessorPlans();
    assert.deepEqual(
      [review.id, review.dependsOn, manual.id, manual.dependsOn],
      ["0014", "0013", "0015", "0014"],
    );
    db.exec("BEGIN");
    db.exec(review.sql);
    db.exec(manual.sql);
    db.exec("COMMIT");
    assert.deepEqual(db.prepare("SELECT * FROM auth_users").all(), before);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    const tables = db
      .prepare(
        "SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('private_learning_review_preferences','private_learning_review_preference_ops','task_manual_material_links') ORDER BY name",
      )
      .all()
      .map((row) => row.name);
    assert.deepEqual(tables, [
      "private_learning_review_preference_ops",
      "private_learning_review_preferences",
      "task_manual_material_links",
    ]);
    const triggers = db
      .prepare(
        "SELECT name FROM sqlite_schema WHERE type='trigger' AND name LIKE 'private_learning_review_preference_ops_no_%'",
      )
      .all();
    assert.equal(triggers.length, 3);
    const owner = "11111111-1111-4111-8111-111111111111";
    const operation = "22222222-2222-4222-8222-222222222222";
    const insert = db.prepare(
      "INSERT INTO private_learning_review_preference_ops VALUES(?,?,?,?)",
    );
    insert.run(owner, operation, "a".repeat(64), "{}");
    assert.throws(
      () => insert.run(owner, operation, "a".repeat(64), "{}"),
      /immutable-review-preference-receipt/,
    );
    assert.throws(
      () =>
        db
          .prepare(
            "UPDATE private_learning_review_preference_ops SET receipt='{}'",
          )
          .run(),
      /immutable-review-preference-receipt/,
    );
    assert.throws(
      () =>
        db.prepare("DELETE FROM private_learning_review_preference_ops").run(),
      /immutable-review-preference-receipt/,
    );
  } finally {
    db.close();
  }
});

test("fixed successor proposal rejects changed bytes for either migration", () => {
  const original = reviewTaskSuccessorPlans();
  for (const changed of ["0014", "0015"]) {
    assert.throws(
      () =>
        reviewTaskSuccessorPlans(
          (step) =>
            original.find((item) => item.id === step.id).sql +
            (step.id === changed ? " -- changed" : ""),
        ),
      /SQL hash drift/,
    );
  }
});

test("read-only predecessor inspection checks 0013 receipt, exact schema, fixed target and proposed hashes", async (t) => {
  const f = await personalReleaseFixture(t);
  await f.runner().apply();
  const input = {
    db: f.db,
    resourceId: f.options.resourceId,
    sourceRevision: "a".repeat(40),
  };
  const result = await inspectReviewTaskPredecessor(input);
  assert.equal(result.executable, false);
  assert.deepEqual(
    result.profiles.map((profile) => profile.id),
    ["0014", "0015"],
  );
  assert.equal(
    result.profiles[0].beforeSchemaHash,
    migrationSchemaHash(await migrationCatalog(f.db)),
  );
  for (const [index, plan] of reviewTaskSuccessorPlans().entries()) {
    for (const statement of stage3SchemaPlan(
      plan.path.split("/").at(-1),
      plan.sql,
    ).statements)
      await f.db.prepare(statement).run();
    assert.equal(
      result.profiles[index].afterSchemaHash,
      migrationSchemaHash(await migrationCatalog(f.db)),
    );
  }
  await assert.rejects(
    inspectReviewTaskPredecessor(input),
    /closed|catalog|schema/i,
  );
  await assert.rejects(
    inspectReviewTaskPredecessor({ ...input, resourceId: "different" }),
    /fixed target/,
  );
});

test("read-only predecessor inspection rejects unknown schema and incomplete 0013 journal", async (t) => {
  const f = await personalReleaseFixture(t);
  const input = {
    db: f.db,
    resourceId: f.options.resourceId,
    sourceRevision: "a".repeat(40),
  };
  await assert.rejects(
    inspectReviewTaskPredecessor(input),
    /receipt unavailable/,
  );
  await f.runner().apply();
  await f.db.prepare("CREATE TABLE unknown_review_successor(value TEXT)").run();
  await assert.rejects(inspectReviewTaskPredecessor(input), /catalog/);
});
