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
  const now = Date.now();
  const ticket = (id, digit, expired = false) =>
    db
      .prepare("INSERT INTO auth_password_reset_tokens VALUES(?,?,?,?)")
      .run(
        digit.repeat(64),
        id,
        now - (expired ? 1800000 : 1000),
        now + (expired ? -900000 : 600000),
      );
  ticket(OWNER, "a");
  ticket(OWNER, "b", true);
  ticket(OTHER, "c");
  ticket(OTHER, "d", true);
  for (const [id, digit] of [
    [OWNER, "1"],
    [OTHER, "2"],
  ])
    db.prepare("INSERT INTO auth_sessions VALUES(?,?,'user',?,?,?)").run(
      digit.repeat(64),
      id,
      now,
      now,
      now + 3600000,
    );
  const calls = [];
  const query = async (sql, params = []) => {
    calls.push(sql);
    return { success: true, results: db.prepare(sql).all(...params) };
  };
  const snapshot = () =>
    JSON.stringify(
      [
        "auth_users",
        "auth_sessions",
        "account_profiles",
        "user_workbench_snapshots",
        "account_legacy_owner_map",
        "account_grant_state",
        "account_capability_grants",
        "platform_legacy_owner",
      ].map((table) => db.prepare("SELECT * FROM " + table).all()),
    );
  return { db, query, calls, snapshot, ticket };
}
test("dry-run only SELECTs and emits counts, without account metadata", async (t) => {
  const f = setup(t),
    before = f.snapshot();
  const result = await bindNativeOwner({ query: f.query });
  assert.equal(result.mode, "dry-run");
  assert.equal(result.status, "ready");
  assert.equal(result.counts.native_provest, 1);
  assert.equal(result.counts.native_owners, 0);
  assert.equal(result.counts.reset_tickets_all, 2);
  assert.equal(result.counts.reset_tickets_unexpired, 1);
  assert.equal(
    f.db.prepare("SELECT COUNT(*) n FROM auth_password_reset_tokens").get().n,
    4,
  );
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
  assert.equal(first.counts.reset_tickets_all, 0);
  assert.equal(first.counts.reset_tickets_unexpired, 0);
  assert.equal(first.resetTicketsRevoked, 2);
  assert.equal(
    f.db
      .prepare(
        "SELECT COUNT(*) n FROM auth_password_reset_tokens WHERE user_id=?",
      )
      .get(OTHER).n,
    2,
  );
  const binding = f.db.prepare("SELECT * FROM platform_owner").get();
  assert.equal(binding.user_id, OWNER);
  assert.equal(f.snapshot(), before);
  const second = await bindNativeOwner({ query: f.query, apply: true });
  assert.equal(second.status, "already-bound");
  assert.equal(second.resetTicketsRevoked, 0);
  assert.deepEqual(f.db.prepare("SELECT * FROM platform_owner").get(), binding);
  assert.equal(f.calls.filter((sql) => /^INSERT\b/.test(sql)).length, 1);
  assert.ok(
    f.calls.every((sql) =>
      /^(SELECT|INSERT INTO platform_owner|DELETE FROM auth_password_reset_tokens)\b/.test(
        sql,
      ),
    ),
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

test("already-bound replay also revokes later tickets without changing the binding, credentials or sessions", async (t) => {
  const f = setup(t);
  await bindNativeOwner({ query: f.query, apply: true });
  const binding = f.db.prepare("SELECT * FROM platform_owner").get();
  const before = f.snapshot();
  f.ticket(OWNER, "e");
  const result = await bindNativeOwner({ query: f.query, apply: true });
  assert.equal(result.status, "already-bound");
  assert.equal(result.resetTicketsRevoked, 1);
  assert.equal(result.counts.reset_tickets_all, 0);
  assert.deepEqual(f.db.prepare("SELECT * FROM platform_owner").get(), binding);
  assert.equal(f.snapshot(), before);
  assert.equal(
    f.db
      .prepare(
        "SELECT COUNT(*) n FROM auth_password_reset_tokens WHERE user_id=?",
      )
      .get(OTHER).n,
    2,
  );
});

test("ignored ticket revocation blocks a new grant", async (t) => {
  const f = setup(t);
  f.db.exec(
    "CREATE TRIGGER ignore_ticket_delete BEFORE DELETE ON auth_password_reset_tokens BEGIN SELECT RAISE(IGNORE); END",
  );
  await assert.rejects(bindNativeOwner({ query: f.query, apply: true }), {
    code: "RESET_TICKET_REVOCATION_NOT_CONFIRMED",
  });
  assert.equal(
    f.db.prepare("SELECT COUNT(*) n FROM platform_owner").get().n,
    0,
  );
  assert.equal(
    f.db.prepare("SELECT COUNT(*) n FROM auth_password_reset_tokens").get().n,
    4,
  );
  assert.equal(
    f.calls.some((sql) => /^INSERT\b/.test(sql)),
    false,
  );
});

test("a ticket appearing after revocation blocks the owner INSERT atomically", async (t) => {
  const f = setup(t);
  const query = async (sql, params) => {
    if (/^INSERT INTO platform_owner/.test(sql)) f.ticket(OWNER, "e");
    return f.query(sql, params);
  };
  await assert.rejects(bindNativeOwner({ query, apply: true }), {
    code: "OWNER_BINDING_NOT_CONFIRMED",
  });
  assert.equal(
    f.db.prepare("SELECT COUNT(*) n FROM platform_owner").get().n,
    0,
  );
  assert.equal(
    f.db
      .prepare(
        "SELECT COUNT(*) n FROM auth_password_reset_tokens WHERE user_id=?",
      )
      .get(OWNER).n,
    1,
  );
  assert.equal(
    f.db
      .prepare(
        "SELECT COUNT(*) n FROM auth_password_reset_tokens WHERE user_id=?",
      )
      .get(OTHER).n,
    2,
  );
});

for (const [name, mutate] of [
  [
    "rename/replacement",
    (db) => {
      db.prepare("UPDATE auth_users SET username='renamed' WHERE id=?").run(
        OWNER,
      );
      db.prepare("UPDATE auth_users SET username='provest' WHERE id=?").run(
        OTHER,
      );
    },
  ],
  [
    "deactivation",
    (db) =>
      db
        .prepare(
          "INSERT INTO account_lifecycle VALUES(?,'deactivated',?,'2026-10-16')",
        )
        .run(OWNER, OTHER),
  ],
  [
    "different owner",
    (db) =>
      db.prepare("INSERT INTO platform_owner VALUES(1,?,'other')").run(OTHER),
  ],
])
  test(
    name + " before revocation leaves every ticket untouched and cannot grant",
    async (t) => {
      const f = setup(t);
      let changed = false;
      const query = async (sql, params) => {
        if (!changed && /^DELETE\b/.test(sql)) {
          changed = true;
          mutate(f.db);
        }
        return f.query(sql, params);
      };
      await assert.rejects(bindNativeOwner({ query, apply: true }));
      assert.equal(
        f.db.prepare("SELECT COUNT(*) n FROM auth_password_reset_tokens").get()
          .n,
        4,
      );
      assert.equal(
        f.db
          .prepare("SELECT COUNT(*) n FROM platform_owner WHERE user_id=?")
          .get(OWNER).n,
        0,
      );
    },
  );

test("failed grant can be replayed after safe revocation without touching unrelated tickets", async (t) => {
  const f = setup(t);
  const before = f.snapshot();
  f.db.exec(
    "CREATE TRIGGER ignore_binding BEFORE INSERT ON platform_owner BEGIN SELECT RAISE(IGNORE); END",
  );
  await assert.rejects(bindNativeOwner({ query: f.query, apply: true }), {
    code: "OWNER_BINDING_NOT_CONFIRMED",
  });
  assert.equal(
    f.db
      .prepare(
        "SELECT COUNT(*) n FROM auth_password_reset_tokens WHERE user_id=?",
      )
      .get(OWNER).n,
    0,
  );
  f.db.exec("DROP TRIGGER ignore_binding");
  const replay = await bindNativeOwner({ query: f.query, apply: true });
  assert.equal(replay.status, "bound");
  assert.equal(replay.resetTicketsRevoked, 0);
  assert.equal(f.snapshot(), before);
  assert.equal(
    f.db
      .prepare(
        "SELECT COUNT(*) n FROM auth_password_reset_tokens WHERE user_id=?",
      )
      .get(OTHER).n,
    2,
  );
});
