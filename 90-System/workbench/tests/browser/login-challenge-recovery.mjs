// Actual auth HTML/JS, native account policy and disposable D1 over loopback.
// Synthetic credentials only. No production account, model or external request.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { chromium } from "playwright";
import { fixture } from "../fixtures/ordinary-maintenance-fixture.mjs";
import { ALICE, OWNER } from "../fixtures/stage2-runtime-fixture.mjs";

const password = "synthetic-login-only-2026";
const loginEmails = {
  alice_demo: "alice_demo@example.invalid",
  provest: "owner_demo@example.invalid",
};
async function open(t, { maintenance = false } = {}) {
  let f;
  const calls = [],
    state = { invalidate: false, failFresh: false, hold: null };
  const server = http.createServer(async (incoming, outgoing) => {
    try {
      const chunks = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const bytes = Buffer.concat(chunks);
      const url = new URL(incoming.url, origin);
      calls.push({
        method: incoming.method,
        path: url.pathname,
        hasSessionCookie: /(?:^|;\s*)__Host-workbench=/.test(
          incoming.headers.cookie || "",
        ),
      });
      if (
        url.pathname === "/auth/login" &&
        incoming.method === "GET" &&
        state.failFresh
      ) {
        state.failFresh = false;
        outgoing.writeHead(503, { "Cache-Control": "no-store" });
        outgoing.end("Synthetic challenge unavailable");
        return;
      }
      if (
        url.pathname === "/auth/login" &&
        incoming.method === "GET" &&
        state.hold
      )
        await state.hold;
      if (
        url.pathname === "/auth/login" &&
        incoming.method === "POST" &&
        state.invalidate
      ) {
        state.invalidate = false;
        await f.run("DELETE FROM auth_form_tokens");
      }
      const request = new Request(url, {
        method: incoming.method,
        headers: incoming.headers,
        ...(!["GET", "HEAD"].includes(incoming.method) ? { body: bytes } : {}),
      });
      const response = await f.api.withSiteMaintenanceRequest(
        request,
        f.env,
        f.api.sessionRole,
        () =>
          ["/", "/courses"].includes(url.pathname)
            ? new Response("<h1>Synthetic login destination</h1>", {
                headers: { "Content-Type": "text/html" },
              })
            : f.api.cloudRequest(request, f.env),
      );
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      outgoing.writeHead(500);
      outgoing.end("Isolated auth transport failed");
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://localhost:" + server.address().port;
  f = await fixture(t, { requestOrigin: origin });
  const hash = await f.api.hashPassword(password);
  await f.run(
    "UPDATE auth_users SET password_hash=? WHERE id IN (?,?)",
    hash,
    ALICE,
    OWNER,
  );
  await f.run("UPDATE auth_users SET username='provest' WHERE id=?", OWNER);
  await f.run(
    "UPDATE account_profiles SET display_username='Provest' WHERE user_id=?",
    OWNER,
  );
  await f.setMaintenance(maintenance);
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
    headless: true,
    args: ["--no-sandbox"],
  });
  const context = await browser.newContext();
  await context.addInitScript(() => {
    window.nativeFormSubmissions = 0;
    const submit = HTMLFormElement.prototype.submit;
    HTMLFormElement.prototype.submit = function () {
      window.nativeFormSubmissions++;
      return submit.call(this);
    };
  });
  const page = await context.newPage();
  page.setDefaultTimeout(7000);
  const errors = [],
    outbound = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await context.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === origin)
      return route.continue();
    outbound.push(route.request().url());
    return route.abort();
  });
  t.after(async () => {
    state.hold = null;
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
    assert.deepEqual(errors, []);
    assert.deepEqual(outbound, []);
  });
  const enter = async (username = "alice_demo") => {
    await page.goto(origin + "/auth/login?returnTo=%2Fcourses");
    assert.ok(loginEmails[username], "Known synthetic account required");
    await page.getByLabel("邮箱", { exact: true }).fill(loginEmails[username]);
    await page.locator('[name="password"]').fill(password);
  };
  const posts = () =>
    calls.filter(
      (call) => call.path === "/auth/login" && call.method === "POST",
    );
  const click = () =>
    page.getByRole("button", { name: "进入工作台", exact: true }).click();
  const me = () => page.evaluate(async () => (await fetch("/auth/me")).json());
  return { f, page, context, state, calls, origin, enter, posts, click, me };
}

for (const cause of [
  "expired nonce",
  "expired cookie",
  "another auth tab replaces cookie",
])
  test(
    cause + ": manual login uses one fresh challenge and one credential POST",
    async (t) => {
      const x = await open(t);
      await x.enter();
      if (cause === "expired nonce")
        await x.f.run("UPDATE auth_form_tokens SET expires_at=0");
      else if (cause === "expired cookie")
        await x.context.clearCookies({ name: "__Host-workbench-csrf" });
      else {
        const sibling = await x.context.newPage();
        await sibling.goto(x.origin + "/auth/register");
        await sibling.close();
      }
      await x.click();
      await x.page
        .getByRole("heading", { name: "Synthetic login destination" })
        .waitFor();
      assert.equal((await x.me()).account.id, ALICE);
      assert.equal(new URL(x.page.url()).pathname, "/courses");
      assert.equal(x.posts().length, 1);
    },
  );

test("successful scripted login loads its destination once", async (t) => {
  const x = await open(t);
  await x.enter();
  const refresh = x.page.waitForResponse(
    (r) => r.request().headers()["x-workbench-login-challenge"] === "1",
  );
  await x.click();
  const challenge = await refresh;
  assert.match(challenge.headers()["cache-control"], /no-store/);
  assert.match(await challenge.text(), /^[0-9a-f]{64}$/);
  await x.page
    .getByRole("heading", { name: "Synthetic login destination" })
    .waitFor();
  assert.equal(x.posts().length, 1);
  assert.equal(
    x.calls.filter((call) => call.method === "GET" && call.path === "/courses")
      .length,
    1,
  );
  assert.equal((await x.me()).account.id, ALICE);
});

test("concurrent form issuance keeps rate limits and creates one admitted challenge", async (t) => {
  const x = await open(t);
  const ip = "198.51.100.197";
  const ipBucket = await x.f.api.tokenHash("form:ip:" + ip);
  const globalBucket = await x.f.api.tokenHash("form:global");
  const now = Date.now();
  await x.f.run(
    "INSERT INTO auth_rate_limits(id,window_start,attempts) VALUES(?,?,?)",
    ipBucket,
    now,
    199,
  );
  await x.f.run(
    "INSERT INTO auth_rate_limits(id,window_start,attempts) VALUES(?,?,?)",
    globalBucket,
    now,
    0,
  );
  const count = () =>
    x.f.DB.prepare("SELECT count(*) n FROM auth_form_tokens").first("n");
  const before = await count();
  const originalBatch = x.f.DB.batch;
  const batchSizes = [];
  x.f.DB.batch = (statements) => {
    batchSizes.push(statements.length);
    return originalBatch(statements);
  };
  t.after(() => {
    x.f.DB.batch = originalBatch;
  });
  const replies = await Promise.all(
    [1, 2].map(() =>
      x.context.request.get(x.origin + "/auth/login", {
        headers: { "CF-Connecting-IP": ip },
      }),
    ),
  );
  assert.deepEqual(
    replies.map((response) => response.status()).sort(),
    [200, 429],
  );
  assert.equal(await count(), before + 1);
  assert.deepEqual(batchSizes, [3, 3]);
  assert.equal(
    await x.f.DB.prepare("SELECT attempts FROM auth_rate_limits WHERE id=?")
      .bind(ipBucket)
      .first("attempts"),
    200,
  );
  assert.equal(
    await x.f.DB.prepare("SELECT attempts FROM auth_rate_limits WHERE id=?")
      .bind(globalBucket)
      .first("attempts"),
    1,
  );
  await x.f.run("UPDATE auth_rate_limits SET attempts=0 WHERE id=?", ipBucket);
  await x.f.run(
    "UPDATE auth_rate_limits SET attempts=3000 WHERE id=?",
    globalBucket,
  );
  await x.f.run(
    "INSERT INTO auth_form_tokens(token_hash,expires_at) VALUES(?,?)",
    "synthetic-expired",
    now - 1,
  );
  const countBeforeGlobalDenial = await count();
  const globalDenied = await x.context.request.get(x.origin + "/auth/login", {
    headers: { "CF-Connecting-IP": ip },
  });
  assert.equal(globalDenied.status(), 429);
  assert.equal(await count(), countBeforeGlobalDenial);
  assert.equal(
    await x.f.DB.prepare("SELECT attempts FROM auth_rate_limits WHERE id=?")
      .bind(ipBucket)
      .first("attempts"),
    0,
  );
});

test("failed form transaction rolls back the rate reservation and challenge", async (t) => {
  const x = await open(t);
  const ip = "198.51.100.198";
  const ipBucket = await x.f.api.tokenHash("form:ip:" + ip);
  const globalBucket = await x.f.api.tokenHash("form:global");
  const count = () =>
    x.f.DB.prepare("SELECT count(*) n FROM auth_form_tokens").first("n");
  const before = await count();
  const originalBatch = x.f.DB.batch;
  x.f.DB.batch = (statements) =>
    originalBatch([
      ...statements,
      x.f.DB.prepare("SELECT json('synthetic-transaction-failure')"),
    ]);
  t.after(() => {
    x.f.DB.batch = originalBatch;
  });
  const response = await x.context.request.get(x.origin + "/auth/login", {
    headers: { "CF-Connecting-IP": ip },
  });
  assert.equal(response.status(), 503);
  assert.equal(await count(), before);
  assert.equal(
    await x.f.DB.prepare(
      "SELECT count(*) n FROM auth_rate_limits WHERE id IN (?,?)",
    )
      .bind(ipBucket, globalBucket)
      .first("n"),
    0,
  );
});

test("native login without JavaScript retains its redirect and session", async (t) => {
  const x = await open(t);
  const native = await x.context
    .browser()
    .newContext({ javaScriptEnabled: false });
  t.after(() => native.close());
  const page = await native.newPage();
  await page.goto(x.origin + "/auth/login?returnTo=%2Fcourses");
  await page.getByLabel("邮箱", { exact: true }).fill(loginEmails.alice_demo);
  await page.locator('[name="password"]').fill(password);
  await page.getByRole("button", { name: "进入工作台", exact: true }).click();
  await page
    .getByRole("heading", { name: "Synthetic login destination" })
    .waitFor();
  assert.equal(new URL(page.url()).pathname, "/courses");
  assert.equal(x.posts().length, 1);
  assert.equal(
    (await (await native.request.get(x.origin + "/auth/me")).json()).account.id,
    ALICE,
  );
});

test("scripted login rejects an external return destination", async (t) => {
  const x = await open(t);
  await x.page.goto(x.origin + "/auth/login?returnTo=%2F%2Fexample.invalid%2F");
  await x.page.getByLabel("邮箱", { exact: true }).fill(loginEmails.alice_demo);
  await x.page.locator('[name="password"]').fill(password);
  await x.click();
  await x.page
    .getByRole("heading", { name: "Synthetic login destination" })
    .waitFor();
  assert.equal(new URL(x.page.url()).origin, x.origin);
  assert.equal(new URL(x.page.url()).pathname, "/");
});

test("response lost after authentication never automatically repeats credentials", async (t) => {
  const x = await open(t);
  await x.enter();
  const before = await x.f.DB.prepare(
    "SELECT count(*) n FROM auth_sessions WHERE user_id=?",
  )
    .bind(ALICE)
    .first("n");
  let drop = true;
  await x.page.route("**/auth/login?*", async (route) => {
    if (route.request().method() === "POST" && drop) {
      drop = false;
      await route.fetch();
      return route.abort("failed");
    }
    return route.continue();
  });
  await x.click();
  await x.page
    .getByText("登录结果未确认，填写内容仍保留；请检查网络后再点一次登录。", {
      exact: true,
    })
    .waitFor();
  assert.equal(x.posts().length, 1);
  assert.equal(await x.page.evaluate(() => window.nativeFormSubmissions), 0);
  assert.equal(
    await x.page.locator('[name="password"]').inputValue(),
    password,
  );
  assert.equal(
    await x.f.DB.prepare("SELECT count(*) n FROM auth_sessions WHERE user_id=?")
      .bind(ALICE)
      .first("n"),
    before + 1,
  );
  await x.click();
  await x.page
    .getByRole("heading", { name: "Synthetic login destination" })
    .waitFor();
  assert.equal(x.posts().length, 2);
});

test("failed challenge refresh retains input and submits no credentials until manual retry", async (t) => {
  const x = await open(t);
  await x.enter();
  x.state.failFresh = true;
  await x.click();
  await x.page
    .getByText("服务暂时不可用，填写内容仍保留，请稍后再点一次重试。", {
      exact: true,
    })
    .waitFor();
  assert.equal(x.posts().length, 0);
  assert.equal(
    await x.page.locator('[name="password"]').inputValue(),
    password,
  );
  await x.click();
  await x.page
    .getByRole("heading", { name: "Synthetic login destination" })
    .waitFor();
  assert.equal(x.posts().length, 1);
});

test("a challenge invalidated during submission refreshes without replaying the POST", async (t) => {
  const x = await open(t);
  await x.enter();
  x.state.invalidate = true;
  await x.click();
  await x.page
    .getByText("登录验证已更新，填写内容仍保留，请再点一次登录。", {
      exact: true,
    })
    .waitFor();
  assert.equal(x.posts().length, 1);
  assert.equal(
    await x.page.getByLabel("邮箱", { exact: true }).inputValue(),
    loginEmails.alice_demo,
  );
  assert.equal(
    await x.page.locator('[name="password"]').inputValue(),
    password,
  );
  await x.click();
  await x.page
    .getByRole("heading", { name: "Synthetic login destination" })
    .waitFor();
  assert.equal(x.posts().length, 2);
});
test("double submit while refreshing cannot send two login POSTs", async (t) => {
  const x = await open(t);
  await x.enter();
  let release;
  x.state.hold = new Promise((resolve) => {
    release = resolve;
  });
  await x.click();
  await x.page.evaluate(() => document.querySelector("form").requestSubmit());
  release();
  x.state.hold = null;
  await x.page
    .getByRole("heading", { name: "Synthetic login destination" })
    .waitFor();
  assert.equal(x.posts().length, 1);
});
test("back navigation and explicit challenge refresh preserve a valid return destination", async (t) => {
  const x = await open(t);
  await x.enter();
  await x.page.goto(x.origin + "/auth/register");
  await x.page.goBack();
  await x.page.getByLabel("邮箱", { exact: true }).fill(loginEmails.alice_demo);
  await x.page.locator('[name="password"]').fill(password);
  await x.click();
  await x.page
    .getByRole("heading", { name: "Synthetic login destination" })
    .waitFor();
  assert.equal(new URL(x.page.url()).pathname, "/courses");
  assert.equal(x.posts().length, 1);
});
test("maintenance keeps native provest login working with an old signed admin cookie", async (t) => {
  const x = await open(t, { maintenance: true });
  await x.context.addCookies([
    {
      name: "__Host-workbench",
      value: await x.f.api.sessionToken(x.f.env.SESSION_SECRET, "admin"),
      url: x.origin.replace("http:", "https:"),
      secure: true,
      httpOnly: true,
      sameSite: "Strict",
    },
  ]);
  await x.enter("provest");
  await x.f.run("UPDATE auth_form_tokens SET expires_at=0");
  await x.click();
  await x.page
    .getByRole("heading", { name: "Synthetic login destination" })
    .waitFor();
  const me = await x.me();
  assert.equal(me.account.id, OWNER);
  assert.equal(me.account.canResetPasswords, true);
  assert.equal(x.posts().length, 1);
  assert.equal((await x.f.api.readSiteMaintenance(x.f.DB)).enabled, true);
});

test("retired preview cookie cannot authenticate or read private learning history", async (t) => {
  const x = await open(t);
  await x.context.addCookies([
    {
      name: "__Host-workbench",
      value: await x.f.api.sessionToken(x.f.env.SESSION_SECRET, "preview"),
      url: x.origin.replace("http:", "https:"),
      secure: true,
      httpOnly: true,
      sameSite: "Strict",
    },
  ]);
  const me = await x.context.request.get(x.origin + "/auth/me");
  assert.equal(me.status(), 401);
  const history = await x.context.request.get(x.origin + "/api/local/history");
  const historyCall = x.calls.find(
    (call) => call.path === "/api/local/history",
  );
  assert.equal(historyCall?.hasSessionCookie, true);
  assert.ok([401, 403].includes(history.status()));
  assert.doesNotMatch(await history.text(), /ALICE_ONLY_SYNTHETIC/);
});

test("login warms only fingerprinted entry assets without credentials or a POST", async (t) => {
  const x = await open(t);
  const path = "/_next/static/chunks/page-0123AbCd.js";
  x.f.env.LOGIN_PUBLIC_ASSETS = [
    path,
    "/auth/me",
    "/api/local/data",
    "//foreign.invalid/steal.js",
    "/_next/static/chunks/page.js",
  ];
  const asset = x.page.waitForRequest(
    (req) => new URL(req.url()).pathname === path,
  );
  await x.enter();
  const request = await asset;
  const headers = await request.allHeaders();
  assert.equal(headers.cookie, undefined);
  assert.equal(headers.referer, undefined);
  assert.equal(x.posts().length, 0);
  assert.deepEqual(
    x.calls
      .filter((c) => c.path !== "/auth/login" && c.path !== "/favicon.ico")
      .map((c) => c.path),
    [path],
  );
  await x.click();
  await x.page
    .getByRole("heading", { name: "Synthetic login destination" })
    .waitFor();
  assert.equal(x.posts().length, 1);
});
