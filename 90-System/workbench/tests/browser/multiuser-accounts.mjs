// Built Worker + fixed Miniflare/workerd, isolated local D1 and synthetic users.
// No production credentials, remote resources, model calls or deployment.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright"
);
const app = path.resolve(import.meta.dirname, "../..");
const state = fs.mkdtempSync(
  path.join(os.tmpdir(), "unnc-account-preview-browser-"),
);
const evidence = path.resolve(
  process.env.BROWSER_EVIDENCE_DIR || path.join(app, "outputs/account-preview"),
);
fs.mkdirSync(evidence, { recursive: true });
fs.chmodSync(state, 0o700);
const env = {
  ...process.env,
  ACCOUNT_PREVIEW_STATE: state,
  ACCOUNT_PREVIEW_EMAIL_TEST: "1",
};
for (const key of Object.keys(env))
  if (/TOKEN|SECRET|PASSWORD|API_KEY|CLOUDFLARE_ACCOUNT/i.test(key))
    delete env[key];
const port = await new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once("error", reject);
  server.listen(0, "127.0.0.1", () => {
    const port = server.address().port;
    server.close((error) => (error ? reject(error) : resolve(port)));
  });
});
const url = "http://localhost:" + port;
const launcherLog = fs.openSync(path.join(state, "launcher.log"), "w", 0o600);
const transforms = [
  [
    'import os from "node:os";\nimport { spawn, spawnSync } from "node:child_process";\nimport { scryptAsync } from "@noble/hashes/scrypt.js";\nimport { bytesToHex } from "@noble/hashes/utils.js";\n',
    'import os from "node:os";\nimport { spawn, spawnSync } from "node:child_process";\nimport { createRequire } from "node:module";\nimport { scryptAsync } from "@noble/hashes/scrypt.js";\nimport { bytesToHex } from "@noble/hashes/utils.js";\n',
  ],
  [
    '// or assemble the production Stage 2 runtime here.\nconst previewEntry = path.join(serverRoot, "account-preview-entry.mjs");\nfs.writeFileSync(\n  previewEntry,\n  `import builtWorker from ${JSON.stringify("./" + path.basename(config.main || "index.js"))};\nconst uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;\nexport default {\n',
    '// or assemble the production Stage 2 runtime here.\nconst previewEntry = path.join(serverRoot, "account-preview-entry.mjs");\nconst emailTest = process.env.ACCOUNT_PREVIEW_EMAIL_TEST === "1";\nif (emailTest) {\n  if (!process.env.ACCOUNT_PREVIEW_STATE)\n    throw new Error("Synthetic mail requires a dedicated isolated test state");\n  const require = createRequire(import.meta.url);\n  const { build } = createRequire(require.resolve("wrangler/package.json"))(\n    "esbuild",\n  );\n  await build({\n    stdin: {\n      contents: `import { cloudRequest } from \'./cloud/handler.ts\';\nimport { installLocalEmailMock } from \'./cloud/local-email-mock.ts\';\nconst mail=[]; installLocalEmailMock(async message => { mail.push(message); });\nexport async function fixtureAuth(request, env, ctx) {\n  const url = new URL(request.url);\n  if (url.hostname !== \'localhost\' || env.ACCOUNT_PREVIEW !== \'isolated-local\') return null;\n  if (url.pathname === \'/__synthetic_mail\' && request.method === \'GET\') return Response.json(mail, {headers:{\'Cache-Control\':\'no-store\'}});\n  if (![\'/auth/register\', \'/auth/registration-verification\'].includes(url.pathname)) return null;\n  return cloudRequest(request, env, p => ctx.waitUntil(p));\n}`,\n      resolveDir: app,\n      sourcefile: "preview-auth-test.mjs",\n    },\n    outfile: path.join(serverRoot, "preview-auth-test.mjs"),\n    bundle: true,\n    platform: "neutral",\n    format: "esm",\n    mainFields: ["module", "main"],\n    external: ["cloudflare:workers", "node:*"],\n    logLevel: "silent",\n  });\n}\nfs.writeFileSync(\n  previewEntry,\n  `import builtWorker from ${JSON.stringify("./" + path.basename(config.main || "index.js"))};\n${emailTest ? \'import { fixtureAuth } from "./preview-auth-test.mjs";\' : ""}\nconst uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;\nexport default {\n',
  ],
  [
    '  async fetch(request, env, ctx) {\n    const url = new URL(request.url);\n    if (env.ACCOUNT_PREVIEW === "isolated-local" &&\n        url.origin === env.ACCOUNT_PREVIEW_HTTP_ORIGIN &&\n        request.method === "GET" && url.pathname === "/api/local/v2/me") {\n      const response = await builtWorker.fetch(new Request(new URL("/auth/me", url), request), env, ctx);\n      if (!response.ok) return response;\n      const {account} = await response.json();\n',
    '  async fetch(request, env, ctx) {\n    const url = new URL(request.url);\n    const builtEnv = ${emailTest ? "{...env, EMAIL_VERIFICATION_PREVIEW: undefined, EMAIL_CODE_SECRET: undefined}" : "env"};\n    ${emailTest ? "const authResponse = await fixtureAuth(request, env, ctx); if (authResponse) { authResponse.headers.set(\'X-Workbench-Version\', \'synthetic-preview\'); return authResponse; }" : ""}\n    if (env.ACCOUNT_PREVIEW === "isolated-local" &&\n        url.origin === env.ACCOUNT_PREVIEW_HTTP_ORIGIN &&\n        request.method === "GET" && url.pathname === "/api/local/v2/me") {\n      const response = await builtWorker.fetch(new Request(new URL("/auth/me", url), request), builtEnv, ctx);\n      if (!response.ok) return response;\n      const {account} = await response.json();\n',
  ],
  [
    "      }), {headers});\n    }\n    return builtWorker.fetch(request, env, ctx);\n  }\n};\n",
    "      }), {headers});\n    }\n    return builtWorker.fetch(request, builtEnv, ctx);\n  }\n};\n",
  ],
  [
    '    ACCOUNT_PREVIEW: "isolated-local",\n    ACCOUNT_PREVIEW_HTTP_ORIGIN: "http://localhost:" + port,\n    LOGIN_PASSWORD_HASH: crypto\n      .createHash("sha256")\n',
    '    ACCOUNT_PREVIEW: "isolated-local",\n    ACCOUNT_PREVIEW_HTTP_ORIGIN: "http://localhost:" + port,\n    ...(emailTest\n      ? {\n          EMAIL_VERIFICATION_PREVIEW: "isolated-local",\n          EMAIL_CODE_SECRET: "synthetic-preview-mail-test-key-not-production",\n        }\n      : {}),\n    LOGIN_PASSWORD_HASH: crypto\n      .createHash("sha256")\n',
  ],
  [
    '  ) +\n  "\\nCREATE TABLE IF NOT EXISTS verified_account_emails (user_id TEXT PRIMARY KEY, email TEXT NOT NULL COLLATE NOCASE UNIQUE, revision TEXT NOT NULL UNIQUE, verified_at INTEGER NOT NULL);\\n";\nconst ownerIds = {\n  alice_demo: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",\n',
    '  ) +\n  "\\nCREATE TABLE IF NOT EXISTS verified_account_emails (user_id TEXT PRIMARY KEY, email TEXT NOT NULL COLLATE NOCASE UNIQUE, revision TEXT NOT NULL UNIQUE, verified_at INTEGER NOT NULL);\\n";\nif (emailTest) {\n  const emailTables = fs\n    .readFileSync(\n      path.join(app, "cloud/migrations/0016-email-verification.sql"),\n      "utf8",\n    )\n    .split("CREATE TRIGGER ")[0]\n    .replace(\n      "CREATE TABLE verified_account_emails",\n      "CREATE TABLE IF NOT EXISTS verified_account_emails",\n    );\n  sql +=\n    "\\n" +\n    emailTables +\n    "\\n" +\n    fs.readFileSync(\n      path.join(\n        app,\n        "cloud/migrations/0019-registration-email-verification.sql",\n      ),\n      "utf8",\n    );\n}\nconst ownerIds = {\n  alice_demo: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",\n',
  ],
];

function prepareEmailPreviewLauncher(app, state) {
  let source = fs.readFileSync(
    path.join(app, "scripts/account-preview.mjs"),
    "utf8",
  );
  for (const [before, after] of transforms) {
    const index = source.indexOf(before);
    if (index < 0 || source.indexOf(before, index + 1) !== -1)
      throw new Error(
        "Isolated email preview is incompatible with the current preview launcher",
      );
    source =
      source.slice(0, index) + after + source.slice(index + before.length);
  }
  const originalApp = 'const app = path.resolve(import.meta.dirname, ".."),';
  if (!source.includes(originalApp))
    throw new Error("Missing isolated preview application anchor");
  source = source.replace(
    originalApp,
    "const app = " + JSON.stringify(app) + ",",
  );
  source = source.replace(
    'from "./account-task-export.mjs";',
    "from " +
      JSON.stringify(
        pathToFileURL(path.join(app, "scripts/account-task-export.mjs")).href,
      ) +
      ";",
  );
  fs.symlinkSync(
    path.join(app, "node_modules"),
    path.join(state, "node_modules"),
    "dir",
  );
  const launcher = path.join(state, "account-preview-email-test.mjs");
  fs.writeFileSync(launcher, source, { mode: 0o600 });
  return launcher;
}

const launcher = spawn(
  process.execPath,
  [prepareEmailPreviewLauncher(app, state), "--port", String(port)],
  {
    cwd: app,
    env,
    detached: true,
    stdio: ["ignore", launcherLog, launcherLog],
  },
);
let browser,
  credentials = {},
  failed = true;
const secrets = [],
  checks = [],
  pageErrors = [],
  network = [],
  screenshots = [],
  pdfExpirationEvidence = [],
  readerCloseEvidence = [];
const sanitize = (value) => {
  let text = String(value);
  for (const secret of secrets)
    if (secret) text = text.replaceAll(secret, "[synthetic secret redacted]");
  return text;
};
async function stop() {
  const kill = (signal) => {
    try {
      process.kill(-launcher.pid, signal);
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
  };
  if (launcher.exitCode === null && launcher.signalCode === null)
    await new Promise((resolve) => {
      let timer;
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      launcher.once("exit", done);
      kill("SIGTERM");
      timer = setTimeout(() => {
        kill("SIGKILL");
        done();
      }, 4000);
    });
  else kill("SIGTERM");
  fs.closeSync(launcherLog);
}
async function check(name, run) {
  if (
    process.env.BROWSER_CHECK_MATCH &&
    !name.includes(process.env.BROWSER_CHECK_MATCH)
  )
    return;
  await run();
  checks.push(name);
  console.log("PASS " + name);
}
async function ready() {
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    if (launcher.exitCode !== null || launcher.signalCode !== null)
      throw new Error("Isolated preview launcher exited before readiness");
    try {
      const response = await fetch(url + "/auth/login", {
          signal: AbortSignal.timeout(1500),
        }),
        html = await response.text();
      if (
        response.status === 200 &&
        response.headers.get("X-Workbench-Version") &&
        html.includes("未发布的隔离预览")
      )
        return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("Isolated preview did not become ready within 90 seconds");
}
async function context(width = 1440, height = 900) {
  const ctx = await browser.newContext({ viewport: { width, height } }),
    page = await ctx.newPage();
  page.setDefaultTimeout(20000);
  page.on("pageerror", (error) => pageErrors.push(sanitize(error.message)));
  page.on("request", (request) => {
    const requestUrl = new URL(request.url());
    if (requestUrl.pathname.startsWith("/api/local/"))
      network.push({
        context: width,
        method: request.method(),
        path: requestUrl.pathname,
      });
  });
  return { ctx, page };
}
async function fillPassword(page, label, value) {
  try {
    await page.getByLabel(label, { exact: true }).fill(value);
  } catch {
    throw new Error("Synthetic password field was unavailable");
  }
}
async function login(page, username, password = credentials[username]) {
  await page.goto(url + "/auth/login");
  await page
    .getByLabel("邮箱", { exact: true })
    .fill(
      registeredEmails.get(username.toLowerCase()) ||
        username + "@example.invalid",
    );
  await fillPassword(page, "密码", password);
  await page.getByRole("button", { name: "进入工作台", exact: true }).click();
  await page.locator(".page-heading").waitFor();
}
async function data(ctx) {
  const response = await ctx.request.get(url + "/api/local/data");
  assert.equal(response.status(), 200);
  return response.json();
}
async function noOverflow(page) {
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
    "Viewport must not overflow horizontally",
  );
}
async function shot(page, name) {
  await noOverflow(page);
  const modal = page.locator(".reader-dialog");
  if (await modal.count())
    await page.waitForFunction(() =>
      Array.from(document.querySelectorAll(".reader-dialog")).every(
        (element) => getComputedStyle(element).opacity === "1",
      ),
    );
  await page.screenshot({
    timeout: 30000,
    path: path.join(evidence, name),
    fullPage: !(await modal.count()),
  });
  screenshots.push(name);
}
async function closeReader(page) {
  await page.getByRole("button", { name: "关闭资料", exact: true }).click();
  await page.waitForFunction(() => !document.querySelector(".reader-dialog"));
}
async function ownCourse(ctx, id, username) {
  const value = await data(ctx);
  assert.equal(value.userRole, "user");
  assert.equal(value.account.username, username);
  assert.equal(value.accountPreview, true);
  const identity = await ctx.request.get(url + "/api/local/v2/me");
  assert.equal(identity.status(), 200);
  assert.deepEqual(await identity.json(), {
    contractVersion: "unnc-stage2-v1",
    kind: "account",
    accountId: value.account.id,
    dataOwner: value.account.id,
    username,
    role: "user",
    capabilities: [],
    grantRevision: "isolated-local-readonly-v1",
  });
  assert.match(identity.headers()["cache-control"], /private.*no-store/);
  assert.equal(identity.headers()["x-stage2-model-mode"], "disabled");
  assert.deepEqual(
    value.courses.map((course) => course.id),
    [id],
  );
  assert.deepEqual(value.sessions, []);
  return value.courses[0];
}
async function logout(page) {
  const top = page.locator(".account-topbar");
  if (await top.count())
    await top.getByRole("button", { name: "退出", exact: true }).click();
  else {
    const logoutButton = page.getByRole("button", {
      name: "退出登录",
      exact: true,
    });
    if (!(await logoutButton.isVisible()))
      await page.getByRole("button", { name: "切换导航", exact: true }).click();
    await logoutButton.click();
  }
  await page.getByRole("button", { name: "进入工作台", exact: true }).waitFor();
  assert.equal(await page.locator(".account-preview-banner").count(), 0);
}
async function copiedCookie(ctx) {
  const cookie = (await ctx.cookies(url)).find(
    (cookie) => cookie.name === "workbench-local",
  );
  assert.ok(cookie, "Authenticated cookie must exist");
  secrets.push(cookie.value);
  return cookie.name + "=" + cookie.value;
}
async function deniedCopiedSession(ctx, cookie) {
  const response = await ctx.request.get(url + "/api/local/data", {
    headers: { Cookie: cookie },
  });
  assert.equal(
    response.status(),
    401,
    "Copied session must no longer authenticate",
  );
  assert.equal(
    (
      await ctx.request.get(url + "/api/local/v2/me", {
        headers: { Cookie: cookie },
      })
    ).status(),
    401,
    "The readonly identity adapter must verify the actual session",
  );
}
async function blockFocusValidation(page) {
  await page.evaluate(() => {
    window.addEventListener(
      "focus",
      (event) => event.stopImmediatePropagation(),
      true,
    );
    document.addEventListener(
      "visibilitychange",
      (event) => event.stopImmediatePropagation(),
      true,
    );
  });
}
async function recheckAfterThrottle(page) {
  await page.evaluate(() => {
    const now = Date.now.bind(Date);
    Date.now = () => now() + 60_001;
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
    window.dispatchEvent(new Event("focus"));
  });
}
let preparedEmail;
const registeredEmails = new Map();
async function prepareRegistration(page) {
  preparedEmail =
    "l" + crypto.randomBytes(6).toString("hex") + "@nottingham.edu.cn";
  if (page.url().startsWith(url))
    await page.evaluate(() =>
      sessionStorage.removeItem(
        "unnc-email-cooldown:/auth/registration-verification",
      ),
    );
  await page.goto(url + "/auth/register");
  await page.locator('[name="email"]').fill(preparedEmail);
  const issued = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === "/auth/registration-verification",
  );
  await page.getByRole("button", { name: "请求验证码", exact: true }).click();
  assert.equal((await issued).status(), 200);
  const messages = await (
    await page.request.get(url + "/__synthetic_mail")
  ).json();
  const message = messages.findLast((item) => item.email === preparedEmail);
  assert.ok(
    message && /^\d{6}$/.test(message.code),
    "Synthetic verification email required",
  );
  secrets.push(message.code);
  await page.locator('[name="code"]').fill(message.code);
  await page
    .getByRole("button", { name: "验证后设置密码", exact: true })
    .click();
  await page.locator('[name="ordinaryProof"]').waitFor({ state: "attached" });
}
async function register(
  page,
  username,
  password,
  registrationPassword = credentials.registrationPassword,
) {
  registeredEmails.set(
    username.toLowerCase(),
    registeredEmails.get(username.toLowerCase()) || preparedEmail,
  );
  await page.getByLabel("用户名").fill(username);
  await fillPassword(page, "密码", password);
  await fillPassword(page, "确认密码", password);
  await fillPassword(page, "内测注册密码", registrationPassword);
  await page
    .getByRole("button", { name: "创建账号并进入", exact: true })
    .click();
}
function updateIsolatedDb(sql) {
  assert.ok(
    state.startsWith(path.join(os.tmpdir(), "unnc-account-preview-browser-")),
  );
  const sqlPath = path.join(state, "browser-test.sql");
  fs.writeFileSync(sqlPath, sql, { mode: 0o600 });
  const result = spawnSync(
    process.execPath,
    [
      path.join(app, "node_modules/wrangler/bin/wrangler.js"),
      "d1",
      "execute",
      "DB",
      "--local",
      "--config",
      path.join(state, "wrangler.json"),
      "--persist-to",
      path.join(state, "state"),
      "--file",
      sqlPath,
    ],
    { cwd: state, env, encoding: "utf8" },
  );
  fs.rmSync(sqlPath);
  if (result.status !== 0)
    throw new Error(
      "Isolated local D1 test mutation failed; inspect retained temporary state",
    );
}
function isolatedAccountCounts() {
  assert.ok(
    state.startsWith(path.join(os.tmpdir(), "unnc-account-preview-browser-")),
  );
  const query =
    "SELECT (SELECT count(*) FROM auth_users) users,(SELECT count(*) FROM user_workbench_snapshots) snapshots,(SELECT count(*) FROM auth_sessions) sessions";
  const result = spawnSync(
    process.execPath,
    [
      path.join(app, "node_modules/wrangler/bin/wrangler.js"),
      "d1",
      "execute",
      "DB",
      "--local",
      "--config",
      path.join(state, "wrangler.json"),
      "--persist-to",
      path.join(state, "state"),
      "--command",
      query,
      "--json",
    ],
    { cwd: state, env, encoding: "utf8" },
  );
  if (result.status !== 0)
    throw new Error(
      "Isolated local D1 account-count read failed; inspect retained temporary state",
    );
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed[0]?.success, true);
  return parsed[0].results[0];
}

try {
  await ready();
  credentials = JSON.parse(
    fs.readFileSync(path.join(state, "credentials.json"), "utf8"),
  );
  secrets.push(...Object.values(credentials));
  assert.equal(typeof credentials.registrationPassword, "string");
  assert.ok(credentials.registrationPassword);
  browser = await chromium.launch({
    headless: true,
    executablePath:
      process.env.CHROMIUM_EXECUTABLE ||
      (process.platform === "linux" ? "/usr/bin/chromium" : undefined),
    args: ["--no-sandbox"],
  });
  const guarded = await context(1280, 900),
    g = guarded.page;
  await check(
    "登录验证显示 loading 与可访问状态，重复 requestSubmit 只发一次 POST",
    async () => {
      let submissions = 0;
      await g.route("**/auth/login", async (route) => {
        if (route.request().method() === "POST") {
          submissions++;
          await new Promise((resolve) => setTimeout(resolve, 300));
        }
        await route.continue();
      });
      await g.goto(url + "/auth/login");
      await g
        .getByLabel("邮箱", { exact: true })
        .fill("bob_demo@example.invalid");
      await fillPassword(g, "密码", credentials.bob_demo);
      const loading = await g.evaluate(() => {
        const form = document.querySelector("form");
        form.requestSubmit();
        form.requestSubmit();
        const button = form.querySelector("button"),
          status = form.querySelector("[role=status]");
        return {
          disabled: button.disabled,
          button: button.textContent,
          busy: form.getAttribute("aria-busy"),
          status: status.textContent,
          live: status.getAttribute("aria-live"),
        };
      });
      assert.deepEqual(loading, {
        disabled: true,
        button: "正在登录…",
        busy: "true",
        status: "正在验证，请稍候。",
        live: "polite",
      });
      await g.locator(".today-workspace").waitFor();
      assert.equal(submissions, 1);
      await ownCourse(guarded.ctx, "ECON", "bob_demo");
      await g.unroute("**/auth/login");
      await guarded.ctx.close();
    },
  );
  await check(
    "登录人数较多时页面自动排队重试；重试用完后保留输入，可再次提交成功",
    async () => {
      const queued = await context(1280, 900),
        q = queued.page;
      let posts = 0,
        busyLeft = 2;
      const busy = (route) =>
        route.fulfill({
          status: 503,
          headers: {
            "Content-Type": "application/json",
            "X-Workbench-Busy": "1",
            "Retry-After": "2",
          },
          body: JSON.stringify({
            error: "登录人数较多，请稍后重试",
            busy: true,
          }),
        });
      await q.route("**/auth/login", async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        posts++;
        if (busyLeft-- > 0) return busy(route);
        return route.continue();
      });
      await q.goto(url + "/auth/login");
      await q
        .getByLabel("邮箱", { exact: true })
        .fill("bob_demo@example.invalid");
      await fillPassword(q, "密码", credentials.bob_demo);
      await q.getByRole("button", { name: "进入工作台", exact: true }).click();
      await q
        .getByText("登录人数较多，正在排队重试（1/3）…", { exact: true })
        .waitFor();
      await q.locator(".today-workspace").waitFor();
      assert.equal(posts, 3);
      await q.unroute("**/auth/login");
      await queued.ctx.close();

      const exhausted = await context(1280, 900),
        e = exhausted.page;
      posts = 0;
      await e.route("**/auth/login", async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        posts++;
        return busy(route);
      });
      await e.goto(url + "/auth/login");
      await e
        .getByLabel("邮箱", { exact: true })
        .fill("bob_demo@example.invalid");
      await fillPassword(e, "密码", credentials.bob_demo);
      await e.getByRole("button", { name: "进入工作台", exact: true }).click();
      await e
        .getByText("登录人数较多，请稍后再点一次。", { exact: true })
        .waitFor({ timeout: 20000 });
      assert.equal(posts, 4);
      const button = e.getByRole("button", { name: "进入工作台", exact: true });
      assert.equal(await button.isDisabled(), false);
      assert.equal(await e.locator("form").getAttribute("aria-busy"), null);
      assert.equal(
        await e.getByLabel("密码", { exact: true }).inputValue(),
        credentials.bob_demo,
      );
      // Busy answers never reached the Worker, so the same form token is valid.
      await e.unroute("**/auth/login");
      await button.click();
      await e.locator(".today-workspace").waitFor();
      await exhausted.ctx.close();
    },
  );
  const desktop = await context(),
    { ctx, page } = desktop;
  await check(
    "桌面 Alice 仅有自己的数学课程，账号信息与未发布提示清晰，密码重置入口隐藏",
    async () => {
      await login(page, "alice_demo");
      await ownCourse(ctx, "MATH", "alice_demo");
      const accountName = page.locator(".profile");
      await accountName.getByText("alice_demo", { exact: false }).waitFor();
      assert.match(await accountName.innerText(), /alice_demo/);
      assert.equal(
        await page.getByRole("link", { name: "密码重置", exact: true }).count(),
        0,
      );
      await shot(page, "account-desktop.png");
      assert.equal(await page.locator(".account-nav-disabled").count(), 1);
      for (const button of await page.locator(".account-nav-disabled").all())
        assert.ok(await button.isDisabled());
    },
  );
  await check(
    "退役练习分区的资料深链关闭后恢复资料分区与键盘操作",
    async () => {
      const reader = await context(1280, 900),
        p = reader.page;
      const cookies = await ctx.cookies(url);
      if (cookies.some((cookie) => cookie.name === "workbench-local"))
        await reader.ctx.addCookies(cookies);
      else await login(p, "alice_demo");
      const identity = await reader.ctx.request.get(url + "/auth/me");
      assert.equal(identity.status(), 200);
      assert.equal((await identity.json()).account.username, "alice_demo");
      const course = await ownCourse(reader.ctx, "MATH", "alice_demo"),
        file = course.files.find((file) => file.name === "revision.md");
      assert.ok(file);
      await p.goto(
        url +
          "/courses?course=MATH&ctab=practice&file=" +
          encodeURIComponent(file.path),
      );
      await p
        .locator(".markdown-reader")
        .getByText("内容标记：ALICE_ONLY_SYNTHETIC", { exact: false })
        .waitFor();
      await p.waitForFunction(
        () =>
          !document.documentElement.hasAttribute("data-workbench-revalidating"),
      );
      // The retired practice tab is no longer rendered; the notice preserves
      // a route back to course materials and the dialog must restore focus.
      assert.equal(
        await p.locator('.course-tabs [aria-current="page"]').count(),
        0,
      );
      assert.match(
        await p.locator(".retired-feature-note").innerText(),
        /课程分区已调整/,
      );
      await p.keyboard.press("Escape");
      await p.locator(".reader-dialog").waitFor({ state: "detached" });
      await p.waitForTimeout(100);
      const restored = await p.evaluate(() => ({
        activeTag: document.activeElement?.tagName,
        activeText: document.activeElement?.textContent?.trim().slice(0, 120),
        activeDisabled: document.activeElement?.matches(":disabled"),
        activeInCourseTabs: !!document.activeElement?.closest(".course-tabs"),
        fileRemoved: !new URL(location.href).searchParams.has("file"),
        role: document
          .querySelector("[data-session-owner]")
          ?.getAttribute("data-session-owner"),
      }));
      readerCloseEvidence.push({
        case: "ordinary-disabled-tab-reader-close",
        authenticatedRole: "user",
        username: "alice_demo",
        ownCourse: course.id,
        disabledSelectedTab: "practice",
        ...restored,
      });
      assert.equal(restored.activeTag, "BUTTON");
      assert.equal(restored.activeText, "资料");
      assert.equal(restored.activeDisabled, false);
      assert.equal(restored.activeInCourseTabs, true);
      assert.equal(restored.fileRemoved, true);
      await p.keyboard.press("Enter");
      await p.locator('.course-tabs [aria-current="page"]').waitFor();
      assert.equal(new URL(p.url()).searchParams.get("ctab"), null);
      await p.getByLabel("搜索文件名").waitFor();
      await reader.ctx.close();
    },
  );
  await check(
    "Alice 所属 Markdown 与 PDF 可阅读，Bob 文件及练习直接请求被拒绝",
    async () => {
      await page.getByRole("link", { name: "课程与资料", exact: true }).click();
      await page.locator(".course-card").click();
      await shot(page, "alice-courses-desktop.png");
      await page
        .locator(".file-row")
        .filter({ hasText: "revision.md" })
        .click();
      await page
        .locator(".markdown-reader")
        .getByText("内容标记：ALICE_ONLY_SYNTHETIC", { exact: false })
        .waitFor();
      assert.equal(
        (await page.locator(".markdown-reader").innerText()).includes(
          "BOB_ONLY_SYNTHETIC",
        ),
        false,
      );
      await shot(page, "alice-markdown-desktop.png");
      await closeReader(page);
      await page.locator(".file-row").filter({ hasText: ".pdf" }).click();
      await page.waitForFunction(
        () =>
          document.querySelector(".pdf-pages canvas")?.width > 0 &&
          !document.querySelector(".pdf-loading"),
      );
      await page
        .locator(".pdf-pages")
        .getByText(/ALICE_ONLY_SYNTHETIC/)
        .first()
        .waitFor();
      assert.match(
        await page.locator(".pdf-pages").innerText(),
        /ALICE_ONLY_SYNTHETIC/,
      );
      await shot(page, "alice-pdf-desktop.png");
      await closeReader(page);
      const blockedFile = await ctx.request.get(
        url +
          "/api/local/file?path=" +
          encodeURIComponent("synthetic/ECON/Week01/revision.md"),
      );
      assert.equal(blockedFile.status(), 404);
      assert.equal(
        (await blockedFile.text()).includes("BOB_ONLY_SYNTHETIC"),
        false,
      );
      assert.equal(
        (
          await ctx.request.get(
            url + "/api/local/history/session?id=synthetic-bob-private",
          )
        ).status(),
        404,
      );
      for (const route of [
        "/api/local/sessions",
        "/api/local/preview/grade",
        "/api/local/tasks/check",
        "/api/local/tasks/save",
      ])
        assert.equal(
          (
            await ctx.request.post(url + route, {
              data: {
                owner: "personal",
                role: "admin",
                course: "ECON",
                id: "synthetic-bob-private",
                items: [],
              },
              headers: { Origin: url },
            })
          ).status(),
          403,
        );
    },
  );
  await check(
    "只读兼容环境保留练习权限提示、开放我的状态，页面不发送未适配写请求",
    async () => {
      await page.goto(url + "/practice/recall");
      await page
        .getByRole("heading", { name: "回忆练习与批改暂未开放", exact: true })
        .waitFor();
      await page.goto(url + "/sync");
      await page
        .getByRole("region", { name: "我的状态", exact: true })
        .waitFor();
      await page
        .getByText("正在确认当前账号的学习权限。", { exact: true })
        .waitFor();
      assert.equal(
        await page
          .getByRole("heading", { name: "云端同步暂未开放", exact: true })
          .count(),
        0,
      );
      await shot(page, "account-disabled-desktop.png");
      await page.goto(url + "/courses?course=MATH&ctab=practice");
      await page
        .getByText(
          "这个课程分区已调整。课程资料与任务保留在本页，已保存的练习与反馈请到练习记录查看。",
          {
            exact: true,
          },
        )
        .waitFor();
      await page.goto(url + "/tasks");
      await page
        .getByText(
          "此账号的任务与已保存正文仅供查看。新增、编辑与完成暂未开放。",
          { exact: true },
        )
        .waitFor();
      assert.equal(await page.locator(".task-center-card").count(), 3);
      assert.equal(
        (await page.locator(".tasks-view").innerText()).includes(
          "BOB_ONLY_SYNTHETIC",
        ),
        false,
      );
      for (const button of await page
        .getByRole("button", { name: "完成", exact: true })
        .all())
        assert.ok(await button.isDisabled());
      assert.ok(
        await page
          .getByRole("button", { name: "新增任务", exact: true })
          .isDisabled(),
      );
      for (const name of ["读取 Notion", "同步待办到 Notion"])
        assert.equal(
          await page.getByRole("button", { name, exact: true }).count(),
          0,
        );
      assert.deepEqual(
        network.filter(
          (request) =>
            request.method !== "GET" ||
            ![
              "/api/local/data",
              "/api/local/file",
              "/api/local/v2/me",
              "/api/local/v2/materials/mine",
              "/api/local/v2/courses",
              "/api/local/tasks/data",
              "/api/local/v2/model-status",
            ].includes(request.path),
        ),
        [],
      );
    },
  );
  await check(
    "实际 Worker 拒绝私有原始路径、编码路径和 iframe 绕过；账号页面不缓存",
    async () => {
      const html = await ctx.request.get(url + "/courses?course=MATH");
      assert.equal(html.status(), 200);
      assert.match(html.headers()["cache-control"] || "", /no-store/);
      for (const route of [
        "/__private/files/revision.md",
        "/%5f%5fprivate/files/revision.md",
        "//__private/files/revision.md",
        "/__private%2ffiles/revision.md",
      ]) {
        const response = await ctx.request.get(url + route, {
          maxRedirects: 0,
        });
        assert.ok(
          [403, 404].includes(response.status()),
          "Raw private asset path must fail closed",
        );
        assert.equal(
          (await response.text()).includes("BOB_ONLY_SYNTHETIC"),
          false,
        );
      }
      await page.goto(url + "/courses?course=MATH");
      await page.locator(".file-row").first().waitFor();
      const responsePromise = page.waitForResponse(
        (response) => response.url() === url + "/__private/files/revision.md",
      );
      await page.evaluate((src) => {
        const frame = document.createElement("iframe");
        frame.src = src;
        frame.title = "Isolated private asset denial probe";
        document.body.append(frame);
      }, url + "/__private/files/revision.md");
      assert.ok(
        [403, 404].includes((await responsePromise).status()),
        "Iframe raw private asset must fail closed",
      );
      await page
        .locator("iframe")
        .evaluateAll((frames) => frames.forEach((frame) => frame.remove()));
    },
  );
  const mobile = await context(375, 812),
    m = mobile.page;
  await check(
    "375px 手机 Bob 仅有经济学课程，自己的 Markdown/PDF 无横向溢出",
    async () => {
      await login(m, "bob_demo");
      await ownCourse(mobile.ctx, "ECON", "bob_demo");
      await shot(m, "account-mobile.png");
      await m.getByRole("button", { name: "切换导航", exact: true }).click();
      await m.getByRole("link", { name: "课程与资料", exact: true }).click();
      await m.locator(".course-card").click();
      await shot(m, "bob-courses-mobile.png");
      await m.locator(".file-row").filter({ hasText: "revision.md" }).click();
      await m
        .locator(".markdown-reader")
        .getByText("内容标记：BOB_ONLY_SYNTHETIC", { exact: false })
        .waitFor();
      assert.equal(
        (await m.locator(".markdown-reader").innerText()).includes(
          "ALICE_ONLY_SYNTHETIC",
        ),
        false,
      );
      await shot(m, "bob-markdown-mobile.png");
      await closeReader(m);
      await m.locator(".file-row").filter({ hasText: ".pdf" }).click();
      await m.waitForFunction(
        () =>
          document.querySelector(".pdf-pages canvas")?.width > 0 &&
          !document.querySelector(".pdf-loading"),
      );
      await m
        .locator(".pdf-pages")
        .getByText(/BOB_ONLY_SYNTHETIC/)
        .first()
        .waitFor();
      assert.match(
        await m.locator(".pdf-pages").innerText(),
        /BOB_ONLY_SYNTHETIC/,
      );
      await shot(m, "bob-pdf-mobile.png");
      await closeReader(m);
      assert.equal(
        (
          await mobile.ctx.request.get(
            url +
              "/api/local/file?path=" +
              encodeURIComponent("synthetic/MATH/Week01/revision.md"),
          )
        ).status(),
        404,
      );
    },
  );
  await check(
    "退出撤销复制的 cookie，后退与 Alice/Bob 连续切换不会恢复旧账号数据",
    async () => {
      const cookie = await copiedCookie(mobile.ctx);
      await logout(m);
      await deniedCopiedSession(mobile.ctx, cookie);
      await m.goBack();
      await m
        .getByRole("button", { name: "进入工作台", exact: true })
        .waitFor();
      assert.equal(await m.locator(".course-card").count(), 0);
      await login(m, "alice_demo");
      await ownCourse(mobile.ctx, "MATH", "alice_demo");
      await logout(m);
      await login(m, "bob_demo");
      await ownCourse(mobile.ctx, "ECON", "bob_demo");
      assert.equal(
        (await m.locator("body").innerText()).includes("alice_demo"),
        false,
      );
      await shot(m, "account-switch-mobile.png");
    },
  );
  const fresh = await context(1280, 900),
    f = fresh.page,
    username = "9_fresh_" + crypto.randomBytes(2).toString("hex"),
    password = " !a@" + crypto.randomBytes(4).toString("hex") + " ";
  secrets.push(password);
  await check(
    "375px 验证邮箱后注册字段顺序、用户名与密码边界及邮箱登录表单有效",
    async () => {
      await prepareRegistration(f);
      await f.setViewportSize({ width: 375, height: 812 });
      assert.deepEqual(
        await f
          .locator("form input:not([type=hidden])")
          .evaluateAll((inputs) => inputs.map((input) => input.name)),
        [
          "username",
          "studentEmail",
          "password",
          "confirmPassword",
          "registrationPassword",
        ],
      );
      const userInput = f.getByLabel("用户名", { exact: true }),
        email = f.getByLabel("学校邮箱", { exact: true });
      assert.equal(await userInput.getAttribute("minlength"), "5");
      assert.equal(
        await userInput.getAttribute("pattern"),
        "[A-Za-z0-9_]{5,15}",
      );
      assert.deepEqual(
        await f
          .locator("form input:not([type=hidden])")
          .evaluateAll((inputs) =>
            inputs.map((input) => input.getAttribute("maxlength")),
          ),
        [null, null, null, null, null],
        "Registration must validate full input without native maxlength clipping",
      );
      assert.equal(
        await f.locator("#usernameHint").innerText(),
        "5–15 位字母、数字或下划线，不区分大小写",
      );
      assert.equal(
        await f.locator("#passwordHint").innerText(),
        "至少 8 个字符",
      );
      assert.equal(await email.getAttribute("type"), "email");
      assert.equal(await email.getAttribute("required"), "");
      assert.equal(await email.getAttribute("readonly"), "");
      assert.equal(await email.inputValue(), preparedEmail);
      assert.equal(
        await email.evaluate((input) => input.checkValidity()),
        true,
      );
      for (const [value, valid] of [
        ["abcd", false],
        ["abc_5", true],
        ["a".repeat(15), true],
        ["a".repeat(16), false],
        [" abc_5", false],
        ["abc_5 ", false],
      ]) {
        const result = await userInput.evaluate((input, value) => {
          input.value = value;
          input.dispatchEvent(
            new InputEvent("input", { bubbles: true, inputType: "insertText" }),
          );
          return {
            valid: input.checkValidity(),
            unchanged: input.value === value,
          };
        }, value);
        assert.equal(result.valid, valid);
        assert.equal(
          result.unchanged,
          true,
          "Username validation must preserve the full raw value",
        );
      }
      for (const [value, valid] of [
        ["1".repeat(7), false],
        ["1".repeat(8), true],
        [" !@#$%^ ", true],
        ["a".repeat(128), true],
        ["a".repeat(129), false],
        ["中文Password", false],
        ["Password，", false],
        ["PasswordＡ", false],
        ["Password🙂", false],
      ]) {
        secrets.push(value);
        await f.locator("#password").evaluate((input, value) => {
          input.value = value;
          input.dispatchEvent(
            new InputEvent("input", { bubbles: true, inputType: "insertText" }),
          );
        }, value);
        assert.equal(
          await f
            .locator("#password")
            .evaluate((input) => input.checkValidity()),
          valid,
        );
      }
      await userInput.fill(username);
      await fillPassword(f, "密码", password);
      assert.equal(
        (await f.locator("body").innerText()).includes("可用一句话"),
        false,
      );
      assert.equal(
        (await f.locator("body").innerText()).includes(
          "暂不提供添加课程、练习提交或外部同步",
        ),
        false,
      );
      await shot(f, "register-mobile.png");
      await f.goto(url + "/auth/login");
      assert.equal(await f.getByLabel("学校邮箱", { exact: true }).count(), 0);
      assert.equal(
        await f.getByLabel("邮箱", { exact: true }).getAttribute("maxlength"),
        "254",
      );
      assert.equal(
        await f.getByLabel("密码", { exact: true }).getAttribute("maxlength"),
        "256",
      );
      await f.getByLabel("邮箱", { exact: true }).fill("valid@example.invalid");
      assert.equal(
        await f
          .getByLabel("邮箱", { exact: true })
          .evaluate((input) => input.checkValidity()),
        true,
      );
      const oldPassword = "旧密码🙂Pass";
      secrets.push(oldPassword);
      await fillPassword(f, "密码", oldPassword);
      assert.equal(
        await f
          .getByLabel("密码", { exact: true })
          .evaluate((input) => input.checkValidity()),
        true,
      );
      assert.equal(
        (await f.locator("body").innerText()).includes(
          "暂不提供添加课程、练习提交或外部同步",
        ),
        false,
      );
      await f.setViewportSize({ width: 1280, height: 900 });
    },
  );
  await check(
    "所有注册字段拦截原始非法粘贴与插入，输入法完成后校验，明确反馈并保留完整输入",
    async () => {
      await prepareRegistration(f);
      const characterMessage =
          "请使用英文、数字或半角符号，不要输入中文、中文标点或全角字符",
        values = {
          username,
          password,
          confirmPassword: password,
          registrationPassword: credentials.registrationPassword,
        },
        before = isolatedAccountCounts();
      for (const [name, value] of Object.entries(values))
        await f.locator("input[name=" + name + "]").fill(value);
      let submissions = 0;
      await f.route("**/auth/register", async (route) => {
        if (route.request().method() === "POST") submissions++;
        await route.continue();
      });
      const feedback = async (
        input,
        expectedValue,
        message = characterMessage,
      ) => {
        const result = await input.evaluate(
          (element, expectedValue) => ({
            unchanged: element.value === expectedValue,
            valid: element.checkValidity(),
            customError: element.validity.customError,
            message: element.validationMessage,
          }),
          expectedValue,
        );
        assert.equal(
          result.unchanged,
          true,
          "Validation must not silently change or clip input",
        );
        assert.equal(result.valid, false);
        assert.equal(result.customError, true);
        assert.equal(result.message, message);
        assert.equal(await f.getByRole("status").innerText(), message);
        await f
          .getByRole("button", { name: "创建账号并进入", exact: true })
          .click();
        assert.equal(submissions, 0);
        assert.equal(await f.locator("form").getAttribute("aria-busy"), null);
      };
      for (const [name, validValue] of Object.entries(values)) {
        const input = f.locator("input[name=" + name + "]");
        // These cancelable DOM events exercise the raw handlers before native
        // sanitation. They do not claim a trusted OS clipboard paste.
        for (const method of ["paste", "beforeinput"])
          for (const raw of ["ABCDEFGHIJKLMNO中文", "Test\r\nPass!"]) {
            secrets.push(raw);
            await input.fill(validValue);
            const prevented = await input.evaluate(
              (element, { method, raw }) => {
                let event;
                if (method === "paste") {
                  const clipboardData = new DataTransfer();
                  clipboardData.setData("text/plain", raw);
                  event = new ClipboardEvent("paste", {
                    bubbles: true,
                    cancelable: true,
                    clipboardData,
                  });
                } else
                  event = new InputEvent("beforeinput", {
                    bubbles: true,
                    cancelable: true,
                    inputType: "insertText",
                    data: raw,
                  });
                element.dispatchEvent(event);
                return event.defaultPrevented;
              },
              { method, raw },
            );
            assert.equal(
              prevented,
              true,
              "Illegal raw paste or insertion must be canceled",
            );
            assert.equal(
              await input.getAttribute("data-rejected-message"),
              characterMessage,
            );
            await input.dispatchEvent("blur");
            await feedback(input, validValue);
            await input.fill(validValue);
            assert.equal(
              await input.evaluate((element) => element.checkValidity()),
              true,
              "A genuine valid edit must clear rejected input feedback",
            );
          }

        // Playwright uses Chromium's insertion path for these text fields.
        // Beforeinput rejection must keep the selected old value and feedback.
        const rejectedFill = "Test中";
        secrets.push(rejectedFill);
        await input.fill(validValue);
        await input.fill(rejectedFill);
        await feedback(input, validValue);

        // Direct DOM mutation proves value validation; it is distinct from the
        // canceled raw paste and insertion cases above.
        const mutatedValue = "Test，Ａ";
        secrets.push(mutatedValue);
        await input.fill(validValue);
        await input.evaluate((element, value) => {
          element.value = value;
          element.dispatchEvent(
            new InputEvent("input", {
              bubbles: true,
              inputType: "insertFromPaste",
              data: value,
            }),
          );
        }, mutatedValue);
        await feedback(input, mutatedValue);

        const compositionValue = "Test中文";
        secrets.push(compositionValue);
        await input.fill(validValue);
        const composition = await input.evaluate((element, value) => {
          element.dispatchEvent(
            new CompositionEvent("compositionstart", { bubbles: true }),
          );
          const before = new InputEvent("beforeinput", {
            bubbles: true,
            cancelable: true,
            inputType: "insertCompositionText",
            data: value,
            isComposing: true,
          });
          element.dispatchEvent(before);
          element.value = value;
          element.dispatchEvent(
            new InputEvent("input", {
              bubbles: true,
              inputType: "insertCompositionText",
              data: value,
              isComposing: true,
            }),
          );
          return {
            prevented: before.defaultPrevented,
            customError: element.validity.customError,
          };
        }, compositionValue);
        assert.deepEqual(
          composition,
          { prevented: false, customError: false },
          "Composition input must be allowed and await compositionend before custom feedback",
        );
        await input.evaluate(
          (element, value) =>
            element.dispatchEvent(
              new CompositionEvent("compositionend", {
                bubbles: true,
                data: value,
              }),
            ),
          compositionValue,
        );
        await feedback(input, compositionValue);
        await input.fill(validValue);
        assert.equal(
          await input.evaluate((element) => element.checkValidity()),
          true,
        );
      }

      // A valid raw ASCII paste is not canceled. Chromium Input.insertText
      // then verifies real insertion keeps the full over-limit string for
      // explicit validation, without using the system clipboard.
      const cdp = await fresh.ctx.newCDPSession(f);
      try {
        for (const [name, value, message] of [
          ["username", "a".repeat(16), "用户名须为 5–15 位字母、数字或下划线"],
          ["password", "a".repeat(129), "密码最多 128 个字符"],
          ["confirmPassword", "a".repeat(129), "确认密码最多 128 个字符"],
          [
            "registrationPassword",
            "a".repeat(129),
            "内测注册密码最多 128 个字符",
          ],
        ]) {
          secrets.push(value);
          const input = f.locator("input[name=" + name + "]");
          await input.fill(values[name]);
          const prevented = await input.evaluate((element, value) => {
            const clipboardData = new DataTransfer();
            clipboardData.setData("text/plain", value);
            const event = new ClipboardEvent("paste", {
              bubbles: true,
              cancelable: true,
              clipboardData,
            });
            element.dispatchEvent(event);
            return event.defaultPrevented;
          }, value);
          assert.equal(
            prevented,
            false,
            "Printable ASCII raw paste must not be canceled",
          );
          await input.focus();
          await input.evaluate((element) => element.select());
          await cdp.send("Input.insertText", { text: value });
          await feedback(input, value, message);
          await input.fill(values[name]);
        }
      } finally {
        await cdp.detach();
      }
      assert.deepEqual(isolatedAccountCounts(), before);
      await f.unroute("**/auth/register");
    },
  );
  await check(
    "内测注册密码为空时浏览器必填验证阻挡提交，实际 Worker 拒绝错误口令且不创建账号",
    async () => {
      await prepareRegistration(f);
      const gate = f.getByLabel("内测注册密码", { exact: true });
      assert.equal(await gate.getAttribute("type"), "password");
      assert.equal(await gate.getAttribute("required"), "");
      assert.equal(await gate.inputValue(), "");
      const gateUser = "gate_" + crypto.randomBytes(2).toString("hex"),
        wrongGate = "wrong-" + credentials.registrationPassword;
      secrets.push(wrongGate);
      const before = isolatedAccountCounts();
      let submissions = 0;
      await f.route("**/auth/register", async (route) => {
        if (route.request().method() === "POST") submissions++;
        await route.continue();
      });
      await register(f, gateUser, password, "");
      assert.equal(
        await gate.evaluate((input) => input.checkValidity()),
        false,
      );
      assert.equal(submissions, 0);
      assert.equal(await f.locator("form").getAttribute("aria-busy"), null);
      assert.deepEqual(isolatedAccountCounts(), before);
      const oldToken = await f.locator("input[name=csrfToken]").inputValue();
      secrets.push(oldToken);
      const rejectedPromise = f.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === "/auth/register",
      );
      await register(f, gateUser, password, wrongGate);
      const rejected = await rejectedPromise;
      assert.equal(rejected.status(), 403);
      assert.match(rejected.headers()["content-type"] || "", /text\/html/);
      await f
        .getByRole("status")
        .getByText(/内测注册密码不正确.*邮箱验证仍保留/)
        .waitFor();
      assert.equal(submissions, 1);
      assert.ok(await f.locator('[name="ordinaryProof"]').inputValue());
      assert.equal(
        (await f.locator("body").innerText()).includes(wrongGate),
        false,
      );
      assert.deepEqual(isolatedAccountCounts(), before);
      await shot(f, "beta-gate-rejected-desktop.png");
      const retried = f.waitForRequest(
        (request) =>
          request.method() === "POST" &&
          new URL(request.url()).pathname === "/auth/register",
      );
      await register(f, gateUser, password);
      const retryToken = new URLSearchParams((await retried).postData()).get(
        "csrfToken",
      );
      assert.notEqual(retryToken, oldToken);
      await f.getByRole("region", { name: "今日学习", exact: true }).waitFor();
      assert.equal((await data(fresh.ctx)).account.username, gateUser);
      assert.deepEqual(isolatedAccountCounts(), {
        users: before.users + 1,
        snapshots: before.snapshots + 1,
        sessions: before.sessions + 1,
      });
      await f.unroute("**/auth/register");
      await logout(f);
    },
  );
  await check(
    "通过内测口令的注册产生空账号；重复用户名返回409并保留验证，取得新 CSRF 后重试",
    async () => {
      await prepareRegistration(f);
      assert.equal(
        await f.locator("#usernameHint").innerText(),
        "5–15 位字母、数字或下划线，不区分大小写",
      );
      assert.equal(
        await f.locator("#passwordHint").innerText(),
        "至少 8 个字符",
      );
      await shot(f, "register-desktop.png");
      await register(f, username, password);
      await f.getByRole("region", { name: "今日学习", exact: true }).waitFor();
      const empty = await data(fresh.ctx);
      assert.deepEqual(empty.courses, []);
      assert.deepEqual(empty.questions, []);
      assert.deepEqual(empty.tasks, []);
      assert.deepEqual(empty.sessions, []);
      assert.equal(empty.userRole, "user");
      await shot(f, "account-empty-desktop.png");
      await prepareRegistration(f);
      const originalToken = await f
        .locator("input[name=csrfToken]")
        .inputValue();
      secrets.push(originalToken);
      const responsePromise = f.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === "/auth/register",
      );
      await register(f, username.toUpperCase(), password);
      const response = await responsePromise;
      assert.equal(response.status(), 409);
      assert.match(response.headers()["content-type"] || "", /text\/html/);
      await f
        .getByRole("status")
        .getByText(/该用户名已被使用.*邮箱验证仍保留/)
        .waitFor();
      assert.ok(await f.locator('[name="ordinaryProof"]').inputValue());
      await shot(f, "duplicate-register-desktop.png");
      const retried = f.waitForRequest(
        (request) =>
          request.method() === "POST" &&
          new URL(request.url()).pathname === "/auth/register",
      );
      await register(f, "_" + username, password);
      const retryToken = new URLSearchParams((await retried).postData()).get(
        "csrfToken",
      );
      assert.notEqual(retryToken, originalToken);
      await f.getByRole("region", { name: "今日学习", exact: true }).waitFor();
      assert.equal((await data(fresh.ctx)).account.username, "_" + username);
    },
  );
  await check(
    "错误密码返回友好 HTML，密码首尾空格保留且不回显，邮箱登录可重试",
    async () => {
      await f.goto(url + "/auth/login");
      assert.equal(
        await f.getByLabel("内测注册密码", { exact: true }).count(),
        0,
      );
      await f
        .getByLabel("邮箱", { exact: true })
        .fill(registeredEmails.get(username));
      const trimmedPassword = password.trim();
      secrets.push(trimmedPassword);
      await fillPassword(f, "密码", trimmedPassword);
      const responsePromise = f.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === "/auth/login",
      );
      await f.getByRole("button", { name: "进入工作台", exact: true }).click();
      const response = await responsePromise;
      assert.equal(response.status(), 401);
      assert.match(response.headers()["content-type"] || "", /text\/html/);
      await f
        .getByRole("alert")
        .getByText("邮箱或密码不正确", { exact: true })
        .waitFor();
      assert.equal(await f.locator("input[type=password]").count(), 0);
      await shot(f, "wrong-password-desktop.png");
      await f
        .getByRole("link", { name: "重新打开登录页面", exact: true })
        .click();
      await f
        .getByLabel("邮箱", { exact: true })
        .fill(registeredEmails.get(username));
      await fillPassword(f, "密码", password);
      await f.getByRole("button", { name: "进入工作台", exact: true }).click();
      await f.getByRole("region", { name: "今日学习", exact: true }).waitFor();
      assert.equal((await data(fresh.ctx)).account.username, username);
    },
  );
  const switched = await context(1280, 900),
    a = switched.page;
  await check(
    "另一标签页切换账号后，后台旧标签页无需焦点事件立即清空，旧会话失效",
    async () => {
      await login(a, "alice_demo");
      await ownCourse(switched.ctx, "MATH", "alice_demo");
      await blockFocusValidation(a);
      const old = await copiedCookie(switched.ctx),
        other = await switched.ctx.newPage();
      await login(other, "bob_demo");
      await ownCourse(switched.ctx, "ECON", "bob_demo");
      await a
        .getByRole("button", { name: "进入工作台", exact: true })
        .waitFor();
      assert.equal(await a.locator(".account-preview-banner").count(), 0);
      await deniedCopiedSession(switched.ctx, old);
      await other.close();
    },
  );
  const broadcast = await context(1280, 900),
    front = broadcast.page;
  await check(
    "同账号跨标签页通知不退出；前台退出后后台立即清空，无需 focus/visibility 校验",
    async () => {
      await login(front, "alice_demo");
      await ownCourse(broadcast.ctx, "MATH", "alice_demo");
      const background = await broadcast.ctx.newPage();
      await login(background, "alice_demo");
      await background.locator(".today-workspace").waitFor();
      await front.locator(".today-workspace").waitFor();
      assert.equal(new URL(front.url()).pathname, "/");
      await blockFocusValidation(background);
      await front.bringToFront();
      const old = await copiedCookie(broadcast.ctx);
      await logout(front);
      await background
        .getByRole("button", { name: "进入工作台", exact: true })
        .waitFor();
      assert.equal(
        await background.locator(".account-preview-banner").count(),
        0,
      );
      assert.equal(await background.locator(".today-workspace").count(), 0);
      await deniedCopiedSession(broadcast.ctx, old);
      await background.close();
    },
  );
  await check(
    "PDF 冷启动与预加载后的实际会话过期立即清空私有资料；有效会话的文档错误保留错误提示",
    async () => {
      const isPdf = (response) =>
        new URL(response.url()).pathname === "/api/local/file" &&
        new URL(response.url()).searchParams.get("path")?.endsWith(".pdf");
      const expiredSql =
        "UPDATE auth_sessions SET expires_at=0 WHERE user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';";
      const cleared = async (page) => {
        await page
          .getByRole("button", { name: "进入工作台", exact: true })
          .waitFor();
        assert.equal(
          await page
            .locator(
              ".reader-dialog,.account-preview-banner,.course-card,.pdf-pages",
            )
            .count(),
          0,
        );
      };
      // A cold PDF import may be redirected before a file request exists. The
      // document catch must confirm /auth/me=401 and clear the whole workbench.
      const cold = await context(1280, 900),
        coldResponses = [];
      cold.ctx.on("response", (response) => {
        const pathname = new URL(response.url()).pathname;
        if (
          pathname === "/auth/me" ||
          pathname.startsWith("/_next/static/") ||
          pathname === "/pdf.worker.min.mjs"
        )
          coldResponses.push({ path: pathname, status: response.status() });
      });
      const aliceCookies = await ctx.cookies(url);
      if (aliceCookies.some((cookie) => cookie.name === "workbench-local"))
        await cold.ctx.addCookies(aliceCookies);
      else await login(cold.page, "alice_demo");
      await cold.page.goto(url + "/courses?course=MATH");
      await cold.page
        .locator(".file-row")
        .filter({ hasText: ".pdf" })
        .waitFor();
      await blockFocusValidation(cold.page);
      updateIsolatedDb(expiredSql);
      const coldAuth = cold.page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/auth/me" &&
          response.status() === 401,
      );
      await cold.page.locator(".file-row").filter({ hasText: ".pdf" }).click();
      assert.equal((await coldAuth).status(), 401);
      await cleared(cold.page);
      assert.ok(
        coldResponses.some(
          (response) =>
            response.path.startsWith("/_next/static/") &&
            response.status === 303,
        ),
        "Cold expired PDF must exercise the protected module redirect",
      );
      pdfExpirationEvidence.push({
        flow: "cold protected-module redirect",
        responses: coldResponses.filter((response) => response.status !== 200),
        cleared: true,
      });
      await cold.ctx.close();
      // Load the PDF module with valid authentication, then expire the real local
      // session at the next actual PDF request; the server itself returns 401.
      const warm = await context(1280, 900);
      await login(warm.page, "alice_demo");
      await warm.page.goto(url + "/courses?course=MATH");
      await warm.page.locator(".file-row").filter({ hasText: ".pdf" }).click();
      await warm.page.waitForFunction(
        () =>
          document.querySelector(".pdf-pages canvas")?.width > 0 &&
          !document.querySelector(".pdf-loading"),
      );
      await closeReader(warm.page);
      await blockFocusValidation(warm.page);
      let expiredAtFileRequest = false;
      await warm.page.route("**/api/local/file?*", async (route) => {
        if (
          new URL(route.request().url()).searchParams
            .get("path")
            ?.endsWith(".pdf") &&
          !expiredAtFileRequest
        ) {
          expiredAtFileRequest = true;
          updateIsolatedDb(expiredSql);
        }
        await route.continue();
      });
      const warmResponse = warm.page.waitForResponse(isPdf);
      await warm.page.locator(".file-row").filter({ hasText: ".pdf" }).click();
      assert.equal((await warmResponse).status(), 401);
      assert.equal(expiredAtFileRequest, true);
      await cleared(warm.page);
      pdfExpirationEvidence.push({
        flow: "warm actual file request",
        fileStatus: 401,
        cleared: true,
      });
      await warm.ctx.close();
      // A synthetic document-service error under valid authentication must remain
      // an actionable reader error and must not discard the user's workspace.
      const valid = await context(1280, 900),
        bobCookies = await mobile.ctx.cookies(url);
      if (bobCookies.some((cookie) => cookie.name === "workbench-local"))
        await valid.ctx.addCookies(bobCookies);
      else await login(valid.page, "bob_demo");
      await valid.page.goto(url + "/courses?course=ECON");
      await valid.page
        .locator(".file-row")
        .filter({ hasText: ".pdf" })
        .waitFor();
      await blockFocusValidation(valid.page);
      await valid.page.route("**/api/local/file?*", (route) =>
        new URL(route.request().url()).searchParams
          .get("path")
          ?.endsWith(".pdf")
          ? route.fulfill({
              status: 503,
              contentType: "application/json",
              body: '{"error":"Synthetic local document service error"}',
            })
          : route.continue(),
      );
      const validAuth = valid.page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/auth/me" &&
          response.status() === 200,
      );
      await valid.page.locator(".file-row").filter({ hasText: ".pdf" }).click();
      assert.equal((await validAuth).status(), 200);
      await valid.page
        .getByRole("alert")
        .getByText("原文件读取失败。", { exact: false })
        .waitFor();
      assert.match(
        await valid.page.locator(".profile").innerText(),
        /bob_demo/,
      );
      assert.equal(
        await valid.page
          .getByRole("button", { name: "进入工作台", exact: true })
          .count(),
        0,
      );
      pdfExpirationEvidence.push({
        flow: "valid session with synthetic document error",
        authStatus: 200,
        keptWorkspace: true,
      });
      await valid.ctx.close();
    },
  );
  await check(
    "本地数据库会话到期后直接读取被拒绝，已打开页面校验后清空并跳转登录",
    async () => {
      await login(a, "alice_demo");
      await ownCourse(switched.ctx, "MATH", "alice_demo");
      const old = await copiedCookie(switched.ctx);
      updateIsolatedDb(
        "UPDATE auth_sessions SET expires_at=0 WHERE user_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';",
      );
      await deniedCopiedSession(switched.ctx, old);
      await recheckAfterThrottle(a);
      await a
        .getByRole("button", { name: "进入工作台", exact: true })
        .waitFor();
      assert.equal(await a.locator(".account-preview-banner").count(), 0);
      assert.equal(await a.locator(".today-workspace").count(), 0);
    },
  );
  const fallback = await context(1280, 900),
    fallbackPage = fallback.page;
  await fallback.ctx.addInitScript(() => {
    globalThis.BroadcastChannel = undefined;
  });
  await check(
    "BroadcastChannel 不可用时保留焦点会话校验，账号切换仍清空旧页面",
    async () => {
      await login(fallbackPage, "alice_demo");
      await ownCourse(fallback.ctx, "MATH", "alice_demo");
      const other = await fallback.ctx.newPage();
      await login(other, "bob_demo");
      await ownCourse(fallback.ctx, "ECON", "bob_demo");
      await recheckAfterThrottle(fallbackPage);
      await fallbackPage
        .getByRole("button", { name: "进入工作台", exact: true })
        .waitFor();
      assert.equal(await fallbackPage.locator(".today-workspace").count(), 0);
      await other.close();
    },
  );
  const legacy = await context(1280, 900),
    l = legacy.page;
  await check(
    "旧 admin 只读兼容不授予桌面或手机密码重置，旧 preview 会话不能进入工作台",
    async () => {
      const legacyCookie = (role) => {
        const payload = role + "." + (Math.floor(Date.now() / 1000) + 3600);
        return (
          payload +
          "." +
          crypto
            .createHmac("sha256", credentials.legacySessionKey)
            .update(payload)
            .digest("hex")
        );
      };
      const adminCookie = legacyCookie("admin");
      await legacy.ctx.addCookies([
        {
          name: "workbench-local",
          value: adminCookie,
          url,
          httpOnly: true,
          sameSite: "Strict",
        },
        {
          name: "__Host-workbench",
          value: adminCookie,
          url: url.replace("http:", "https:"),
          secure: true,
          httpOnly: true,
          sameSite: "Strict",
        },
      ]);
      await l.goto(url + "/");
      await l.locator(".page-heading").waitFor();
      let value = await data(legacy.ctx);
      assert.equal(value.userRole, "admin");
      assert.equal(value.account.username, "admin");
      assert.equal(
        (await legacy.ctx.request.get(url + "/api/local/v2/me")).status(),
        403,
        "The readonly adapter must not convert legacy admin into a UUID account",
      );
      assert.deepEqual(
        value.courses.map((course) => course.id),
        ["ADMIN"],
      );
      assert.equal(await l.locator(".account-preview-banner").count(), 0);
      await shot(l, "legacy-admin-desktop.png");
      const desktopIdentity = await legacy.ctx.request.get(url + "/auth/me");
      assert.equal(
        (await desktopIdentity.json()).account.canResetPasswords,
        false,
      );
      assert.equal(
        await l.getByRole("link", { name: "密码重置", exact: true }).count(),
        0,
      );
      // A legacy role never substitutes for native password-reset authority.
      for (const route of ["/auth/accounts", "/auth/reset-accounts"]) {
        const denied = await legacy.ctx.request.get(url + route);
        assert.equal(denied.status(), 403);
        assert.equal((await denied.json()).accounts, undefined);
      }
      const entryMobile = await context(375, 812),
        m = entryMobile.page;
      // Reuse the real synthetic Worker session so this UI check adds no logins.
      await entryMobile.ctx.addCookies(await legacy.ctx.cookies(url));
      const session = await entryMobile.ctx.request.get(url + "/auth/me");
      assert.equal(session.status(), 200);
      const identity = (await session.json()).account;
      assert.equal(identity.username, "admin");
      assert.equal(identity.role, "admin");
      await m.goto(url + "/");
      await m.locator(".page-heading").waitFor();
      await m.getByRole("button", { name: "切换导航", exact: true }).click();
      assert.equal(identity.canResetPasswords, false);
      assert.equal(
        await m
          .locator('[data-mobile="true"]')
          .getByRole("link", { name: "密码重置", exact: true })
          .count(),
        0,
      );
      assert.equal(
        (await entryMobile.ctx.request.get(url + "/auth/accounts")).status(),
        403,
      );
      await noOverflow(m);
      await m.screenshot({
        path: path.join(evidence, "legacy-admin-no-reset-mobile-sidebar.png"),
        fullPage: false,
      });
      screenshots.push("legacy-admin-no-reset-mobile-sidebar.png");
      await entryMobile.ctx.close();
      await legacy.ctx.clearCookies();
      const previewCookie = legacyCookie("preview");
      await legacy.ctx.addCookies([
        {
          name: "workbench-local",
          value: previewCookie,
          url,
          httpOnly: true,
          sameSite: "Strict",
        },
        {
          name: "__Host-workbench",
          value: previewCookie,
          url: url.replace("http:", "https:"),
          secure: true,
          httpOnly: true,
          sameSite: "Strict",
        },
      ]);
      const previewIdentity = await legacy.ctx.request.get(url + "/auth/me");
      assert.equal(previewIdentity.status(), 200);
      assert.equal((await previewIdentity.json()).account.role, "preview");
      assert.equal(
        (await legacy.ctx.request.get(url + "/api/local/v2/me")).status(),
        403,
      );
      assert.equal(
        (await legacy.ctx.request.get(url + "/api/local/history")).status(),
        403,
      );
      await l.goto(url + "/auth/login");
      await l
        .getByRole("button", { name: "进入工作台", exact: true })
        .waitFor();
      assert.equal(
        await l.locator(".preview-banner,.practice-layout").count(),
        0,
      );
      assert.equal(await l.locator(".account-preview-banner").count(), 0);
      assert.equal(
        await l.getByRole("link", { name: "密码重置", exact: true }).count(),
        0,
      );
    },
  );
  assert.deepEqual(pageErrors, []);
  failed = false;
  for (const name of [
    "browser-failure.json",
    "browser-failure.png",
    "browser-failure-request-metadata.json",
  ])
    fs.rmSync(path.join(evidence, name), { force: true });
  fs.writeFileSync(
    path.join(evidence, "browser-results.json"),
    JSON.stringify(
      {
        passed: checks.length,
        isolated: true,
        runtime: "built Worker + fixed Miniflare/workerd",
        viewports: [
          { width: 1440, height: 900 },
          { width: 375, height: 812 },
          { width: 1280, height: 900 },
        ],
        pageErrors,
        checks,
        screenshots,
        pdfExpirationEvidence,
        readerCloseEvidence,
        limitations: [
          "Chromium device viewport validation; native iOS Safari not executed.",
          "All users, files and account-state mutations are synthetic and isolated locally.",
        ],
      },
      null,
      2,
    ) + "\n",
  );
  fs.writeFileSync(
    path.join(evidence, "browser-request-metadata.json"),
    JSON.stringify(network, null, 2) + "\n",
  );
  console.log(
    JSON.stringify({
      passed: checks.length,
      isolated: true,
      pageErrors: pageErrors.length,
      screenshots: screenshots.length,
      evidence,
    }),
  );
} catch (error) {
  const allPages = browser?.contexts().flatMap((ctx) => ctx.pages()) || [],
    failurePage =
      allPages.find((page) => page.url().includes("file=")) || allPages.at(-1);
  if (failurePage)
    try {
      await failurePage.screenshot({
        path: path.join(evidence, "browser-failure.png"),
      });
    } catch {}
  fs.writeFileSync(
    path.join(evidence, "browser-failure-request-metadata.json"),
    JSON.stringify(network, null, 2) + "\n",
  );
  fs.writeFileSync(
    path.join(evidence, "browser-failure.json"),
    JSON.stringify(
      {
        passed: checks.length,
        checks,
        error: sanitize(error.message),
        readerCloseEvidence,
        pageErrors,
        temporaryState: state,
        pages: browser
          ?.contexts()
          .flatMap((ctx) =>
            ctx
              .pages()
              .map(
                (page) =>
                  new URL(page.url()).pathname + new URL(page.url()).search,
              ),
          ),
      },
      null,
      2,
    ) + "\n",
  );
  console.error("FAIL " + sanitize(error.message));
  console.error("Retained isolated failure state: " + state);
  process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  await stop();
  if (!failed) fs.rmSync(state, { recursive: true, force: true });
}
