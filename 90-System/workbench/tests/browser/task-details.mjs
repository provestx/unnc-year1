// Task details exercise a built Worker with isolated synthetic D1; never live Notion.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn, spawnSync } from "node:child_process";

const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright"
);
const app = path.resolve(import.meta.dirname, "../.."),
  state = fs.mkdtempSync(
    path.join(os.tmpdir(), "unnc-account-preview-task-details-"),
  );
const evidence = path.resolve(
  process.env.BROWSER_EVIDENCE_DIR ||
    path.join(app, "outputs/account-preview/phase3/task-details"),
);
fs.mkdirSync(evidence, { recursive: true });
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
const url = "http://localhost:" + port,
  log = fs.openSync(path.join(state, "launcher.log"), "w", 0o600);
const launcher = spawn(
  process.execPath,
  [path.join(app, "scripts/account-preview.mjs"), "--port", String(port)],
  { cwd: app, env, detached: true, stdio: ["ignore", log, log] },
);
let browser,
  credentials = {},
  failed = true;
const checks = [],
  errors = [],
  requests = [],
  screenshots = [],
  secrets = [];
process.on("unhandledRejection", (error) =>
  errors.push(sanitize(error instanceof Error ? error.message : error)),
);
const sanitize = (value) => {
  let text = String(value);
  for (const secret of secrets)
    if (secret) text = text.replaceAll(secret, "[synthetic secret redacted]");
  return text;
};
const ids = [
  "33333333333343338333333333333331",
  "33333333333343338333333333333332",
  "33333333333343338333333333333333",
];
const aliceOwner = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  bobOwner = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
async function ready() {
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    if (launcher.exitCode !== null || launcher.signalCode !== null)
      throw new Error("Isolated launcher exited before readiness");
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
  throw new Error("Isolated preview readiness timed out");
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
async function context(width = 1280, height = 800) {
  const ctx = await browser.newContext({ viewport: { width, height } });
  await ctx.route("https://www.notion.so/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: "<!doctype html><title>Synthetic external source</title><p>Isolated source-link probe.</p>",
    }),
  );
  const page = await ctx.newPage();
  page.setDefaultTimeout(20000);
  page.on("pageerror", (e) => errors.push(sanitize(e.message)));
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith("/api/local/"))
      requests.push({
        viewport: width,
        method: r.method(),
        path: u.pathname,
        id: u.searchParams.get("id"),
      });
  });
  return { ctx, page };
}
async function login(page, username) {
  await page.goto(url + "/auth/login");
  await page.getByLabel("用户名").fill(username);
  try {
    await page.getByLabel("密码", { exact: true }).fill(credentials[username]);
  } catch {
    throw new Error("Synthetic password field unavailable");
  }
  await page.getByRole("button", { name: "进入工作台", exact: true }).click();
  await page.locator(".page-heading").waitFor();
}
async function detail(page, title) {
  await page.locator(".task-detail-heading h1").waitFor();
  if (title)
    assert.match(
      await page.locator(".task-detail-heading h1").innerText(),
      new RegExp(title),
    );
  await page.waitForFunction(
    () =>
      document.activeElement ===
      document.querySelector(".task-detail-heading h1"),
  );
}
async function shot(page, name) {
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    "Task viewport must not overflow",
  );
  await page.screenshot({
    timeout: 30000,
    path: path.join(evidence, name),
    fullPage: true,
  });
  screenshots.push(name);
}
async function get(ctx, route, status = 200) {
  const response = await ctx.request.get(url + route);
  assert.equal(response.status(), status);
  return response.json();
}
function updateIsolatedDb(statement) {
  assert.ok(
    state.startsWith(
      path.join(os.tmpdir(), "unnc-account-preview-task-details-"),
    ),
  );
  const sql = path.join(state, "expiry.sql");
  fs.writeFileSync(sql, statement, { mode: 0o600 });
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
      sql,
    ],
    { cwd: state, env, encoding: "utf8" },
  );
  fs.rmSync(sql);
  if (result.status !== 0)
    throw new Error("Isolated D1 fixture mutation failed");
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
  const desktop = await context(),
    a = desktop.page;
  await check(
    "首页任务卡与标题独立详情入口，正文读取只属于当前账号，owner 参数无法越权",
    async () => {
      await login(a, "alice_demo");
      await a.locator(".today-workspace .today-task-open").first().waitFor();
      assert.equal(
        await a.locator(".today-workspace .today-task-open").count(),
        3,
      );
      assert.equal(
        await a.locator(".today-workspace [role=checkbox]").count(),
        0,
      );
      await shot(a, "tasks-home-desktop.png");
      await a
        .locator('.today-workspace [data-task-open="' + ids[0] + '"]')
        .click();
      await detail(a, "ALICE_ONLY_SYNTHETIC");
      assert.equal(new URL(a.url()).pathname, "/tasks/" + ids[0]);
      const own = await get(
        desktop.ctx,
        "/api/local/tasks/detail?id=" + ids[0] + "&owner=" + bobOwner,
      );
      assert.match(own.task.title, /ALICE_ONLY_SYNTHETIC/);
      assert.deepEqual(own.task.courses, ["MATH"]);
      assert.match(JSON.stringify(own.body), /ALICE_ONLY_SYNTHETIC/);
      assert.equal(JSON.stringify(own).includes("BOB_ONLY_SYNTHETIC"), false);
      assert.equal(own.readOnly, true);
      assert.equal(own.body.state, "complete");
      await get(
        desktop.ctx,
        "/api/local/tasks/detail?id=unknown-private-task",
        404,
      );
      const response = await desktop.ctx.request.get(
        url + "/api/local/tasks/detail?id=" + ids[0],
      );
      assert.match(response.headers()["cache-control"], /no-store/);
      await shot(a, "task-complete-desktop.png");
    },
  );
  await check(
    "身份确认晚于任务正文时保持隐藏，确认同账号后恢复标题键盘焦点",
    async () => {
      let release, received;
      const held = new Promise((resolve) => {
          release = resolve;
        }),
        requested = new Promise((resolve) => {
          received = resolve;
        });
      const identity = async (route) => {
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        received();
        await held;
        await route.fulfill({ response });
      };
      await a.route("**/api/local/v2/me", identity);
      const bodyRead = a.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/local/tasks/detail" &&
          response.status() === 200,
      );
      try {
        await a.reload();
        await requested;
        await bodyRead;
        const title = a.locator(".task-detail-heading h1");
        await title.waitFor({ state: "attached" });
        await a.evaluate(
          () =>
            new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            ),
        );
        assert.equal(await title.isVisible(), false);
        assert.equal(
          await a.evaluate(
            () =>
              document.activeElement ===
              document.querySelector(".task-detail-heading h1"),
          ),
          false,
        );
        release();
        await detail(a, "ALICE_ONLY_SYNTHETIC");
      } finally {
        release();
        await a.unroute("**/api/local/v2/me", identity);
      }
    },
  );
  await check(
    "原生正文保留层级、列表、勾选、引文、代码与来源；HTML 按文字显示不执行",
    async () => {
      const body = a.locator(".task-rich-body");
      await body
        .getByRole("heading", { name: "ALICE_ONLY_SYNTHETIC · 合成任务正文" })
        .waitFor();
      assert.equal(await body.locator("ul>li>ol>li").count(), 1);
      assert.ok(
        await body
          .getByRole("checkbox", { name: "只读待办：只读勾选项" })
          .isDisabled(),
      );
      assert.ok(
        await body
          .getByRole("checkbox", { name: "只读待办：只读勾选项" })
          .isChecked(),
      );
      assert.match(
        await body.locator("blockquote").innerText(),
        /在同一页面阅读/,
      );
      assert.equal(
        await body.locator("pre code").innerText(),
        "<script>window.syntheticOnly = true</script>",
      );
      assert.equal(await a.evaluate(() => window.syntheticOnly), undefined);
      assert.equal(await body.locator("script,iframe,img").count(), 0);
      assert.ok(
        await body
          .getByRole("link", { name: "安全来源链接" })
          .getAttribute("href"),
      );
      assert.match(
        await a.locator(".task-detail-source").innerText(),
        /来源最后编辑/,
      );
      assert.doesNotMatch(
        await a.locator(".task-detail-source").innerText(),
        /任务快照读取|正文缓存读取|北京时间/,
      );
      assert.equal((await body.innerText()).includes("任务快照摘要"), false);
      updateIsolatedDb(
        "UPDATE user_workbench_snapshots SET payload=json_set(payload,'$.tasks[0].courseMapping','unresolved') WHERE user_id='" +
          aliceOwner +
          "';",
      );
      try {
        await a.reload();
        await detail(a);
        assert.match(
          await a.locator(".task-detail-properties").innerText(),
          /演示数学[\s\S]*部分课程名称尚未导入/,
        );
        assert.equal(
          (await a.locator(".task-detail-properties").innerText()).includes(
            "未关联课程",
          ),
          false,
        );
        await shot(a, "task-course-unresolved-desktop.png");
      } finally {
        updateIsolatedDb(
          "UPDATE user_workbench_snapshots SET payload=json_remove(payload,'$.tasks[0].courseMapping') WHERE user_id='" +
            aliceOwner +
            "';",
        );
        await a.reload();
        await detail(a);
      }
    },
  );
  await check(
    "首页显式返回恢复来源、滚动与键盘焦点；刷新后 Back/Forward 保持独立页",
    async () => {
      await a.getByRole("button", { name: "返回首页", exact: true }).click();
      await a.waitForURL(url + "/");
      await a.waitForFunction(
        (id) => document.activeElement?.getAttribute("data-task-open") === id,
        ids[0],
      );
      const anchor = a.locator(
        '.today-workspace [data-task-open="' + ids[0] + '"]',
      );
      const scroll = await a.evaluate(() => {
        scrollTo(
          0,
          Math.min(190, document.documentElement.scrollHeight - innerHeight),
        );
        return scrollY;
      });
      await anchor.evaluate((element) => element.click());
      await detail(a);
      const source = await a.evaluate(() => history.state.workbenchTaskSource);
      assert.equal(source.location.view, "today");
      assert.equal(source.scrollY, scroll);
      await a.reload();
      await detail(a);
      await a.getByRole("button", { name: "返回首页", exact: true }).click();
      await a.waitForURL(url + "/");
      await a.waitForFunction(
        (expected) => Math.abs(scrollY - expected) <= 2,
        scroll,
      );
      await a.waitForFunction(
        (id) => document.activeElement?.getAttribute("data-task-open") === id,
        ids[0],
      );
      await a.goForward();
      await detail(a);
      await a.goBack();
      await a.waitForURL(url + "/");
      await a.waitForFunction(
        (id) => document.activeElement?.getAttribute("data-task-open") === id,
        ids[0],
      );
      await a.goForward();
      await detail(a);
      await a.goBack();
      await a.waitForURL(url + "/");
      await a.waitForFunction(
        (id) => document.activeElement?.getAttribute("data-task-open") === id,
        ids[0],
      );
    },
  );
  await check(
    "任务中心看板保留筛选与滚动，轻量详情可继续进入独立正文页",
    async () => {
      const source =
        url +
        "/tasks?tcourse=MATH&tq=" +
        encodeURIComponent("完整任务") +
        "&tshow=all&tview=board";
      await a.goto(source);
      await a.locator(".task-center-card").waitFor();
      await a.getByRole("button", { name: "详情", exact: true }).click();
      await a.getByRole("dialog").waitFor();
      await a
        .getByRole("button", { name: "查看正文与来源", exact: true })
        .click();
      await detail(a);
      // The shell retains a hidden native upload dialog; only visible dialogs
      // represent an open task modal on the independent detail route.
      await a.getByRole("dialog").waitFor({ state: "detached" });
      assert.equal(await a.getByRole("dialog").count(), 0);
      await a.reload();
      await detail(a);
      await a
        .getByRole("button", { name: "返回任务中心", exact: true })
        .click();
      await a.waitForURL(source);
      assert.equal(await a.getByLabel("任务课程筛选").inputValue(), "MATH");
      assert.equal(await a.getByLabel("任务搜索").inputValue(), "完整任务");
      assert.equal(
        await a
          .getByRole("group", { name: "任务完成状态" })
          .locator('button[aria-pressed="true"]')
          .getAttribute("value"),
        "all",
      );
      await a.locator(".task-center-title").focus();
      await a.keyboard.press("Enter");
      await a.getByRole("dialog").waitFor();
      await a
        .getByRole("button", { name: "查看正文与来源", exact: true })
        .click();
      await detail(a);
      await a
        .getByRole("button", { name: "返回任务中心", exact: true })
        .click();
      await a.waitForURL(source);
      await a.waitForFunction(
        (id) => document.activeElement?.getAttribute("data-task-open") === id,
        ids[0],
      );
      await a.goForward();
      await detail(a);
      await a.goBack();
      await a.waitForURL(source);
      await a.waitForFunction(
        (id) => document.activeElement?.getAttribute("data-task-open") === id,
        ids[0],
      );
      await shot(a, "tasks-board-desktop.png");
    },
  );
  await check(
    "课程任务和日历入口均恢复各自来源；深链无来源返回 /tasks",
    async () => {
      const source =
        url +
        "/courses?course=MATH&ctab=tasks&tq=" +
        encodeURIComponent("完整任务") +
        "&tshow=all";
      await a.goto(source);
      await a.locator(".task-center-card").waitFor();
      await a.getByRole("button", { name: "详情", exact: true }).click();
      await a.getByRole("dialog").waitFor();
      await a
        .getByRole("button", { name: "查看正文与来源", exact: true })
        .click();
      await detail(a);
      await a
        .getByRole("button", { name: "返回课程任务", exact: true })
        .click();
      await a.waitForURL(source);
      assert.equal(await a.getByLabel("任务搜索").inputValue(), "完整任务");
      const own = await get(desktop.ctx, "/api/local/data"),
        month = own.tasks[0].due.slice(0, 7),
        calendar = url + "/tasks?tview=calendar&month=" + month;
      await a.goto(calendar);
      await a.locator(".calendar-task").first().click();
      await detail(a);
      await a
        .getByRole("button", { name: "返回任务中心", exact: true })
        .click();
      await a.waitForURL(calendar);
      await shot(a, "tasks-calendar-desktop.png");
      await a.goto(url + "/tasks/" + ids[0]);
      await detail(a);
      await a
        .getByRole("button", { name: "返回任务中心", exact: true })
        .click();
      await a.waitForURL(url + "/tasks");
    },
  );
  await check(
    "加载时明确 busy，重复点击只创建一个详情条目和读取，返回可取消加载",
    async () => {
      let release,
        canceled = false;
      const gate = new Promise((resolve) => {
        release = resolve;
      });
      let calls = 0;
      await a.route("**/api/local/tasks/detail?id=" + ids[0], async (route) => {
        calls++;
        await gate;
        if (!canceled) await route.continue();
      });
      await a.goto(url + "/");
      await a
        .locator('.today-workspace [data-task-open="' + ids[0] + '"]')
        .waitFor();
      const initial = await a.evaluate(() => history.length);
      await a
        .locator('.today-workspace [data-task-open="' + ids[0] + '"]')
        .evaluate((element) => {
          element.click();
          element.click();
        });
      await a.getByRole("heading", { name: "正在读取任务详情…" }).waitFor();
      assert.equal(
        await a.locator(".task-detail-state").getAttribute("aria-busy"),
        "true",
      );
      assert.equal(await a.evaluate(() => history.length), initial + 1);
      await a.getByRole("button", { name: "返回首页", exact: true }).click();
      await a.waitForURL(url + "/");
      canceled = true;
      release();
      await a.unrouteAll({ behavior: "ignoreErrors" });
      await a.locator(".today-workspace").waitFor();
      assert.equal(await a.locator(".task-detail-view").count(), 0);
      assert.ok(calls <= 1);
    },
  );
  await check(
    "部分正文和缺正文清晰提示，摘要不会冒充正文；未知任务 404 和失败重试可用",
    async () => {
      await a.goto(url + "/tasks/" + ids[1]);
      await detail(a);
      await a
        .getByText("正文展示可能不完整；请结合来源页面确认。", { exact: true })
        .waitFor();
      assert.match(
        await a.locator(".task-rich-body").innerText(),
        /ALICE_ONLY_SYNTHETIC · 部分正文/,
      );
      await shot(a, "task-partial-desktop.png");
      await a.goto(url + "/tasks/" + ids[2]);
      await detail(a);
      await a
        .getByRole("heading", { name: "暂无已保存的任务正文", exact: true })
        .waitFor();
      assert.equal(await a.locator(".task-rich-body").count(), 0);
      assert.match(
        await a.locator(".task-detail-summary").innerText(),
        /任务快照摘要/,
      );
      await shot(a, "task-unavailable-desktop.png");
      await a.goto(url + "/tasks/unknown-private-task");
      await a.getByRole("heading", { name: "未找到这项任务" }).waitFor();
      await shot(a, "task-not-found-desktop.png");
      let fail = true;
      await a.route("**/api/local/tasks/detail?id=" + ids[0], (route) =>
        fail
          ? route.fulfill({
              status: 503,
              json: { error: "合成网络中断，请重试。" },
            })
          : route.continue(),
      );
      await a.goto(url + "/tasks/" + ids[0]);
      await a.getByRole("heading", { name: "任务详情暂时无法读取" }).waitFor();
      await a.getByText("合成网络中断，请重试。", { exact: true }).waitFor();
      fail = false;
      await a.getByRole("button", { name: "重试读取详情" }).click();
      await detail(a, "ALICE_ONLY_SYNTHETIC");
      await a.unroute("**/api/local/tasks/detail?id=" + ids[0]);
    },
  );
  const mobile = await context(375, 812),
    b = mobile.page;
  await check(
    "375px Bob 同 ID 读取自己的不同正文；键盘打开/返回和长代码无横向溢出",
    async () => {
      await login(b, "bob_demo");
      await b.locator(".today-workspace").waitFor();
      assert.equal(
        (await b.locator(".today-workspace").innerText()).includes(
          "ALICE_ONLY_SYNTHETIC",
        ),
        false,
      );
      await shot(b, "tasks-home-mobile.png");
      await b
        .locator('.today-workspace [data-task-open="' + ids[0] + '"]')
        .focus();
      await b.keyboard.press("Enter");
      await detail(b, "BOB_ONLY_SYNTHETIC");
      assert.equal(
        (await b.locator(".task-detail-view").innerText()).includes(
          "ALICE_ONLY_SYNTHETIC",
        ),
        false,
      );
      assert.match(
        JSON.stringify(
          (await get(mobile.ctx, "/api/local/tasks/detail?id=" + ids[0])).body,
        ),
        /BOB_ONLY_SYNTHETIC/,
      );
      await shot(b, "task-complete-mobile.png");
      await b.getByRole("button", { name: "返回首页" }).click();
      await b.waitForURL(url + "/");
      await b.goto(url + "/tasks/" + ids[1]);
      await detail(b);
      await shot(b, "task-partial-mobile.png");
      await b.goto(url + "/tasks/" + ids[2]);
      await detail(b);
      await shot(b, "task-unavailable-mobile.png");
    },
  );
  await check(
    "Markdown 回退不执行 HTML、不创建外部图片或不安全链接，特殊标签提示部分内容",
    async () => {
      const payload = {
        format: "markdown-v1",
        complete: true,
        markdown:
          "# BOB_ONLY_SYNTHETIC markdown\n\n**安全加粗**\n\n[安全链接](https://www.notion.so/example)\n\n[危险链接](javascript:alert(1))\n\n![私有图片](https://example.invalid/private)\n\n<script>window.syntheticOnly = true</script>\n\n<unknown>特殊块</unknown>\n\n| 第一列 | 第二列 | 第三列 |\n|---|---|---|\n| 长表格内容ABCDEFGHIJKLMN | 需要确认的来源ABCDEFGHIJKLMNOP | 表格内容仍保持只读 |",
      };
      updateIsolatedDb(
        "INSERT INTO account_task_content(owner_id,task_key,read_at,payload) VALUES('" +
          bobOwner +
          "','" +
          ids[2] +
          "','2026-10-10T20:00:00Z','" +
          JSON.stringify(payload).replaceAll("'", "''") +
          "');",
      );
      try {
        await b.reload();
        await detail(b);
        const body = b.locator(".task-rich-body");
        await body
          .getByRole("heading", { name: "BOB_ONLY_SYNTHETIC markdown" })
          .waitFor();
        assert.equal(
          await body
            .locator('script,img,iframe,a[href^="javascript:"]')
            .count(),
          0,
        );
        assert.equal(await b.evaluate(() => window.syntheticOnly), undefined);
        await b
          .getByText("正文展示可能不完整；请结合来源页面确认。", {
            exact: true,
          })
          .waitFor();
        assert.equal(
          await body.getByRole("link", { name: "危险链接" }).count(),
          0,
        );
        await shot(b, "task-markdown-mobile.png");
      } finally {
        updateIsolatedDb(
          "DELETE FROM account_task_content WHERE owner_id='" +
            bobOwner +
            "' AND task_key='" +
            ids[2] +
            "';",
        );
      }
    },
  );
  await check(
    "缓存中仅有其他账号或无 snapshot 的任务不授权；用户写入和旧私有正文接口拒绝",
    async () => {
      const cacheOnly = "44444444444444448444444444444444";
      updateIsolatedDb(
        "INSERT INTO account_task_content(owner_id,task_key,read_at,payload) VALUES('" +
          aliceOwner +
          "','" +
          cacheOnly +
          "','2026-10-10T20:00:00Z','{}');",
      );
      try {
        await get(desktop.ctx, "/api/local/tasks/detail?id=" + cacheOnly, 404);
        await get(mobile.ctx, "/api/local/tasks/detail?id=" + cacheOnly, 404);
      } finally {
        updateIsolatedDb(
          "DELETE FROM account_task_content WHERE task_key='" +
            cacheOnly +
            "';",
        );
      }
      for (const route of [
        "/api/local/tasks/check",
        "/api/local/tasks/operations",
        "/api/local/tasks/pull",
        "/api/local/tasks/sync",
      ])
        assert.equal(
          (
            await desktop.ctx.request.post(url + route, {
              data: { id: ids[0], owner: "legacy:admin", role: "admin" },
              headers: { Origin: url },
            })
          ).status(),
          403,
        );
      await get(desktop.ctx, "/api/local/tasks/body?id=" + ids[0], 403);
    },
  );
  const admin = await context(),
    d = admin.page;
  await check(
    "旧 admin 首页主体和最近截止入口可用；来源和完成控件不误导航",
    async () => {
      await login(d, "admin");
      await d.locator(".today-focus [data-task-open]").first().waitFor();
      const initial = d.url();
      const source = d.locator(".today-focus .task-source-link").first();
      const popup = await Promise.all([
        d.waitForEvent("popup"),
        source.click(),
      ]);
      await popup[0].close();
      assert.equal(d.url(), initial);
      assert.equal(
        await d.locator(".today-focus .task-open-main [role=checkbox]").count(),
        0,
      );
      await d.locator(".today-focus .task-open-main").click();
      await detail(d, "ADMIN_ONLY_SYNTHETIC");
      await shot(d, "task-admin-desktop.png");
      assert.equal(
        (await d.locator(".task-detail-view").innerText()).includes(
          "ALICE_ONLY_SYNTHETIC",
        ),
        false,
      );
      await d.getByRole("button", { name: "返回首页" }).click();
      await d.waitForURL(initial);
      const questions = [
        {
          id: "ADMIN-DEMO-RQ",
          course: "ADMIN",
          week: "Week01",
          short: "合成到期题",
          question: "合成题目用于验证最近截止入口。",
          mastery: "未作答",
          streak: 0,
          last: "",
          next: "2000-01-01",
          active: true,
          due: true,
        },
      ];
      // This branch needs every mandatory task to be more than 48 hours away.
      // The launcher's second task is two calendar days away at 18:00 Beijing,
      // which becomes less than 48 hours away after 18:00. Use one captured
      // server time and explicit offsets so this fixture also survives midnight.
      const referenceTime = Date.parse(
          (await get(admin.ctx, "/api/local/data")).readAt,
        ),
        futureDue = (days) =>
          new Date(referenceTime + days * 86400000 + 8 * 3600000)
            .toISOString()
            .slice(0, 16)
            .replace("T", " "),
        deadlines = [5, 3, 4].map(futureDue);
      assert.ok(Number.isFinite(referenceTime));
      updateIsolatedDb(
        "UPDATE workbench_snapshot SET payload=json_set(payload,'$.tasks[0].due','" +
          deadlines[0] +
          "','$.tasks[1].due','" +
          deadlines[1] +
          "','$.tasks[2].due','" +
          deadlines[2] +
          "','$.questions',json('" +
          JSON.stringify(questions).replaceAll("'", "''") +
          "')) WHERE id='personal' AND json_extract(payload,'$.courses[0].id')='ADMIN';",
      );
      const prepared = await get(admin.ctx, "/api/local/data"),
        preparedTime = Date.parse(prepared.readAt),
        mandatory = prepared.tasks
          .filter(
            (task) => !task.completed && !task.optional && !task.webChecked,
          )
          .map((task) => ({
            task,
            dueTime: Date.parse(task.due.replace(" ", "T") + ":00+08:00"),
          }))
          .sort((a, b) => a.dueTime - b.dueTime);
      assert.ok(Number.isFinite(preparedTime));
      assert.equal(mandatory.length, 3);
      assert.equal(mandatory[0].task.pageId, ids[1]);
      assert.ok(
        mandatory.every(({ dueTime }) => dueTime - preparedTime > 48 * 3600000),
      );
      assert.ok(
        prepared.questions.some((question) => question.active && question.due),
      );
      await d.reload();
      await d.locator(".focus-secondary-title[data-task-open]").waitFor();
      await shot(d, "tasks-secondary-desktop.png");
      await d.locator(".focus-secondary-title[data-task-open]").click();
      await detail(d, "ADMIN_ONLY_SYNTHETIC");
      assert.equal(new URL(d.url()).pathname, "/tasks/" + ids[1]);
      await d.getByRole("button", { name: "返回首页" }).click();
      await d.waitForURL(initial);
    },
  );
  const preview = await context(),
    p = preview.page;
  await check(
    "旧 preview 返回登录页，深链不读取 admin 私有正文，任务详情 API 仍 403",
    async () => {
      await p.goto(url + "/auth/login");
      await p.getByLabel("用户名", { exact: true }).fill("preview");
      await p.getByLabel("密码", { exact: true }).fill(credentials.preview);
      const identity = p.waitForResponse(
        (response) => new URL(response.url()).pathname === "/auth/me",
      );
      await p.getByRole("button", { name: "进入工作台", exact: true }).click();
      await identity;
      await p.waitForURL(
        (destination) => destination.pathname === "/auth/login",
      );
      const start = requests.length;
      await p.goto(url + "/tasks/" + ids[0]);
      await p.waitForURL(
        (destination) => destination.pathname === "/auth/login",
      );
      await p
        .getByRole("button", { name: "进入工作台", exact: true })
        .waitFor();
      assert.equal(
        await p.locator(".task-detail-view,.task-center-card").count(),
        0,
      );
      assert.deepEqual(
        requests
          .slice(start)
          .filter((request) => request.path === "/api/local/tasks/detail"),
        [],
      );
      await get(preview.ctx, "/api/local/tasks/detail?id=" + ids[0], 403);
    },
  );
  const stale = await context(),
    s = stale.page;
  await check(
    "同 key 的真实 Bob 响应不能在旧 Alice 标签页显示，即便无 BroadcastChannel/focus 校验",
    async () => {
      await s.addInitScript(() => {
        window.BroadcastChannel = undefined;
      });
      await login(s, "alice_demo");
      await s.goto(url + "/tasks");
      await s.locator(".task-center-card").first().waitFor();
      await s.evaluate(() => {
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
      const bobResponse = await get(
        mobile.ctx,
        "/api/local/tasks/detail?id=" + ids[0],
      );
      assert.equal(bobResponse.ownerId, bobOwner);
      assert.match(JSON.stringify(bobResponse.body), /BOB_ONLY_SYNTHETIC/);
      let renderedOther = false;
      await s.exposeBinding("observeTaskBody", (_, value) => {
        if (String(value).includes("BOB_ONLY_SYNTHETIC")) renderedOther = true;
      });
      await s.evaluate(() => {
        window.__privateObserver = new MutationObserver(() => {
          void window
            .observeTaskBody(
              document.querySelector(".task-detail-view")?.textContent || "",
            )
            .catch(() => {});
        });
        window.__privateObserver.observe(document.body, {
          childList: true,
          subtree: true,
          characterData: true,
        });
      });
      await s.route("**/api/local/tasks/detail?id=" + ids[0], (route) =>
        route.fulfill({ status: 200, json: bobResponse }),
      );
      await s
        .getByRole("button", { name: "详情", exact: true })
        .first()
        .click();
      await s
        .getByRole("button", { name: "进入工作台", exact: true })
        .waitFor();
      assert.equal(
        await s
          .locator(
            ".task-detail-view,.account-preview-banner,.task-center-card",
          )
          .count(),
        0,
      );
      assert.equal(
        (await s.locator("body").innerText()).includes("BOB_ONLY_SYNTHETIC"),
        false,
      );
      assert.equal(renderedOther, false);
      await stale.ctx.close();
    },
  );
  await check(
    "实际会话过期 401 在正文读取时立即清空整个工作台，无需 focus",
    async () => {
      await a.goto(url + "/tasks");
      await a.locator(".task-center-card").first().waitFor();
      await a.bringToFront();
      await a.evaluate(() => {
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
      updateIsolatedDb(
        "UPDATE auth_sessions SET expires_at=0 WHERE user_id='" +
          aliceOwner +
          "';",
      );
      await a
        .getByRole("button", { name: "详情", exact: true })
        .first()
        .click();
      await a
        .getByRole("button", { name: "进入工作台", exact: true })
        .waitFor();
      assert.equal(
        await a
          .locator(
            ".task-detail-view,.account-preview-banner,.task-center-card",
          )
          .count(),
        0,
      );
    },
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(
    requests.filter((r) => r.method !== "GET"),
    [],
  );
  failed = false;
  fs.rmSync(path.join(evidence, "task-details-failure.json"), { force: true });
  fs.rmSync(path.join(evidence, "task-details-failure.png"), { force: true });
  fs.writeFileSync(
    path.join(evidence, "task-details-results.json"),
    JSON.stringify(
      {
        passed: checks.length,
        isolated: true,
        runtime: "built Worker + fixed Miniflare/workerd",
        checks,
        pageErrors: errors,
        screenshots,
        limitations: [
          "Chromium desktop and 375px viewport; native iOS Safari not executed.",
          "Only isolated synthetic task snapshots and bodies; no live Notion retrieval.",
        ],
      },
      null,
      2,
    ) + "\n",
  );
  fs.writeFileSync(
    path.join(evidence, "task-details-request-metadata.json"),
    JSON.stringify(requests, null, 2) + "\n",
  );
  console.log(
    JSON.stringify({
      passed: checks.length,
      pageErrors: errors.length,
      screenshots: screenshots.length,
      evidence,
    }),
  );
} catch (error) {
  const page = browser?.contexts().at(-1)?.pages().at(-1);
  if (page)
    try {
      await page.screenshot({
        timeout: 30000,
        path: path.join(evidence, "task-details-failure.png"),
      });
    } catch {}
  fs.writeFileSync(
    path.join(evidence, "task-details-failure.json"),
    JSON.stringify(
      {
        passed: checks.length,
        checks,
        error: sanitize(error.message),
        pageErrors: errors,
        temporaryState: state,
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
