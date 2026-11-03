import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { largeUploadSchemaPlan } from "../scripts/large-upload-schema-plan.mjs";

test("large upload migration plan pins the exact additive table and rejects SQL drift", () => {
  const plan = largeUploadSchemaPlan();
  assert.equal(plan.id, "0024");
  assert.equal(plan.dependsOn, "0023");
  assert.equal(plan.statements.length, 1);
  assert.throws(
    () => largeUploadSchemaPlan(() => plan.sql + " -- changed"),
    /hash drift/,
  );
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(
      "PRAGMA foreign_keys=ON; CREATE TABLE auth_users(id TEXT PRIMARY KEY)",
    );
    db.exec(plan.sql);
    const row = db
      .prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name=?")
      .get(plan.table);
    assert.equal(row.name, plan.table);
    const hash = "a".repeat(64),
      payload = JSON.stringify({
        ownerId: "owner",
        operationId: "op",
        requestHash: hash,
        revision: "r1",
        state: "starting",
      });
    db.prepare("INSERT INTO auth_users VALUES(?)").run("owner");
    db.prepare(
      "INSERT INTO material_large_upload_operations VALUES(?,?,?,?,?,?)",
    ).run("owner", "op", hash, "r1", "starting", payload);
    assert.throws(() =>
      db
        .prepare(
          "INSERT INTO material_large_upload_operations VALUES(?,?,?,?,?,?)",
        )
        .run("not-an-owner", "op", "x", "revision", "starting", "{}"),
    );
    assert.equal(
      db
        .prepare("SELECT COUNT(*) AS n FROM material_large_upload_operations")
        .get().n,
      1,
    );
  } finally {
    db.close();
  }
});
