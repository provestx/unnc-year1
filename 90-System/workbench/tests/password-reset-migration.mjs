// Synthetic-only additive migration checks. No provider calls or real records.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { migratePasswordResetSchema } from "../scripts/migrate-cloud.mjs";

function fixture() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys=ON");
  for (const name of [
    "0002-isolated-account-preview",
    "0003-owner-task-content",
    "0004-student-email",
  ])
    db.exec(
      fs.readFileSync(
        new URL("../cloud/migrations/" + name + ".sql", import.meta.url),
        "utf8",
      ),
    );
  db.exec(`
    INSERT INTO auth_users VALUES('synthetic-donor','donor_demo','synthetic-old-hash-a','user',1,'donor@example.invalid');
    INSERT INTO auth_users VALUES('synthetic-companion','companion_demo','synthetic-old-hash-b','user',2,'companion@example.invalid');
    INSERT INTO auth_sessions VALUES('synthetic-session-a','synthetic-donor','user',1,2,3);
    INSERT INTO auth_sessions VALUES('synthetic-session-b','synthetic-companion','user',1,2,3);
    INSERT INTO user_workbench_snapshots VALUES('synthetic-donor','{"marker":"synthetic donor study data"}');
    INSERT INTO user_workbench_snapshots VALUES('synthetic-companion','{"marker":"synthetic companion study data"}');
    INSERT INTO user_files VALUES('synthetic-donor','example.md','c3ludGhldGlj','text/plain');
  `);
  const calls = [];
  const query = async (sql) => {
    calls.push(sql);
    if (/^(SELECT|PRAGMA)/.test(sql))
      return { success: true, results: db.prepare(sql).all() };
    db.exec(sql);
    return { success: true, results: [] };
  };
  const snapshot = () => {
    const tables = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name<>'auth_password_reset_tokens' ORDER BY name",
      )
      .all();
    return createHash("sha256")
      .update(
        JSON.stringify(
          tables.map(({ name }) => [
            name,
            db.prepare('SELECT * FROM "' + name + '" ORDER BY rowid').all(),
          ]),
        ),
      )
      .digest("hex");
  };
  return { db, calls, query, snapshot };
}

test("reset migration creates only token table/index and preserves all synthetic old values; replay emits no writes", async () => {
  const { db, query, calls, snapshot } = fixture();
  const original = snapshot();
  let assertions = 0;
  try {
    const first = await migratePasswordResetSchema({
      query,
      assertLease: async () => {
        assertions++;
      },
    });
    assert.deepEqual(first.createdTables, ["auth_password_reset_tokens"]);
    assert.deepEqual(first.createdIndexes, ["auth_password_reset_tokens_user"]);
    assert.equal(snapshot(), original);
    assert.equal(assertions, calls.length);
    db.prepare("INSERT INTO auth_password_reset_tokens VALUES(?,?,?,?)").run(
      "a".repeat(64),
      "synthetic-donor",
      100,
      200,
    );
    calls.length = 0;
    const second = await migratePasswordResetSchema({
      query,
      assertLease: async () => {},
    });
    assert.deepEqual(second.createdTables, []);
    assert.deepEqual(second.createdIndexes, []);
    assert.equal(second.countsAfter.auth_password_reset_tokens, 1);
    assert.equal(snapshot(), original);
    assert.ok(calls.every((sql) => /^(SELECT|PRAGMA)/.test(sql)));
    assert.throws(() =>
      db
        .prepare("INSERT INTO auth_password_reset_tokens VALUES(?,?,?,?)")
        .run("b".repeat(64), "synthetic-missing", 100, 200),
    );
    assert.throws(() =>
      db
        .prepare("INSERT INTO auth_password_reset_tokens VALUES(?,?,?,?)")
        .run("b".repeat(64), "synthetic-donor", 100, 900101),
    );
    assert.throws(() =>
      db
        .prepare("INSERT INTO auth_password_reset_tokens VALUES(?,?,?,?)")
        .run("raw-invalid-token", "synthetic-donor", 100, 200),
    );
  } finally {
    db.close();
  }
});

test("changed migration rejected before any database or lease access", async () => {
  let calls = 0;
  await assert.rejects(
    migratePasswordResetSchema({
      sql: "DROP TABLE auth_users;",
      query: async () => {
        calls++;
      },
      assertLease: async () => {
        calls++;
      },
    }),
    /评审/,
  );
  assert.equal(calls, 0);
});

test("incompatible table, view or index names stop before DDL without changing synthetic credentials", async () => {
  for (const ddl of [
    "CREATE TABLE auth_password_reset_tokens(token_hash TEXT PRIMARY KEY)",
    "CREATE VIEW auth_password_reset_tokens AS SELECT id AS token_hash FROM auth_users",
    "CREATE TABLE synthetic_other(value TEXT); CREATE INDEX auth_password_reset_tokens_user ON synthetic_other(value)",
  ]) {
    const { db, query, calls, snapshot } = fixture();
    db.exec(ddl);
    const original = snapshot();
    try {
      await assert.rejects(
        migratePasswordResetSchema({ query, assertLease: async () => {} }),
        /不兼容/,
      );
      assert.ok(calls.every((sql) => /^(SELECT|PRAGMA)/.test(sql)));
      assert.equal(snapshot(), original);
    } finally {
      db.close();
    }
  }
});

test("lease loss immediately before CREATE leaves old synthetic rows and schema unchanged", async () => {
  const { db, query, snapshot } = fixture();
  const original = snapshot();
  let stop = false;
  try {
    await assert.rejects(
      migratePasswordResetSchema({
        query: async (sql) => {
          const result = await query(sql);
          if (
            sql.startsWith("SELECT count(*)") &&
            sql.includes("account_task_content")
          )
            stop = true;
          return result;
        },
        assertLease: async () => {
          if (stop) throw new Error("synthetic lease lost");
        },
      }),
      /synthetic lease lost/,
    );
    assert.equal(snapshot(), original);
    assert.equal(
      db
        .prepare(
          "SELECT count(*) n FROM sqlite_master WHERE name='auth_password_reset_tokens'",
        )
        .get().n,
      0,
    );
  } finally {
    db.close();
  }
});

test("failed CREATE acknowledgment recovers safely on replay; malformed readback never authorizes deployment", async () => {
  const { db, query, snapshot } = fixture();
  const original = snapshot();
  let injected = false;
  try {
    await assert.rejects(
      migratePasswordResetSchema({
        query: async (sql) => {
          const result = await query(sql);
          if (!injected && sql.startsWith("CREATE TABLE")) {
            injected = true;
            throw new Error("synthetic acknowledgment failure");
          }
          return result;
        },
        assertLease: async () => {},
      }),
      /synthetic acknowledgment failure/,
    );
    assert.equal(snapshot(), original);
    const result = await migratePasswordResetSchema({
      query,
      assertLease: async () => {},
    });
    assert.deepEqual(result.createdTables, []);
    assert.deepEqual(result.createdIndexes, [
      "auth_password_reset_tokens_user",
    ]);
    assert.equal(snapshot(), original);
    await assert.rejects(
      migratePasswordResetSchema({
        query: async (sql) =>
          sql === "PRAGMA table_info(auth_password_reset_tokens)"
            ? { success: true, results: [] }
            : query(sql),
        assertLease: async () => {},
      }),
      /不兼容/,
    );
    assert.equal(snapshot(), original);
  } finally {
    db.close();
  }
});
