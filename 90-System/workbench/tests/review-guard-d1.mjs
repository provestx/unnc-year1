import { test } from "node:test";
import assert from "node:assert/strict";
import { Miniflare, NoOpLog } from "miniflare";

test("native D1 rolls back review open when activity or preferences change", async (t) => {
  const mf = new Miniflare({
    modules: true,
    script: 'export default {fetch(){return new Response("fixture")}}',
    compatibilityDate: "2026-05-15",
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    d1Databases: { DB: "review-guard" },
    d1Persist: false,
    outboundService: () => {
      throw Error("outbound disabled");
    },
  });
  t.after(async () => mf.dispose());
  const db = await mf.getD1Database("DB");
  for (const sql of [
    "CREATE TABLE private_learning_operations(owner_id TEXT NOT NULL)",
    "CREATE TABLE private_learning_review_preferences(owner_id TEXT NOT NULL,revision TEXT NOT NULL)",
    "CREATE TABLE attempts(id TEXT NOT NULL)",
  ])
    await db.prepare(sql).run();
  const owner = "owner";
  await db
    .prepare("INSERT INTO private_learning_operations(owner_id) VALUES(?)")
    .bind(owner)
    .run();
  const watermark = (
    await db
      .prepare(
        "SELECT MAX(rowid) AS value FROM private_learning_operations WHERE owner_id=?",
      )
      .bind(owner)
      .first()
  ).value;
  const checkpoint = (sql, bindings) =>
    db
      .prepare(
        `SELECT CASE WHEN ((SELECT * FROM (${sql}))=1) THEN 1 ELSE json('private-learning-transaction-guard-failed') END`,
      )
      .bind(...bindings);
  const activity =
    "SELECT CASE WHEN COALESCE((SELECT MAX(rowid) FROM private_learning_operations WHERE owner_id=?),0)=? THEN 1 ELSE 0 END";
  const prefs =
    "SELECT CASE WHEN (SELECT revision FROM private_learning_review_preferences WHERE owner_id=?) IS ? THEN 1 ELSE 0 END";
  await db
    .prepare("INSERT INTO private_learning_operations(owner_id) VALUES(?)")
    .bind(owner)
    .run();
  await assert.rejects(
    db.batch([
      db.prepare("INSERT INTO attempts VALUES('activity')"),
      checkpoint(activity, [owner, watermark]),
    ]),
  );
  assert.equal(
    (await db.prepare("SELECT COUNT(*) AS n FROM attempts").first()).n,
    0,
  );
  await db
    .prepare("INSERT INTO private_learning_review_preferences VALUES(?,?)")
    .bind(owner, "new-revision")
    .run();
  await assert.rejects(
    db.batch([
      db.prepare("INSERT INTO attempts VALUES('preferences')"),
      checkpoint(prefs, [owner, null]),
    ]),
  );
  assert.equal(
    (await db.prepare("SELECT COUNT(*) AS n FROM attempts").first()).n,
    0,
  );
});
