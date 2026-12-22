import { navigateWorkbench } from "./navigation-helpers.mjs";
// All writes use the isolated synthetic Worker/D1 fixture, never production.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { testWorker } from "./fixture.mjs";
import { taskRouteId } from "../../lib/workbench-state.mjs";
const { chromium } = await import(
    process.env.PLAYWRIGHT_MODULE || "playwright"
  ),
  worker = await testWorker();
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
const results = [],
  errors = [],
  evidence = process.env.BROWSER_EVIDENCE_DIR;
if (evidence) fs.mkdirSync(evidence, { recursive: true });
async function check(name, fn) {
  await fn();
  results.push(name);
  console.log("PASS " + name);
}
// Background task refreshes can still be inside an async route.fetch callback
// after the UI assertion finishes. Drain handlers before disposing their context;
// waiting preserves callback failures rather than ignoring request errors.
async function closeContext(ctx) {
  await Promise.all(
    ctx.pages().map((page) => page.unrouteAll({ behavior: "wait" })),
  );
  await ctx.close();
}
async function login(role, width = 1280) {
  const ctx = await browser.newContext({
      viewport: { width, height: width <= 600 ? 812 : 900 },
    }),
    page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(12000);
  await page.goto(worker.url + "/auth/login");
  await page.getByLabel("用户名").fill(role);
  await page.getByLabel("密码").fill("synthetic-" + role + "-only");
  await page.getByRole("button", { name: "进入工作台" }).click();
  await page.waitForSelector(".page-heading");
  return { ctx, page };
}
async function extend(page) {
  await page.route("**/api/local/data", async (route) => {
    const response = await route.fetch(),
      data = await response.json(),
      base = data.tasks[0];
    data.tasks = Array.from({ length: 28 }, (_, n) => ({
      ...base,
      pageId: n.toString(16).padStart(32, "0"),
      notion: "https://app.notion.com/p/" + n.toString(16).padStart(32, "0"),
      title: "Synthetic task " + String(n + 1).padStart(2, "0"),
      courses: ["CALC"],
      course: "CALC",
      courseMapping: "ready",
      completed: n >= 26,
      due: "2026-10-15",
      syncStatus: "confirmed",
      version: "synthetic-version",
    }));
    data.courses[0].files.push(
      ...Array.from({ length: 28 }, (_, n) => ({
        path: "synthetic/Week03/note-" + n + ".md",
        name: "note-" + n + ".md",
        week: "Week03",
        size: 20,
      })),
    );
    await route.fulfill({ json: data });
  });
}
async function noOverflow(page) {
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
}
try {
  const { ctx, page } = await login("admin");
  await extend(page);
  await check(
    "独立页面直接打开、刷新和浏览器前进后退均恢复任务筛选及页码",
    async () => {
      await page.goto(worker.url + "/tasks?tshow=all&tpage=2&tcourse=CALC");
      await page.locator(".task-center-card").first().waitFor();
      assert.equal(await page.locator(".task-center-card").count(), 12);
      assert.equal(
        await page
          .getByRole("group", { name: "任务完成状态" })
          .locator('button[aria-pressed="true"]')
          .getAttribute("value"),
        "all",
      );
      assert.match(
        await page.locator(".list-pagination").innerText(),
        /第 2 \/ 3 页/,
      );
      await page.reload();
      await page.locator(".task-center-card").first().waitFor();
      assert.match(page.url(), /tpage=2/);
      await page.getByRole("button", { name: "下一页", exact: true }).click();
      assert.match(page.url(), /tpage=3/);
      assert.equal(await page.locator(".task-center-card").count(), 4);
      await page.goBack();
      await page.waitForFunction(() => location.search.includes("tpage=2"));
      assert.equal(await page.locator(".task-center-card").count(), 12);
      await page.goForward();
      await page.waitForFunction(() => location.search.includes("tpage=3"));
      await page
        .getByRole("group", { name: "任务完成状态" })
        .locator('button[value="done"]')
        .click();
      assert.equal(await page.locator(".task-center-card").count(), 2);
      assert.ok(!page.url().includes("tpage=3"));
      await page.getByLabel("任务搜索").fill("task 28");
      assert.equal(await page.locator(".task-center-card").count(), 1);
      await page.reload();
      await page.locator(".task-center-card").first().waitFor();
      assert.equal(await page.getByLabel("任务搜索").inputValue(), "task 28");
    },
  );
  await check(
    "资料分页与PDF页码独立，切筛选重置分页；课程分区具有独立URL",
    async () => {
      await page.goto(worker.url + "/courses?course=CALC&fpage=3&page=2");
      await page.locator(".file-row").first().waitFor();
      assert.equal(await page.locator(".file-row").count(), 7);
      assert.ok(page.url().includes("fpage=3"));
      assert.ok(page.url().includes("page=2"));
      await page.getByLabel("搜索文件名").fill("lecture");
      assert.equal(await page.locator(".file-row").count(), 1);
      assert.ok(!page.url().includes("fpage=3"));
      assert.equal(new URL(page.url()).searchParams.get("page"), "2");
      await page.reload();
      await page.locator(".file-row").first().waitFor();
      assert.equal(await page.getByLabel("搜索文件名").inputValue(), "lecture");
      await page.getByRole("button", { name: "任务", exact: true }).click();
      await page
        .getByRole("heading", { name: "课程任务", exact: true })
        .waitFor();
      assert.equal(new URL(page.url()).searchParams.get("ctab"), "tasks");
      await page.reload();
      await page
        .getByRole("heading", { name: "课程任务", exact: true })
        .waitFor();
      assert.equal(await page.locator(".file-row").count(), 0);
      await page.getByRole("button", { name: "反馈", exact: true }).click();
      await page
        .getByRole("heading", { name: "课后反馈", exact: true })
        .waitFor();
      assert.equal(await page.locator(".tasks-view").count(), 0);
      const overview = await page.locator(".course-overview").boundingBox(),
        visible = await page
          .locator(".course-overview>div:not([hidden])")
          .boundingBox();
      assert.ok(overview && visible && visible.width >= overview.width * 0.9);
    },
  );
  await check("跨模块链接只含当前参数，刷新后保留各页筛选和分页", async () => {
    await page.goto(worker.url + "/tasks?tcourse=CALC&tshow=all&tpage=2");
    await page.locator(".task-center-card").first().waitFor();
    await navigateWorkbench(page, "课程与资料");
    await page
      .getByRole("heading", { name: "课程与资料", exact: true })
      .waitFor();
    await page.goto(
      worker.url +
        "/courses?course=CALC&fpage=2&mode=drill&tcourse=CALC&tshow=all&tpage=2",
    );
    await page.locator(".file-row").first().waitFor();
    assert.equal(new URL(page.url()).searchParams.get("fpage"), "2");
    assert.ok(!/[?&](mode|tcourse|tpage|tshow)=/.test(page.url()));
    // Choose global practice history, not the current course's same-named action.
    await page
      .locator('[aria-label="主要导航"]')
      .getByRole("link", { name: "回忆练习", exact: true })
      .click();
    await page
      .locator(".page-heading")
      .getByRole("button", { name: "练习记录", exact: true })
      .click();
    await page.getByRole("button", { name: "回收站", exact: true }).click();
    await page.waitForFunction(() => location.search === "?trash=true");
    assert.equal(new URL(page.url()).pathname, "/history");
    await page.reload();
    await page.getByRole("button", { name: "练习历史", exact: true }).waitFor();
    assert.equal(new URL(page.url()).search, "?trash=true");
    await page.getByRole("link", { name: "任务中心", exact: true }).click();
    await page.locator(".task-center-card").first().waitFor();
    assert.match(
      await page.locator(".list-pagination").innerText(),
      /第 2 \/ 3 页/,
    );
    assert.equal(
      await page
        .getByRole("group", { name: "任务完成状态" })
        .locator('button[aria-pressed="true"]')
        .getAttribute("value"),
      "all",
    );
    assert.ok(!/[?&](course|fpage|mode|trash)=/.test(page.url()));
    await navigateWorkbench(page, "课程与资料");
    await page.locator(".file-row").first().waitFor();
    assert.equal(new URL(page.url()).searchParams.get("fpage"), "2");
    await page.goBack();
    if (new URL(page.url()).pathname === "/courses/monitor")
      await page.goBack();
    await page.locator(".task-center-card").first().waitFor();
    assert.match(
      await page.locator(".list-pagination").innerText(),
      /第 2 \/ 3 页/,
    );
    await page.goForward();
    await page.locator(".file-row").first().waitFor();
    assert.equal(new URL(page.url()).searchParams.get("fpage"), "2");
    await page.getByRole("button", { name: "任务", exact: true }).click();
    await page.getByRole("button", { name: "日历", exact: true }).click();
    assert.equal(new URL(page.url()).searchParams.get("tview"), "calendar");
    assert.ok(!page.url().includes("tcourse="));
    await page.reload();
    await page
      .getByRole("heading", { name: "课程任务", exact: true })
      .waitFor();
    assert.ok(await page.locator(".task-calendar").isVisible());
  });
  await check(
    "任务同内容关闭只提示一次并保留表单，恢复干净值后再编辑仍重新确认；刷新和浏览器返回仍受保护",
    async () => {
      await page.goto(worker.url + "/courses?course=CALC&ctab=tasks");
      await page.getByRole("button", { name: "新增任务", exact: true }).click();
      let prompts = 0;
      const dismiss = (d) => {
        prompts++;
        void d.dismiss();
      };
      page.on("dialog", dismiss);
      await page.getByRole("button", { name: "Close", exact: true }).click();
      assert.equal(prompts, 0);
      await page.getByRole("button", { name: "新增任务", exact: true }).click();
      await page
        .getByLabel("任务名称", { exact: true })
        .fill("Unsaved synthetic task");
      const dirtyUrl = page.url(),
        editorState = () =>
          page.locator(".task-editor").evaluate((editor) =>
            Array.from(editor.querySelectorAll("input,select")).map(
              (field) => ({
                label: field.getAttribute("aria-label") || "",
                type: field.type,
                value: field.value,
                checked:
                  field instanceof HTMLInputElement ? field.checked : null,
              }),
            ),
          ),
        dirtyForm = await editorState();
      await page.getByRole("button", { name: "Close", exact: true }).click();
      assert.equal(prompts, 1);
      assert.equal(
        await page.getByLabel("任务名称", { exact: true }).inputValue(),
        "Unsaved synthetic task",
      );
      assert.deepEqual(await editorState(), dirtyForm);
      assert.equal(page.url(), dirtyUrl);
      await page.getByRole("button", { name: "Close", exact: true }).click();
      assert.equal(prompts, 1, "Unchanged task content must not prompt again");
      assert.ok(await page.locator(".task-editor").isVisible());
      assert.deepEqual(await editorState(), dirtyForm);
      assert.equal(page.url(), dirtyUrl);
      await page.getByLabel("任务名称", { exact: true }).fill("");
      assert.equal(
        await page.evaluate(() => {
          const event = new Event("beforeunload", { cancelable: true });
          window.dispatchEvent(event);
          return event.defaultPrevented;
        }),
        false,
        "Returning to the initial form removes dirty protection",
      );
      await page
        .getByLabel("任务名称", { exact: true })
        .fill("Unsaved synthetic task");
      await page.getByRole("button", { name: "Close", exact: true }).click();
      assert.equal(
        prompts,
        2,
        "A clean intermediate edit starts a new warning",
      );
      assert.ok(await page.locator(".task-editor").isVisible());
      assert.deepEqual(await editorState(), dirtyForm);
      await page.getByRole("button", { name: "Close", exact: true }).click();
      assert.equal(prompts, 2, "The new revision still warns only once");
      assert.ok(await page.locator(".task-editor").isVisible());
      assert.deepEqual(await editorState(), dirtyForm);
      await page.goBack().catch(() => {});
      await page.waitForTimeout(120);
      assert.equal(
        await page.getByLabel("任务名称", { exact: true }).inputValue(),
        "Unsaved synthetic task",
      );
      assert.deepEqual(await editorState(), dirtyForm);
      assert.equal(page.url(), dirtyUrl);
      assert.ok(prompts >= 2);
      await page.reload().catch(() => {});
      assert.equal(
        await page.getByLabel("任务名称", { exact: true }).inputValue(),
        "Unsaved synthetic task",
      );
      assert.deepEqual(await editorState(), dirtyForm);
      assert.equal(page.url(), dirtyUrl);
      page.off("dialog", dismiss);
      const priorPrompts = prompts,
        accept = (d) => {
          prompts++;
          void d.accept();
        };
      page.on("dialog", accept);
      await page.getByRole("button", { name: "Close", exact: true }).click();
      assert.equal(
        prompts,
        priorPrompts,
        "Changing the dialog handler cannot authorize discarding unchanged content",
      );
      assert.ok(await page.locator(".task-editor").isVisible());
      assert.deepEqual(await editorState(), dirtyForm);
      assert.equal(page.url(), dirtyUrl);
      await page
        .getByLabel("任务名称", { exact: true })
        .fill("Revised unsaved synthetic task");
      await page.getByRole("button", { name: "Close", exact: true }).click();
      await page.locator(".task-editor").waitFor({ state: "detached" });
      assert.equal(prompts, priorPrompts + 1);
      assert.equal(await page.locator(".task-editor").count(), 0);
      assert.equal(page.url(), dirtyUrl);
      page.off("dialog", accept);
      await page.getByRole("button", { name: "资料", exact: true }).click();
      await page.locator(".file-row").first().waitFor();
    },
  );
  await check(
    "历史搜索、日期、回收站、详情和分页链接可刷新恢复，末页归档夹到有效页",
    async () => {
      await page.evaluate(async () => {
        const data = await (await fetch("/api/local/data")).json(),
          q = data.questions[0],
          ids = [];
        for (let n = 0; n < 13; n++) {
          const response = await fetch("/api/local/sessions", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              mode: "recall",
              label: "Synthetic navigation " + n,
              items: [
                {
                  id: q.id,
                  course: q.course,
                  week: q.week,
                  question: q.question,
                  answer: "Synthetic navigation evidence " + n,
                  state: "answered",
                },
              ],
              index: 1,
              finish: true,
            }),
          });
          if (!response.ok) throw new Error("Synthetic seed failed");
          ids.push((await response.json()).id);
        }
        return ids;
      });
      await page.goto(
        worker.url +
          "/history?hcourse=CALC&hpage=2&hq=synthetic&hfrom=2026-01-01&hto=2027-01-01",
      );
      await page.locator(".history-record").first().waitFor();
      assert.equal(await page.locator(".history-record").count(), 1);
      assert.equal(
        await page.getByPlaceholder("搜索题号、题干、知识点").inputValue(),
        "synthetic",
      );
      await page.locator(".history-record").first().click();
      await page
        .getByRole("button", { name: "移入回收站", exact: true })
        .waitFor();
      const link = page.url();
      assert.ok(link.includes("hsid="));
      await page.reload();
      await page
        .getByRole("button", { name: "移入回收站", exact: true })
        .waitFor();
      assert.equal(
        await page.getByLabel("保存开始日期").inputValue(),
        "2026-01-01",
      );
      assert.ok(!/evidence|answer=|requestId/.test(new URL(page.url()).search));
      await page
        .getByRole("button", { name: "移入回收站", exact: true })
        .click();
      await page.getByRole("button", { name: "确认归档", exact: true }).click();
      await page.waitForFunction(
        () => !document.querySelector(".history-dialog"),
      );
      await page.waitForFunction(() => !location.search.includes("hpage=2"));
      await page.locator(".history-record").first().waitFor();
      assert.equal(await page.locator(".history-record").count(), 12);
      await page.getByRole("button", { name: "回收站", exact: true }).click();
      await page.locator(".history-record").first().waitFor();
      assert.ok(page.url().includes("trash=true"));
      await page.reload();
      await page.locator(".history-record").first().waitFor();
      assert.equal(await page.locator(".history-record").count(), 1);
      assert.match(
        await page.locator(".history-courses").innerText(),
        /1 轮练习/,
      );
    },
  );
  await check("按题目、详情返回与浏览器前进后退恢复所属轮次", async () => {
    await page.getByRole("button", { name: "练习历史", exact: true }).click();
    await page.getByRole("tab", { name: "按题目回看" }).click();
    await page.locator(".history-question").first().waitFor();
    await page.locator(".history-question").first().click();
    await page.locator(".history-timeline").waitFor();
    assert.ok(page.url().includes("hquestion="));
    await page
      .getByRole("button", { name: "打开所属完整轮次", exact: false })
      .first()
      .click();
    await page
      .getByRole("button", { name: "返回历次作答", exact: false })
      .waitFor();
    assert.ok(page.url().includes("hsid="));
    await page.goBack();
    await page.locator(".history-timeline").waitFor();
    assert.ok(!page.url().includes("hsid="));
    await page.goForward();
    await page
      .getByRole("button", { name: "返回历次作答", exact: false })
      .waitFor();
  });
  await closeContext(ctx);
  const light = await login("admin"),
    lp = light.page;
  await lp.clock.install();
  let fullReads = 0,
    taskReads = 0,
    retiredRequests = 0,
    failTask = false;
  let authReads = 0,
    authMode = "hold",
    releaseAuth;
  let authHeld = new Promise((resolve) => (releaseAuth = resolve));
  await lp.route("**/auth/me", async (route) => {
    authReads++;
    if (authMode === "fail") {
      await route.fulfill({
        status: 503,
        json: { error: "Synthetic auth unavailable" },
      });
      return;
    }
    const response = await route.fetch();
    if (authMode === "hold") await authHeld;
    await route.fulfill({ response });
  });
  await lp.route("**/api/local/data", async (route) => {
    fullReads++;
    const response = await route.fetch(),
      data = await response.json();
    await route.fulfill({ json: data });
  });
  await lp.route(/\/api\/local\/tasks\/(pull|retry)(?:\?|$)/, async (route) => {
    retiredRequests++;
    await route.continue();
  });
  await lp.route("**/api/local/tasks/data", async (route) => {
    taskReads++;
    if (failTask) {
      await route.fulfill({
        status: 503,
        json: { error: "Synthetic task read failure" },
      });
      return;
    }
    const response = await route.fetch(),
      data = await response.json();
    await route.fulfill({ json: data });
  });
  async function waitForTaskReads(minimum) {
    for (let n = 0; taskReads < minimum && n < 50; n++)
      await new Promise((r) => setTimeout(r, 30));
    assert.ok(
      taskReads >= minimum,
      "Confirmed identity must allow an explicit website task read promptly",
    );
  }
  await check(
    "初始账号确认前隐藏任务，确认同账号后恢复手动网站读取，普通focus不自动拉取",
    async () => {
      await lp.goto(worker.url + "/tasks");
      await lp
        .locator(".task-center-card")
        .first()
        .waitFor({ state: "attached" });
      assert.equal(
        await lp.evaluate(() =>
          document.documentElement.hasAttribute("data-workbench-revalidating"),
        ),
        true,
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(
        fullReads,
        1,
        "Task data must arrive before the held identity response",
      );
      assert.equal(
        await lp
          .getByRole("button", { name: "刷新任务", exact: true })
          .isVisible(),
        false,
      );
      assert.equal(retiredRequests, 0);
      assert.equal(taskReads, 0);
      authMode = "normal";
      releaseAuth();
      await lp.locator(".task-center-card").first().waitFor();
      await lp.getByRole("button", { name: "刷新任务", exact: true }).click();
      await waitForTaskReads(1);
      assert.equal(fullReads, 1);
      assert.equal(retiredRequests, 0);
      // Identity validation restores the existing data; it cannot revive retired pulls.
      authMode = "hold";
      authHeld = new Promise((resolve) => (releaseAuth = resolve));
      const previousAuthReads = authReads;
      const confirmed = lp.waitForResponse("**/auth/me");
      await lp.evaluate(() => {
        const now = Date.now.bind(Date);
        Date.now = () => now() + 60_001;
        window.dispatchEvent(new Event("focus"));
      });
      for (let n = 0; authReads === previousAuthReads && n < 50; n++)
        await new Promise((resolve) => setTimeout(resolve, 30));
      assert.equal(authReads, previousAuthReads + 1);
      assert.equal(
        await lp.locator("#workbench-session-validation").count(),
        0,
      );
      assert.equal(
        await lp.evaluate(() =>
          document.documentElement.hasAttribute("data-workbench-revalidating"),
        ),
        false,
      );
      assert.equal(
        await lp
          .getByRole("button", { name: "刷新任务", exact: true })
          .isVisible(),
        true,
      );
      authMode = "normal";
      releaseAuth();
      await (await confirmed).finished();
      await lp.locator(".task-center-card").first().waitFor();
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(taskReads, 1);
      assert.equal(retiredRequests, 0);
    },
  );
  await check(
    "静默账号校验503保留任务与焦点，仅重试一次且不启动旧轮询，同账号确认后仍可手动读取",
    async () => {
      const previousTaskReads = taskReads,
        previousFullReads = fullReads,
        previousAuthReads = authReads;
      await lp.getByRole("button", { name: "刷新任务", exact: true }).focus();
      await lp
        .locator(".task-center-card")
        .first()
        .evaluate((element) => {
          window.__silentTaskCard = element;
          window.__silentTaskFocus = document.activeElement;
        });
      authMode = "fail";
      const failed = lp.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/auth/me" &&
          response.status() === 503,
      );
      await lp.evaluate(() => {
        const now = Date.now.bind(Date);
        Date.now = () => now() + 60_001;
        window.dispatchEvent(new Event("focus"));
      });
      await (await failed).finished();
      assert.equal(
        await lp
          .getByRole("button", { name: "刷新任务", exact: true })
          .isVisible(),
        true,
      );
      const retried = lp.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/auth/me" &&
          response.status() === 503,
      );
      await lp.clock.runFor(1100);
      await (await retried).finished();
      await lp.clock.runFor(59000);
      assert.equal(
        authReads,
        previousAuthReads + 2,
        "A silent check retries exactly once and stops",
      );
      assert.equal(
        await lp.locator("#workbench-session-validation").count(),
        0,
      );
      assert.equal(
        await lp.evaluate(
          () =>
            window.__silentTaskCard ===
              document.querySelector(".task-center-card") &&
            window.__silentTaskCard.isConnected &&
            document.activeElement === window.__silentTaskFocus &&
            !document.documentElement.hasAttribute(
              "data-workbench-revalidating",
            ) &&
            !document.documentElement.hasAttribute(
              "data-workbench-session-hidden",
            ),
        ),
        true,
      );
      assert.equal(retiredRequests, 0);
      assert.equal(taskReads, previousTaskReads);
      authMode = "normal";
      const confirmed = lp.waitForResponse("**/auth/me");
      await lp.evaluate(() => {
        const now = Date.now.bind(Date);
        Date.now = () => now() + 60_001;
        window.dispatchEvent(new Event("focus"));
      });
      await (await confirmed).finished();
      await lp.locator(".task-center-card").first().waitFor();
      await lp.getByRole("button", { name: "刷新任务", exact: true }).click();
      await waitForTaskReads(previousTaskReads + 1);
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(taskReads, previousTaskReads + 1);
      assert.equal(retiredRequests, 0);
      assert.equal(fullReads, previousFullReads);
    },
  );
  await check(
    "手动网站读取使用轻量任务刷新，503保留任务和课程题目状态并可重试",
    async () => {
      await lp.locator(".task-center-card").first().waitFor();
      const previous = fullReads,
        previousTaskReads = taskReads;
      failTask = true;
      await lp.getByRole("button", { name: "刷新任务", exact: true }).click();
      await lp
        .getByText("任务同步失败，当前显示的是离线数据。", {
          exact: false,
        })
        .waitFor();
      assert.equal(fullReads, previous);
      assert.equal(await lp.locator(".task-center-card").count(), 1);
      failTask = false;
      await lp.getByRole("button", { name: "重新同步", exact: true }).click();
      await lp.waitForFunction(
        () =>
          ![...document.querySelectorAll("[role=alert]")].some((e) =>
            e.textContent.includes("Synthetic task read failure"),
          ),
      );
      assert.equal(fullReads, previous);
      assert.equal(taskReads, previousTaskReads + 2);
      assert.equal(retiredRequests, 0);
      await lp.getByRole("link", { name: "回忆练习", exact: true }).click();
      await lp
        .getByRole("button", { name: "开始回忆练习", exact: true })
        .waitFor();
      assert.equal(fullReads, previous);
    },
  );
  await closeContext(light.ctx);
  const conflict = await login("admin"),
    cp = conflict.page;
  let currentTask;
  const versions = [],
    saveStatuses = [],
    retiredConflictRequests = [];
  const conflictData = (data) => {
    currentTask = data.tasks[0];
    data.readWarnings = [
      {
        area: "archives",
        message:
          "Synthetic archive capability degradation; reading is still available.",
      },
    ];
    return data;
  };
  await cp.route("**/api/local/data", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ json: conflictData(await response.json()) });
  });
  await cp.route("**/api/local/tasks/data", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ json: conflictData(await response.json()) });
  });
  await cp.route("**/api/local/tasks/save", async (route) => {
    versions.push(route.request().postDataJSON().baseVersion);
    const response = await route.fetch();
    saveStatuses.push(response.status());
    await route.fulfill({ response });
  });
  cp.on("request", (request) => {
    if (/\/api\/local\/tasks\/(pull|retry)(?:\?|$)/.test(request.url()))
      retiredConflictRequests.push(request.url());
  });
  await check(
    "网站版本冲突保留编辑输入，刷新后以新版本重新编辑保存；降级告警可见",
    async () => {
      await cp.goto(worker.url + "/tasks");
      await cp
        .getByText(
          "Synthetic archive capability degradation; reading is still available.",
          { exact: true },
        )
        .waitFor();
      await cp.locator(".task-center-card").first().waitFor();
      const staleVersion = currentTask.version;
      assert.ok(staleVersion);
      await cp
        .locator(".task-center-card")
        .first()
        .getByRole("button", { name: "编辑", exact: true })
        .click();
      await cp.getByLabel("截止类型", { exact: true }).selectOption("date");
      await cp.getByLabel("任务截止", { exact: true }).fill("2026-10-11");
      // A second admin request updates only the isolated synthetic task. The
      // editor must encounter the real website version check rather than a
      // mocked retired Notion conflict endpoint or a fabricated saved receipt.
      const concurrent = await conflict.ctx.request.post(
        worker.url + "/api/local/tasks/save",
        {
          headers: { Origin: worker.url },
          data: {
            opId: crypto.randomUUID(),
            kind: "update",
            pageId: taskRouteId(currentTask),
            baseVersion: staleVersion,
            patch: { due: "2026-10-13" },
          },
        },
      );
      assert.equal(concurrent.status(), 200);
      const concurrentSaved = await concurrent.json();
      assert.equal(concurrentSaved.saved, true);
      assert.notEqual(concurrentSaved.task.version, staleVersion);
      await cp.getByRole("button", { name: "保存任务", exact: true }).click();
      await cp
        .getByRole("dialog")
        .getByText("任务已在其他页面改变，请刷新后重新编辑", { exact: true })
        .waitFor();
      assert.equal(
        await cp.getByLabel("任务截止", { exact: true }).inputValue(),
        "2026-10-11",
      );
      assert.deepEqual(saveStatuses, [409]);
      cp.once("dialog", (dialog) => dialog.accept());
      await cp.getByRole("button", { name: "Close", exact: true }).click();
      await cp.getByRole("dialog").waitFor({ state: "detached" });
      const refreshed = cp.waitForResponse((response) =>
        response.url().endsWith("/api/local/tasks/data"),
      );
      await cp.getByRole("button", { name: "刷新任务", exact: true }).click();
      await refreshed;
      await cp
        .locator(".task-center-card")
        .first()
        .getByText("2026-10-13", { exact: false })
        .waitFor();
      assert.equal(currentTask.version, concurrentSaved.task.version);
      await cp
        .locator(".task-center-card")
        .first()
        .getByRole("button", { name: "编辑", exact: true })
        .click();
      assert.equal(
        await cp.getByLabel("任务截止", { exact: true }).inputValue(),
        "2026-10-13",
      );
      await cp.getByLabel("任务截止", { exact: true }).fill("2026-10-11");
      const savedRead = cp.waitForResponse((response) =>
        response.url().endsWith("/api/local/tasks/data"),
      );
      await cp.getByRole("button", { name: "保存任务", exact: true }).click();
      await cp.getByRole("dialog").waitFor({ state: "detached" });
      await savedRead;
      await cp
        .locator(".task-center-card")
        .first()
        .getByText("2026-10-11", { exact: false })
        .waitFor();
      assert.deepEqual(versions, [staleVersion, concurrentSaved.task.version]);
      assert.deepEqual(saveStatuses, [409, 200]);
      assert.deepEqual(retiredConflictRequests, []);
    },
  );
  await closeContext(conflict.ctx);
  const mobile = await login("admin", 375);
  await extend(mobile.page);
  await check(
    "375px日历使用可读议程，完成状态有标识，长列表和分区无横向溢出",
    async () => {
      await mobile.page.goto(
        worker.url + "/tasks?tshow=all&tview=calendar&month=2026-10",
      );
      await mobile.page
        .locator(".task-agenda .task-center-card")
        .first()
        .waitFor();
      assert.equal(
        await mobile.page.locator(".task-calendar").isVisible(),
        false,
      );
      assert.ok(await mobile.page.locator(".task-agenda").isVisible());
      assert.equal(
        await mobile.page.locator(".task-agenda .task-center-card").count(),
        12,
      );
      await noOverflow(mobile.page);
      if (evidence) {
        await mobile.page.screenshot({
          path: path.join(evidence, "v040-task-agenda-mobile.png"),
          fullPage: true,
        });
        await mobile.page.screenshot({
          path: path.join(evidence, "v040-task-agenda-mobile-viewport.png"),
        });
      }
      await mobile.page
        .getByRole("button", { name: "下一页", exact: true })
        .click();
      await mobile.page
        .getByRole("button", { name: "下一页", exact: true })
        .click();
      assert.equal(
        await mobile.page.locator(".task-agenda .task-center-card").count(),
        4,
      );
      assert.match(
        await mobile.page.locator(".task-agenda").innerText(),
        /已完成/,
      );
      await noOverflow(mobile.page);
      await mobile.page.evaluate(() => window.scrollTo(0, 0));
      if (evidence) {
        await mobile.page.screenshot({
          path: path.join(evidence, "v040-task-agenda-completed-mobile.png"),
          fullPage: true,
        });
        await mobile.page.screenshot({
          path: path.join(
            evidence,
            "v040-task-agenda-completed-mobile-viewport.png",
          ),
        });
      }
      await mobile.page.goto(worker.url + "/courses?course=CALC&fpage=2");
      await mobile.page.locator(".file-row").first().waitFor();
      await noOverflow(mobile.page);
      await mobile.page.goto(worker.url + "/history?hpage=2");
      await mobile.page
        .getByRole("button", { name: "回收站", exact: true })
        .waitFor();
      await noOverflow(mobile.page);
    },
  );
  await closeContext(mobile.ctx);
  await check("旧 preview 会话返回登录页，不开放练习或批改入口", async () => {
    const context = await browser.newContext({
      viewport: { width: 375, height: 812 },
    });
    const page = await context.newPage();
    const privateReads = [],
      writes = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (r) => {
      if (r.method() === "POST" && r.url().includes("/api/local/"))
        writes.push(r.url());
      if (
        r.url().includes("/api/local/history/") ||
        /\/api\/local\/tasks\/(body|detail)(?:\?|$)/.test(r.url())
      )
        privateReads.push(r.url());
    });
    try {
      await page.goto(worker.url + "/auth/login");
      await page.getByLabel("用户名", { exact: true }).fill("preview");
      await page
        .getByLabel("密码", { exact: true })
        .fill("synthetic-preview-only");
      const oldSession = page.waitForResponse(
        (response) => new URL(response.url()).pathname === "/auth/me",
      );
      await page
        .getByRole("button", { name: "进入工作台", exact: true })
        .click();
      await oldSession;
      await page.waitForURL((url) => url.pathname === "/auth/login");
      await page
        .getByRole("button", { name: "进入工作台", exact: true })
        .waitFor();
      assert.equal(
        await page
          .locator(".page-heading,.practice-layout,.private-learning-panel")
          .count(),
        0,
      );
      assert.deepEqual(privateReads, []);
      assert.deepEqual(writes, []);
      await noOverflow(page);
    } finally {
      await closeContext(context);
    }
  });
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      passed: results.length,
      pageErrors: errors.length,
      isolated: true,
    }),
  );
} finally {
  try {
    for (const ctx of browser.contexts()) await closeContext(ctx);
  } finally {
    try {
      await browser.close();
    } finally {
      await worker.close();
    }
  }
}
