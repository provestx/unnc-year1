// Isolated feasibility experiment only: not a production migration or enablement.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { Miniflare, NoOpLog } from "miniflare";
import { sqliteDriver } from "./fixtures/stage2-runtime-fixture.mjs";
import { stage2Api } from "./fixtures/stage2-api.mjs";

for (const runtime of ["SQLite", "D1"]) {
  test(`${runtime}: a database send fence blocks old reserved attempts while accounting for pre-fence sends`, async (t) => {
    let db;
    if (runtime === "SQLite") {
      const sql = new DatabaseSync(":memory:");
      t.after(() => sql.close());
      db = sqliteDriver(sql);
    } else {
      const mf = new Miniflare({
        modules: true,
        script: "export default {fetch(){return new Response('synthetic')}}",
        compatibilityDate: "2026-05-15",
        host: "127.0.0.1",
        port: 0,
        inspectorPort: 0,
        cf: false,
        log: new NoOpLog(),
        d1Databases: { DB: "cutover-isolated" },
        d1Persist: false,
        outboundService: () => {
          throw Error("OUTBOUND_DISABLED");
        },
      });
      t.after(() => mf.dispose());
      db = await mf.getD1Database("DB");
    }
    const schema = fs
      .readFileSync(
        new URL("../cloud/migrations/0012-ai-daily-usage.sql", import.meta.url),
        "utf8",
      )
      .replace(/^--.*$/gm, "");
    for (const statement of schema
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean))
      await db.prepare(statement).run();
    const add = (id, owner, state, amount = 10) =>
      db
        .prepare(
          "INSERT INTO ai_daily_usage(attempt_id,day,principal_key,purpose,request_hash,questions,reserved_cost_micros,state) VALUES(?, '2026-11-05', ?, 'upload', ?, 0, ?, ?)",
        )
        .bind(id, owner, "a".repeat(64), amount, state);
    const alice = "native:alice",
      bob = "native:bob";
    await db.batch([
      add("old-delayed", alice, "reserved"),
      add("old-already-sent", alice, "sent", 11),
      add("old-unknown", bob, "unknown", 13),
    ]);
    // DDL, outstanding legacy inventory and fence are installed together; a
    // failure leaves the old database untouched. New permits are server-owned.
    await db.batch([
      db.prepare(
        "CREATE TABLE synthetic_cutover_permits(attempt_id TEXT PRIMARY KEY,request_hash TEXT NOT NULL,principal_key TEXT NOT NULL)",
      ),
      db.prepare(`CREATE TRIGGER synthetic_permit_precedes_attempt BEFORE INSERT ON synthetic_cutover_permits
        WHEN EXISTS (SELECT 1 FROM ai_daily_usage u WHERE u.attempt_id=NEW.attempt_id)
        BEGIN SELECT RAISE(ABORT,'LEGACY_ATTEMPT'); END`),
      db.prepare(
        "CREATE TABLE synthetic_legacy_exposure(attempt_id TEXT PRIMARY KEY, state TEXT NOT NULL, reserved_cost_micros INTEGER NOT NULL)",
      ),
      db.prepare(
        "INSERT INTO synthetic_legacy_exposure SELECT attempt_id,state,reserved_cost_micros FROM ai_daily_usage WHERE state IN ('sent','unknown')",
      ),
      db.prepare(`CREATE TRIGGER synthetic_old_dispatch_fence BEFORE UPDATE OF state ON ai_daily_usage
        WHEN OLD.state='reserved' AND NEW.state='sent' AND NOT EXISTS
          (SELECT 1 FROM synthetic_cutover_permits p WHERE p.attempt_id=NEW.attempt_id AND p.request_hash=NEW.request_hash AND p.principal_key=NEW.principal_key)
        BEGIN SELECT RAISE(ABORT,'OLD_DISPATCH_FENCED'); END`),
      db.prepare(`CREATE TRIGGER synthetic_no_sent_insert BEFORE INSERT ON ai_daily_usage
        WHEN NEW.state='sent' AND NOT EXISTS (SELECT 1 FROM synthetic_cutover_permits p
          WHERE p.attempt_id=NEW.attempt_id AND p.request_hash=NEW.request_hash AND p.principal_key=NEW.principal_key)
        BEGIN SELECT RAISE(ABORT,'OLD_DISPATCH_FENCED'); END`),
    ]);
    const legacy = await db
      .prepare(
        "SELECT attempt_id,state,reserved_cost_micros FROM synthetic_legacy_exposure ORDER BY attempt_id",
      )
      .all();
    assert.deepEqual(
      legacy.results.map((r) => [
        r.attempt_id,
        r.state,
        r.reserved_cost_micros,
      ]),
      [
        ["old-already-sent", "sent", 11],
        ["old-unknown", "unknown", 13],
      ],
    );
    await assert.rejects(
      db
        .prepare(
          "UPDATE ai_daily_usage SET state='sent' WHERE attempt_id='old-delayed'",
        )
        .run(),
    );
    await assert.rejects(
      db
        .prepare(
          "INSERT INTO synthetic_cutover_permits VALUES('old-delayed',?,?)",
        )
        .bind("a".repeat(64), alice)
        .run(),
    );
    assert.equal(
      (
        await db
          .prepare(
            "SELECT state FROM ai_daily_usage WHERE attempt_id='old-delayed'",
          )
          .first()
      ).state,
      "reserved",
    );
    await assert.rejects(add("old-direct", alice, "sent").run());
    // Already-sent legacy work remains accounted for and can settle; the
    // fence does not pretend it cancelled a provider request.
    await db
      .prepare(
        "UPDATE ai_daily_usage SET state='settled',charged_cost_micros=7 WHERE attempt_id='old-already-sent'",
      )
      .run();
    // The new path allocates its permit and reservation in one transaction.
    await db.batch([
      db
        .prepare("INSERT INTO synthetic_cutover_permits VALUES('new-bob',?,?)")
        .bind("a".repeat(64), bob),
      add("new-bob", bob, "prepared"),
      db.prepare(
        "UPDATE ai_daily_usage SET state='reserved' WHERE attempt_id='new-bob' AND state='prepared'",
      ),
    ]);
    await assert.rejects(
      db
        .prepare(
          "UPDATE ai_daily_usage SET principal_key=?,state='sent' WHERE attempt_id='new-bob'",
        )
        .bind(alice)
        .run(),
    );
    await db
      .prepare(
        "UPDATE ai_daily_usage SET state='sent' WHERE attempt_id='new-bob' AND state='reserved'",
      )
      .run();
    const sent = await db
      .prepare(
        "SELECT principal_key,state FROM ai_daily_usage WHERE attempt_id='new-bob'",
      )
      .first();
    assert.equal(sent.principal_key, bob);
    assert.equal(sent.state, "sent");
    assert.equal(
      (
        await db
          .prepare(
            "SELECT state FROM ai_daily_usage WHERE attempt_id='old-unknown'",
          )
          .first()
      ).state,
      "unknown",
    );
  });
}

test("D1: the fence stops the actual legacy daily-usage send transition", async (t) => {
  const api = await stage2Api(t, {
    additionalExports:
      'export {D1DailyUsage} from "./cloud/intake/daily-usage.ts";',
  });
  const mf = new Miniflare({
    modules: true,
    script: "export default {fetch(){return new Response('synthetic')}}",
    compatibilityDate: "2026-05-15",
    host: "127.0.0.1",
    port: 0,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    d1Databases: { DB: "cutover-actual-ledger" },
    d1Persist: false,
    outboundService: () => {
      throw Error("OUTBOUND_DISABLED");
    },
  });
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("DB");
  await db
    .prepare(
      "CREATE TABLE workbench_snapshot(id TEXT PRIMARY KEY,payload TEXT NOT NULL)",
    )
    .run();
  const schema = fs
    .readFileSync(
      new URL("../cloud/migrations/0012-ai-daily-usage.sql", import.meta.url),
      "utf8",
    )
    .replace(/^--.*$/gm, "");
  for (const statement of schema
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean))
    await db.prepare(statement).run();
  await db
    .prepare("INSERT INTO workbench_snapshot VALUES(?,?)")
    .bind(
      "stage2-budget:platform-ai-budget",
      JSON.stringify({
        schemaVersion: "platform-ai-budget-v2",
        policyHash: "a".repeat(64),
        revision: 0,
        reservations: [],
      }),
    )
    .run();
  const ledger = new api.D1DailyUsage(db, {
    now: () => new Date("2026-11-05T12:00:00Z"),
    disableMonetaryLimits: true,
  });
  const request = {
    principalKey: `native:${crypto.randomUUID()}`,
    attemptId: crypto.randomUUID(),
    requestHash: "b".repeat(64),
    purpose: "upload",
    questions: 0,
    reservedCostMicros: 1000,
  };
  await ledger.reserve(request);
  await db.batch([
    db.prepare(
      "CREATE TABLE synthetic_cutover_permits(attempt_id TEXT PRIMARY KEY,request_hash TEXT NOT NULL)",
    ),
    db.prepare(`CREATE TRIGGER synthetic_old_dispatch_fence BEFORE UPDATE OF state ON ai_daily_usage
      WHEN OLD.state='reserved' AND NEW.state='sent' AND NOT EXISTS
        (SELECT 1 FROM synthetic_cutover_permits p WHERE p.attempt_id=NEW.attempt_id AND p.request_hash=NEW.request_hash)
      BEGIN SELECT RAISE(ABORT,'OLD_DISPATCH_FENCED'); END`),
  ]);
  await assert.rejects(ledger.beforeSend(request), { code: "ATTEMPT_REPLAY" });
  const row = await db
    .prepare("SELECT state,sent_at FROM ai_daily_usage WHERE attempt_id=?")
    .bind(request.attemptId)
    .first();
  assert.equal(row.state, "reserved");
  assert.equal(row.sent_at, null);
});
