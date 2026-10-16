// Local SQLite regression; production shape/schema evidence is Actions 38894367042.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import {
  bindNativeOwner,
  runOwnerBindingCli,
} from "../scripts/bind-native-owner.mjs";

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
function setup(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec("PRAGMA foreign_keys=ON");
  for (const name of [
    "0002-isolated-account-preview.sql",
    "0004-student-email.sql",
    "0005-password-reset.sql",
    "0006-stage2-identity-audit.sql",
    "0010-owner-material-lifecycle.sql",
  ])
    db.exec(
      readFileSync(
        new URL("../cloud/migrations/" + name, import.meta.url),
        "utf8",
      ).split("-- Formal material")[0],
    );
  for (const [id, username] of [
    [OWNER, "provest"],
    [OTHER, "student_1"],
  ])
    db.prepare(
      "INSERT INTO auth_users(id,username,password_hash,role,created_at,student_email) VALUES(?,?,'private-credential','user',1,'private-email')",
    ).run(id, username);
  db.prepare("INSERT INTO user_workbench_snapshots VALUES(?,?)").run(
    OWNER,
    JSON.stringify({ private: "retained" }),
  );
  db.prepare("INSERT INTO account_profiles VALUES(?,'provest')").run(OWNER);
  const calls = [];
  const query = async (sql, params = []) => {
    calls.push(sql);
    return { success: true, results: db.prepare(sql).all(...params) };
  };
  const snapshot = () =>
    JSON.stringify(
      [
        "auth_users",
        "account_profiles",
        "user_workbench_snapshots",
        "account_legacy_owner_map",
        "account_grant_state",
        "account_capability_grants",
        "platform_legacy_owner",
      ].map((table) => db.prepare("SELECT * FROM " + table).all()),
    );
  return { db, query, calls, snapshot };
}
test("dry-run only SELECTs and emits counts, without account metadata", async (t) => {
  const f = setup(t),
    before = f.snapshot();
  const result = await bindNativeOwner({ query: f.query });
  assert.equal(result.mode, "dry-run");
  assert.equal(result.status, "ready");
  assert.equal(result.counts.native_provest, 1);
  assert.equal(result.counts.native_owners, 0);
  assert.ok(f.calls.every((sql) => /^SELECT\b/.test(sql)));
  assert.equal(f.snapshot(), before);
  for (const privateValue of [
    OWNER,
    OTHER,
    "private-credential",
    "private-email",
    "retained",
  ])
    assert.equal(JSON.stringify(result).includes(privateValue), false);
});
test("apply inserts only native owner once; replay preserves revision and all existing data", async (t) => {
  const f = setup(t),
    before = f.snapshot();
  const first = await bindNativeOwner({ query: f.query, apply: true });
  assert.equal(first.status, "bound");
  assert.equal(first.counts.matching_owner, 1);
  const binding = f.db.prepare("SELECT * FROM platform_owner").get();
  assert.equal(binding.user_id, OWNER);
  assert.equal(f.snapshot(), before);
  const second = await bindNativeOwner({ query: f.query, apply: true });
  assert.equal(second.status, "already-bound");
  assert.deepEqual(f.db.prepare("SELECT * FROM platform_owner").get(), binding);
  assert.equal(f.calls.filter((sql) => /^INSERT\b/.test(sql)).length, 1);
  assert.ok(
    f.calls.every((sql) => /^(SELECT|INSERT INTO platform_owner)\b/.test(sql)),
  );
});
for (const [name, mutate, code] of [
  [
    "missing provest",
    (db) =>
      db
        .prepare("UPDATE auth_users SET username='renamed' WHERE id=?")
        .run(OWNER),
    "NATIVE_PROVEST_NOT_ACTIVE_UNIQUE",
  ],
  [
    "another native owner",
    (db) =>
      db.prepare("INSERT INTO platform_owner VALUES(1,?,'other')").run(OTHER),
    "OWNER_BINDING_CONFLICT",
  ],
  [
    "legacy owner",
    (db) =>
      db
        .prepare(
          "INSERT INTO platform_legacy_owner VALUES(1,'legacy:admin','legacy',1,?,?,'existing')",
        )
        .run(OWNER, OTHER),
    "OWNER_BINDING_CONFLICT",
  ],
  [
    "deactivated provest",
    (db) =>
      db
        .prepare(
          "INSERT INTO account_lifecycle VALUES(?,'deactivated',?,'2026-10-16')",
        )
        .run(OWNER, OTHER),
    "NATIVE_PROVEST_NOT_ACTIVE_UNIQUE",
  ],
  [
    "mapped legacy identity",
    (db) =>
      db
        .prepare(
          "INSERT INTO account_legacy_owner_map VALUES('admin',?,'existing','map','trusted','2026-10-01','2026-10-02')",
        )
        .run(OWNER),
    "NATIVE_PROVEST_IDENTITY_CONFLICT",
  ],
])
  test(name + " fails without modifying ownership or user data", async (t) => {
    const f = setup(t);
    mutate(f.db);
    const before = f.snapshot(),
      owners = f.db.prepare("SELECT * FROM platform_owner").all();
    await assert.rejects(bindNativeOwner({ query: f.query, apply: true }), {
      code,
    });
    assert.deepEqual(
      f.db.prepare("SELECT * FROM platform_owner").all(),
      owners,
    );
    assert.equal(f.snapshot(), before);
    assert.ok(f.calls.every((sql) => /^SELECT\b/.test(sql)));
  });
test("a rename between inspection and insert cannot bind a replacement account", async (t) => {
  const f = setup(t);
  const query = async (sql, params) => {
    if (/^INSERT\b/.test(sql)) {
      f.db
        .prepare("UPDATE auth_users SET username='renamed' WHERE id=?")
        .run(OWNER);
      f.db
        .prepare("UPDATE auth_users SET username='provest' WHERE id=?")
        .run(OTHER);
    }
    return f.query(sql, params);
  };
  await assert.rejects(bindNativeOwner({ query, apply: true }), {
    code: "OWNER_BINDING_NOT_CONFIRMED",
  });
  assert.equal(
    f.db.prepare("SELECT COUNT(*) n FROM platform_owner").get().n,
    0,
  );
});
test("ignored INSERT is reported as unconfirmed, not successful", async (t) => {
  const f = setup(t);
  f.db.exec(
    "CREATE TRIGGER ignore_binding BEFORE INSERT ON platform_owner BEGIN SELECT RAISE(IGNORE); END",
  );
  await assert.rejects(bindNativeOwner({ query: f.query, apply: true }), {
    code: "OWNER_BINDING_NOT_CONFIRMED",
  });
  assert.equal(
    f.db.prepare("SELECT COUNT(*) n FROM platform_owner").get().n,
    0,
  );
});
test("CLI requires Actions and user-triggered workflow for any production write", async (t) => {
  const f = setup(t);
  await assert.rejects(runOwnerBindingCli(["--apply"], {}, f.query), {
    code: "GITHUB_ACTIONS_REQUIRED",
  });
  await assert.rejects(
    runOwnerBindingCli(
      ["--apply"],
      { GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "push" },
      f.query,
    ),
    { code: "USER_WORKFLOW_REQUIRED" },
  );
  assert.equal(f.calls.length, 0);
  assert.equal(
    (
      await runOwnerBindingCli(
        [],
        { GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "push" },
        f.query,
      )
    ).status,
    "ready",
  );
});
