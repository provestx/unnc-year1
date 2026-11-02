// Real auth-page script over loopback HTTP and actual isolated Miniflare D1.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { fixture } from "../fixtures/ordinary-maintenance-fixture.mjs";
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright"
);

test("ordinary registration 503 preserves inputs, sends no automatic retry, and refreshes CSRF only on manual retry", async (t) => {
  let f;
  const submissions = [];
  const server = http.createServer(async (incoming, outgoing) => {
    try {
      const chunks = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const bytes = Buffer.concat(chunks);
      if (incoming.method === "POST")
        submissions.push(
          new URLSearchParams(bytes.toString()).get("csrfToken"),
        );
      const request = new Request(origin + incoming.url, {
        method: incoming.method,
        headers: incoming.headers,
        ...(!["GET", "HEAD"].includes(incoming.method) ? { body: bytes } : {}),
      });
      const response = await f.api.withSiteMaintenanceRequest(
        request,
        f.env,
        f.api.sessionRole,
        () => f.api.cloudRequest(request, f.env),
      );
      if (!response) {
        outgoing.writeHead(200, { "Content-Type": "text/html" });
        outgoing.end("<h1>Synthetic registration complete</h1>");
        return;
      }
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      outgoing.writeHead(500);
      outgoing.end("Isolated test transport failed");
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://localhost:" + server.address().port;
  t.after(() => new Promise((resolve) => server.close(resolve)));
  f = await fixture(t, { requestOrigin: origin });
  await f.setMaintenance(false);
  await f.run(`CREATE TRIGGER synthetic_registration_abort BEFORE INSERT ON auth_sessions
    WHEN EXISTS(SELECT 1 FROM auth_users WHERE id=NEW.user_id AND username='browser_user')
    BEGIN SELECT RAISE(ABORT,'SYNTHETIC_INTERNAL_DATABASE_DETAIL'); END`);
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_EXECUTABLE,
    args: ["--no-sandbox"],
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(origin + "/auth/register");
  const values = {
    username: "browser_user",
    studentEmail: "browser@nottingham.edu.cn",
    password: "synthetic-password-only",
    confirmPassword: "synthetic-password-only",
    registrationPassword: "synthetic-registration",
  };
  for (const [name, value] of Object.entries(values))
    await page.locator(`[name="${name}"]`).fill(value);
  const failed = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      new URL(r.url()).pathname === "/auth/register",
  );
  await page
    .getByRole("button", { name: "创建账号并进入", exact: true })
    .click();
  const response = await failed;
  assert.equal(response.status(), 503);
  assert.equal(response.headers()["x-workbench-maintenance"], undefined);
  await page
    .getByText("服务暂时不可用，填写内容仍保留，请稍后再点一次重试。", {
      exact: true,
    })
    .waitFor();
  for (const [name, value] of Object.entries(values))
    assert.equal(await page.locator(`[name="${name}"]`).inputValue(), value);
  assert.equal(submissions.length, 1);
  assert.equal(
    await page
      .getByRole("button", { name: "创建账号并进入", exact: true })
      .isEnabled(),
    true,
  );
  assert.equal(
    await f.DB.prepare(
      "SELECT count(*) n FROM auth_users WHERE username='browser_user'",
    ).first("n"),
    0,
  );
  await f.run("DROP TRIGGER synthetic_registration_abort");
  const saved = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      new URL(r.url()).pathname === "/auth/register",
  );
  await page
    .getByRole("button", { name: "创建账号并进入", exact: true })
    .click();
  assert.equal((await saved).status(), 303);
  assert.equal(submissions.length, 2);
  assert.notEqual(submissions[0], submissions[1]);
  assert.equal(
    await f.DB.prepare(
      "SELECT count(*) n FROM auth_users WHERE username='browser_user'",
    ).first("n"),
    1,
  );
  assert.deepEqual(errors, []);
});

test("verified registration retains proof after username conflict and retries with fresh challenge", async (t) => {
  const fs = await import("node:fs");
  let f,
    delivered = "";
  const server = http.createServer(async (incoming, outgoing) => {
    try {
      const chunks = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const bytes = Buffer.concat(chunks);
      const request = new Request(origin + incoming.url, {
        method: incoming.method,
        headers: incoming.headers,
        ...(!["GET", "HEAD"].includes(incoming.method) ? { body: bytes } : {}),
      });
      const response = await f.api.withSiteMaintenanceRequest(
        request,
        f.env,
        f.api.sessionRole,
        () => f.api.cloudRequest(request, f.env),
      );
      if (!response) {
        outgoing.writeHead(200, { "Content-Type": "text/html" });
        return outgoing.end("<h1>Synthetic registration complete</h1>");
      }
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      outgoing.writeHead(500);
      outgoing.end("Isolated transport failed");
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://localhost:" + server.address().port;
  t.after(() => new Promise((resolve) => server.close(resolve)));
  f = await fixture(t, { requestOrigin: origin });
  await f.setMaintenance(false);
  await f.run(
    fs
      .readFileSync(
        new URL(
          "../../cloud/migrations/0019-registration-email-verification.sql",
          import.meta.url,
        ),
        "utf8",
      )
      .replace(/--[^\n]*/g, "")
      .trim(),
  );
  await f.run(
    "CREATE TABLE verified_account_emails(user_id TEXT PRIMARY KEY REFERENCES auth_users(id), email TEXT NOT NULL COLLATE NOCASE UNIQUE, revision TEXT NOT NULL UNIQUE, verified_at INTEGER NOT NULL)",
  );
  await f.run(
    "INSERT INTO auth_users(id,username,password_hash,role,created_at) VALUES(?,?,?,'user',?)",
    crypto.randomUUID(),
    "taken_user",
    "synthetic-hash",
    Date.now(),
  );
  Object.assign(f.env, {
    EMAIL_VERIFICATION_ENABLED: "true",
    EMAIL_CODE_SECRET: "fixture-configuration-not-real-secret-123456",
    EMAIL_FROM: "noreply@unncstudy.online",
    EMAIL: {
      async send(message) {
        delivered = message.text;
      },
    },
  });
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_EXECUTABLE,
    args: ["--no-sandbox"],
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(origin + "/auth/register");
  await page.locator('[name="email"]').fill("l23fixture@nottingham.edu.cn");
  const issued = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      new URL(r.url()).pathname === "/auth/registration-verification",
  );
  await page.getByRole("button", { name: "请求验证码" }).click();
  await issued;
  const code = delivered.match(/\b\d{6}\b/)?.[0];
  assert.ok(
    code,
    `No fixture email; page: ${await page.locator("body").innerText()}`,
  );
  await page.locator('[name="code"]').fill(code);
  await page.getByRole("button", { name: "验证后设置密码" }).click();
  const proof = await page.locator('[name="ordinaryProof"]').inputValue();
  assert.match(proof, /^[a-f0-9]{64}$/);
  for (const [name, value] of Object.entries({
    username: "taken_user",
    password: "synthetic-password-only",
    confirmPassword: "synthetic-password-only",
    registrationPassword: "synthetic-registration",
  }))
    await page.locator(`[name="${name}"]`).fill(value);
  const conflict = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      new URL(r.url()).pathname === "/auth/register",
  );
  await page.getByRole("button", { name: "创建账号并进入" }).click();
  const rejected = await conflict;
  assert.equal(rejected.status(), 409);
  assert.equal(rejected.headers()["x-workbench-username-taken"], "1");
  await page.getByText(/该用户名已被使用，请更换用户名后重试/).waitFor();
  assert.equal(
    await page.locator('[name="ordinaryProof"]').inputValue(),
    proof,
  );
  await page.locator('[name="username"]').fill("new_l23_user");
  await page.locator('[name="registrationPassword"]').fill("wrong-password");
  const gate = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      new URL(r.url()).pathname === "/auth/register",
  );
  await page.getByRole("button", { name: "创建账号并进入" }).click();
  const gateResponse = await gate;
  assert.equal(gateResponse.status(), 403);
  assert.equal(gateResponse.headers()["x-workbench-registration-gate"], "1");
  await page.getByText(/内测注册密码不正确，请更正后重试/).waitFor();
  assert.equal(
    await page.locator('[name="ordinaryProof"]').inputValue(),
    proof,
  );
  await page
    .locator('[name="registrationPassword"]')
    .fill("synthetic-registration");
  await page.locator('[name="username"]').fill("admin");
  const invalid = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      new URL(r.url()).pathname === "/auth/register",
  );
  await page.getByRole("button", { name: "创建账号并进入" }).click();
  const invalidResponse = await invalid;
  assert.equal(invalidResponse.status(), 400);
  assert.equal(
    invalidResponse.headers()["x-workbench-registration-input"],
    "1",
  );
  await page.getByText(/用户名格式无效或已保留/).waitFor();
  assert.equal(
    await page.locator('[name="ordinaryProof"]').inputValue(),
    proof,
  );
  await page.locator('[name="username"]').fill("new_l23_user");
  const saved = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      new URL(r.url()).pathname === "/auth/register",
  );
  await page.getByRole("button", { name: "创建账号并进入" }).click();
  const final = await saved;
  assert.equal(final.status(), 303);
  assert.equal(
    (
      await f.DB.prepare(
        "SELECT count(*) AS n FROM auth_users WHERE username='new_l23_user'",
      ).first()
    ).n,
    1,
  );
});

test("ordinary verification recovers a lost response only in the original tab", async (t) => {
  const fs = await import("node:fs");
  let f,
    delivered = "",
    drop = true;
  const server = http.createServer(async (incoming, outgoing) => {
    try {
      const chunks = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const bytes = Buffer.concat(chunks),
        body = new URLSearchParams(bytes.toString());
      const request = new Request(origin + incoming.url, {
        method: incoming.method,
        headers: incoming.headers,
        ...(!["GET", "HEAD"].includes(incoming.method) ? { body: bytes } : {}),
      });
      const response = await f.api.withSiteMaintenanceRequest(
        request,
        f.env,
        f.api.sessionRole,
        () => f.api.cloudRequest(request, f.env),
      );
      if (!response) {
        outgoing.writeHead(200, { "Content-Type": "text/html" });
        return outgoing.end("<h1>Synthetic complete</h1>");
      }
      if (
        drop &&
        incoming.method === "POST" &&
        incoming.url === "/auth/registration-verification" &&
        body.get("action") === "verify"
      ) {
        drop = false;
        outgoing.writeHead(503, { "Content-Type": "text/plain" });
        return outgoing.end("synthetic response loss");
      }
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      outgoing.writeHead(500);
      outgoing.end("Synthetic transport failed");
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://localhost:" + server.address().port;
  t.after(() => new Promise((resolve) => server.close(resolve)));
  f = await fixture(t, { requestOrigin: origin });
  await f.setMaintenance(false);
  await f.run(
    fs
      .readFileSync(
        new URL(
          "../../cloud/migrations/0019-registration-email-verification.sql",
          import.meta.url,
        ),
        "utf8",
      )
      .replace(/--[^\n]*/g, "")
      .trim(),
  );
  Object.assign(f.env, {
    EMAIL_VERIFICATION_ENABLED: "true",
    EMAIL_CODE_SECRET: "fixture-configuration-not-real-secret-123456",
    EMAIL_FROM: "noreply@unncstudy.online",
    EMAIL: {
      async send(message) {
        delivered = message.text;
      },
    },
  });
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_EXECUTABLE,
    args: ["--no-sandbox"],
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(origin + "/auth/register");
  await page.locator('[name="email"]').fill("recovery@nottingham.edu.cn");
  const issued = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      new URL(r.url()).pathname === "/auth/registration-verification",
  );
  await page.getByRole("button", { name: "请求验证码" }).click();
  await issued;
  const code = delivered.match(/\b\d{6}\b/)?.[0];
  assert.ok(code);
  await page.locator('[name="code"]').fill(code);
  const lost = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      new URL(r.url()).pathname === "/auth/registration-verification",
  );
  await page.getByRole("button", { name: "验证后设置密码" }).click();
  assert.equal((await lost).status(), 503);
  const stored = await f.DB.prepare(
    "SELECT proof_digest,proof_expires_at FROM registration_email_challenges WHERE email=?",
  )
    .bind("recovery@nottingham.edu.cn")
    .first();
  assert.ok(stored.proof_digest);
  const other = await browser.newPage();
  await other.goto(origin + "/auth/register");
  await other.locator('[name="email"]').fill("recovery@nottingham.edu.cn");
  await other.locator('[name="code"]').fill(code);
  await other.getByRole("button", { name: "验证后设置密码" }).click();
  await other.getByText(/验证未完成/).waitFor();
  assert.equal(await other.locator('[name="ordinaryProof"]').count(), 0);
  await page.goto(origin + "/auth/register");
  await page.locator('[name="email"]').fill("recovery@nottingham.edu.cn");
  await page.locator('[name="code"]').fill(code);
  await page.getByRole("button", { name: "验证后设置密码" }).click();
  const proof = await page.locator('[name="ordinaryProof"]').inputValue();
  assert.match(proof, /^[a-f0-9]{64}$/);
  const after = await f.DB.prepare(
    "SELECT proof_digest,proof_expires_at FROM registration_email_challenges WHERE email=?",
  )
    .bind("recovery@nottingham.edu.cn")
    .first();
  assert.equal(after.proof_digest, stored.proof_digest);
  assert.equal(after.proof_expires_at, stored.proof_expires_at);
});

test("invite verification recovers a lost response only with the original tab and code", async (t) => {
  const { randomBytes } = await import("node:crypto");
  const { registrationInviteDigest } =
    await import("../../cloud/email-code-crypto.mjs");
  let f,
    delivered = "",
    drop = true;
  const server = http.createServer(async (incoming, outgoing) => {
    try {
      const chunks = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const bytes = Buffer.concat(chunks),
        body = new URLSearchParams(bytes.toString());
      const request = new Request(origin + incoming.url, {
        method: incoming.method,
        headers: incoming.headers,
        ...(!["GET", "HEAD"].includes(incoming.method) ? { body: bytes } : {}),
      });
      const response = await f.api.withSiteMaintenanceRequest(
        request,
        f.env,
        f.api.sessionRole,
        () => f.api.cloudRequest(request, f.env),
      );
      if (!response) {
        outgoing.writeHead(200, { "Content-Type": "text/html" });
        return outgoing.end("<h1>Synthetic complete</h1>");
      }
      if (
        drop &&
        incoming.method === "POST" &&
        incoming.url === "/auth/invitation" &&
        body.get("action") === "verify"
      ) {
        drop = false;
        outgoing.writeHead(503, { "Content-Type": "text/plain" });
        return outgoing.end("synthetic response loss");
      }
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      outgoing.writeHead(500);
      outgoing.end("Synthetic transport failed");
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://localhost:" + server.address().port;
  t.after(() => new Promise((resolve) => server.close(resolve)));
  f = await fixture(t, { requestOrigin: origin });
  await f.setMaintenance(false);
  await f.run(
    `CREATE TABLE registration_email_invites(id TEXT PRIMARY KEY,token_hash TEXT UNIQUE,email TEXT,created_by TEXT,created_at INTEGER,expires_at INTEGER,revoked_at INTEGER,revocation_id TEXT,claimed_by TEXT,claimed_at INTEGER,verified_at INTEGER,verification_challenge_id TEXT,verification_code_digest TEXT,verification_issued_at INTEGER,verification_expires_at INTEGER,verification_attempts INTEGER NOT NULL DEFAULT 0,verification_proof_digest TEXT,verification_proof_expires_at INTEGER)`,
  );
  const secret = "fixture-configuration-not-real-secret-123456",
    token = randomBytes(32).toString("hex"),
    now = Date.now();
  await f.run(
    "INSERT INTO registration_email_invites(id,token_hash,email,created_by,created_at,expires_at) VALUES(?,?,?,?,?,?)",
    crypto.randomUUID(),
    await registrationInviteDigest(secret, token),
    "invite@synthetic.invalid",
    crypto.randomUUID(),
    now - 1000,
    now + 600000,
  );
  Object.assign(f.env, {
    EMAIL_VERIFICATION_ENABLED: "true",
    EMAIL_CODE_SECRET: secret,
    EMAIL_FROM: "noreply@unncstudy.online",
    EMAIL: {
      async send(message) {
        delivered = message.text;
      },
    },
  });
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_EXECUTABLE,
    args: ["--no-sandbox"],
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(origin + "/auth/invitation#invite=" + token);
  const issued = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      new URL(r.url()).pathname === "/auth/invitation",
  );
  await page.getByRole("button", { name: "向指定邮箱发送验证码" }).click();
  await issued;
  const code = delivered.match(/\b\d{6}\b/)?.[0];
  assert.ok(code);
  await page.locator('[name="code"]').fill(code);
  const lost = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      new URL(r.url()).pathname === "/auth/invitation",
  );
  await page.getByRole("button", { name: "验证后设置密码" }).click();
  assert.equal((await lost).status(), 503);
  const stored = await f.DB.prepare(
    "SELECT verification_proof_digest,verification_proof_expires_at,verification_code_digest,verification_challenge_id FROM registration_email_invites WHERE token_hash=?",
  )
    .bind(await registrationInviteDigest(secret, token))
    .first();
  assert.ok(stored.verification_proof_digest);
  assert.equal(stored.verification_code_digest, null);
  assert.equal(stored.verification_challenge_id, null);
  const other = await browser.newPage();
  await other.goto(origin + "/auth/invitation#invite=" + token);
  await other.locator('[name="code"]').fill(code);
  await other.getByRole("button", { name: "验证后设置密码" }).click();
  await other.getByText(/验证未完成/).waitFor();
  assert.equal(await other.locator('[name="invitationProof"]').count(), 0);
  await page.goto(origin + "/auth/login");
  await page.goto(origin + "/auth/invitation#invite=" + token);
  await page
    .locator('[name="code"]')
    .fill(code === "000000" ? "000001" : "000000");
  await page.getByRole("button", { name: "验证后设置密码" }).click();
  await page.getByText(/验证未完成/).waitFor();
  assert.equal(await page.locator('[name="invitationProof"]').count(), 0);
  await page.locator('[name="code"]').fill(code);
  await page.getByRole("button", { name: "验证后设置密码" }).click();
  const proof = await page.locator('[name="invitationProof"]').inputValue();
  assert.match(proof, /^[a-f0-9]{64}$/);
  const after = await f.DB.prepare(
    "SELECT verification_proof_digest,verification_proof_expires_at FROM registration_email_invites WHERE token_hash=?",
  )
    .bind(await registrationInviteDigest(secret, token))
    .first();
  assert.equal(
    after.verification_proof_digest,
    stored.verification_proof_digest,
  );
  assert.equal(
    after.verification_proof_expires_at,
    stored.verification_proof_expires_at,
  );
});
