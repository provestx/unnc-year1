// Built Worker and isolated synthetic D1 only; no live accounts, Notion or deploy.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn } from "node:child_process";

const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright"
);
const app = path.resolve(import.meta.dirname, "../..");
assert.ok(
  fs.existsSync(path.join(app, "dist/server/index.js")),
  "Build the repaired application before running this browser regression",
);
const state = fs.mkdtempSync(
  path.join(os.tmpdir(), "unnc-account-preview-site-tasks-"),
);
fs.chmodSync(state, 0o700);
const env = { ...process.env, ACCOUNT_PREVIEW_STATE: state };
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
const log = fs.openSync(path.join(state, "launcher.log"), "w", 0o600);
const launcher = spawn(
  process.execPath,
  [path.join(app, "scripts/account-preview.mjs"), "--port", String(port)],
  { cwd: app, env, detached: true, stdio: ["ignore", log, log] },
);
const checks = [],
  errors = [],
  duplicateKeyWarnings = [],
  requests = [],
  externalRequests = [],
  secrets = [];
let browser,
  credentials,
  failed = true;
const sanitize = (value) => {
  let text = String(value);
  for (const secret of secrets)
    if (secret) text = text.replaceAll(secret, "[synthetic secret redacted]");
  return text;
};
const oldIds = [
  "33333333333343338333333333333331",
  "33333333333343338333333333333332",
  "33333333333343338333333333333333",
];
const forbiddenMessages = [
  "Notion 回读一致才显示已确认",
  "完成和重新打开仍以 Notion 勾选",
  "持续 Notion 连接尚未配置",
  "新增内容可排队",
  "已有任务需读取版本后编辑",
  "待同步不计为完成",
  "尚未读取最新任务",
  "队列剩余",
  "保存并排队",
];
const savePath = "/api/local/tasks/save";
const taskTitle = "SITE_CRUD_ONLY_SYNTHETIC";
const editedTitle = taskTitle + " · 已编辑";
const retryTitle = "SITE_RESPONSE_LOST_ONLY_SYNTHETIC";
async function ready() {
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    if (launcher.exitCode !== null || launcher.signalCode !== null)
      throw new Error("Isolated account launcher exited before readiness");
    try {
      const response = await fetch(url + "/auth/login", {
        signal: AbortSignal.timeout(1500),
      });
      if (
        response.status === 200 &&
        response.headers.get("X-Workbench-Version") &&
        (await response.text()).includes("未发布的隔离预览")
      )
        return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("Isolated account preview readiness timed out");
}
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
  fs.closeSync(log);
}
async function check(name, run) {
  await run();
  checks.push(name);
  console.log("PASS " + name);
}
async function account(username, width = 1280) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 } });
  await ctx.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === url) return route.continue();
    externalRequests.push(new URL(route.request().url()).origin);
    return route.abort();
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(20000);
  page.on("pageerror", (error) => errors.push(sanitize(error.message)));
  page.on("console", (message) => {
    if (/same key|unique ["']?key|duplicate[- ]key/i.test(message.text()))
      duplicateKeyWarnings.push(sanitize(message.text()));
  });
  page.on("request", (request) => {
    const pathname = new URL(request.url()).pathname;
    if (pathname.startsWith("/api/local/"))
      requests.push({ username, method: request.method(), path: pathname });
  });
  await page.goto(url + "/auth/login");
  await page.getByLabel("用户名").fill(username);
  await page.getByLabel("密码", { exact: true }).fill(credentials[username]);
  await page.getByRole("button", { name: "进入工作台", exact: true }).click();
  await page.locator(".page-heading").waitFor();
  return { ctx, page };
}
async function get(ctx, route = "/api/local/tasks/data") {
  const response = await ctx.request.get(url + route);
  assert.equal(response.status(), 200);
  assert.match(response.headers()["cache-control"], /no-store/);
  return response.json();
}
async function center(page) {
  await page.goto(url + "/tasks?tshow=all");
  await page.locator(".task-center-card").first().waitFor();
}
function card(page, title) {
  return page.locator(".task-center-card").filter({ hasText: title });
}
function editor(page) {
  return page.locator(".task-editor");
}
function saveButton(page) {
  return editor(page).getByRole("button", { name: /保存/ });
}
async function savedResponse(response) {
  assert.equal(
    response.status(),
    200,
    "Queued or failed saves must not confirm",
  );
  const result = await response.json();
  assert.equal(result.saved, true);
  assert.ok(result.task?.version);
  assert.ok(result.task?.savedAt);
  assert.equal(result.operationId, response.request().postDataJSON().opId);
  return result;
}
async function clickSaved(page, button) {
  const response = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === savePath &&
      response.request().method() === "POST",
  );
  await button.click();
  return savedResponse(await response);
}
async function newEditor(page, title, due) {
  await page.getByRole("button", { name: "新增任务", exact: true }).click();
  await editor(page).waitFor();
  await page.getByLabel("任务名称", { exact: true }).fill(title);
  await page.getByLabel("任务课程", { exact: true }).selectOption("ADMIN");
  await page.getByLabel("任务截止", { exact: true }).fill(due);
}
async function noOverflow(page) {
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    "Task page must remain usable without horizontal document overflow",
  );
}
async function honestCopy(page) {
  const text = await page.locator("body").innerText();
  for (const message of forbiddenMessages)
    assert.equal(
      text.includes(message),
      false,
      "Retired task copy: " + message,
    );
}

try {
  await ready();
  credentials = JSON.parse(
    fs.readFileSync(path.join(state, "credentials.json"), "utf8"),
  );
  secrets.push(...Object.values(credentials));
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
    args: ["--no-sandbox"],
  });
  const admin = await account("admin"),
    a = admin.page;
  const baseline = await get(admin.ctx);
  assert.equal(baseline.tasks.length, 3);
  assert.equal(baseline.taskSync.authority, "website");
  const oldTask = baseline.tasks.find((task) => task.pageId === oldIds[0]);
  assert.ok(
    oldTask?.version,
    "Old imported task gains a website version without a Notion pull",
  );
  const today = (await get(admin.ctx, "/api/local/data")).today;
  let createdId;
  await check(
    "旧任务无 Notion 连接可编辑，来源与正文索引保留，刷新后读取真实网站保存",
    async () => {
      await center(a);
      await honestCopy(a);
      const oldCard = card(a, oldTask.title);
      assert.ok(
        await oldCard
          .getByRole("button", { name: "编辑", exact: true })
          .isEnabled(),
      );
      await oldCard.getByRole("button", { name: "编辑", exact: true }).click();
      await a
        .getByLabel("任务名称", { exact: true })
        .fill("SITE_LEGACY_EDITED_SYNTHETIC");
      const saved = await clickSaved(a, saveButton(a));
      assert.equal(saved.task.pageId, oldIds[0]);
      await editor(a).waitFor({ state: "detached" });
      await a.reload();
      await card(a, "SITE_LEGACY_EDITED_SYNTHETIC").waitFor();
      assert.match(
        await card(a, "SITE_LEGACY_EDITED_SYNTHETIC").innerText(),
        /已保存到网站/,
      );
      const persisted = (await get(admin.ctx)).tasks.find(
        (task) => task.pageId === oldIds[0],
      );
      assert.equal(persisted.notion, oldTask.notion);
      assert.equal(persisted.next, oldTask.next);
      assert.deepEqual(persisted.courses, oldTask.courses);
      const detail = await get(
        admin.ctx,
        "/api/local/tasks/detail?id=" + oldIds[0],
      );
      assert.match(JSON.stringify(detail.body), /ADMIN_ONLY_SYNTHETIC/);
      assert.equal(detail.task.title, "SITE_LEGACY_EDITED_SYNTHETIC");
    },
  );
  await check(
    "新增任务等待后端保存，双击只提交一次，刷新后课程和截止仍在",
    async () => {
      await newEditor(a, taskTitle, today);
      let release, entered;
      const gate = new Promise((resolve) => {
        release = resolve;
      });
      const started = new Promise((resolve) => {
        entered = resolve;
      });
      let calls = 0;
      await a.route("**" + savePath, async (route) => {
        calls++;
        entered();
        await gate;
        await route.continue();
      });
      const response = a.waitForResponse(
        (response) => new URL(response.url()).pathname === savePath,
      );
      await saveButton(a).evaluate((button) => {
        button.click();
        button.click();
      });
      await started;
      assert.equal(calls, 1);
      assert.equal(
        (await get(admin.ctx)).tasks.some((task) => task.title === taskTitle),
        false,
      );
      assert.equal(
        await editor(a).count(),
        1,
        "Editor stays open until persistence confirms",
      );
      release();
      const saved = await savedResponse(await response);
      createdId = saved.task.pageId;
      await editor(a).waitFor({ state: "detached" });
      await a.unroute("**" + savePath);
      await a.reload();
      await card(a, taskTitle).waitFor();
      const data = await get(admin.ctx);
      const task = data.tasks.find((task) => task.pageId === createdId);
      assert.equal(
        data.tasks.filter((task) => task.title === taskTitle).length,
        1,
      );
      assert.equal(data.tasks.length, baseline.tasks.length + 1);
      assert.equal(task.due, today);
      assert.deepEqual(task.courses, ["ADMIN"]);
      assert.equal(task.completed, false);
      await honestCopy(a);
    },
  );
  await check(
    "编辑、完成与重新打开均在服务端保存后生效，并跨刷新保留",
    async () => {
      await card(a, taskTitle)
        .getByRole("button", { name: "编辑", exact: true })
        .click();
      await a.getByLabel("任务名称", { exact: true }).fill(editedTitle);
      await a.getByLabel("截止类型", { exact: true }).selectOption("time");
      await a.getByLabel("任务截止", { exact: true }).fill(today + "T23:59");
      await clickSaved(a, saveButton(a));
      await editor(a).waitFor({ state: "detached" });
      await a.reload();
      await card(a, editedTitle).waitFor();
      assert.equal(
        (await get(admin.ctx)).tasks.find((task) => task.pageId === createdId)
          .due,
        today + " 23:59",
      );
      const completed = await clickSaved(
        a,
        card(a, editedTitle).getByRole("button", { name: "完成", exact: true }),
      );
      assert.equal(completed.task.completed, true);
      await a.reload();
      await card(a, editedTitle)
        .getByRole("button", { name: "重新打开", exact: true })
        .waitFor();
      assert.equal(
        (await get(admin.ctx)).tasks.find((task) => task.pageId === createdId)
          .completed,
        true,
      );
      const reopened = await clickSaved(
        a,
        card(a, editedTitle).getByRole("button", {
          name: "重新打开",
          exact: true,
        }),
      );
      assert.equal(reopened.task.completed, false);
      await a.reload();
      await card(a, editedTitle)
        .getByRole("button", { name: "完成", exact: true })
        .waitFor();
      assert.equal(
        (await get(admin.ctx)).tasks.find((task) => task.pageId === createdId)
          .completed,
        false,
      );
    },
  );
  await check(
    "首页 503 和不匹配的 200 回执不假确认，真实保存后与任务中心刷新一致",
    async () => {
      await a.goto(url + "/");
      const checkbox = a.locator(".today-focus").getByRole("checkbox", {
        name: "标记完成：" + editedTitle,
        exact: true,
      });
      await checkbox.waitFor();
      assert.equal(await checkbox.isChecked(), false);
      await a.route("**" + savePath, (route) =>
        route.fulfill({ status: 503, json: { error: "合成首页保存失败" } }),
      );
      await checkbox.click();
      await a
        .getByRole("alert")
        .filter({ hasText: "合成首页保存失败" })
        .waitFor();
      assert.equal(await checkbox.isChecked(), false);
      assert.equal(
        (await get(admin.ctx)).tasks.find((task) => task.pageId === createdId)
          .completed,
        false,
      );
      await a.unroute("**" + savePath);
      const beforeMalformed = (await get(admin.ctx)).tasks.find(
        (task) => task.pageId === createdId,
      );
      await a.route("**" + savePath, (route) =>
        route.fulfill({
          status: 200,
          json: {
            saved: true,
            operationId: crypto.randomUUID(),
            task: {
              ...beforeMalformed,
              pageId: "site_wrong_target_should_never_display",
              completed: true,
              version: "synthetic_malformed_version",
              savedAt: null,
            },
          },
        }),
      );
      await checkbox.click();
      await a
        .getByRole("alert")
        .filter({ hasText: "尚未确认任务保存" })
        .waitFor();
      assert.equal(await checkbox.isChecked(), false);
      assert.deepEqual(
        (await get(admin.ctx)).tasks.find((task) => task.pageId === createdId),
        beforeMalformed,
      );
      await a.unroute("**" + savePath);
      const saved = await clickSaved(a, checkbox);
      assert.equal(saved.task.completed, true);
      await a.reload();
      assert.equal(
        (await get(admin.ctx)).tasks.find((task) => task.pageId === createdId)
          .completed,
        true,
      );
      await center(a);
      await card(a, editedTitle)
        .getByRole("button", { name: "重新打开", exact: true })
        .waitFor();
      await clickSaved(
        a,
        card(a, editedTitle).getByRole("button", {
          name: "重新打开",
          exact: true,
        }),
      );
      await a.goto(url + "/");
      await checkbox.waitFor();
      assert.equal(await checkbox.isChecked(), false);
    },
  );
  await check(
    "503、仅接受的 202 和响应丢失保留输入，不冒充成功；相同 UUID 重试只保存一项",
    async () => {
      await center(a);
      await newEditor(a, retryTitle, today);
      let phase = 0;
      const bodies = [];
      await a.route("**" + savePath, async (route) => {
        phase++;
        bodies.push(route.request().postDataJSON());
        if (phase === 1)
          return route.fulfill({
            status: 503,
            json: { error: "合成保存失败，请重试" },
          });
        if (phase === 2)
          return route.fulfill({
            status: 202,
            json: {
              saved: true,
              operationId: bodies[0].opId,
              task: {
                pageId: "fake_accepted_only",
                version: "fake",
                title: retryTitle,
                savedAt: new Date().toISOString(),
              },
              error: "合成仅接收，尚未保存",
            },
          });
        if (phase === 3) {
          const response = await route.fetch();
          assert.equal(response.status(), 200);
          assert.equal((await response.json()).saved, true);
          return route.abort("failed");
        }
        return route.continue();
      });
      await saveButton(a).click();
      await editor(a)
        .getByText("合成保存失败，请重试", { exact: true })
        .waitFor();
      assert.equal(
        await a.getByLabel("任务名称", { exact: true }).inputValue(),
        retryTitle,
      );
      assert.equal(
        (await get(admin.ctx)).tasks.some((task) => task.title === retryTitle),
        false,
      );
      await saveButton(a).click();
      await editor(a)
        .getByText(/尚未.*保存|尚未.*确认|仅接收/)
        .first()
        .waitFor();
      assert.equal(
        await a.getByLabel("任务名称", { exact: true }).inputValue(),
        retryTitle,
      );
      assert.equal(
        (await get(admin.ctx)).tasks.some((task) => task.title === retryTitle),
        false,
      );
      assert.equal(await card(a, retryTitle).count(), 0);
      await saveButton(a).click();
      await editor(a).getByRole("alert").waitFor();
      await a.waitForFunction(
        () => !document.querySelector(".task-editor button")?.disabled,
      );
      assert.equal(
        await a.getByLabel("任务名称", { exact: true }).inputValue(),
        retryTitle,
      );
      assert.equal(await editor(a).count(), 1);
      assert.equal(
        await card(a, retryTitle).count(),
        0,
        "Unknown response must not create an optimistic confirmed card",
      );
      const durable = (await get(admin.ctx)).tasks.filter(
        (task) => task.title === retryTitle,
      );
      assert.equal(
        durable.length,
        1,
        "Underlying Worker committed before its response was deliberately lost",
      );
      const saved = await clickSaved(a, saveButton(a));
      assert.equal(saved.task.pageId, durable[0].pageId);
      await editor(a).waitFor({ state: "detached" });
      await a.unroute("**" + savePath);
      assert.equal(bodies.length, 4);
      for (const body of bodies) assert.deepEqual(body, bodies[0]);
      assert.match(
        bodies[0].opId,
        /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i,
      );
      await a.reload();
      await card(a, retryTitle).waitFor();
      assert.equal(
        (await get(admin.ctx)).tasks.filter((task) => task.title === retryTitle)
          .length,
        1,
      );
    },
  );
  await check(
    "多个无 Notion 链接的新任务首页逐项显示，完成一项不改变另一项或产生重复键警告",
    async () => {
      await center(a);
      const due = new Date(Date.parse(today + "T12:00:00Z") + 86400000)
        .toISOString()
        .slice(0, 10);
      const titles = [
        "SITE_MULTI_HOME_A_SYNTHETIC",
        "SITE_MULTI_HOME_B_SYNTHETIC",
      ];
      const created = [];
      for (const title of titles) {
        await newEditor(a, title, due);
        created.push((await clickSaved(a, saveButton(a))).task);
        await editor(a).waitFor({ state: "detached" });
        await card(a, title).waitFor();
      }
      assert.notEqual(created[0].pageId, created[1].pageId);
      assert.ok(created.every((task) => !task.notion && !task.completed));
      await a.goto(url + "/");
      // The focus entry repeats one task. Check the actual sibling list, which
      // needs distinct stable keys even though all website tasks lack a source URL.
      const rows = a.locator(".task-section > .task-row");
      for (const task of created) {
        const row = rows.filter({ hasText: task.title });
        await row.waitFor();
        assert.equal(await row.count(), 1);
        assert.equal(
          await row.locator(".task-open-main").getAttribute("data-task-open"),
          task.pageId,
        );
        assert.equal(
          await row
            .getByRole("checkbox", {
              name: "标记完成：" + task.title,
              exact: true,
            })
            .isChecked(),
          false,
        );
        assert.equal(await row.locator(".task-source-link").count(), 0);
      }
      const before = (await get(admin.ctx)).tasks.find(
        (task) => task.pageId === created[1].pageId,
      );
      const saved = await clickSaved(
        a,
        rows.filter({ hasText: titles[0] }).getByRole("checkbox", {
          name: "标记完成：" + titles[0],
          exact: true,
        }),
      );
      assert.equal(saved.task.pageId, created[0].pageId);
      assert.equal(saved.task.completed, true);
      const persisted = (await get(admin.ctx)).tasks;
      assert.equal(
        persisted.find((task) => task.pageId === created[0].pageId).completed,
        true,
      );
      assert.deepEqual(
        persisted.find((task) => task.pageId === created[1].pageId),
        before,
      );
      await a.reload();
      const remaining = rows.filter({ hasText: titles[1] });
      await remaining.waitFor();
      assert.equal(await rows.filter({ hasText: titles[0] }).count(), 0);
      assert.equal(
        await remaining
          .getByRole("checkbox", {
            name: "标记完成：" + titles[1],
            exact: true,
          })
          .isChecked(),
        false,
      );
      assert.deepEqual(
        (await get(admin.ctx)).tasks.find(
          (task) => task.pageId === created[1].pageId,
        ),
        before,
      );
      assert.deepEqual(duplicateKeyWarnings, []);
    },
  );
  await check(
    "普通账号与 preview 仍禁止落库，客户端伪造 admin 不能越权，Alice/Bob 同任务 ID 保持隔离",
    async () => {
      const before = (await get(admin.ctx)).tasks;
      for (const [username, own, other] of [
        ["alice_demo", "ALICE_ONLY_SYNTHETIC", "BOB_ONLY_SYNTHETIC"],
        ["bob_demo", "BOB_ONLY_SYNTHETIC", "ALICE_ONLY_SYNTHETIC"],
      ]) {
        const visitor = await account(username);
        const data = await get(visitor.ctx, "/api/local/data");
        if (own) {
          assert.match(JSON.stringify(data.tasks), new RegExp(own));
          assert.equal(JSON.stringify(data.tasks).includes(other), false);
          assert.equal(JSON.stringify(data.tasks).includes("SITE_"), false);
          const detail = await get(
            visitor.ctx,
            "/api/local/tasks/detail?id=" + oldIds[0] + "&owner=legacy:admin",
          );
          assert.match(JSON.stringify(detail.body), new RegExp(own));
          assert.equal(
            JSON.stringify(detail.body).includes("ADMIN_ONLY_SYNTHETIC"),
            false,
          );
        }
        await center(visitor.page);
        assert.ok(
          await visitor.page
            .getByRole("button", { name: "新增任务", exact: true })
            .isDisabled(),
        );
        const response = await visitor.ctx.request.post(url + savePath, {
          headers: { Origin: url },
          data: {
            opId: crypto.randomUUID(),
            kind: "update",
            pageId: createdId,
            baseVersion: before.find((task) => task.pageId === createdId)
              .version,
            patch: { title: "FORGED_WRITE_SHOULD_NEVER_PERSIST" },
            owner: "legacy:admin",
            role: "admin",
            canSync: true,
          },
        });
        assert.equal(response.status(), 403);
        await visitor.ctx.close();
      }
      // The isolated legacy backend still issues preview sessions; the current
      // frontend rejects that identity. Configured 1.1 login denial is separate.
      const preview = await browser.newContext(),
        p = await preview.newPage(),
        privateReads = [];
      p.setDefaultTimeout(20000);
      p.on("pageerror", (error) => errors.push(sanitize(error.message)));
      await preview.route("**/*", (route) => {
        if (new URL(route.request().url()).origin === url)
          return route.continue();
        externalRequests.push(new URL(route.request().url()).origin);
        return route.abort();
      });
      p.on("request", (request) => {
        const pathname = new URL(request.url()).pathname;
        if (pathname.startsWith("/api/local/"))
          requests.push({
            username: "preview",
            method: request.method(),
            path: pathname,
          });
        if (pathname === "/api/local/tasks/detail") privateReads.push(pathname);
      });
      await p.goto(url + "/auth/login");
      await p.getByLabel("用户名", { exact: true }).fill("preview");
      await p.getByLabel("密码", { exact: true }).fill(credentials.preview);
      const signedIn = p.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === "/auth/login" &&
            response.request().method() === "POST",
        ),
        identity = p.waitForResponse(
          (response) => new URL(response.url()).pathname === "/auth/me",
        );
      await p.getByRole("button", { name: "进入工作台", exact: true }).click();
      assert.equal((await signedIn).status(), 303);
      const me = await identity;
      assert.equal(me.status(), 200);
      await p.waitForURL(
        (destination) => destination.pathname === "/auth/login",
      );
      await p.goto(url + "/tasks/" + oldIds[0]);
      await p.waitForURL(
        (destination) => destination.pathname === "/auth/login",
      );
      await p
        .getByRole("button", { name: "进入工作台", exact: true })
        .waitFor();
      assert.equal(
        await p
          .locator(
            ".page-heading,.task-center-card,.task-detail-view,.account-preview-banner",
          )
          .count(),
        0,
      );
      assert.doesNotMatch(
        await p.locator("body").innerText(),
        /ADMIN_ONLY_SYNTHETIC|ALICE_ONLY_SYNTHETIC|BOB_ONLY_SYNTHETIC|SITE_CRUD_ONLY_SYNTHETIC/,
      );
      assert.deepEqual(privateReads, []);
      const detail = await preview.request.get(
        url + "/api/local/tasks/detail?id=" + oldIds[0],
      );
      assert.equal(detail.status(), 403);
      assert.doesNotMatch(
        await detail.text(),
        /ADMIN_ONLY_SYNTHETIC|ALICE_ONLY_SYNTHETIC|BOB_ONLY_SYNTHETIC/,
      );
      const denied = await preview.request.post(url + savePath, {
        headers: { Origin: url },
        data: {
          opId: crypto.randomUUID(),
          kind: "update",
          pageId: createdId,
          baseVersion: before.find((task) => task.pageId === createdId).version,
          patch: { title: "FORGED_WRITE_SHOULD_NEVER_PERSIST" },
          owner: "legacy:admin",
          role: "admin",
          canSync: true,
        },
      });
      assert.equal(denied.status(), 403);
      await preview.close();
      assert.deepEqual((await get(admin.ctx)).tasks, before);
    },
  );
  await check(
    "桌面与 375px 手机列表、看板、日历可用，无遗留 Notion 确认文案或调用",
    async () => {
      const mobile = await account("admin", 375);
      for (const page of [a, mobile.page]) {
        for (const mode of ["list", "board", "calendar"]) {
          await page.goto(
            url +
              "/tasks?tshow=all&tview=" +
              mode +
              "&month=" +
              today.slice(0, 7),
          );
          await page
            .locator(
              mode === "calendar"
                ? ".task-calendar:visible, .task-agenda:visible"
                : ".task-center-card",
            )
            .first()
            .waitFor();
          await honestCopy(page);
          await noOverflow(page);
        }
        await page.goto(url + "/courses?course=ADMIN&ctab=tasks&tshow=all");
        await page.locator(".task-center-card").first().waitFor();
        await honestCopy(page);
        await noOverflow(page);
      }
      await mobile.ctx.close();
      assert.deepEqual(
        requests.filter(
          (request) =>
            /^\/api\/local\/tasks\/(pull|sync|check|body|operations|retry)$/.test(
              request.path,
            ) || request.path === "/api/local/notion-refresh",
        ),
        [],
      );
      assert.deepEqual(externalRequests, []);
      assert.deepEqual(errors, []);
      assert.deepEqual(duplicateKeyWarnings, []);
    },
  );
  await admin.ctx.close();
  failed = false;
  console.log(
    JSON.stringify(
      {
        result: "pass",
        checks: checks.length,
        storage: "isolated synthetic D1",
        widths: [1280, 375],
        retiredNotionRequests: 0,
        duplicateKeyWarnings: 0,
        realAccountWrites: 0,
      },
      null,
      2,
    ),
  );
} catch (error) {
  console.error(sanitize(error?.stack || error));
  console.error(
    JSON.stringify(
      { result: "fail", completedChecks: checks, errors, duplicateKeyWarnings },
      null,
      2,
    ),
  );
  process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  await stop();
  if (failed) {
    const retained = path.join(os.tmpdir(), "unnc-site-task-browser-failures");
    fs.mkdirSync(retained, { recursive: true });
    const target = path.join(retained, path.basename(state) + ".log");
    fs.writeFileSync(
      target,
      sanitize(fs.readFileSync(path.join(state, "launcher.log"), "utf8")) +
        (fs.existsSync(path.join(state, "worker.log"))
          ? sanitize(fs.readFileSync(path.join(state, "worker.log"), "utf8"))
          : ""),
      { mode: 0o600 },
    );
    console.error("Retained synthetic Worker log: " + target);
  }
  fs.rmSync(state, { recursive: true, force: true });
}
