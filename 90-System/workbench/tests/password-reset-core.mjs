// Synthetic, in-memory D1 model only. No remote databases or real identities.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { resetAccessSchema } from "./stage2-access-reset-fixture.mjs";
import {
  hashPassword,
  verifyPassword,
  tokenHash,
  passwordHashPattern,
} from "../cloud/account-crypto.mjs";
import {
  RESET_TTL,
  PasswordResetError,
  listResetAccounts,
  resetPassword,
  issueResetLink,
  redeemResetLink,
} from "../cloud/password-reset.mjs";

const app = path.resolve(import.meta.dirname, "..");
const oldPassword = "Synthetic old password 2026!";
const newPassword = "Synthetic new password 2026!";
const target = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  username: "student_a",
};
const origin = "https://synthetic.example.invalid";
const now = 1780000000000;
let oldHash;
before(async () => {
  oldHash = await hashPassword(oldPassword);
});
function d1(sql, options = {}) {
  return {
    prepare(query) {
      const statement = sql.prepare(query);
      let values = [];
      const prepared = {
        bind(...input) {
          values = input;
          return prepared;
        },
        async first() {
          return statement.get(...values) || null;
        },
        async all() {
          return { success: true, results: statement.all(...values) };
        },
        async run() {
          return prepared._run();
        },
        _run() {
          const result = statement.run(...values);
          return { success: true, meta: { changes: Number(result.changes) } };
        },
      };
      return prepared;
    },
    async batch(statements) {
      options.beforeBatch?.();
      sql.exec("BEGIN");
      try {
        const result = statements.map((statement, index) => {
          if (index === options.failAt)
            throw new Error("Synthetic driver error must remain private");
          return statement._run();
        });
        sql.exec("COMMIT");
        return result;
      } catch (error) {
        sql.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
function fixture(options = {}, migrated = true) {
  const sql = new DatabaseSync(":memory:");
  sql.exec("PRAGMA foreign_keys=ON");
  for (const name of [
    "0002-isolated-account-preview.sql",
    "0004-student-email.sql",
    ...(migrated ? ["0005-password-reset.sql"] : []),
  ])
    sql.exec(fs.readFileSync(path.join(app, "cloud/migrations", name), "utf8"));
  sql.exec(resetAccessSchema);
  sql
    .prepare(
      "INSERT INTO auth_users(id,username,password_hash,role,created_at,student_email) VALUES(?,?,?,'user',?,?)",
    )
    .run(target.id, target.username, oldHash, now, "synthetic@example.invalid");
  sql
    .prepare(
      "INSERT INTO auth_sessions(token_hash,user_id,role,created_at,last_seen_at,expires_at) VALUES(?,?,'user',?,?,?)",
    )
    .run("a".repeat(64), target.id, now, now, now + 86400000);
  sql
    .prepare(
      "INSERT INTO user_workbench_snapshots(user_id,payload) VALUES(?,?)",
    )
    .run(target.id, '{"synthetic":"unchanged learning data"}');
  return { sql, DB: d1(sql, options) };
}
const passwordInput = {
  ...target,
  password: newPassword,
  confirmPassword: newPassword,
};
const readHash = (sql) =>
  sql.prepare("SELECT password_hash FROM auth_users WHERE id=?").get(target.id)
    .password_hash;
const tokenFrom = (link) =>
  new URLSearchParams(new URL(link.url).hash.slice(1)).get("token");
function snapshot(sql) {
  return {
    users: sql.prepare("SELECT * FROM auth_users ORDER BY id").all(),
    sessions: sql
      .prepare("SELECT * FROM auth_sessions ORDER BY token_hash")
      .all(),
    links: sql
      .prepare("SELECT * FROM auth_password_reset_tokens ORDER BY token_hash")
      .all(),
    learning: sql
      .prepare("SELECT * FROM user_workbench_snapshots ORDER BY user_id")
      .all(),
  };
}

test("local and link flows share the exact existing scrypt format and atomic revocation", async () => {
  const { sql, DB } = fixture();
  try {
    const beforeLearning = snapshot(sql).learning;
    const link = await issueResetLink(DB, { ...target, origin, now });
    const token = tokenFrom(link);
    const stored = sql
      .prepare("SELECT * FROM auth_password_reset_tokens")
      .get();
    assert.equal(stored.token_hash, await tokenHash(token));
    assert.equal(link.expiresAt, now + RESET_TTL);
    assert.equal(new URL(link.url).search, "");
    assert.match(token, /^[a-f0-9]{64}$/);
    assert.equal(JSON.stringify(stored).includes(token), false);
    assert.deepEqual(await resetPassword(DB, passwordInput), { ok: true });
    const replacement = readHash(sql);
    assert.match(replacement, passwordHashPattern);
    assert.notEqual(replacement, oldHash);
    assert.equal(await verifyPassword(newPassword, replacement), true);
    assert.equal(await verifyPassword(oldPassword, replacement), false);
    assert.equal(
      sql.prepare("SELECT COUNT(*) n FROM auth_sessions").get().n,
      0,
    );
    assert.equal(
      sql.prepare("SELECT COUNT(*) n FROM auth_password_reset_tokens").get().n,
      0,
    );
    assert.deepEqual(snapshot(sql).learning, beforeLearning);
    await assert.rejects(
      redeemResetLink(DB, { token, ...passwordInput, now }),
      PasswordResetError,
    );
  } finally {
    sql.close();
  }
});
test("link consumption is single use and cancels every sibling link and session", async () => {
  const { sql, DB } = fixture();
  try {
    const link = await issueResetLink(DB, { ...target, origin, now });
    const token = tokenFrom(link);
    assert.deepEqual(
      await redeemResetLink(DB, { token, ...passwordInput, now }),
      { ok: true },
    );
    const after = snapshot(sql);
    await assert.rejects(
      redeemResetLink(DB, { token, ...passwordInput, now }),
      PasswordResetError,
    );
    assert.deepEqual(snapshot(sql), after);
    assert.equal(after.sessions.length, 0);
    assert.equal(after.links.length, 0);
  } finally {
    sql.close();
  }
});
test("expiry during hashing is checked again at commit and leaves credentials untouched", async () => {
  const { sql, DB } = fixture();
  try {
    const token = tokenFrom(
      await issueResetLink(DB, { ...target, origin, now }),
    );
    const before = snapshot(sql);
    let reads = 0;
    await assert.rejects(
      redeemResetLink(DB, {
        token,
        ...passwordInput,
        now: () => (++reads === 1 ? now + RESET_TTL - 1 : now + RESET_TTL),
      }),
      PasswordResetError,
    );
    assert.equal(reads, 2);
    assert.deepEqual(snapshot(sql), before);
  } finally {
    sql.close();
  }
});
test("transaction failure after UPDATE rolls back password, links and sessions and hides driver detail", async () => {
  const { sql, DB } = fixture();
  try {
    await issueResetLink(DB, { ...target, origin, now });
    const before = snapshot(sql);
    await assert.rejects(
      resetPassword(d1(sql, { failAt: 2 }), passwordInput),
      (error) => {
        assert.equal(error.status, 503);
        assert.equal(error.message.includes("Synthetic driver"), false);
        return true;
      },
    );
    assert.deepEqual(snapshot(sql), before);
  } finally {
    sql.close();
  }
});
test("a lost hash CAS cannot revoke the winning credential's sessions or links", async () => {
  const { sql, DB } = fixture();
  try {
    await issueResetLink(DB, { ...target, origin, now });
    const winningHash = await hashPassword("Synthetic winning password 2026!");
    const racing = d1(sql, {
      beforeBatch: () =>
        sql
          .prepare("UPDATE auth_users SET password_hash=? WHERE id=?")
          .run(winningHash, target.id),
    });
    const before = snapshot(sql);
    await assert.rejects(
      resetPassword(racing, passwordInput),
      PasswordResetError,
    );
    assert.equal(readHash(sql), winningHash);
    const after = snapshot(sql);
    assert.deepEqual(after.sessions, before.sessions);
    assert.deepEqual(after.links, before.links);
    assert.deepEqual(after.learning, before.learning);
  } finally {
    sql.close();
  }
});
test("link issuance CAS failure preserves an older link and a successful reissue invalidates it", async () => {
  const { sql, DB } = fixture();
  try {
    const first = await issueResetLink(DB, { ...target, origin, now });
    const winner = await hashPassword("Synthetic concurrent password 2026!");
    const racing = d1(sql, {
      beforeBatch: () =>
        sql
          .prepare("UPDATE auth_users SET password_hash=? WHERE id=?")
          .run(winner, target.id),
    });
    const priorLinks = snapshot(sql).links;
    await assert.rejects(
      issueResetLink(racing, { ...target, origin, now }),
      PasswordResetError,
    );
    assert.deepEqual(snapshot(sql).links, priorLinks);
    const second = await issueResetLink(DB, { ...target, origin, now });
    assert.notEqual(first.url, second.url);
    assert.equal(snapshot(sql).links.length, 1);
    await assert.rejects(
      redeemResetLink(DB, { token: tokenFrom(first), ...passwordInput, now }),
      PasswordResetError,
    );
  } finally {
    sql.close();
  }
});
test("stable ID and username must match; invalid input never clears the existing hash", async () => {
  const { sql, DB } = fixture();
  try {
    const before = snapshot(sql);
    await assert.rejects(
      resetPassword(DB, { ...passwordInput, username: "student_b" }),
      PasswordResetError,
    );
    await assert.rejects(
      resetPassword(DB, { ...passwordInput, confirmPassword: "different" }),
      PasswordResetError,
    );
    await assert.rejects(
      resetPassword(DB, {
        ...passwordInput,
        password: "short",
        confirmPassword: "short",
      }),
      PasswordResetError,
    );
    assert.deepEqual(snapshot(sql), before);
  } finally {
    sql.close();
  }
});
test("new reset operations fail closed without the additive schema", async () => {
  const { sql, DB } = fixture({}, false);
  try {
    await assert.rejects(
      listResetAccounts(DB),
      (error) => error.status === 503,
    );
    await assert.rejects(
      resetPassword(DB, passwordInput),
      (error) => error.status === 503,
    );
    assert.equal(readHash(sql), oldHash);
    assert.equal(
      sql.prepare("SELECT COUNT(*) n FROM auth_sessions").get().n,
      1,
    );
  } finally {
    sql.close();
  }
});
