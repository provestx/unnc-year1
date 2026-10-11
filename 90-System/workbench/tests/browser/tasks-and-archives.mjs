import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { testWorker } from "./fixture.mjs";
import { readCurrentVersion } from "../../build/version-plugin.mjs";
const { chromium } = await import(
    process.env.PLAYWRIGHT_MODULE || "playwright"
  ),
  worker = await testWorker();
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
const errors = [],
  results = [];
const evidence = process.env.BROWSER_EVIDENCE_DIR;
if (evidence) fs.mkdirSync(evidence, { recursive: true });
async function context(role, width = 1280) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 } }),
    page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(10000);
  const login = await page.goto(worker.url);
  assert.equal(login.headers()["x-workbench-version"], readCurrentVersion());
  await page.getByLabel("用户名").fill(role);
  await page.getByLabel("密码").fill("synthetic-" + role + "-only");
  await page.getByRole("button", { name: "进入工作台" }).click();
  await page.waitForSelector(".page-heading");
  return { ctx, page };
}
async function nav(page, name) {
  await page.getByRole("link", { name, exact: true }).first().click();
}
async function check(name, fn) {
  await fn();
  results.push(name);
  console.log("PASS " + name);
}
async function noOverflow(page) {
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
}
try {
  const { ctx, page } = await context("admin");
  await check(
    "任务中心展示未连接事实，新建响应丢失用相同UUID重试只产生一项待同步任务",
    async () => {
      await nav(page, "任务中心");
      await page
        .getByText("持续 Notion 连接尚未配置。", { exact: false })
        .waitFor();
      await page.getByRole("button", { name: "新增任务", exact: true }).click();
      await page
        .getByLabel("任务名称", { exact: true })
        .fill("Synthetic new task");
      await page.getByLabel("任务截止", { exact: true }).fill("2026-10-15");
      let first = true;
      const ids = [];
      await page.route("**/api/local/tasks/operations", async (route) => {
        ids.push(route.request().postDataJSON().opId);
        const response = await route.fetch();
        if (first) {
          first = false;
          await route.abort();
        } else await route.fulfill({ response });
      });
      await page.getByRole("button", { name: "保存并排队" }).click();
      await page.getByRole("button", { name: "重试保存" }).waitFor();
      await page.getByRole("button", { name: "重试保存" }).click();
      await page
        .locator(".task-center-card")
        .filter({ hasText: "Synthetic new task" })
        .waitFor();
      assert.equal(ids.length, 2);
      assert.equal(ids[0], ids[1]);
      assert.equal(
        await page
          .locator(".task-center-card")
          .filter({ hasText: "Synthetic new task" })
          .count(),
        1,
      );
      assert.match(
        await page
          .locator(".task-center-card")
          .filter({ hasText: "Synthetic new task" })
          .innerText(),
        /待同步/,
      );
      await page.unroute("**/api/local/tasks/operations");
    },
  );
  await check("列表、两栏看板、北京时间日历与课程聚合均可访问", async () => {
    await page.getByRole("button", { name: "看板", exact: true }).click();
    assert.equal(await page.locator(".task-board>div").count(), 2);
    await page.getByRole("button", { name: "日历", exact: true }).click();
    await page.locator("input[type=month]").fill("2026-10");
    assert.match(
      await page
        .locator(".calendar-day")
        .filter({ hasText: "Synthetic new task" })
        .innerText(),
      /全天/,
    );
    await noOverflow(page);
    if (evidence)
      await page.screenshot({
        path: path.join(evidence, "tasks-desktop.png"),
        fullPage: true,
      });
    await nav(page, "课程与资料");
    await page.locator(".course-card").first().click();
    await page.getByRole("button", { name: "反馈", exact: true }).click();
    await page
      .getByRole("heading", { name: "课后反馈", exact: true })
      .waitFor();
    await page.getByRole("button", { name: "弱项", exact: true }).click();
    await page
      .getByRole("heading", { name: "弱项与复习", exact: true })
      .waitFor();
    await page.getByRole("button", { name: "练习", exact: true }).click();
    await page
      .getByRole("heading", { name: "最近练习", exact: true })
      .waitFor();
  });
  let sessionId;
  await check(
    "练习归档需确认，回收站保留原答、禁用继续，恢复回历史",
    async () => {
      const saved = await page.evaluate(async () => {
        const d = await (await fetch("/api/local/data")).json(),
          q = d.questions[0];
        const r = await fetch("/api/local/sessions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: "mastery",
            label: "Synthetic archive round",
            items: [
              {
                id: q.id,
                course: q.course,
                week: q.week,
                question: q.question,
                answer: "Synthetic evidence retained",
                state: "answered",
              },
            ],
            index: 1,
            finish: true,
          }),
        });
        return { status: r.status, data: await r.json() };
      });
      assert.equal(saved.status, 200);
      sessionId = saved.data.id;
      await page.getByRole("button", { name: "重新读取网站资料" }).click();
      await nav(page, "练习记录");
      await page.locator(".history-record").first().click();
      await page
        .getByRole("button", { name: "移入回收站", exact: true })
        .click();
      await page
        .getByRole("button", { name: "确认归档", exact: true })
        .waitFor();
      assert.match(
        await page.locator(".history-archive-warning").innerText(),
        /不回滚掌握度或成绩/,
      );
      await page.getByRole("button", { name: "确认归档", exact: true }).click();
      await page.waitForFunction(
        () => !document.querySelector(".history-dialog"),
      );
      await page.getByRole("button", { name: "回收站", exact: true }).click();
      await page.locator(".history-record").first().click();
      await page
        .getByText("Synthetic evidence retained", { exact: true })
        .waitFor();
      assert.ok(
        await page.getByRole("button", { name: "打开本轮操作" }).isDisabled(),
      );
      await page.getByRole("button", { name: "恢复记录", exact: true }).click();
      await page.getByRole("button", { name: "确认恢复", exact: true }).click();
      await page.waitForFunction(
        () => !document.querySelector(".history-dialog"),
      );
      await page.getByRole("button", { name: "练习历史", exact: true }).click();
      await page.locator(".history-record").first().waitFor();
      assert.equal(await page.locator(".history-record").count(), 1);
    },
  );
  await check(
    "升级未完成时禁用回收站和归档，已成功探测的就绪状态可恢复",
    async () => {
      let writes = 0;
      const onRequest = (r) => {
        if (
          r.method() === "POST" &&
          r.url().includes("/api/local/history/archive")
        )
          writes++;
      };
      page.on("request", onRequest);
      await page.route("**/api/local/history/capabilities?*", (route) =>
        route.fulfill({
          json: {
            version: 1,
            state: "migration-required",
            reason: "missing-table",
            checkedAt: new Date().toISOString(),
          },
        }),
      );
      await page.goto(worker.url + "/?view=history");
      await page
        .getByText(
          "回收站尚未完成升级，暂不能归档或恢复。历史记录与学习证据仍保留。",
          { exact: true },
        )
        .waitFor();
      assert.ok(
        await page
          .getByRole("button", { name: "回收站", exact: true })
          .isDisabled(),
      );
      if (evidence)
        await page.screenshot({
          path: path.join(evidence, "history-archive-unavailable.png"),
          fullPage: true,
        });
      await page.locator(".history-record").first().click();
      const archive = page.getByRole("button", {
        name: "移入回收站",
        exact: true,
      });
      assert.ok(await archive.isDisabled());
      await archive.evaluate((b) => b.click());
      assert.equal(
        await page
          .getByRole("button", { name: "确认归档", exact: true })
          .count(),
        0,
      );
      assert.equal(writes, 0);
      await page.getByRole("button", { name: "Close", exact: true }).click();
      // A stale archived detail must also refuse restore while readiness is absent.
      await page.route("**/api/local/history/session?*", async (route) => {
        const response = await route.fetch(),
          json = await response.json();
        json.session.archivedAt = new Date().toISOString();
        await route.fulfill({ json });
      });
      await page.goto(worker.url + "/?view=history");
      await page.locator(".history-record").first().click();
      const restore = page.getByRole("button", {
        name: "恢复记录",
        exact: true,
      });
      await restore.waitFor();
      assert.ok(await restore.isDisabled());
      await restore.evaluate((b) => b.click());
      assert.equal(
        await page
          .getByRole("button", { name: "确认恢复", exact: true })
          .count(),
        0,
      );
      assert.equal(writes, 0);
      await page.getByRole("button", { name: "Close", exact: true }).click();
      await page.unroute("**/api/local/history/session?*");
      await page.unroute("**/api/local/history/capabilities?*");
      await page
        .getByRole("button", { name: "重新检查回收站", exact: true })
        .click();
      await page.waitForFunction(() => {
        const b = [...document.querySelectorAll("button")].find(
          (b) => b.textContent === "回收站",
        );
        return b && !b.disabled;
      });
      page.off("request", onRequest);
    },
  );
  await check(
    "一次能力读取网络失败不误报升级缺失，重试就绪后恢复；未知版本拒绝写入",
    async () => {
      let failed = true;
      await page.route("**/api/local/history/capabilities?*", async (route) => {
        if (failed) {
          failed = false;
          await route.abort();
        } else {
          const response = await route.fetch();
          await route.fulfill({ response });
        }
      });
      await page.goto(worker.url + "/?view=history");
      await page
        .getByText(
          "暂时无法确认回收站是否可用，请重试读取状态。历史记录仍可阅读。",
          { exact: true },
        )
        .waitFor();
      assert.equal(
        await page.getByText("回收站尚未完成升级", { exact: false }).count(),
        0,
      );
      assert.ok(
        await page
          .getByRole("button", { name: "回收站", exact: true })
          .isDisabled(),
      );
      await page.locator(".history-record").first().waitFor();
      assert.equal(await page.locator(".history-record").count(), 1);
      await page
        .getByRole("button", { name: "重新检查回收站", exact: true })
        .click();
      await page.waitForFunction(() => {
        const b = [...document.querySelectorAll("button")].find(
          (b) => b.textContent === "回收站",
        );
        return b && !b.disabled;
      });
      await page.unroute("**/api/local/history/capabilities?*");
      await page.route("**/api/local/history/capabilities?*", (route) =>
        route.fulfill({
          json: {
            version: 2,
            state: "ready",
            checkedAt: new Date().toISOString(),
          },
        }),
      );
      await page.goto(worker.url + "/?view=history");
      await page
        .getByText(
          "暂时无法确认回收站是否可用，请重试读取状态。历史记录仍可阅读。",
          { exact: true },
        )
        .waitFor();
      assert.ok(
        await page
          .getByRole("button", { name: "回收站", exact: true })
          .isDisabled(),
      );
      await page.unroute("**/api/local/history/capabilities?*");
    },
  );
  await ctx.close();
  const mobile = await context("admin", 375);
  await check("375px任务、日历、课程与回收站无横向溢出", async () => {
    await mobile.page.goto(worker.url + "/?view=tasks");
    await mobile.page
      .getByRole("button", { name: "日历", exact: true })
      .click();
    await noOverflow(mobile.page);
    if (evidence)
      await mobile.page.screenshot({
        path: path.join(evidence, "tasks-mobile.png"),
        fullPage: true,
      });
    await mobile.page.goto(worker.url + "/courses?course=CALC&ctab=practice");
    await mobile.page.getByRole("heading", { name: "最近练习" }).waitFor();
    await noOverflow(mobile.page);
    await mobile.page.goto(worker.url + "/?view=history");
    await mobile.page
      .getByRole("button", { name: "回收站", exact: true })
      .waitFor();
    await noOverflow(mobile.page);
  });
  await mobile.ctx.close();
  const preview = await context("preview", 375);
  await check(
    "preview不能新增、同步、读取正文或归档，并且不会发出写请求",
    async () => {
      let writes = 0;
      preview.page.on("request", (r) => {
        if (r.method() === "POST" && r.url().includes("/api/local/")) writes++;
      });
      await preview.page.goto(worker.url + "/?view=tasks");
      await preview.page.getByRole("button", { name: "新增任务" }).waitFor();
      assert.ok(
        await preview.page
          .getByRole("button", { name: "新增任务" })
          .isDisabled(),
      );
      assert.ok(
        await preview.page
          .getByRole("button", { name: "同步待办到 Notion" })
          .isDisabled(),
      );
      assert.equal(
        await preview.page
          .getByRole("button", { name: "详情", exact: true })
          .count(),
        0,
      );
      const r = await preview.page.evaluate(
        async (id) =>
          (await fetch("/api/local/history/session?id=" + id)).status,
        sessionId,
      );
      assert.equal(r, 403);
      assert.equal(writes, 0);
      await noOverflow(preview.page);
    },
  );
  await preview.ctx.close();
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      passed: results.length,
      pageErrors: errors.length,
      isolated: true,
    }),
  );
} finally {
  await browser.close();
  await worker.close();
}
