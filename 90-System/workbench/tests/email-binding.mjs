import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { hashPassword } from "../cloud/account-crypto.mjs";
import {
  startEmailBinding,
  confirmEmailBinding,
} from "../cloud/email-binding.mjs";
import { issueEmailReset, redeemEmailReset } from "../cloud/password-reset.mjs";
import { resetAccessSchema } from "./stage2-access-reset-fixture.mjs";

const key = "synthetic-fixture-only-key-not-for-deployment";
const userId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const sessionHash = "a".repeat(64);
const password = "synthetic password only";
const now = Date.now();

async function fixture() {
  const sql = new DatabaseSync(":memory:");
  for (const file of [
    "0002-isolated-account-preview.sql",
    "0004-student-email.sql",
    "0005-password-reset.sql",
  ])
    sql.exec(
      readFileSync(
        new URL(`../cloud/migrations/${file}`, import.meta.url),
        "utf8",
      ),
    );
  sql.exec(resetAccessSchema);
  sql.exec(
    readFileSync(
      new URL(
        "../cloud/migrations/0016-email-verification.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  sql
    .prepare("INSERT INTO auth_users VALUES(?,?,?,'user',?,?)")
    .run(
      userId,
      "student",
      await hashPassword(password),
      now,
      "old@synthetic.invalid",
    );
  sql
    .prepare("INSERT INTO auth_sessions VALUES(?,?,'user',?,?,?)")
    .run(sessionHash, userId, now, now, now + 86400000);
  const DB = {
    prepare(query) {
      const statement = sql.prepare(query);
      let values = [];
      const prepared = {
        bind(...args) {
          values = args;
          return prepared;
        },
        async first() {
          return statement.get(...values) ?? null;
        },
        async all() {
          return { success: true, results: statement.all(...values) };
        },
        run() {
          const r = statement.run(...values);
          return { success: true, meta: { changes: Number(r.changes) } };
        },
      };
      return prepared;
    },
    async batch(statements) {
      sql.exec("BEGIN");
      try {
        const result = statements.map((s) => s.run());
        sql.exec("COMMIT");
        return result;
      } catch (error) {
        sql.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return { DB, sql };
}

test("binding requires the current password and session, then consumes one code", async () => {
  const { DB, sql } = await fixture();
  let code;
  const request = {
    userId,
    sessionHash,
    email: "new@synthetic.invalid",
    password,
    secret: key,
    now,
    send: async (message) => {
      code = message.code;
    },
  };
  await assert.rejects(
    startEmailBinding(DB, { ...request, password: "wrong synthetic password" }),
  );
  assert.deepEqual(await startEmailBinding(DB, request), { state: "accepted" });
  await assert.rejects(
    confirmEmailBinding(DB, {
      userId,
      sessionHash,
      code: "999999" === code ? "888888" : "999999",
      secret: key,
      now,
    }),
  );
  assert.deepEqual(
    await confirmEmailBinding(DB, {
      userId,
      sessionHash,
      code,
      secret: key,
      now,
    }),
    { ok: true },
  );
  assert.equal(
    sql
      .prepare("SELECT email FROM verified_account_emails WHERE user_id=?")
      .get(userId).email,
    "new@synthetic.invalid",
  );
  await assert.rejects(
    confirmEmailBinding(DB, { userId, sessionHash, code, secret: key, now }),
  );
});

test("only a verified address can reset; successful redemption revokes sessions and tickets", async () => {
  const { DB, sql } = await fixture();
  let code;
  let sends = 0;
  const request = {
    username: "student",
    email: "old@synthetic.invalid",
    secret: key,
    now,
    send: async (m) => {
      sends++;
      code = m.code;
    },
  };
  assert.deepEqual(await issueEmailReset(DB, request), { ok: true });
  assert.equal(sends, 0);
  const revision = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  sql
    .prepare("INSERT INTO verified_account_emails VALUES(?,?,?,?)")
    .run(userId, request.email, revision, now);
  await issueEmailReset(DB, request);
  assert.equal(sends, 1);
  sql
    .prepare("INSERT INTO auth_password_reset_tokens VALUES(?,?,?,?)")
    .run("b".repeat(64), userId, now, now + 600000);
  const input = {
    ...request,
    code,
    password: "synthetic new password",
    confirmPassword: "synthetic new password",
  };
  assert.deepEqual(await redeemEmailReset(DB, input), { ok: true });
  assert.equal(sql.prepare("SELECT count(*) n FROM auth_sessions").get().n, 0);
  assert.equal(
    sql.prepare("SELECT count(*) n FROM auth_password_reset_tokens").get().n,
    0,
  );
  assert.equal(
    sql.prepare("SELECT count(*) n FROM email_verification_challenges").get().n,
    0,
  );
  await assert.rejects(redeemEmailReset(DB, input));
});

test("unknown send outcome remains unverified; expiration and cooldown apply", async () => {
  const { DB, sql } = await fixture();
  let code;
  const request = {
    userId,
    sessionHash,
    email: "new@synthetic.invalid",
    password,
    secret: key,
    now,
    send: async (message) => {
      code = message.code;
      throw new Error("synthetic unknown");
    },
  };
  assert.deepEqual(await startEmailBinding(DB, request), { state: "unknown" });
  await assert.rejects(startEmailBinding(DB, request));
  await assert.rejects(
    confirmEmailBinding(DB, {
      userId,
      sessionHash,
      code,
      secret: key,
      now: now + 600000,
    }),
  );
  assert.equal(
    sql.prepare("SELECT count(*) n FROM verified_account_emails").get().n,
    0,
  );
});

test("privilege changes and password changes invalidate pending codes", async () => {
  const { DB, sql } = await fixture();
  let code;
  sql
    .prepare("INSERT INTO verified_account_emails VALUES(?,?,?,?)")
    .run(
      userId,
      "old@synthetic.invalid",
      "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      now,
    );
  const request = {
    username: "student",
    email: "old@synthetic.invalid",
    secret: key,
    now,
    send: async (m) => {
      code = m.code;
    },
  };
  await issueEmailReset(DB, request);
  sql
    .prepare("INSERT INTO account_capability_grants VALUES(?,?,?,NULL)")
    .run(userId, "business:manage", "synthetic");
  sql
    .prepare("DELETE FROM account_capability_grants WHERE user_id=?")
    .run(userId);
  await assert.rejects(
    redeemEmailReset(DB, {
      ...request,
      code,
      password: "synthetic replacement",
      confirmPassword: "synthetic replacement",
    }),
  );
  assert.equal(
    sql.prepare("SELECT count(*) n FROM email_verification_challenges").get().n,
    0,
  );
});

test("changing a verified email invalidates the old reset request and link", async () => {
  const { DB, sql } = await fixture();
  let resetCode, bindCode;
  sql
    .prepare("INSERT INTO verified_account_emails VALUES(?,?,?,?)")
    .run(
      userId,
      "old@synthetic.invalid",
      "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      now,
    );
  const reset = {
    username: "student",
    email: "old@synthetic.invalid",
    secret: key,
    now,
    send: async (m) => {
      resetCode = m.code;
    },
  };
  await issueEmailReset(DB, reset);
  sql
    .prepare("INSERT INTO auth_password_reset_tokens VALUES(?,?,?,?)")
    .run("b".repeat(64), userId, now, now + 600000);
  await startEmailBinding(DB, {
    userId,
    sessionHash,
    email: "new@synthetic.invalid",
    password,
    secret: key,
    now,
    send: async (m) => {
      bindCode = m.code;
    },
  });
  await confirmEmailBinding(DB, {
    userId,
    sessionHash,
    code: bindCode,
    secret: key,
    now,
  });
  await assert.rejects(
    redeemEmailReset(DB, {
      ...reset,
      code: resetCode,
      password: "synthetic replacement",
      confirmPassword: "synthetic replacement",
    }),
  );
  assert.equal(
    sql.prepare("SELECT count(*) n FROM auth_password_reset_tokens").get().n,
    0,
  );
  assert.equal(
    sql.prepare("SELECT email FROM verified_account_emails").get().email,
    "new@synthetic.invalid",
  );
});

test("protected owner and other accounts cannot be reset using a verified email", async () => {
  const { DB, sql } = await fixture();
  let sends = 0;
  sql
    .prepare("INSERT INTO verified_account_emails VALUES(?,?,?,?)")
    .run(
      userId,
      "old@synthetic.invalid",
      "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      now,
    );
  sql
    .prepare("INSERT INTO platform_owner VALUES(1,?,?)")
    .run(userId, "synthetic");
  const request = {
    username: "student",
    email: "old@synthetic.invalid",
    secret: key,
    now,
    send: async () => {
      sends++;
    },
  };
  assert.deepEqual(await issueEmailReset(DB, request), { ok: true });
  assert.deepEqual(
    await issueEmailReset(DB, { ...request, username: "someone_else" }),
    { ok: true },
  );
  assert.equal(sends, 0);
});

test("five wrong guesses exhaust the challenge even when the correct code is later supplied", async () => {
  const { DB, sql } = await fixture();
  let code;
  await startEmailBinding(DB, {
    userId,
    sessionHash,
    email: "test@synthetic.invalid",
    password,
    secret: key,
    now,
    send: async (message) => {
      code = message.code;
    },
  });
  const wrong = code === "999999" ? "888888" : "999999";
  for (let i = 0; i < 5; i++)
    await assert.rejects(
      confirmEmailBinding(DB, {
        userId,
        sessionHash,
        code: wrong,
        secret: key,
        now,
      }),
    );
  await assert.rejects(
    confirmEmailBinding(DB, { userId, sessionHash, code, secret: key, now }),
  );
  assert.equal(
    sql.prepare("SELECT attempts FROM email_verification_challenges").get()
      .attempts,
    5,
  );
  assert.equal(
    sql.prepare("SELECT count(*) n FROM verified_account_emails").get().n,
    0,
  );
});

test("binding expiry is rechecked at the actual transaction boundary", async () => {
  const { DB, sql } = await fixture();
  let code;
  await startEmailBinding(DB, {
    userId,
    sessionHash,
    email: "edge@synthetic.invalid",
    password,
    secret: key,
    now,
    send: async (message) => {
      code = message.code;
    },
  });
  const batch = DB.batch;
  DB.batch = async (statements) => {
    const ended = Date.now() - 1;
    sql
      .prepare(
        "UPDATE email_verification_challenges SET expires_at=? WHERE user_id=?",
      )
      .run(ended, userId);
    return batch(statements);
  };
  await assert.rejects(
    confirmEmailBinding(DB, { userId, sessionHash, code, secret: key, now }),
  );
  assert.equal(
    sql.prepare("SELECT count(*) n FROM verified_account_emails").get().n,
    0,
  );
});

test("reset expiry is rechecked after password hashing and immediately at commit", async () => {
  const { DB, sql } = await fixture();
  let code;
  sql
    .prepare("INSERT INTO verified_account_emails VALUES(?,?,?,?)")
    .run(
      userId,
      "old@synthetic.invalid",
      "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      now,
    );
  const input = {
    username: "student",
    email: "old@synthetic.invalid",
    secret: key,
    now,
    send: async (message) => {
      code = message.code;
    },
  };
  await issueEmailReset(DB, input);
  const original = sql
    .prepare("SELECT password_hash FROM auth_users WHERE id=?")
    .get(userId).password_hash;
  const batch = DB.batch;
  DB.batch = async (statements) => {
    const ended = Date.now() - 1;
    sql
      .prepare(
        "UPDATE email_verification_challenges SET expires_at=? WHERE user_id=?",
      )
      .run(ended, userId);
    return batch(statements);
  };
  await assert.rejects(
    redeemEmailReset(DB, {
      ...input,
      code,
      password: "synthetic replacement",
      confirmPassword: "synthetic replacement",
    }),
  );
  assert.equal(
    sql.prepare("SELECT password_hash FROM auth_users WHERE id=?").get(userId)
      .password_hash,
    original,
  );
  assert.equal(
    sql
      .prepare("SELECT count(*) n FROM auth_sessions WHERE user_id=?")
      .get(userId).n,
    1,
  );
});
