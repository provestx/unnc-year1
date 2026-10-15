// Actual SQLite transaction tests, exclusively synthetic accounts and state.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import {
  listResetAccounts,
  resetPassword,
  issueResetLink,
  redeemResetLink,
} from "../cloud/password-reset.mjs";
import { hashPassword, verifyPassword } from "../cloud/account-crypto.mjs";
import { resetAccessSchema } from "./stage2-access-reset-fixture.mjs";

const alice = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  username: "alice_synth",
};
const bob = {
  id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  username: "bob_synth",
};
const oldPassword = "Synthetic stage2 reset old password!";
const newPassword = "Synthetic stage2 reset replacement!";
const oldHash = await hashPassword(oldPassword);
const now = 1780000000000;
const origin = "https://stage2-reset.invalid";
const passwordInput = {
  ...alice,
  password: newPassword,
  confirmPassword: newPassword,
};
const linkInput = { ...alice, origin, now };
const fromLink = (link) =>
  new URLSearchParams(new URL(link.url).hash.slice(1)).get("token");

function driver(sql, controls = {}) {
  return {
    prepare(query) {
      const statement = sql.prepare(query);
      let bindings = [];
      const prepared = {
        bind(...values) {
          bindings = values;
          return prepared;
        },
        async first() {
          return statement.get(...bindings) || null;
        },
        async all() {
          if (controls.unavailableQuery?.test(query))
            return { success: false, results: [] };
          return { success: true, results: statement.all(...bindings) };
        },
        async run() {
          return prepared.execute();
        },
        execute() {
          const result = statement.run(...bindings);
          return { success: true, meta: { changes: Number(result.changes) } };
        },
      };
      return prepared;
    },
    async batch(statements) {
      controls.beforeBatch?.();
      sql.exec("BEGIN");
      try {
        const results = statements.map((statement) => statement.execute());
        sql.exec("COMMIT");
        return results;
      } catch (error) {
        sql.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

function fixture(controls = {}) {
  const sql = new DatabaseSync(":memory:");
  sql.exec("PRAGMA foreign_keys=ON");
  for (const file of [
    "0002-isolated-account-preview.sql",
    "0004-student-email.sql",
    "0005-password-reset.sql",
  ])
    sql.exec(
      readFileSync(
        new URL("../cloud/migrations/" + file, import.meta.url),
        "utf8",
      ),
    );
  sql.exec(resetAccessSchema);
  for (const account of [alice, bob]) {
    sql
      .prepare(
        "INSERT INTO auth_users(id,username,password_hash,role,created_at) VALUES(?,?,?,'user',?)",
      )
      .run(account.id, account.username, oldHash, now);
    sql
      .prepare(
        "INSERT INTO auth_sessions(token_hash,user_id,role,created_at,last_seen_at,expires_at) VALUES(?,?,'user',?,?,?)",
      )
      .run(
        account.id.replaceAll("-", "").repeat(2),
        account.id,
        now,
        now,
        now + 1,
      );
    sql
      .prepare(
        "INSERT INTO user_workbench_snapshots(user_id,payload) VALUES(?,?)",
      )
      .run(account.id, JSON.stringify({ privateMarker: account.username }));
  }
  return { sql, DB: driver(sql, controls) };
}

function protectedState(sql) {
  return [
    "auth_users",
    "auth_sessions",
    "auth_password_reset_tokens",
    "user_workbench_snapshots",
  ].map((table) => sql.prepare(`SELECT * FROM ${table} ORDER BY 1`).all());
}

const protections = [
  [
    "business administrator",
    (sql) =>
      sql
        .prepare("INSERT INTO account_capability_grants VALUES(?,?,?,NULL)")
        .run(alice.id, "business:manage", "synthetic-grant-1"),
  ],
  [
    "body administrator",
    (sql) =>
      sql
        .prepare("INSERT INTO account_capability_grants VALUES(?,?,?,NULL)")
        .run(alice.id, "business:body:read", "synthetic-grant-1"),
  ],
  [
    "assignment grant",
    (sql) =>
      sql
        .prepare("INSERT INTO account_capability_grants VALUES(?,?,?,NULL)")
        .run(alice.id, "platform:admins:assign", "synthetic-grant-1"),
  ],
  [
    "platform owner",
    (sql) =>
      sql
        .prepare("INSERT INTO platform_owner VALUES(1,?,?)")
        .run(alice.id, "synthetic-owner-1"),
  ],
  [
    "protected legacy owner mapping",
    (sql) =>
      sql
        .prepare("INSERT INTO account_legacy_owner_map VALUES(?,?,?,?)")
        .run(
          "legacy:admin",
          alice.id,
          "synthetic-only-evidence",
          "synthetic-map-1",
        ),
  ],
];

for (const [label, protect] of protections) {
  test(`${label} is excluded from lists, direct reset, ticket issue and pre-promotion ticket redemption`, async () => {
    const { sql, DB } = fixture();
    try {
      const token = fromLink(await issueResetLink(DB, linkInput));
      protect(sql);
      const before = protectedState(sql);
      assert.deepEqual(
        (await listResetAccounts(DB)).map((account) => account.id),
        [bob.id],
      );
      for (const operation of [
        () => resetPassword(DB, passwordInput),
        () => issueResetLink(DB, linkInput),
        () => redeemResetLink(DB, { token, ...passwordInput, now }),
      ]) {
        await assert.rejects(operation(), (error) => error.status === 400);
        assert.deepEqual(protectedState(sql), before);
      }
    } finally {
      sql.close();
    }
  });

  test(`${label} applied after the initial read fences every final reset CAS and ticket insert`, async () => {
    for (const kind of ["direct", "issue", "redeem"]) {
      const { sql, DB } = fixture();
      try {
        const token = fromLink(await issueResetLink(DB, linkInput));
        const before = protectedState(sql);
        const racing = driver(sql, { beforeBatch: () => protect(sql) });
        const operation =
          kind === "direct"
            ? resetPassword(racing, passwordInput)
            : kind === "issue"
              ? issueResetLink(racing, linkInput)
              : redeemResetLink(racing, { token, ...passwordInput, now });
        await assert.rejects(operation, (error) => error.status === 400);
        assert.deepEqual(protectedState(sql), before);
      } finally {
        sql.close();
      }
    }
  });
}

test("revoked administrator grants and another account's live privileges do not block an ordinary account", async () => {
  const { sql, DB } = fixture();
  try {
    sql
      .prepare("INSERT INTO account_capability_grants VALUES(?,?,?,?)")
      .run(alice.id, "business:manage", "revoked-1", "2026-10-12T00:00:00Z");
    sql
      .prepare("INSERT INTO platform_owner VALUES(1,?,?)")
      .run(bob.id, "owner-1");
    sql
      .prepare("INSERT INTO account_capability_grants VALUES(?,?,?,NULL)")
      .run(alice.id, "own:uploads:write", "ordinary-1");
    assert.deepEqual(
      (await listResetAccounts(DB)).map((account) => account.id),
      [alice.id],
    );
    assert.deepEqual(await resetPassword(DB, passwordInput), { ok: true });
    const hash = sql
      .prepare("SELECT password_hash FROM auth_users WHERE id=?")
      .get(alice.id).password_hash;
    assert.equal(await verifyPassword(newPassword, hash), true);
    assert.equal(
      sql.prepare("SELECT password_hash FROM auth_users WHERE id=?").get(bob.id)
        .password_hash === oldHash,
      true,
    );
  } finally {
    sql.close();
  }
});

for (const table of [
  "account_capability_grants",
  "platform_owner",
  "account_legacy_owner_map",
  "account_admin_audit",
]) {
  test(`missing ${table} fails closed across the entire reset API`, async () => {
    const { sql, DB } = fixture();
    try {
      const token = fromLink(await issueResetLink(DB, linkInput));
      const before = protectedState(sql);
      sql.exec(`DROP TABLE ${table}`);
      for (const operation of [
        () => listResetAccounts(DB),
        () => resetPassword(DB, passwordInput),
        () => issueResetLink(DB, linkInput),
        () => redeemResetLink(DB, { token, ...passwordInput, now }),
      ]) {
        await assert.rejects(operation(), (error) => {
          assert.equal(error.status, 503);
          assert.equal(error.message.includes(table), false);
          return true;
        });
        assert.deepEqual(protectedState(sql), before);
      }
    } finally {
      sql.close();
    }
  });
}

test("a failed permission-table read is not treated as an empty grant set", async () => {
  const { sql, DB } = fixture({
    unavailableQuery: /account_capability_grants/,
  });
  try {
    const before = protectedState(sql);
    await assert.rejects(
      listResetAccounts(DB),
      (error) => error.status === 503,
    );
    await assert.rejects(
      resetPassword(DB, passwordInput),
      (error) => error.status === 503,
    );
    await assert.rejects(
      issueResetLink(DB, linkInput),
      (error) => error.status === 503,
    );
    assert.deepEqual(protectedState(sql), before);
  } finally {
    sql.close();
  }
});

test("successful resets persist metadata-only approved and succeeded events bound to trusted server context", async () => {
  const { sql, DB } = fixture();
  try {
    const context = {
      requestId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      actorId: bob.id,
      grantRevision: "synthetic-actor-grant-1",
    };
    await resetPassword(DB, passwordInput, undefined, context);
    const events = sql
      .prepare("SELECT * FROM account_admin_audit ORDER BY rowid")
      .all();
    assert.deepEqual(
      events.map(({ phase }) => phase),
      ["approved", "succeeded"],
    );
    assert.ok(events.every((event) => event.request_id === context.requestId));
    assert.ok(events.every((event) => event.actor_id === bob.id));
    assert.ok(events.every((event) => event.target_id === alice.id));
    assert.ok(events.every((event) => event.target_owner === alice.id));
    assert.ok(
      events.every((event) => event.grant_revision === context.grantRevision),
    );
    const serialized = JSON.stringify(events);
    assert.equal(
      [oldPassword, newPassword, oldHash].some((secret) =>
        serialized.includes(secret),
      ),
      false,
    );
    assert.equal(serialized.includes("privateMarker"), false);
  } finally {
    sql.close();
  }
});

for (const phase of ["approved", "succeeded"]) {
  for (const failure of ["ABORT", "IGNORE"]) {
    test(`audit ${phase} ${failure} prevents direct reset, issue and redemption mutations`, async () => {
      for (const kind of ["direct", "issue", "redeem"]) {
        const { sql, DB } = fixture();
        try {
          const token = fromLink(await issueResetLink(DB, linkInput));
          sql.exec(`CREATE TRIGGER synthetic_audit_failure BEFORE INSERT ON account_admin_audit
            WHEN NEW.phase='${phase}' BEGIN SELECT RAISE(${failure}${failure === "ABORT" ? ",'synthetic audit failure'" : ""}); END`);
          const before = protectedState(sql);
          const operation =
            kind === "direct"
              ? resetPassword(DB, passwordInput)
              : kind === "issue"
                ? issueResetLink(DB, linkInput)
                : redeemResetLink(DB, { token, ...passwordInput, now });
          await assert.rejects(operation, (error) => {
            assert.equal(error.status, 503);
            assert.equal(error.message.includes("synthetic audit"), false);
            return true;
          });
          assert.deepEqual(protectedState(sql), before);
          const failures = sql
            .prepare(
              "SELECT phase FROM account_admin_audit WHERE phase='failed'",
            )
            .all();
          assert.equal(failures.length, 1);
        } finally {
          sql.close();
        }
      }
    });
  }
}

test("a corrupted completion event cannot satisfy the atomic audit gate", async () => {
  const { sql, DB } = fixture();
  try {
    const before = protectedState(sql);
    sql.exec(`CREATE TRIGGER synthetic_audit_corruption AFTER INSERT ON account_admin_audit
      WHEN NEW.phase='succeeded' BEGIN
      UPDATE account_admin_audit SET target_id='${bob.id}' WHERE event_id=NEW.event_id; END`);
    await assert.rejects(
      resetPassword(DB, passwordInput),
      (error) => error.status === 503,
    );
    assert.deepEqual(protectedState(sql), before);
    assert.equal(
      sql
        .prepare(
          "SELECT count(*) n FROM account_admin_audit WHERE phase='succeeded'",
        )
        .get().n,
      0,
    );
  } finally {
    sql.close();
  }
});

for (const table of ["auth_sessions", "auth_password_reset_tokens"]) {
  test(`silently ignored ${table} revocation rolls back both direct and link reset`, async () => {
    for (const kind of ["direct", "redeem"]) {
      const { sql, DB } = fixture();
      try {
        const token = fromLink(await issueResetLink(DB, linkInput));
        sql.exec(`CREATE TRIGGER synthetic_revocation_failure BEFORE DELETE ON ${table}
          WHEN OLD.user_id='${alice.id}' BEGIN SELECT RAISE(IGNORE); END`);
        const before = protectedState(sql);
        await assert.rejects(
          kind === "direct"
            ? resetPassword(DB, passwordInput)
            : redeemResetLink(DB, { token, ...passwordInput, now }),
          (error) => error.status === 503,
        );
        assert.deepEqual(protectedState(sql), before);
      } finally {
        sql.close();
      }
    }
  });
}

test("a silently ignored sibling-link revocation cannot return a new usable ticket", async () => {
  const { sql, DB } = fixture();
  try {
    await issueResetLink(DB, linkInput);
    sql.exec(`CREATE TRIGGER synthetic_sibling_failure BEFORE DELETE ON auth_password_reset_tokens
      WHEN OLD.user_id='${alice.id}' BEGIN SELECT RAISE(IGNORE); END`);
    const before = protectedState(sql);
    await assert.rejects(
      issueResetLink(DB, linkInput),
      (error) => error.status === 503,
    );
    assert.deepEqual(protectedState(sql), before);
  } finally {
    sql.close();
  }
});
