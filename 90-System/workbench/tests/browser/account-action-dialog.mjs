// Local synthetic responses only. No external requests or email delivery.
import assert from "node:assert/strict";
import path from "node:path";
import { createRequire } from "node:module";
const root = path.resolve(import.meta.dirname, "../..");
const require = createRequire(path.join(root, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");
const { outputFiles } = await build({
  stdin: {
    contents: `
import React from "react";
import {createRoot} from "react-dom/client";
import {AccountActionDialog} from "./app/account/AccountActionDialog";
const session={account:{id:"owner"},csrfToken:"synthetic"};
createRoot(document.querySelector("#root")).render(<>{["reset","binding","invite"].map(action=><AccountActionDialog key={action} action={action} session={session}><button>{action}</button></AccountActionDialog>)}<input aria-label="草稿" /></>);
`,
    loader: "tsx",
    resolveDir: root,
  },
  alias: { "@": root },
  bundle: true,
  platform: "browser",
  jsx: "automatic",
  write: false,
  outdir: "synthetic",
  define: { "process.env.NODE_ENV": '"production"' },
});
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
const origin = "http://127.0.0.1:54321",
  token = "a".repeat(64);
try {
  const page = await browser.newPage({ viewport: { width: 375, height: 760 } });
  page.setDefaultTimeout(8000);
  const posts = [],
    errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  let owner = "owner",
    verifiedEmail = null;
  const csrf = '<input name="csrfToken" type="hidden" value="synthetic">';
  await page.route("**/*", (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    const body =
      req.method() === "POST" ? new URLSearchParams(req.postData()) : null;
    if (body) {
      assert.match(
        req.headers()["content-type"],
        /^application\/x-www-form-urlencoded/,
      );
      posts.push([url.pathname, Object.fromEntries(body)]);
    }
    const html = (content) =>
      route.fulfill({ contentType: "text/html", body: content });
    switch (url.pathname) {
      case "/":
        return html(
          '<meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/app.css"><div id="root"></div><script src="/app.js"></script>',
        );
      case "/app.css":
      case "/app.js":
        return route.fulfill({
          body: outputFiles.find((x) =>
            x.path.endsWith(path.extname(url.pathname)),
          ).text,
          contentType: url.pathname.endsWith(".js")
            ? "text/javascript"
            : "text/css",
        });
      case "/auth/me":
        return route.fulfill({
          json: {
            csrfToken: "synthetic",
            account: { id: owner, canResetPasswords: true },
            emailInvitesAvailable: true,
            emailMockAvailable: true,
            verifiedEmail,
          },
        });
      case "/auth/reset-accounts":
        return route.fulfill({
          json: {
            csrfToken: "synthetic",
            accounts: [
              { id: "owner", username: "Owner" },
              { id: "protected", username: "Admin" },
              { id: "user", username: "John" },
            ],
          },
        });
      case "/auth/reset-links":
        assert.equal(req.headers()["x-workbench-csrf"], "synthetic");
        return route.fulfill({
          json: {
            account: { id: "user", username: "John" },
            url: origin + "/auth/reset#token=" + token,
            expiresAt: Date.now() + 60000,
          },
        });
      case "/auth/email-binding": {
        const confirm = body?.get("action") === "confirm";
        if (confirm) verifiedEmail = "challenge@example.test";
        return html(
          `<main><p role="status">${confirm ? "邮箱已验证。" : "请求已提交，请查看邮件。"}</p><form action="/auth/email-binding">${csrf}</form></main><script>window.untrusted=true</script>`,
        );
      }
      case "/auth/email-invites":
        return html(
          `<main><p role="status">邀请已创建</p><form class="invite-form">${csrf}</form>${body ? '<textarea id="inviteLink">' + origin + "/auth/invitation#invite=" + token + "</textarea>" : ""}</main>`,
        );
      default:
        return route.abort();
    }
  });
  await page.goto(origin);
  const by = (name) => page.getByRole("button", { name, exact: true });
  const close = () => by("关闭账号设置").click();
  await page.getByLabel("草稿").fill("retain me");
  await by("reset").click();
  const select = page.getByLabel("选择要重置的用户名");
  await select.selectOption("user");
  assert.equal(await select.locator("option").count(), 2);
  await page.getByLabel("再次输入用户名确认").fill("John");
  assert.equal(await by("生成一次性链接").isDisabled(), true);
  await page.getByRole("checkbox").check();
  await page.getByLabel("再次输入用户名确认").fill("john");
  assert.equal(await by("生成一次性链接").isDisabled(), true);
  await page.getByLabel("再次输入用户名确认").fill("John");
  await by("生成一次性链接").click();
  assert.equal(
    await page.getByLabel("重置链接").inputValue(),
    origin + "/auth/reset#token=" + token,
  );
  assert.deepEqual(posts[0], [
    "/auth/reset-links",
    { id: "user", username: "John" },
  ]);
  await close();
  await by("binding").click();
  await page.getByLabel("当前密码").fill("synthetic-secret");
  await by("已有验证码").click();
  assert.equal(
    await page.getByLabel("验证码", { exact: true }).inputValue(),
    "",
  );
  await page.getByLabel("验证码", { exact: true }).fill("000000");
  await by("更改邮箱或重新请求").click();
  assert.equal(await page.getByLabel("当前密码").inputValue(), "");
  await page.getByLabel("邮箱", { exact: true }).fill("person@example.test");
  await page.getByLabel("当前密码").fill("synthetic-pass");
  await by("请求验证码").click();
  await page.getByLabel("验证码", { exact: true }).fill("123456");
  await by("验证邮箱").click();
  await page.getByText("邮箱已验证。").waitFor();
  await page.getByText("已验证邮箱 · challenge@example.test").waitFor();
  assert.equal(posts[2][1].email, undefined);
  assert.equal(posts[1][1].action, "issue");
  assert.equal(posts[2][1].code, "123456");
  assert.equal(posts[2][1].password, undefined);
  assert.equal(await page.evaluate(() => window.untrusted), undefined);
  await close();
  await by("invite").click();
  await page
    .getByLabel("指定邮箱", { exact: true })
    .fill("invited@example.test");
  await by("创建单次邀请").click();
  assert.equal(
    await page.getByLabel("邀请链接").inputValue(),
    origin + "/auth/invitation#invite=" + token,
  );
  assert.equal(posts[3][1].validDays, "7");
  await close();
  await by("invite").click();
  await page
    .getByLabel("指定邮箱", { exact: true })
    .fill("someone@example.test");
  owner = "other";
  await by("创建单次邀请").click();
  await page.getByRole("alert").waitFor();
  assert.equal(posts.length, 4);
  await close();
  assert.equal(await page.getByLabel("草稿").inputValue(), "retain me");
  assert.equal(page.url(), origin + "/");
  assert.deepEqual(errors, []);
  console.log(
    "PASS reset safeguards, email verification, invitation, account switch and retained workspace",
  );
} finally {
  await browser.close();
}
