// Local workerd + D1 only; the two inputs and all credentials are synthetic.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { Miniflare, NoOpLog } from "miniflare";
import { createTestSchema } from "./fixtures/test-schema.mjs";
import { emailVerificationSchemaPlan } from "../scripts/email-verification-schema-plan.mjs";
import {
  sealSyntheticPlanCSource,
  rehearseSyntheticPlanC,
} from "../scripts/plan-c-synthetic-restore.mjs";
import { hashPassword, tokenHash } from "../cloud/account-crypto.mjs";
import {
  emailCodeDigest,
  registrationInviteDigest,
} from "../cloud/email-code-crypto.mjs";

const app = path.resolve(import.meta.dirname, ".."),
  dir = mkdtempSync(path.join(tmpdir(), "synthetic-plan-c-worker-"));
const require = createRequire(path.join(app, "package.json")),
  { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  );
const bundle = path.join(dir, "worker.mjs");
await build({
  stdin: {
    contents: `import {cloudRequest} from './cloud/handler.ts';import {installLocalEmailMock} from './cloud/local-email-mock.ts';const messages=[];installLocalEmailMock(async m=>messages.push(m));export default {async fetch(r,e,c){if(new URL(r.url).pathname==='/__synthetic_mail')return Response.json(messages);return (await cloudRequest(r,e,p=>c.waitUntil(p)))||new Response('synthetic fixture');}}`,
    resolveDir: app,
    sourcefile: "plan-c-worker.mjs",
  },
  outfile: bundle,
  bundle: true,
  platform: "neutral",
  format: "esm",
  mainFields: ["module", "main"],
  external: ["cloudflare:workers", "node:*"],
  logLevel: "silent",
});
after(() => rmSync(dir, { recursive: true, force: true }));

test("restored synthetic D1 rejects old sessions/password and uses only the current verified email", async () => {
  const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    now = Date.now();
  const oldPassword = "Synthetic old password!",
    newPassword = "Synthetic new password!",
    oldHash = await hashPassword(oldPassword),
    newHash = await hashPassword(newPassword);
  const oldToken = "v2." + "1".repeat(64),
    currentToken = "v2." + "2".repeat(64),
    oldResetToken = "3".repeat(64),
    oldInviteToken = "4".repeat(64),
    beta = "synthetic-registration-password",
    secret = "synthetic-fixture-only-key-not-for-deployment";
  async function database(current) {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys=ON");
    db.exec(createTestSchema().sql);
    db.exec(emailVerificationSchemaPlan().sql);
    for (const [id, name] of [
      [A, "fixture_alice"],
      [B, "fixture_bob"],
    ]) {
      db.prepare(
        "INSERT INTO auth_users(id,username,password_hash,role,created_at) VALUES(?,?,?,'user',1)",
      ).run(id, name, current ? newHash : oldHash);
      db.prepare("INSERT INTO user_workbench_snapshots VALUES(?,?)").run(
        id,
        JSON.stringify({
          syntheticOwner: name,
          answer: current ? "current" : "backup",
          score: 7,
        }),
      );
    }
    db.prepare("INSERT INTO platform_owner VALUES(1,?,'fixture')").run(A);
    const emailRevision = current
      ? "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"
      : "ffffffff-ffff-4fff-8fff-ffffffffffff";
    db.prepare("INSERT INTO verified_account_emails VALUES(?,?,?,?)").run(
      B,
      current ? "current@synthetic.invalid" : "old@synthetic.invalid",
      emailRevision,
      now - 1000,
    );
    db.prepare("INSERT INTO auth_sessions VALUES(?,?,'user',?,?,?)").run(
      await tokenHash(current ? currentToken : oldToken),
      B,
      now - 1000,
      now - 1000,
      now + 86400000,
    );
    db.prepare("INSERT INTO auth_password_reset_tokens VALUES(?,?,?,?)").run(
      await tokenHash(oldResetToken),
      B,
      now - 1000,
      now + 100000,
    );
    const invite = "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      issued = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    db.prepare(
      "INSERT INTO registration_email_invites(id,token_hash,email,created_by,created_at,expires_at,revoked_at,revocation_id) VALUES(?,?,?,?,?,?,?,?)",
    ).run(
      invite,
      await registrationInviteDigest(secret, oldInviteToken),
      "invited@synthetic.invalid",
      A,
      now - 1000,
      now + 100000,
      current ? now - 500 : null,
      current ? "99999999-9999-4999-8999-999999999999" : null,
    );
    db.prepare(
      "INSERT INTO registration_email_invite_events VALUES(?,?,?,'issued',?)",
    ).run(issued, invite, A, now - 1000);
    if (current)
      db.prepare(
        "INSERT INTO registration_email_invite_events VALUES(?,?,?,'revoked',?)",
      ).run("88888888-8888-4888-8888-888888888888", invite, A, now - 500);
    const challengeId = "77777777-7777-4777-8777-777777777777",
      codeDigest = await emailCodeDigest(secret, {
        challengeId,
        userId: B,
        emailRevision,
        purpose: "reset-password",
        code: "123456",
      });
    db.prepare(
      "INSERT INTO email_verification_challenges(id,user_id,purpose,email,email_revision,password_snapshot,code_digest,created_at,expires_at) VALUES(?,?,'reset-password',?,?,?,?,?,?)",
    ).run(
      challengeId,
      B,
      current ? "current@synthetic.invalid" : "old@synthetic.invalid",
      emailRevision,
      current ? newHash : oldHash,
      codeDigest,
      now - 1000,
      now + 100000,
    );
    return db;
  }
  const backup = await database(false),
    current = await database(true);
  let target, runtime;
  try {
    const restored = await rehearseSyntheticPlanC({
      backupProof: sealSyntheticPlanCSource(backup, "backup"),
      currentIdentityProof: sealSyntheticPlanCSource(
        current,
        "current-identity",
      ),
      now,
    });
    target = restored.target;
    assert.equal(restored.receipt.grantsProductionAdmission, false);
    runtime = new Miniflare({
      modules: [{ type: "ESModule", path: bundle }],
      modulesRoot: dir,
      compatibilityDate: "2026-05-15",
      compatibilityFlags: ["nodejs_compat"],
      host: "127.0.0.1",
      port: 0,
      inspectorPort: 0,
      cf: false,
      log: new NoOpLog(),
      d1Databases: { DB: "synthetic-plan-c-worker" },
      d1Persist: false,
      bindings: {
        ACCOUNT_PREVIEW: "isolated-local",
        ACCOUNT_PREVIEW_HTTP_ORIGIN: "http://localhost",
        EMAIL_VERIFICATION_PREVIEW: "isolated-local",
        EMAIL_CODE_SECRET: "synthetic-fixture-only-key-not-for-deployment",
        REGISTRATION_PASSWORD_HASH: await tokenHash(beta),
        REGISTRATION_ALLOWED_EMAIL_DOMAINS: "school.synthetic.invalid",
      },
      outboundService: () => {
        throw Error("external access forbidden");
      },
    });
    const DB = await runtime.getD1Database("DB");
    const schema = target
      .prepare(
        "SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND sql IS NOT NULL ORDER BY type,name",
      )
      .all();
    for (const type of ["table", "index"])
      for (const row of schema.filter((r) => r.type === type))
        await DB.prepare(row.sql).run();
    const statements = [DB.prepare("PRAGMA defer_foreign_keys=ON")];
    for (const row of schema.filter((r) => r.type === "table")) {
      const name = '"' + row.name.replaceAll('"', '""') + '"',
        columns = target
          .prepare(`PRAGMA table_xinfo(${name})`)
          .all()
          .filter((c) => c.hidden === 0)
          .map((c) => c.name);
      const quote = (s) => '"' + s.replaceAll('"', '""') + '"';
      const insert = `INSERT INTO ${name}(${columns.map(quote).join(",")}) VALUES(${columns.map(() => "?").join(",")})`;
      for (const value of target.prepare(`SELECT * FROM ${name}`).all())
        statements.push(
          DB.prepare(insert).bind(...columns.map((c) => value[c])),
        );
    }
    await DB.batch(statements);
    for (const type of ["view", "trigger"])
      for (const row of schema.filter((r) => r.type === type))
        await DB.prepare(row.sql).run();
    assert.equal(
      (await DB.prepare("PRAGMA foreign_key_check").all()).results.length,
      0,
    );
    let ip = 0;
    async function call(route, { method = "GET", cookie = "", fields } = {}) {
      const response = await runtime.dispatchFetch("http://localhost" + route, {
        method,
        headers: {
          "CF-Connecting-IP": `192.0.2.${++ip}`,
          "Sec-Fetch-Site": "same-origin",
          ...(cookie ? { Cookie: cookie } : {}),
          ...(method === "POST"
            ? {
                Origin: "http://localhost",
                "Content-Type": "application/x-www-form-urlencoded",
              }
            : {}),
        },
        ...(fields ? { body: new URLSearchParams(fields).toString() } : {}),
        redirect: "manual",
      });
      return {
        status: response.status,
        headers: response.headers,
        text: await response.text(),
      };
    }
    const cookie = (r, name) =>
      r.headers
        .getSetCookie()
        .map((v) => v.split(";")[0])
        .find((v) => v.startsWith(name + "="));
    const csrf = (r) =>
      r.text.match(/name="csrfToken" value="([a-f0-9]{64})"/)?.[1] ||
      r.text.match(/\b(?:let|const) csrfToken="([a-f0-9]{64})"/)?.[1];
    assert.equal(
      (await call("/auth/me", { cookie: `workbench-local=${oldToken}` }))
        .status,
      401,
    );
    assert.equal(
      (await call("/auth/me", { cookie: `workbench-local=${currentToken}` }))
        .status,
      401,
    );
    async function login(password) {
      const p = await call("/auth/login");
      return call("/auth/login", {
        method: "POST",
        cookie: cookie(p, "workbench-local-csrf"),
        fields: { username: "fixture_bob", password, csrfToken: csrf(p) },
      });
    }
    assert.equal((await login(oldPassword)).status, 401);
    const valid = await login(newPassword);
    assert.equal(valid.status, 303);
    const registerPage = await call("/auth/register");
    const oldInvite = await call("/auth/register", {
      method: "POST",
      cookie: cookie(registerPage, "workbench-local-csrf"),
      fields: {
        csrfToken: csrf(registerPage),
        username: "fixture_guest",
        studentEmail: "invited@synthetic.invalid",
        password: newPassword,
        confirmPassword: newPassword,
        registrationPassword: beta,
        registrationInvite: oldInviteToken,
      },
    });
    assert.notEqual(oldInvite.status, 303);
    assert.equal(
      (
        await DB.prepare(
          "SELECT count(*) n FROM auth_users WHERE username='fixture_guest'",
        ).first()
      ).n,
      0,
    );
    const resetPage = await call("/auth/reset");
    const oldReset = await call("/auth/reset", {
      method: "POST",
      cookie: cookie(resetPage, "workbench-local-csrf"),
      fields: {
        csrfToken: csrf(resetPage),
        token: oldResetToken,
        password: newPassword,
        confirmPassword: newPassword,
      },
    });
    assert.equal(oldReset.status, 400);
    const codePage = await call("/auth/email-recovery");
    const oldCode = await call("/auth/email-recovery", {
      method: "POST",
      cookie: cookie(codePage, "workbench-local-csrf"),
      fields: {
        csrfToken: csrf(codePage),
        action: "redeem",
        username: "fixture_bob",
        email: "current@synthetic.invalid",
        code: "123456",
        password: newPassword,
        confirmPassword: newPassword,
      },
    });
    assert.match(oldCode.text, /结果未确认/);
    async function issue(email) {
      const p = await call("/auth/email-recovery");
      return call("/auth/email-recovery", {
        method: "POST",
        cookie: cookie(p, "workbench-local-csrf"),
        fields: {
          csrfToken: csrf(p),
          action: "issue",
          username: "fixture_bob",
          email,
        },
      });
    }
    assert.match(
      (await issue("old@synthetic.invalid")).text,
      /如果账号和已验证邮箱匹配/,
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(JSON.parse((await call("/__synthetic_mail")).text).length, 0);
    assert.match(
      (await issue("current@synthetic.invalid")).text,
      /如果账号和已验证邮箱匹配/,
    );
    let messages = [];
    for (let i = 0; i < 40; i++) {
      messages = JSON.parse((await call("/__synthetic_mail")).text);
      if (messages.length) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(messages.length, 1);
    assert.equal(messages[0].email, "current@synthetic.invalid");
    for (const [id, name] of [
      [A, "fixture_alice"],
      [B, "fixture_bob"],
    ]) {
      const row = await DB.prepare(
        "SELECT payload FROM user_workbench_snapshots WHERE user_id=?",
      )
        .bind(id)
        .first();
      const payload = JSON.parse(row.payload);
      assert.equal(payload.syntheticOwner, name);
      assert.equal(payload.answer, "backup");
      assert.equal(payload.score, 7);
    }
  } finally {
    if (runtime) await runtime.dispose();
    if (target) target.close();
    backup.close();
    current.close();
  }
});
