// Disposable local SQLite only. No production discovery or execution.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createTestSchema } from "./fixtures/test-schema.mjs";
import { reviewTaskSuccessorPlans } from "../scripts/task-material-schema-plan.mjs";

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
