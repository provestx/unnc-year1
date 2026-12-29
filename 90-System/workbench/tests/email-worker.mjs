// Isolated local workerd, synthetic records and in-memory mail only.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { Miniflare, NoOpLog } from "miniflare";
import { chromium } from "playwright";
import { workerCmaps } from "./fixtures/worker-cmaps.mjs";
import { hashPassword, tokenHash } from "../cloud/account-crypto.mjs";
import { resetAccessSchema } from "./stage2-access-reset-fixture.mjs";

const app = path.resolve(import.meta.dirname, "..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-local-mail-"));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const bundle = path.join(temp, "worker.mjs");
await build({
  stdin: {
    contents: `import { cloudRequest } from './cloud/handler.ts';
import { installLocalEmailMock } from './cloud/local-email-mock.ts';
import { EmailDefinitelyNotSent } from './cloud/email-delivery-errors.mjs';
const messages=[]; installLocalEmailMock(async message => { if(message.email.startsWith('failed@')) throw new EmailDefinitelyNotSent(); messages.push(message); if(message.email.startsWith('unknown@')) throw Error('synthetic'); });
export default { async fetch(request,env,ctx) { const url=new URL(request.url); if(url.pathname==='/__synthetic_mail') return Response.json(messages); if(url.pathname==='/__synthetic_disabled_tasks'){url.pathname='/api/local/v2/tasks'; return (await cloudRequest(new Request(url,request),{...env,EMAIL_VERIFICATION_PREVIEW:undefined},p=>ctx.waitUntil(p)))||new Response('fixture');} return (await cloudRequest(request,env,p=>ctx.waitUntil(p))) || new Response('fixture'); } };`,
    resolveDir: app,
    sourcefile: "local-mail-worker.mjs",
  },
  outfile: bundle,
  plugins: [workerCmaps],
  bundle: true,
  platform: "neutral",
  format: "esm",
  mainFields: ["module", "main"],
  external: ["cloudflare:workers", "node:*"],
  logLevel: "silent",
});
const noMockBundle = path.join(temp, "no-mock-worker.mjs");
await build({
  stdin: {
    contents: `import {cloudRequest} from './cloud/handler.ts'; export default {async fetch(r,e,c){return (await cloudRequest(r,e,p=>c.waitUntil(p))) || new Response('fixture')}};`,
    resolveDir: app,
    sourcefile: "no-mock-local-worker.mjs",
  },
  outfile: noMockBundle,
  plugins: [workerCmaps],
  bundle: true,
  platform: "neutral",
  format: "esm",
  mainFields: ["module", "main"],
  external: ["cloudflare:workers", "node:*"],
  logLevel: "silent",
});
after(() => fs.rmSync(temp, { recursive: true, force: true }));

function invitationToken(response) {
  const token = response.text.match(/#invite=([a-f0-9]{64})<\/textarea>/)?.[1];
  assert.ok(token);
  return token;
}

async function copyInvitation(page, origin) {
  const box = page.getByRole("textbox", { name: "邀请链接", exact: true });
  assert.equal(await box.isEditable(), false);
  const address = await box.inputValue();
  const url = new URL(address);
  assert.equal(url.origin, origin);
  assert.equal(url.pathname, "/auth/invitation");
  assert.equal(url.search, "");
  assert.match(url.hash, /^#invite=[a-f0-9]{64}$/);
  assert.equal(address, url.href);
  const code = url.hash.slice("#invite=".length);
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await page.waitForFunction(() => {
      const link = document.getElementById("inviteLink");
      const main = document.querySelector("main");
      return (
        link.scrollWidth <= link.clientWidth &&
        link.scrollHeight <= link.clientHeight + 1 &&
        main.scrollWidth <= main.clientWidth
      );
    });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .context()
    .grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  const linkButton = page.getByRole("button", { name: "复制邀请链接" });
  const codeButton = page.getByRole("button", { name: "复制邀请码" });
  await linkButton.click();
  await page.getByText(/邀请链接已复制/).waitFor();
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    address,
  );
  await codeButton.click();
  await page.getByText(/邀请码已复制/).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), code);
  // An embedded browser can deny clipboard access. Keep the precise range
  // selected for manual copy and never claim that a write succeeded.
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => {
      throw new Error("denied");
    };
  });
  for (const [button, value] of [
    [linkButton, address],
    [codeButton, code],
  ]) {
    await button.click();
    await page.getByText(/请手动复制/).waitFor();
    assert.equal(
      await box.evaluate((el) =>
        el.value.slice(el.selectionStart, el.selectionEnd),
      ),
      value,
    );
  }
  return url;
}

test("configured preview fails closed when the synthetic key or mock adapter is missing", async () => {
  for (const [worker, secret] of [
    [bundle, undefined],
    [noMockBundle, "synthetic-fixture-only-key-not-for-deployment"],
  ]) {
    const runtime = new Miniflare({
      modules: [{ type: "ESModule", path: worker }],
      modulesRoot: temp,
      compatibilityDate: "2026-05-15",
      compatibilityFlags: ["nodejs_compat"],
      host: "127.0.0.1",
      port: 0,
      inspectorPort: 0,
      cf: false,
      log: new NoOpLog(),
      d1Databases: { DB: "synthetic-missing-only" },
      d1Persist: false,
      bindings: {
        ACCOUNT_PREVIEW: "isolated-local",
        EMAIL_VERIFICATION_PREVIEW: "isolated-local",
        ...(secret ? { EMAIL_CODE_SECRET: secret } : {}),
      },
      outboundService: () => {
        throw Error("external access forbidden");
      },
    });
    try {
      assert.equal(
        (await runtime.dispatchFetch("http://localhost/auth/register")).status,
        404,
      );
    } finally {
      await runtime.dispose();
    }
  }
});

test("local Worker binding and password recovery use synthetic mail and revoke sessions", async () => {
  const port = await new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => resolve(address.port));
    });
  });
  const origin = `http://localhost:${port}`,
    id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    old = "Synthetic old password!",
    next = "Synthetic new password!",
    beta = "synthetic-registration-password";
  const runtime = new Miniflare({
    modules: [{ type: "ESModule", path: bundle }],
    modulesRoot: temp,
    compatibilityDate: "2026-05-15",
    compatibilityFlags: ["nodejs_compat"],
    host: "127.0.0.1",
    port,
    inspectorPort: 0,
    cf: false,
    log: new NoOpLog(),
    d1Databases: { DB: "synthetic-mail-only" },
    d1Persist: false,
    bindings: {
      ACCOUNT_PREVIEW: "isolated-local",
      EMAIL_VERIFICATION_PREVIEW: "isolated-local",
      ACCOUNT_PREVIEW_HTTP_ORIGIN: origin,
      EMAIL_CODE_SECRET: "synthetic-fixture-only-key-not-for-deployment",
      REGISTRATION_PASSWORD_HASH: await tokenHash(beta),
      REGISTRATION_ALLOWED_EMAIL_DOMAINS: "school.synthetic.invalid",
    },
    outboundService: () => {
      throw Error("external access forbidden");
    },
  });
  try {
    const DB = await runtime.getD1Database("DB");
    const apply = async (source) => {
      const results = await DB.batch(
        source
          .split(";")
          .map((x) => x.trim())
          .filter(Boolean)
          .map((x) => DB.prepare(x)),
      );
      assert.ok(results.every((x) => x.success));
    };
    for (const file of [
      "cloud/schema.sql",
      "cloud/migrations/0002-isolated-account-preview.sql",
      "cloud/migrations/0004-student-email.sql",
      "cloud/migrations/0005-password-reset.sql",
    ])
      await apply(
        fs
          .readFileSync(path.join(app, file), "utf8")
          .replace(/^\s*--.*$/gm, ""),
      );
    await apply(resetAccessSchema);
    // Session reads now also join account_profiles and account_grant_state.
    await apply(
      fs
        .readFileSync(
          path.join(app, "cloud/migrations/0006-stage2-identity-audit.sql"),
          "utf8",
        )
        .replace(/^\s*--.*$/gm, ""),
    );
    const migration = fs
      .readFileSync(
        path.join(app, "cloud/migrations/0016-email-verification.sql"),
        "utf8",
      )
      .replace(/^\s*--.*$/gm, "");
    const [tables, ...triggers] = migration.split(/(?=CREATE TRIGGER )/);
    await apply(tables);
    await DB.batch(triggers.map((x) => DB.prepare(x.trim())));
    for (const file of [
      "cloud/migrations/0017-invitation-verification.sql",
      "cloud/migrations/0019-registration-email-verification.sql",
    ])
      await apply(
        fs
          .readFileSync(path.join(app, file), "utf8")
          .replace(/^\s*--.*$/gm, ""),
      );
    await DB.prepare("INSERT INTO auth_users VALUES(?,?,?,'user',?,?)")
      .bind(
        id,
        "student",
        await hashPassword(old),
        Date.now(),
        "old@synthetic.invalid",
      )
      .run();
    await DB.prepare("INSERT INTO user_workbench_snapshots VALUES(?,?)")
      .bind(id, "{}")
      .run();
    const bob = "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      owner = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      charlie = "ffffffff-ffff-4fff-8fff-ffffffffffff";
    for (const [accountId, username] of [
      [bob, "bob"],
      [owner, "provest"],
      [charlie, "charlie"],
    ]) {
      await DB.prepare("INSERT INTO auth_users VALUES(?,?,?,'user',?,?)")
        .bind(
          accountId,
          username,
          await hashPassword(old),
          Date.now(),
          `${username}@synthetic.invalid`,
        )
        .run();
      await DB.prepare("INSERT INTO user_workbench_snapshots VALUES(?,?)")
        .bind(accountId, "{}")
        .run();
    }
    await DB.prepare("INSERT INTO platform_owner VALUES(1,?,'fixture')")
      .bind(owner)
      .run();
    await DB.prepare("INSERT INTO verified_account_emails VALUES(?,?,?,?)")
      .bind(
        owner,
        "owner@synthetic.invalid",
        "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        Date.now(),
      )
      .run();
    let ip = 1;
    async function call(
      route,
      { method = "GET", cookie = "", fields, extraHeaders = {} } = {},
    ) {
      const headers = {
        "CF-Connecting-IP": `192.0.2.${ip++}`,
        "Sec-Fetch-Site": "same-origin",
        ...(cookie ? { Cookie: cookie } : {}),
        ...(method === "POST"
          ? {
              Origin: origin,
              "Content-Type": "application/x-www-form-urlencoded",
            }
          : {}),
        ...extraHeaders,
      };
      const r = await runtime.dispatchFetch(origin + route, {
        method,
        headers,
        ...(fields ? { body: new URLSearchParams(fields).toString() } : {}),
        redirect: "manual",
      });
      return { status: r.status, headers: r.headers, text: await r.text() };
    }
    const getCookie = (r, name) =>
      r.headers
        .getSetCookie()
        .map((v) => v.split(";")[0])
        .find((v) => v.startsWith(name + "="));
    const csrf = (r) =>
      r.text.match(/name="csrfToken" value="([a-f0-9]{64})"/)?.[1];
    async function requestRecovery(username, email) {
      const p = await call("/auth/email-recovery");
      return call("/auth/email-recovery", {
        method: "POST",
        cookie: getCookie(p, "workbench-local-csrf"),
        fields: { csrfToken: csrf(p), action: "issue", username, email },
      });
    }
    const unverified = await requestRecovery(
      "student",
      "old@synthetic.invalid",
    );
    const nonexistent = await requestRecovery(
      "nobody",
      "absent@synthetic.invalid",
    );
    const protectedOwner = await requestRecovery(
      "provest",
      "owner@synthetic.invalid",
    );
    for (const response of [unverified, nonexistent, protectedOwner])
      assert.match(response.text, /如果邮箱符合找回条件/);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(JSON.parse((await call("/__synthetic_mail")).text).length, 0);
    assert.equal(
      (
        await DB.prepare(
          "SELECT count(*) n FROM email_verification_challenges",
        ).first()
      ).n,
      0,
    );
    let page = await call("/auth/login"),
      formCookie = getCookie(page, "workbench-local-csrf");
    const login = await call("/auth/login", {
      method: "POST",
      cookie: formCookie,
      fields: {
        loginEmail: "old@synthetic.invalid",
        password: old,
        csrfToken: csrf(page),
      },
    });
    assert.equal(login.status, 303);
    const session = getCookie(login, "workbench-local");
    assert.ok(session);
    page = await call("/auth/email-binding", { cookie: session });
    assert.equal(page.status, 200);
    let result = await call("/auth/email-binding", {
      method: "POST",
      cookie: session,
      fields: {
        csrfToken: csrf(page),
        action: "issue",
        email: "new@synthetic.invalid",
        password: old,
      },
    });
    assert.match(result.text, /请求已提交/);
    let mail = JSON.parse((await call("/__synthetic_mail")).text);
    assert.equal(mail.length, 1);
    const bobLoginPage = await call("/auth/login");
    const bobLogin = await call("/auth/login", {
      method: "POST",
      cookie: getCookie(bobLoginPage, "workbench-local-csrf"),
      fields: {
        loginEmail: "bob@synthetic.invalid",
        password: old,
        csrfToken: csrf(bobLoginPage),
      },
    });
    const bobSession = getCookie(bobLogin, "workbench-local");
    const bobPage = await call("/auth/email-binding", { cookie: bobSession });
    const cross = await call("/auth/email-binding", {
      method: "POST",
      cookie: bobSession,
      fields: {
        csrfToken: csrf(bobPage),
        action: "confirm",
        code: mail[0].code,
      },
    });
    assert.match(cross.text, /验证未完成/);
    result = await call("/auth/email-binding", {
      method: "POST",
      cookie: session,
      fields: { csrfToken: csrf(page), action: "confirm", code: mail[0].code },
    });
    assert.match(result.text, /邮箱已验证/);
    // Keep a second session alive to prove reset revokes other devices too.
    let secondLoginPage = await call("/auth/login");
    const secondLogin = await call("/auth/login", {
      method: "POST",
      cookie: getCookie(secondLoginPage, "workbench-local-csrf"),
      fields: {
        loginEmail: "new@synthetic.invalid",
        password: old,
        csrfToken: csrf(secondLoginPage),
      },
    });
    const secondSession = getCookie(secondLogin, "workbench-local");
    assert.ok(secondSession);
    const me = JSON.parse((await call("/auth/me", { cookie: session })).text);
    const logout = await call("/auth/logout", {
      method: "POST",
      cookie: session,
      extraHeaders: { "X-Workbench-CSRF": me.csrfToken },
    });
    assert.equal(logout.status, 303);
    assert.equal(
      (await call("/auth/me", { cookie: secondSession })).status,
      200,
    );
    page = await call("/auth/email-recovery");
    formCookie = getCookie(page, "workbench-local-csrf");
    result = await call("/auth/email-recovery", {
      method: "POST",
      cookie: formCookie,
      fields: {
        csrfToken: csrf(page),
        action: "issue",
        username: "student",
        email: "new@synthetic.invalid",
      },
    });
    assert.match(result.text, /如果邮箱符合找回条件/);
    for (let i = 0; i < 30; i++) {
      mail = JSON.parse((await call("/__synthetic_mail")).text);
      if (mail.length === 2) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(mail.length, 2);
    formCookie = getCookie(result, "workbench-local-csrf");
    const wrong = await call("/auth/email-recovery", {
      method: "POST",
      cookie: formCookie,
      fields: {
        csrfToken: csrf(result),
        action: "redeem",
        username: "student",
        email: "new@synthetic.invalid",
        code: mail[1].code === "999999" ? "888888" : "999999",
        password: next,
        confirmPassword: next,
      },
    });
    assert.match(wrong.text, /验证未完成或结果未确认/);
    const a = await call("/auth/email-recovery"),
      b = await call("/auth/email-recovery");
    const redeem = (p) =>
      call("/auth/email-recovery", {
        method: "POST",
        cookie: getCookie(p, "workbench-local-csrf"),
        fields: {
          csrfToken: csrf(p),
          action: "redeem",
          username: "student",
          email: "new@synthetic.invalid",
          code: mail[1].code,
          password: next,
          confirmPassword: next,
        },
      });
    const resets = await Promise.all([redeem(a), redeem(b)]);
    assert.equal(resets.filter((r) => r.text.includes("密码已更新")).length, 1);
    assert.equal(
      (await call("/auth/me", { cookie: secondSession })).status,
      401,
    );
    const unknown = await call("/auth/email-binding", {
      method: "POST",
      cookie: bobSession,
      fields: {
        csrfToken: csrf(bobPage),
        action: "issue",
        email: "unknown@synthetic.invalid",
        password: old,
      },
    });
    assert.match(unknown.text, /发送结果未确认/);
    mail = JSON.parse((await call("/__synthetic_mail")).text);
    const past = Date.now() - 700000;
    await DB.prepare(
      "UPDATE email_verification_challenges SET created_at=?,expires_at=? WHERE user_id=? AND purpose='bind-email'",
    )
      .bind(past, past + 600000, bob)
      .run();
    const expired = await call("/auth/email-binding", {
      method: "POST",
      cookie: bobSession,
      fields: {
        csrfToken: csrf(bobPage),
        action: "confirm",
        code: mail.at(-1).code,
      },
    });
    assert.match(expired.text, /验证未完成/);
    const failed = await call("/auth/email-binding", {
      method: "POST",
      cookie: bobSession,
      fields: {
        csrfToken: csrf(bobPage),
        action: "issue",
        email: "failed@synthetic.invalid",
        password: old,
      },
    });
    assert.match(failed.text, /发送失败/);
    assert.equal(
      (
        await DB.prepare(
          "SELECT count(*) n FROM email_verification_challenges WHERE user_id=?",
        )
          .bind(bob)
          .first()
      ).n,
      0,
    );
    const retry = await call("/auth/email-binding", {
      method: "POST",
      cookie: bobSession,
      fields: {
        csrfToken: csrf(bobPage),
        action: "issue",
        email: "retry@synthetic.invalid",
        password: old,
      },
    });
    assert.match(retry.text, /请求已提交/);
    const retryMail = JSON.parse((await call("/__synthetic_mail")).text).find(
      (m) => m.email === "retry@synthetic.invalid",
    );
    assert.match(
      (
        await call("/auth/email-binding", {
          method: "POST",
          cookie: bobSession,
          fields: {
            csrfToken: csrf(bobPage),
            action: "confirm",
            code: retryMail.code,
          },
        })
      ).text,
      /邮箱已验证/,
    );
    for (let i = 0; i < 6; i++)
      assert.match(
        (await requestRecovery("ratelimit", "rate@synthetic.invalid")).text,
        /如果邮箱符合找回条件/,
      );
    const bucket = await DB.prepare(
      "SELECT attempts FROM auth_rate_limits WHERE id=?",
    )
      .bind(await tokenHash("email-issue:user-email:rate@synthetic.invalid"))
      .first();
    assert.equal(bucket.attempts, 5);
    const browser = await chromium.launch({
      executablePath: "/usr/bin/chromium",
      args: ["--no-sandbox"],
    });
    try {
      await runtime.ready;
      const page = await browser.newPage();
      await page.goto(origin + "/auth/login");
      await page.locator("[name=loginEmail]").fill("charlie@synthetic.invalid");
      await page.locator("[name=password]").fill(old);
      await page.locator("button").click();
      await page.waitForURL(origin + "/");
      await page.goto(origin + "/auth/email-binding");
      await page.locator("[name=email]").fill("browser@synthetic.invalid");
      await page.locator("[name=password]").fill(old);
      await page.locator("button[value=issue]").click();
      await page
        .locator("[role=status]")
        .filter({ hasText: "请求已提交" })
        .waitFor();
      assert.match(
        await page.locator("[role=status]").innerText(),
        /请求已提交/,
      );
      const browserMail = await (
        await page.request.get(origin + "/__synthetic_mail")
      ).json();
      await page.locator("[name=code]").fill(browserMail.at(-1).code);
      await page.locator("button[value=confirm]").click();
      await page
        .locator("[role=status]")
        .filter({ hasText: "邮箱已验证" })
        .waitFor();
      assert.match(
        await page.locator("[role=status]").innerText(),
        /邮箱已验证/,
      );
      await page.getByRole("link", { name: "返回工作台" }).click();
      await page.waitForURL(origin + "/");
      await page.evaluate(async () => {
        const me = await (await fetch("/auth/me")).json();
        await fetch("/auth/logout", {
          method: "POST",
          headers: { "X-Workbench-CSRF": me.csrfToken },
        });
      });
      await page.goto(origin + "/auth/login");
      await page.getByRole("link", { name: "忘记密码" }).click();
      await page.locator("[name=email]").fill("browser@synthetic.invalid");
      await page.locator("button[value=issue]").click();
      await page
        .locator("[role=status]")
        .filter({ hasText: "如果邮箱符合找回条件" })
        .waitFor();
      assert.match(
        await page.locator("[role=status]").innerText(),
        /如果邮箱符合找回条件/,
      );
      let received;
      for (let i = 0; i < 30; i++) {
        const messages = await (
          await page.request.get(origin + "/__synthetic_mail")
        ).json();
        received = messages.find(
          (m) =>
            m.email === "browser@synthetic.invalid" &&
            m.purpose === "reset-password",
        );
        if (received) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.ok(received);
      await page.locator("[name=code]").fill(received.code);
      await page.locator("[name=password]").fill(next);
      await page.locator("[name=confirmPassword]").fill(next);
      await page.locator("button[value=redeem]").click();
      await page.locator("h1").filter({ hasText: "密码已更新" }).waitFor();
      assert.match(await page.locator("h1").innerText(), /密码已更新/);
      await page.goto(origin + "/auth/login");
      await page.locator("[name=loginEmail]").fill("owner@synthetic.invalid");
      await page.locator("[name=password]").fill(old);
      await page.locator("button").click();
      await page.waitForURL(origin + "/");
      await page.goto(origin + "/auth/email-invites");
      await page
        .locator("[name=email]")
        .fill("browser-invite@synthetic.invalid");
      await page.locator("button[value=issue]").click();
      await page
        .locator("[role=status]")
        .filter({ hasText: "邀请已创建" })
        .waitFor();
      assert.match(
        await page.locator("[role=status]").innerText(),
        /邀请已创建/,
      );
      const firstInvite = await copyInvitation(page, origin);
      await page.locator("button[value=revoke]").click();
      await page
        .locator("[role=status]")
        .filter({ hasText: "邀请已撤销" })
        .waitFor();
      assert.match(
        await page.locator("[role=status]").innerText(),
        /邀请已撤销/,
      );
      await page
        .locator("[name=email]")
        .fill("browser-guest@synthetic.invalid");
      await page.locator("button[value=issue]").click();
      await page
        .locator("[role=status]")
        .filter({ hasText: "邀请已创建" })
        .waitFor();
      const browserInvite = await copyInvitation(page, origin);
      await page.evaluate(async () => {
        const me = await (await fetch("/auth/me")).json();
        await fetch("/auth/logout", {
          method: "POST",
          headers: { "X-Workbench-CSRF": me.csrfToken },
        });
      });
      const send = page.locator("button[value=issue]");
      const paste = page.getByLabel("邀请链接或邀请码");
      const requests = [];
      page.on("request", (request) => {
        if (
          request.method() === "POST" &&
          request.url().includes("/auth/invitation")
        )
          requests.push(request.url());
      });
      await page.goto(firstInvite.href);
      await send.click();
      await page.getByText(/邀请无效或已失效/).waitFor();
      assert.equal(await send.isVisible(), false);
      assert.doesNotMatch(await page.locator("main").innerText(), /秒后可重发/);
      await page.evaluate(() =>
        sessionStorage.setItem(
          "unnc-email-cooldown:/auth/invitation",
          String(Date.now() + 60000),
        ),
      );
      const recoveryPage = await page.goto(
        origin + "/auth/invitation?from=chat",
      );
      await paste.waitFor();
      // Intercept the entire new-origin page, including any subrequests. Only
      // synthetic invitation data from the local Worker is used.
      const formMarkup = await recoveryPage.text();
      const migrated = await browser.newPage();
      const seen = [];
      await migrated.route("**/*", (route) => {
        seen.push(route.request().url());
        return route.request().url() === "https://salistudy.com/auth/invitation"
          ? route.fulfill({ contentType: "text/html", body: formMarkup })
          : route.abort();
      });
      for (const host of ["unncstudy.online", "an.unncstudy.online"]) {
        await migrated.goto("https://salistudy.com/auth/invitation");
        const full = browserInvite.href.replace(origin, "https://" + host);
        const field = migrated.getByLabel("邀请链接或邀请码");
        const value = migrated.locator("[name=invitation]");
        for (const bad of [
          full.replace(host, host + ".invalid"),
          full.replace("https:", "http:"),
          full.replace(host, "user@" + host),
          full.replace("invitation#", "invitation?token=invalid#"),
        ]) {
          await field.fill(bad);
          assert.equal(await value.inputValue(), "");
        }
        await field.fill(full);
        assert.equal(
          await value.inputValue(),
          browserInvite.hash.slice("#invite=".length),
        );
      }
      assert.ok(
        seen.every((url) => url === "https://salistudy.com/auth/invitation"),
      );
      await migrated.close();
      await paste.fill(
        browserInvite.href.replace(origin, "https://other.invalid"),
      );
      assert.equal(await send.isVisible(), false);
      await paste.fill(
        browserInvite.href +
          "&invite=" +
          browserInvite.hash.slice("#invite=".length),
      );
      assert.equal(await send.isVisible(), false);
      await paste.fill(browserInvite.href.slice(0, -1));
      assert.equal(await send.isVisible(), false);
      await paste.fill(browserInvite.href);
      assert.equal(await send.isEnabled(), true);
      const token = browserInvite.hash.slice("#invite=".length);
      assert.equal(await page.locator("[name=invitation]").inputValue(), token);
      await page.goto(
        origin + "/auth/invitation?from=chat#invite=" + token.slice(0, 60),
      );
      await page.getByText(/邀请链接不完整/).waitFor();
      assert.equal(await send.isVisible(), false);
      assert.equal(await page.locator("[name=invitation]").inputValue(), "");
      await paste.fill(token);
      assert.equal(await send.isEnabled(), true);
      assert.equal(page.url(), origin + "/auth/invitation");
      assert.deepEqual(requests, [origin + "/auth/invitation"]);
      // Another tab rotates the one-use form cookie. A rejected request
      // must not start a countdown. One manual retry gets a fresh form.
      await page.request.get(origin + "/auth/invitation");
      await send.click();
      await page.getByText(/本次未发送验证码/).waitFor();
      assert.equal(await send.isEnabled(), true);
      await page.getByRole("button", { name: "向指定邮箱发送验证码" }).click();
      await page
        .locator("[role=status]")
        .filter({ hasText: "请求已提交" })
        .waitFor();
      let inviteCode;
      for (let i = 0; i < 30; i++) {
        const messages = await (
          await page.request.get(origin + "/__synthetic_mail")
        ).json();
        inviteCode = messages.find(
          (m) =>
            m.email === "browser-guest@synthetic.invalid" &&
            m.purpose === "bind-email",
        )?.code;
        if (inviteCode) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.ok(inviteCode);
      assert.equal(requests.length, 3);
      assert.equal(await send.isDisabled(), true);
      assert.match(await send.textContent(), /秒后可重发/);
      await page
        .locator("[name=code]")
        .fill(inviteCode === "000000" ? "000001" : "000000");
      await page.locator("[name=code]").press("Enter");
      await page.getByText(/验证未完成/).waitFor();
      await page.getByRole("button", { name: /秒后可重发/ }).waitFor();
      const switchInvite = async (url) => {
        const fresh = page.waitForResponse(
          (r) =>
            r.request().isNavigationRequest() &&
            r.request().method() === "GET" &&
            new URL(r.url()).pathname === "/auth/invitation",
        );
        await page.evaluate((hash) => {
          location.hash = hash;
        }, url.hash);
        await fresh;
        await page.waitForFunction(
          (expected) =>
            document.querySelector("[name=invitation]")?.value === expected,
          url.hash.slice("#invite=".length),
        );
        assert.equal(await page.locator("[name=code]").inputValue(), "");
      };
      // A hash-only navigation from a verification POST should not replay it.
      await switchInvite(firstInvite);
      assert.equal(await send.isEnabled(), true);
      await switchInvite(browserInvite);
      await page.getByRole("button", { name: /秒后可重发/ }).waitFor();
      assert.deepEqual(requests, Array(4).fill(origin + "/auth/invitation"));
      assert.equal(
        await page.evaluate(
          (value) => JSON.stringify(sessionStorage).includes(value),
          token,
        ),
        false,
      );
      await page.locator("[name=code]").fill(inviteCode);
      await page.getByRole("button", { name: "验证后设置密码" }).click();
      await page
        .locator("[name=invitationProof]")
        .waitFor({ state: "attached" });
      assert.equal(
        await page.locator("[name=studentEmail]").inputValue(),
        "browser-guest@synthetic.invalid",
      );
      assert.equal(
        await page.locator("[name=studentEmail]").getAttribute("readonly"),
        "",
      );
      await page.locator("[name=username]").fill("browserguest");
      await page.locator("[name=password]").fill(old);
      await page.locator("[name=confirmPassword]").fill(old);
      await page.locator("[name=registrationPassword]").fill(beta);
      await page
        .locator("button[type=submit], form button:not([type])")
        .first()
        .click();
      await page.waitForURL(origin + "/");
      const guestMe = await (
        await page.request.get(origin + "/auth/me")
      ).json();
      assert.equal(guestMe.account.username.toLowerCase(), "browserguest");
    } finally {
      await browser.close();
    }
    assert.equal(
      (await call("/auth/email-invites", { cookie: bobSession })).status,
      403,
    );
    const ownerLoginPage = await call("/auth/login");
    const ownerLogin = await call("/auth/login", {
      method: "POST",
      cookie: getCookie(ownerLoginPage, "workbench-local-csrf"),
      fields: {
        loginEmail: "owner@synthetic.invalid",
        password: old,
        csrfToken: csrf(ownerLoginPage),
      },
    });
    const ownerSession = getCookie(ownerLogin, "workbench-local");
    const ownerPage = await call("/auth/email-invites", {
      cookie: ownerSession,
    });
    assert.equal(ownerPage.status, 200);
    const created = await call("/auth/email-invites", {
      method: "POST",
      cookie: ownerSession,
      fields: {
        csrfToken: csrf(ownerPage),
        action: "issue",
        email: "guest@synthetic.invalid",
      },
    });
    const invite = invitationToken(created);
    async function issueInvitationCode(token) {
      const p = await call("/auth/invitation");
      return call("/auth/invitation", {
        method: "POST",
        cookie: getCookie(p, "workbench-local-csrf"),
        fields: { csrfToken: csrf(p), action: "issue", invitation: token },
      });
    }
    const initialCount = JSON.parse(
      (await call("/__synthetic_mail")).text,
    ).length;
    for (const invalid of ["", invite.slice(0, -1)]) {
      const missing = await issueInvitationCode(invalid);
      assert.match(
        missing.text,
        /data-state="incomplete" data-retry-after="0"/,
      );
    }
    assert.equal(
      JSON.parse((await call("/__synthetic_mail")).text).length,
      initialCount,
    );
    const issuedInvite = await issueInvitationCode(invite);
    assert.match(issuedInvite.text, /请求已提交/);
    const duplicate = await issueInvitationCode(invite);
    assert.match(
      duplicate.text,
      /data-state="cooldown" data-retry-after="[1-9]\d?"/,
    );
    assert.equal(
      JSON.parse((await call("/__synthetic_mail")).text).length,
      initialCount + 1,
    );
    const invitationMail = JSON.parse(
      (await call("/__synthetic_mail")).text,
    ).find(
      (m) =>
        m.email === "guest@synthetic.invalid" && m.purpose === "bind-email",
    );
    assert.ok(invitationMail?.code);
    const verifiedInvite = await call("/auth/invitation", {
      method: "POST",
      cookie: getCookie(issuedInvite, "workbench-local-csrf"),
      fields: {
        csrfToken: csrf(issuedInvite),
        action: "verify",
        invitation: invite,
        code: invitationMail.code,
      },
    });
    const invitationProof = verifiedInvite.text.match(
      /name="invitationProof" value="([a-f0-9]{64})"/,
    )?.[1];
    assert.ok(invitationProof);
    async function registration(
      username,
      email,
      token,
      proof = invitationProof,
    ) {
      const p = await call("/auth/register");
      return call("/auth/register", {
        method: "POST",
        cookie: getCookie(p, "workbench-local-csrf"),
        fields: {
          csrfToken: csrf(p),
          username,
          studentEmail: email,
          password: old,
          confirmPassword: old,
          registrationPassword: beta,
          registrationInvite: token,
          invitationProof: proof,
        },
      });
    }
    assert.notEqual(
      (await registration("missinginvite", "guest@synthetic.invalid", ""))
        .status,
      303,
    );
    assert.notEqual(
      (await registration("wrongemail", "other@synthetic.invalid", invite))
        .status,
      303,
    );
    let inviteRow = await DB.prepare(
      "SELECT id,claimed_by FROM registration_email_invites WHERE email=?",
    )
      .bind("guest@synthetic.invalid")
      .first();
    assert.equal(inviteRow.claimed_by, null);
    const attempts = await Promise.all([
      registration("guestone", "guest@synthetic.invalid", invite),
      registration("guesttwo", "guest@synthetic.invalid", invite),
    ]);
    assert.equal(attempts.filter((r) => r.status === 303).length, 1);
    const guestSession = getCookie(
      attempts.find((r) => r.status === 303),
      "workbench-local",
    );
    assert.ok(guestSession);
    assert.equal((await call("/", { cookie: guestSession })).status, 200);
    assert.equal(
      (await call("/__synthetic_disabled_tasks", { cookie: guestSession }))
        .status,
      503, // V2 tasks are not configured in this isolated Worker; fail closed.
    );
    const otherHost = await runtime.dispatchFetch(`http://127.0.0.1:${port}/`, {
      headers: { Cookie: guestSession },
    });
    assert.equal(otherHost.status, 404);
    const guestPage = await call("/auth/email-binding", {
      cookie: guestSession,
    });
    const guestBinding = await DB.prepare(
      "SELECT email FROM verified_account_emails WHERE user_id=(SELECT claimed_by FROM registration_email_invites WHERE email=?)",
    )
      .bind("guest@synthetic.invalid")
      .first();
    assert.equal(guestBinding.email, "guest@synthetic.invalid");
    // Current ordinary registration requires an actual one-time school-email
    // proof. The adapter and addresses are synthetic; no message leaves workerd.
    async function verifiedSchoolForm(email) {
      const initial = await call("/auth/register");
      const requested = await call("/auth/registration-verification", {
        method: "POST",
        cookie: getCookie(initial, "workbench-local-csrf"),
        fields: { csrfToken: csrf(initial), action: "issue", email },
      });
      assert.match(requested.text, /请求已提交/);
      const message = JSON.parse((await call("/__synthetic_mail")).text).find(
        (item) => item.email === email && item.purpose === "bind-email",
      );
      assert.match(message?.code ?? "", /^\d{6}$/);
      const verified = await call("/auth/registration-verification", {
        method: "POST",
        cookie: getCookie(requested, "workbench-local-csrf"),
        fields: {
          csrfToken: csrf(requested),
          action: "verify",
          email,
          code: message.code,
        },
      });
      const proof = verified.text.match(
        /name="ordinaryProof" value="([a-f0-9]{64})"/,
      )?.[1];
      assert.ok(proof);
      return { verified, proof };
    }
    async function registerSchool(username, email) {
      const { verified, proof } = await verifiedSchoolForm(email);
      const fields = {
        csrfToken: csrf(verified),
        username,
        studentEmail: email,
        password: old,
        confirmPassword: old,
        registrationPassword: beta,
        ordinaryProof: proof,
      };
      const cookie = getCookie(verified, "workbench-local-csrf");
      const crossOrigin = await call("/auth/register", {
        method: "POST",
        cookie,
        fields,
        extraHeaders: { Origin: "https://attacker.invalid" },
      });
      assert.equal(crossOrigin.status, 403);
      const attempts = await Promise.all([
        call("/auth/register", { method: "POST", cookie, fields }),
        call("/auth/register", { method: "POST", cookie, fields }),
      ]);
      assert.equal(
        attempts.filter((attempt) => attempt.status === 303).length,
        1,
      );
      const created = attempts.find((attempt) => attempt.status === 303);
      const replayPage = await call("/auth/register");
      const replay = await call("/auth/register", {
        method: "POST",
        cookie: getCookie(replayPage, "workbench-local-csrf"),
        fields: {
          ...fields,
          username: username + "2",
          csrfToken: csrf(replayPage),
        },
      });
      assert.notEqual(replay.status, 303);
      return getCookie(created, "workbench-local");
    }
    const schoolA = await registerSchool(
      "schoolcasea",
      "school-a@nottingham.edu.cn",
    );
    const schoolB = await registerSchool(
      "schoolcaseb",
      "school-b@nottingham.edu.cn",
    );
    const meA = JSON.parse((await call("/auth/me", { cookie: schoolA })).text);
    const meB = JSON.parse((await call("/auth/me", { cookie: schoolB })).text);
    assert.equal(meA.account.username, "schoolcasea");
    assert.equal(meB.account.username, "schoolcaseb");
    assert.notEqual(meA.account.id, meB.account.id);
    assert.notEqual(schoolA, schoolB);
    const crossLogout = await call("/auth/logout", {
      method: "POST",
      cookie: schoolA,
      extraHeaders: { "X-Workbench-CSRF": meB.csrfToken },
    });
    assert.equal(crossLogout.status, 403);
    assert.equal((await call("/auth/me", { cookie: schoolA })).status, 200);
    assert.equal((await call("/auth/me", { cookie: schoolB })).status, 200);
    for (const [id, marker] of [
      [meA.account.id, "SYNTHETIC_SCHOOL_A_ONLY"],
      [meB.account.id, "SYNTHETIC_SCHOOL_B_ONLY"],
    ]) {
      const row = await DB.prepare(
        "SELECT payload FROM user_workbench_snapshots WHERE user_id=?",
      )
        .bind(id)
        .first();
      assert.ok(row);
      const snapshot = JSON.parse(row.payload);
      snapshot.project = marker;
      await DB.prepare(
        "UPDATE user_workbench_snapshots SET payload=? WHERE user_id=?",
      )
        .bind(JSON.stringify(snapshot), id)
        .run();
    }
    for (const [cookie, ownId, foreign, foreignId] of [
      [schoolA, meA.account.id, "SYNTHETIC_SCHOOL_B_ONLY", meB.account.id],
      [schoolB, meB.account.id, "SYNTHETIC_SCHOOL_A_ONLY", meA.account.id],
    ]) {
      const data = await call(
        "/api/local/data?owner=personal&role=admin&user_id=" +
          encodeURIComponent(foreignId),
        {
          cookie,
          extraHeaders: { "X-User-Id": foreignId, "X-Role": "admin" },
        },
      );
      assert.equal(data.status, 200);
      assert.equal(JSON.parse(data.text).account.id, ownId);
      assert.equal(data.text.includes(foreign), false);
    }
    const wrongLoginPage = await call("/auth/login");
    const oldUsernameLogin = await call("/auth/login", {
      method: "POST",
      cookie: getCookie(wrongLoginPage, "workbench-local-csrf"),
      fields: {
        csrfToken: csrf(wrongLoginPage),
        loginEmail: "schoolcasea",
        password: old,
      },
    });
    assert.equal(oldUsernameLogin.status, 401);
    assert.equal(getCookie(oldUsernameLogin, "workbench-local"), undefined);
    const rotationPage = await call("/auth/login");
    const rotated = await call("/auth/login", {
      method: "POST",
      cookie: schoolA + "; " + getCookie(rotationPage, "workbench-local-csrf"),
      fields: {
        csrfToken: csrf(rotationPage),
        loginEmail: "school-a@nottingham.edu.cn",
        password: old,
      },
    });
    assert.equal(rotated.status, 303);
    const rotatedCookie = getCookie(rotated, "workbench-local");
    assert.ok(rotatedCookie);
    assert.notEqual(rotatedCookie, schoolA);
    assert.equal((await call("/auth/me", { cookie: schoolA })).status, 401);
    assert.equal((await call("/auth/me", { cookie: schoolB })).status, 200);
    const rotatedMe = JSON.parse(
      (await call("/auth/me", { cookie: rotatedCookie })).text,
    );
    assert.equal(rotatedMe.account.id, meA.account.id);
    assert.equal(
      (
        await call("/auth/logout", {
          method: "POST",
          cookie: rotatedCookie,
          extraHeaders: { "X-Workbench-CSRF": rotatedMe.csrfToken },
        })
      ).status,
      303,
    );
    assert.equal(
      (await call("/auth/me", { cookie: rotatedCookie })).status,
      401,
    );
    assert.equal((await call("/auth/me", { cookie: schoolB })).status, 200);
    assert.equal(
      (await call("/auth/email-invites", { cookie: guestSession })).status,
      403,
    );
    inviteRow = await DB.prepare(
      "SELECT id,claimed_by,verified_at FROM registration_email_invites WHERE email=?",
    )
      .bind("guest@synthetic.invalid")
      .first();
    assert.ok(inviteRow.verified_at);
    assert.equal(
      (
        await DB.prepare("SELECT role FROM auth_users WHERE id=?")
          .bind(inviteRow.claimed_by)
          .first()
      ).role,
      "user",
    );
    assert.equal(
      (
        await DB.prepare(
          "SELECT count(*) n FROM registration_email_invite_events WHERE invite_id=? AND action='claimed'",
        )
          .bind(inviteRow.id)
          .first()
      ).n,
      1,
    );
    const rebindIssue = await call("/auth/email-binding", {
      method: "POST",
      cookie: guestSession,
      fields: {
        csrfToken: csrf(guestPage),
        action: "issue",
        email: "changed@synthetic.invalid",
        password: old,
      },
    });
    assert.match(rebindIssue.text, /请求已提交/);
    const changedMail = JSON.parse((await call("/__synthetic_mail")).text).find(
      (m) => m.email === "changed@synthetic.invalid",
    );
    assert.match(
      (
        await call("/auth/email-binding", {
          method: "POST",
          cookie: guestSession,
          fields: {
            csrfToken: csrf(guestPage),
            action: "confirm",
            code: changedMail.code,
          },
        })
      ).text,
      /邮箱已验证/,
    );
    assert.equal((await call("/", { cookie: guestSession })).status, 200);
    const another = await call("/auth/email-invites", {
      method: "POST",
      cookie: ownerSession,
      fields: {
        csrfToken: csrf(ownerPage),
        action: "issue",
        email: "revoked@synthetic.invalid",
      },
    });
    const revokedToken = invitationToken(another);
    const revokedRow = await DB.prepare(
      "SELECT id FROM registration_email_invites WHERE email=?",
    )
      .bind("revoked@synthetic.invalid")
      .first();
    const revoked = await call("/auth/email-invites", {
      method: "POST",
      cookie: ownerSession,
      fields: {
        csrfToken: csrf(ownerPage),
        action: "revoke",
        id: revokedRow.id,
      },
    });
    assert.match(revoked.text, /邀请已撤销/);
    const rejectedRevoked = await issueInvitationCode(revokedToken);
    assert.match(rejectedRevoked.text, /验证码请求未完成/);
    assert.match(
      rejectedRevoked.text,
      /data-state="inactive" data-retry-after="0"/,
    );
    assert.equal(
      JSON.parse((await call("/__synthetic_mail")).text).some(
        (m) => m.email === "revoked@synthetic.invalid",
      ),
      false,
    );
    assert.notEqual(
      (
        await registration(
          "revokeduser",
          "revoked@synthetic.invalid",
          revokedToken,
        )
      ).status,
      303,
    );
    const expiredInvite = await call("/auth/email-invites", {
      method: "POST",
      cookie: ownerSession,
      fields: {
        csrfToken: csrf(ownerPage),
        action: "issue",
        email: "expired@synthetic.invalid",
      },
    });
    const expiredToken = invitationToken(expiredInvite);
    const earlier = Date.now() - 10000;
    await DB.prepare(
      "UPDATE registration_email_invites SET created_at=?,expires_at=? WHERE email=?",
    )
      .bind(earlier, earlier + 1000, "expired@synthetic.invalid")
      .run();
    const rejectedExpired = await issueInvitationCode(expiredToken);
    assert.match(rejectedExpired.text, /验证码请求未完成/);
    assert.match(
      rejectedExpired.text,
      /data-state="inactive" data-retry-after="0"/,
    );
    assert.equal(
      JSON.parse((await call("/__synthetic_mail")).text).some(
        (m) => m.email === "expired@synthetic.invalid",
      ),
      false,
    );
    assert.notEqual(
      (
        await registration(
          "expireduser",
          "expired@synthetic.invalid",
          expiredToken,
        )
      ).status,
      303,
    );
    for (const outcome of ["failed", "unknown"]) {
      const email = outcome + "@delivery.invalid";
      const token = invitationToken(
        await call("/auth/email-invites", {
          method: "POST",
          cookie: ownerSession,
          fields: { csrfToken: csrf(ownerPage), action: "issue", email },
        }),
      );
      const delivery = await issueInvitationCode(token);
      const row = await DB.prepare(
        "SELECT verification_challenge_id,verification_issued_at FROM registration_email_invites WHERE email=?",
      )
        .bind(email)
        .first();
      if (outcome === "failed") {
        assert.match(delivery.text, /data-state="failed" data-retry-after="0"/);
        assert.equal(row.verification_challenge_id, null);
        assert.equal(row.verification_issued_at, null);
        assert.match((await issueInvitationCode(token)).text, /发送失败/);
      } else {
        assert.match(
          delivery.text,
          /data-state="unknown" data-retry-after="60"/,
        );
        assert.ok(row.verification_challenge_id && row.verification_issued_at);
        assert.match(
          (await issueInvitationCode(token)).text,
          /data-state="cooldown"/,
        );
      }
      const messages = JSON.parse((await call("/__synthetic_mail")).text);
      assert.equal(
        messages.filter((message) => message.email === email).length,
        outcome === "failed" ? 0 : 1,
      );
    }
  } finally {
    await runtime.dispose();
  }
});
