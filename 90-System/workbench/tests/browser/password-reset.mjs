// Page behavior only: loopback HTTP mocks and synthetic account values.
// This does not test D1 transactions, authentication, or a deployed Worker.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import {
  renderAdminResetPage,
  renderResetErrorPage,
  renderResetPage,
  renderResetSuccessPage,
} from "../../cloud/password-reset-pages.ts";

const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright"
);
const token = "a".repeat(64),
  csrf = "b".repeat(64),
  freshCsrf = "c".repeat(64),
  nonce = "synthetic-page-nonce",
  password = "Synthetic!234";
const syntheticAccount = {
  id: "synthetic-account-123",
  username: "student_test",
  studentEmail: "student@example.test",
};
const accounts = [
  syntheticAccount,
  { id: "synthetic-admin", username: "admin", role: "admin" },
  { id: "synthetic-preview", username: "preview", role: "preview" },
];
let role = "provest",
  adminCsrf = csrf,
  resetStatus = 200,
  resetLinksStatus = 200,
  releaseResponse,
  responseGate,
  readGatePath,
  readResponseGate,
  releaseReadResponse;
const requests = [],
  requestUrls = [],
  pageErrors = [],
  checks = [];
const json = (response, value, status = 200) => {
  response.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(value));
};
const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, "http://127.0.0.1");
  let body = "";
  for await (const chunk of request) body += chunk;
  requestUrls.push(request.url);
  requests.push({
    path: url.pathname,
    method: request.method,
    body,
    headers: request.headers,
    url: request.url,
  });
  if (
    request.method === "GET" &&
    url.pathname === readGatePath &&
    readResponseGate
  )
    await readResponseGate;
  if (request.method === "POST") {
    if (responseGate) await responseGate;
    if (url.pathname === "/auth/reset")
      return json(
        response,
        resetStatus === 200 ? { ok: true } : { error: "unavailable" },
        resetStatus,
      );
    if (url.pathname === "/auth/reset-links")
      return json(
        response,
        resetLinksStatus === 200
          ? {
              url: origin + "/auth/reset#token=" + token,
              expiresAt: Date.now() + 900000,
            }
          : { error: "unavailable" },
        resetLinksStatus,
      );
  }
  if (url.pathname === "/auth/me")
    return json(response, {
      account: {
        id: "synthetic-provest",
        username: role,
        role: role === "provest" ? "user" : role,
        canResetPasswords: role === "provest",
      },
      csrfToken: adminCsrf,
    });
  if (url.pathname === "/auth/reset-accounts")
    return json(response, { accounts });
  if (
    request.method === "GET" &&
    url.pathname === "/auth/reset" &&
    request.headers.accept === "application/json"
  )
    return json(response, { csrfToken: freshCsrf });
  let html;
  if (url.pathname === "/auth/reset")
    html = renderResetPage({ csrfToken: csrf, nonce });
  else if (url.pathname === "/auth/accounts")
    html = renderAdminResetPage({ nonce });
  else if (url.pathname === "/auth/reset/success")
    html = renderResetSuccessPage();
  else if (url.pathname === "/synthetic-error")
    html = renderResetErrorPage("<synthetic-message>");
  else {
    response.writeHead(204);
    return response.end();
  }
  response.writeHead(200, {
    "Content-Type": "text/html;charset=utf-8",
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
  });
  response.end(html);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = "http://127.0.0.1:" + server.address().port;
const evidence = process.env.BROWSER_EVIDENCE_DIR;
if (evidence) fs.mkdirSync(evidence, { recursive: true });
const executablePath =
  process.env.CHROMIUM_EXECUTABLE_PATH ||
  process.env.CHROMIUM_EXECUTABLE ||
  (fs.existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined);
let browser;
let currentCheck = "browser startup";
async function check(name, run) {
  currentCheck = name;
  await run();
  checks.push(name);
  console.log("PASS " + name);
}
async function context(width = 1280) {
  const ctx = await browser.newContext({
    viewport: { width, height: 900 },
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10000);
  page.on("pageerror", () => pageErrors.push("browser script error"));
  return { ctx, page };
}
const posts = (route) =>
  requests.filter(
    (request) => request.method === "POST" && request.path === route,
  );
const startGate = () => {
  responseGate = new Promise((resolve) => (releaseResponse = resolve));
};
const endGate = () => {
  releaseResponse?.();
  responseGate = undefined;
  releaseResponse = undefined;
};
const startReadGate = (route) => {
  readGatePath = route;
  readResponseGate = new Promise((resolve) => (releaseReadResponse = resolve));
};
const endReadGate = () => {
  releaseReadResponse?.();
  readGatePath = undefined;
  readResponseGate = undefined;
  releaseReadResponse = undefined;
};
async function waitForRequest(route, method) {
  const deadline = Date.now() + 5000;
  while (
    !requests.some(
      (request) => request.path === route && request.method === method,
    )
  ) {
    assert(Date.now() < deadline, "Expected loopback request must arrive");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
async function prepareAdmin(page, generate = false) {
  await page.bringToFront();
  await page.goto(origin + "/auth/accounts");
  await page.waitForFunction(
    () => !document.getElementById("adminResetFields").disabled,
  );
  await page.locator("#accountId").selectOption(syntheticAccount.id);
  await page.locator("#identityVerified").check();
  await page.locator("#confirmUsername").fill(syntheticAccount.username);
  if (generate) {
    await page.locator("#generateLink").click();
    await page.waitForFunction(
      () => !document.getElementById("resetResult").hidden,
    );
  }
}
async function assertAdminCleared(page) {
  assert((await page.locator("#resetLink").inputValue()) === "");
  assert((await page.locator("#accountId option").count()) === 0);
  for (const target of ["#targetId", "#targetUsername", "#targetEmail"])
    assert((await page.locator(target).textContent()) === "");
  assert(await page.locator("#adminResetForm").isHidden());
  assert(await page.locator("#copyLink").isDisabled());
  assert(await page.locator("#generateLink").isDisabled());
}
const noSecretsPersisted = async (page) => {
  const clean = await page.evaluate(
    (syntheticToken) =>
      !location.hash &&
      !document.documentElement.outerHTML.includes(syntheticToken) &&
      localStorage.length === 0 &&
      sessionStorage.length === 0,
    token,
  );
  assert(clean, "Synthetic reset value must stay out of URL, DOM and storage");
};
const noHorizontalOverflow = async (page) => {
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
    "Page must fit its viewport",
  );
};

try {
  browser = await chromium.launch({ headless: true, executablePath });
  await check(
    "missing or invalid fragment makes no account requests",
    async () => {
      const { ctx, page } = await context();
      for (const fragment of [
        "",
        "#token=invalid",
        "#token=" + token + "&token=" + token,
      ]) {
        requests.length = 0;
        await page.goto(origin + "/auth/reset" + fragment);
        await page.waitForFunction(
          () => !document.getElementById("missingLink").hidden,
        );
        assert(await page.locator("#resetForm").isHidden());
        assert(
          requests.every(
            (request) =>
              !request.path.includes("accounts") &&
              request.path !== "/auth/me" &&
              request.method !== "POST",
          ),
        );
        await noSecretsPersisted(page);
      }
      await ctx.close();
    },
  );
  await check(
    "fragment clears immediately; new-password fields fit mobile",
    async () => {
      const { ctx, page } = await context(375);
      await page.goto(origin + "/auth/reset#token=" + token);
      await page.waitForFunction(
        () => !document.getElementById("resetFields").disabled,
      );
      await noSecretsPersisted(page);
      assert(
        (await page
          .getByLabel("新密码", { exact: true })
          .getAttribute("autocomplete")) === "new-password",
      );
      assert(
        (await page
          .getByLabel("确认新密码", { exact: true })
          .getAttribute("autocomplete")) === "new-password",
      );
      await noHorizontalOverflow(page);
      if (evidence)
        await page.screenshot({
          path: path.join(evidence, "reset-mobile.png"),
          fullPage: true,
        });
      await ctx.close();
    },
  );
  await check(
    "ASCII length and password confirmation validate before sending",
    async () => {
      const { ctx, page } = await context();
      requests.length = 0;
      await page.goto(origin + "/auth/reset#token=" + token);
      for (const value of ["short", "不合法密码12345"]) {
        await page.locator("#password").fill(value);
        await page.locator("#confirmPassword").fill(value);
        await page.locator("#resetSubmit").click();
        assert(
          await page
            .locator("#password")
            .evaluate((input) => !input.validity.valid),
        );
        assert(posts("/auth/reset").length === 0);
      }
      await page.locator("#password").fill(password);
      await page.locator("#confirmPassword").fill("Different!234");
      await page.locator("#resetSubmit").click();
      assert(
        await page
          .locator("#confirmPassword")
          .evaluate((input) => !input.validity.valid),
      );
      assert(posts("/auth/reset").length === 0);
      await ctx.close();
    },
  );
  await check(
    "reset sends one controlled POST and redirects to success",
    async () => {
      const { ctx, page } = await context();
      requests.length = 0;
      startGate();
      await page.goto(origin + "/auth/reset#token=" + token);
      await page.locator("#password").fill(password);
      await page.locator("#confirmPassword").fill(password);
      await page.locator("#resetSubmit").click();
      await page.locator("#resetSubmit").waitFor({ state: "visible" });
      await page.waitForFunction(
        () => document.getElementById("resetFields").disabled,
      );
      await page
        .locator("#resetForm")
        .evaluate((form) =>
          form.dispatchEvent(new Event("submit", { cancelable: true })),
        );
      endGate();
      await page.waitForURL(origin + "/auth/reset/success");
      assert(posts("/auth/reset").length === 1);
      const request = posts("/auth/reset")[0],
        body = new URLSearchParams(request.body);
      assert(
        request.headers["content-type"] === "application/x-www-form-urlencoded",
      );
      assert(!request.headers.referer);
      assert(
        body.get("token") === token &&
          body.get("csrfToken") === csrf &&
          body.get("password") === password &&
          body.get("confirmPassword") === password &&
          [...body.keys()].length === 4,
        "Synthetic reset POST must contain only the expected fields",
      );
      assert(
        (await page.textContent("main")).includes("原来的登录会话已全部退出"),
      );
      assert(
        (await page
          .getByRole("link", { name: "返回登录" })
          .getAttribute("href")) === "/auth/login",
      );
      await noSecretsPersisted(page);
      await ctx.close();
    },
  );
  await check(
    "reset errors are generic and clear password inputs",
    async () => {
      const { ctx, page } = await context();
      resetStatus = 400;
      await page.goto(origin + "/auth/reset#token=" + token);
      await page.locator("#password").fill(password);
      await page.locator("#confirmPassword").fill(password);
      await page.locator("#resetSubmit").click();
      await page.waitForFunction(() =>
        document.getElementById("resetStatus").classList.contains("error"),
      );
      assert((await page.locator("#password").inputValue()) === "");
      assert((await page.locator("#confirmPassword").inputValue()) === "");
      assert(
        !(await page.textContent("main")).includes(syntheticAccount.username),
      );
      await noSecretsPersisted(page);
      resetStatus = 200;
      await ctx.close();
    },
  );
  await check(
    "429 and 503 reserve fresh CSRF before explicit user retry",
    async () => {
      for (const failureStatus of [429, 503]) {
        const { ctx, page } = await context();
        requests.length = 0;
        resetStatus = failureStatus;
        await page.goto(origin + "/auth/reset#token=" + token);
        await page.locator("#password").fill(password);
        await page.locator("#confirmPassword").fill(password);
        await page.locator("#resetSubmit").click();
        await page.waitForFunction(
          () =>
            document
              .getElementById("resetStatus")
              .classList.contains("error") &&
            !document.getElementById("resetFields").disabled,
        );
        assert(
          posts("/auth/reset").length === 1,
          "Failure must not automatically retry the mutation",
        );
        assert(
          requests.some(
            (request) =>
              request.method === "GET" &&
              request.path === "/auth/reset" &&
              request.headers.accept === "application/json",
          ),
          "Failure must request a fresh CSRF form nonce",
        );
        resetStatus = 200;
        await page.locator("#password").fill(password);
        await page.locator("#confirmPassword").fill(password);
        await page.locator("#resetSubmit").click();
        await page.waitForURL(origin + "/auth/reset/success");
        assert(posts("/auth/reset").length === 2);
        const body = new URLSearchParams(posts("/auth/reset")[1].body);
        assert(
          body.get("csrfToken") === freshCsrf && body.get("token") === token,
          "Explicit retry must use fresh CSRF while retaining only the memory-held reset value",
        );
        await ctx.close();
      }
    },
  );
  await check(
    "ordinary and preview identities never fetch account list",
    async () => {
      for (const deniedRole of ["admin", "provestx", "user", "preview"]) {
        const { ctx, page } = await context();
        role = deniedRole;
        requests.length = 0;
        await page.goto(origin + "/auth/accounts");
        await page.waitForFunction(() =>
          document.getElementById("adminStatus").classList.contains("error"),
        );
        assert(
          requests.every(
            (request) =>
              request.path !== "/auth/reset-accounts" &&
              request.method !== "POST",
          ),
        );
        assert(await page.locator("#generateLink").isDisabled());
        await ctx.close();
      }
      role = "provest";
    },
  );
  await check(
    "admin selection displays stable ID and requires identity confirmation",
    async () => {
      const { ctx, page } = await context(375);
      requests.length = 0;
      await page.goto(origin + "/auth/accounts");
      await page.waitForFunction(
        () => !document.getElementById("adminResetFields").disabled,
      );
      assert(
        (await page.locator("#accountId option").count()) === 2,
        "Only synthetic ordinary account should be selectable",
      );
      assert(
        (await page.locator("#accountId option").nth(1).textContent()) ===
          syntheticAccount.username,
        "The account list should show the login name without its internal ID",
      );
      await page.locator("#accountId").selectOption(syntheticAccount.id);
      assert(
        (await page.locator("#targetId").textContent()) === syntheticAccount.id,
      );
      assert(
        (await page.locator("#targetUsername").textContent()) ===
          syntheticAccount.username,
      );
      assert(
        (await page.locator("#targetEmail").textContent()) ===
          syntheticAccount.studentEmail,
      );
      assert(
        (await page.textContent("main")).includes(
          "尚未验证，只能作为身份核对参考",
        ),
      );
      assert(!(await page.locator("#targetId").isVisible()));
      await page.locator("#accountIdentifier summary").click();
      assert(await page.locator("#targetId").isVisible());
      await noHorizontalOverflow(page);
      await page.locator("#accountId").selectOption("");
      assert(!(await page.locator("#accountDetails").isVisible()));
      await page.locator("#accountId").selectOption(syntheticAccount.id);
      assert(!(await page.locator("#targetId").isVisible()));
      await page.locator("#confirmUsername").fill(syntheticAccount.username);
      assert(await page.locator("#generateLink").isDisabled());
      await page.locator("#identityVerified").check();
      assert(await page.locator("#generateLink").isEnabled());
      await page.locator("#confirmUsername").fill("different");
      assert(await page.locator("#generateLink").isDisabled());
      assert(posts("/auth/reset-links").length === 0);
      await noHorizontalOverflow(page);
      if (evidence)
        await page.screenshot({
          path: path.join(evidence, "reset-admin-mobile.png"),
          fullPage: true,
        });
      await ctx.close();
    },
  );
  await check(
    "admin posts stable target with CSRF and shows copy-only link",
    async () => {
      const { ctx, page } = await context();
      requests.length = 0;
      startGate();
      await page.goto(origin + "/auth/accounts");
      await page.waitForFunction(
        () => !document.getElementById("adminResetFields").disabled,
      );
      await page.locator("#accountId").selectOption(syntheticAccount.id);
      await page.locator("#identityVerified").check();
      await page.locator("#confirmUsername").fill(syntheticAccount.username);
      await page.locator("#generateLink").click();
      await page.waitForFunction(
        () => document.getElementById("adminResetFields").disabled,
      );
      await page
        .locator("#adminResetForm")
        .evaluate((form) =>
          form.dispatchEvent(new Event("submit", { cancelable: true })),
        );
      endGate();
      await page.waitForFunction(
        () => !document.getElementById("resetResult").hidden,
      );
      assert(posts("/auth/reset-links").length === 1);
      const request = posts("/auth/reset-links")[0],
        body = new URLSearchParams(request.body);
      assert(
        request.headers["x-workbench-csrf"] === csrf,
        "Synthetic CSRF header must be included",
      );
      assert(
        request.headers["content-type"] === "application/x-www-form-urlencoded",
      );
      assert(
        body.get("id") === syntheticAccount.id &&
          body.get("username") === syntheticAccount.username &&
          [...body.keys()].length === 2,
      );
      assert(!request.headers.referer);
      assert(
        (await page.locator("#resetLink").inputValue()) ===
          origin + "/auth/reset#token=" + token,
        "Only the readonly input should hold the synthetic link",
      );
      assert(
        await page.locator("#resetLink").evaluate((input) => input.readOnly),
      );
      assert(
        await page.evaluate(
          (syntheticToken) =>
            [...document.querySelectorAll("a")].every(
              (anchor) => !anchor.href.includes(syntheticToken),
            ) &&
            localStorage.length === 0 &&
            sessionStorage.length === 0,
          token,
        ),
      );
      assert(requests.every((request) => request.path !== "/auth/reset"));
      await page.locator("#accountId").selectOption("");
      assert((await page.locator("#resetLink").inputValue()) === "");
      assert(await page.locator("#resetResult").isHidden());
      assert(!(await page.locator("#identityVerified").isChecked()));
      assert((await page.locator("#confirmUsername").inputValue()) === "");
      await ctx.close();
    },
  );
  await check(
    "expired admin permission disables further link generation",
    async () => {
      const { ctx, page } = await context();
      resetLinksStatus = 403;
      await page.goto(origin + "/auth/accounts");
      await page.waitForFunction(
        () => !document.getElementById("adminResetFields").disabled,
      );
      await page.locator("#accountId").selectOption(syntheticAccount.id);
      await page.locator("#identityVerified").check();
      await page.locator("#confirmUsername").fill(syntheticAccount.username);
      await page.locator("#generateLink").click();
      await page.waitForFunction(() =>
        document.getElementById("adminStatus").classList.contains("error"),
      );
      assert(await page.locator("#generateLink").isDisabled());
      assert(await page.locator("#resetResult").isHidden());
      assert((await page.locator("#resetLink").inputValue()) === "");
      resetLinksStatus = 200;
      await ctx.close();
    },
  );
  await check(
    "cross-tab session notices immediately clear accounts and bearer links",
    async () => {
      for (const message of [
        { type: "session-ended" },
        { type: "account-changed", id: "synthetic-other-user" },
      ]) {
        const { ctx, page } = await context();
        await prepareAdmin(page, true);
        const other = await ctx.newPage();
        await other.goto(origin + "/synthetic-error");
        await other.evaluate((message) => {
          const channel = new BroadcastChannel("unnc-workbench-session-v1");
          channel.postMessage(message);
          channel.close();
        }, message);
        await page.waitForFunction(
          () => document.getElementById("accountId").options.length === 0,
        );
        await assertAdminCleared(page);
        await ctx.close();
      }
    },
  );
  await check(
    "focus fallback rejects a new role or same-admin changed CSRF",
    async () => {
      for (const changedSession of ["preview", "user", "same-admin-new-csrf"]) {
        const { ctx, page } = await context();
        await ctx.addInitScript(() => {
          globalThis.BroadcastChannel = undefined;
        });
        await prepareAdmin(page, true);
        const other = await ctx.newPage();
        await other.goto(origin + "/synthetic-error");
        await page.evaluate(() => window.dispatchEvent(new Event("blur")));
        assert((await page.locator("#resetLink").inputValue()) === "");
        assert(await page.locator("#adminResetForm").isHidden());
        if (changedSession === "same-admin-new-csrf") adminCsrf = freshCsrf;
        else role = changedSession;
        await page.bringToFront();
        await page.evaluate(() => window.dispatchEvent(new Event("focus")));
        await page.waitForFunction(
          () => document.getElementById("accountId").options.length === 0,
        );
        await assertAdminCleared(page);
        role = "provest";
        adminCsrf = csrf;
        await ctx.close();
      }
    },
  );
  await check(
    "late generated link cannot restore a page after cross-tab logout",
    async () => {
      const { ctx, page } = await context();
      await prepareAdmin(page);
      requests.length = 0;
      startGate();
      await page.locator("#generateLink").click();
      await waitForRequest("/auth/reset-links", "POST");
      const other = await ctx.newPage();
      await other.goto(origin + "/synthetic-error");
      await other.evaluate(() => {
        const channel = new BroadcastChannel("unnc-workbench-session-v1");
        channel.postMessage({ type: "session-ended" });
        channel.close();
      });
      await page.waitForFunction(
        () => document.getElementById("accountId").options.length === 0,
      );
      endGate();
      await page.waitForTimeout(100);
      await assertAdminCleared(page);
      assert(await page.locator("#resetResult").isHidden());
      await ctx.close();
    },
  );
  await check(
    "late account-list response cannot restore data after cross-tab logout",
    async () => {
      const { ctx, page } = await context();
      requests.length = 0;
      startReadGate("/auth/reset-accounts");
      await page.goto(origin + "/auth/accounts");
      await waitForRequest("/auth/reset-accounts", "GET");
      const other = await ctx.newPage();
      await other.goto(origin + "/synthetic-error");
      await other.evaluate(() => {
        const channel = new BroadcastChannel("unnc-workbench-session-v1");
        channel.postMessage({ type: "session-ended" });
        channel.close();
      });
      await page.waitForFunction(() =>
        document.getElementById("adminStatus").classList.contains("error"),
      );
      endReadGate();
      await page.waitForTimeout(100);
      await assertAdminCleared(page);
      await ctx.close();
    },
  );
  await check(
    "blur during focus validation keeps data hidden until a fresh check",
    async () => {
      const { ctx, page } = await context();
      await prepareAdmin(page, true);
      requests.length = 0;
      startReadGate("/auth/me");
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await waitForRequest("/auth/me", "GET");
      assert(await page.locator("#adminResetForm").isHidden());
      assert((await page.locator("#resetLink").inputValue()) === "");
      await page.evaluate(() => window.dispatchEvent(new Event("blur")));
      endReadGate();
      await page.waitForTimeout(100);
      assert(await page.locator("#adminResetForm").isHidden());
      assert(await page.locator("#generateLink").isDisabled());
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await page.waitForFunction(
        () => !document.getElementById("adminResetFields").disabled,
      );
      assert(await page.locator("#adminResetForm").isVisible());
      assert((await page.locator("#resetLink").inputValue()) === "");
      await ctx.close();
    },
  );
  await check(
    "HTML escapes server error messages and CSP nonce attributes",
    async () => {
      const { ctx, page } = await context();
      await page.goto(origin + "/synthetic-error");
      assert(
        (await page.locator('[role="alert"]').textContent()) ===
          "<synthetic-message>",
      );
      assert((await page.locator("synthetic-message").count()) === 0);
      const html = renderResetPage({
        csrfToken: "</script><script>alert(1)</script>",
        nonce: '\" onload=\"alert(1)',
      });
      assert((html.match(/<script /g) || []).length === 1);
      assert(!html.includes('nonce="" onload='));
      await ctx.close();
    },
  );
  assert(
    pageErrors.length === 0,
    "Browser scripts must not raise uncaught errors",
  );
  assert(
    requestUrls.every((url) => !url.includes(token)),
    "No HTTP URL may include a synthetic reset value",
  );
  console.log(
    `PASS ${checks.length} page behavior checks; loopback mocks only`,
  );
} catch (error) {
  // Browser exceptions can contain field values or navigation fragments.
  let message = String(error?.message || "unknown failure");
  for (const secret of [token, csrf, freshCsrf, password])
    message = message.replaceAll(secret, "[synthetic secret omitted]");
  console.error("FAIL " + currentCheck + ": " + message);
  process.exitCode = 1;
} finally {
  endGate();
  endReadGate();
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
