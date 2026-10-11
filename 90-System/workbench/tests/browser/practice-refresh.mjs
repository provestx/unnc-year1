// Synthetic local Worker/D1 only; grading and import transitions are test replies.
import assert from "node:assert/strict";
import { testWorker } from "./fixture.mjs";
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright"
);
const worker = await testWorker();
const browser = await chromium.launch({
  headless: true,
  executablePath:
    process.env.CHROMIUM_EXECUTABLE ||
    (process.platform === "darwin"
      ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
      : undefined),
});
const results = [],
  errors = [];
async function check(name, run) {
  const ctx = await browser.newContext({
      viewport: { width: 1280, height: 900 },
    }),
    page = await ctx.newPage();
  page.setDefaultTimeout(5000);
  page.on("pageerror", (e) => errors.push(e.message));
  try {
    await run({ ctx, page });
    results.push({ name, passed: true });
    console.log("PASS " + name);
  } catch (e) {
    results.push({ name, passed: false, error: e.message });
    console.log("FAIL " + name + " " + e.message);
  } finally {
    await ctx.close();
  }
}
async function login(page, role = "admin") {
  await page.goto(worker.url);
  await page.getByLabel("用户名").fill(role);
  await page.getByLabel("密码").fill(`synthetic-${role}-only`);
  await page.getByRole("button", { name: "进入工作台" }).click();
  await page.waitForSelector(".page-heading");
}
const saved = (page) =>
  page.waitForFunction(() =>
    document.querySelector(".save-status")?.textContent?.includes("已保存"),
  );
async function begin(page) {
  await page.goto(worker.url + "/?view=practice");
  await page.getByRole("button", { name: "开始掌握检测", exact: true }).click();
}
async function data(ctx) {
  const d = await (
    await ctx.request.get(worker.url + "/api/local/data")
  ).json();
  for (let n = 0; n < d.sessions.length; n++) {
    assert.equal(d.sessions[n].summaryOnly, true);
    d.sessions[n] = (
      await (
        await ctx.request.get(
          worker.url + "/api/local/history/session?id=" + d.sessions[n].id,
        )
      ).json()
    ).session;
  }
  return d;
}
async function refresh(page) {
  await Promise.all([
    page.waitForResponse(
      (r) => new URL(r.url()).pathname === "/api/local/data",
    ),
    page.getByRole("button", { name: "重新读取网站资料" }).click(),
  ]);
  await page.waitForFunction(
    () =>
      !document.querySelector('button[aria-label="重新读取网站资料"]').disabled,
  );
}
try {
  await check(
    "点击当前草稿保留900ms防抖期新输入并照常自动保存",
    async ({ ctx, page }) => {
      await login(page);
      await begin(page);
      await page.getByLabel("我的回答").fill("Saved baseline");
      await saved(page);
      await page.clock.install();
      await page.clock.pauseAt(new Date());
      await page.getByLabel("我的回答").fill("Typed inside debounce");
      await page.locator(".saved-session").first().click();
      assert.equal(
        await page.getByLabel("我的回答").inputValue(),
        "Typed inside debounce",
      );
      await page.clock.runFor(1000);
      await saved(page);
      assert.equal(
        (await data(ctx)).sessions[0].items[0].answer,
        "Typed inside debounce",
      );
    },
  );
  await check(
    "保存失败后点击当前草稿保留输入和失败状态，重试保存成功",
    async ({ ctx, page }) => {
      await login(page);
      await begin(page);
      await page.getByLabel("我的回答").fill("Saved before failure");
      await saved(page);
      let fail = true;
      await page.route("**/api/local/sessions", (route) =>
        fail
          ? ((fail = false),
            route.fulfill({
              status: 503,
              json: { error: "Synthetic save failed" },
            }))
          : route.continue(),
      );
      await page.getByLabel("我的回答").fill("Unsaved after failure");
      await page.getByText("保存失败：Synthetic save failed").waitFor();
      await page.locator(".saved-session").first().click();
      assert.equal(
        await page.getByLabel("我的回答").inputValue(),
        "Unsaved after failure",
      );
      assert.ok(
        (await page.locator(".save-status").innerText()).includes(
          "Synthetic save failed",
        ),
      );
      await page.getByRole("button", { name: "重试保存" }).click();
      await saved(page);
      assert.equal(
        (await data(ctx)).sessions[0].items[0].answer,
        "Unsaved after failure",
      );
    },
  );
  await check(
    "同页等待入账后报告和右侧记录收敛，刷新及重复读取不回退",
    async ({ page }) => {
      await login(page);
      await begin(page);
      await page.clock.install();
      let review = null,
        run = null,
        stale = false,
        reads = 0;
      const startedAt = new Date().toISOString(),
        gradedAt = new Date(Date.parse(startedAt) + 1000).toISOString(),
        importedAt = new Date(Date.parse(startedAt) + 2000).toISOString();
      const initial = {
        status: "graded",
        startedAt,
        gradedAt,
        importedAt: null,
        model: "synthetic-only",
        error: null,
        items: [
          {
            id: "CALC-W03-RQ01",
            verdict: "正确",
            keyPoints: ["Synthetic original review"],
            masteryBefore: "未作答",
            mastery: "掌握",
            next: "2026-10-17",
          },
        ],
      };
      await page.route("**/api/local/sessions/grade", (route) => {
        review = initial;
        return route.fulfill({ json: review });
      });
      await page.route("**/api/local/history/session?*", async (route) => {
        const response = await route.fetch(),
          d = await response.json();
        if (d.session?.status === "awaiting-review")
          d.session.review = stale ? initial : review;
        await route.fulfill({ json: d });
      });
      await page.route("**/api/local/data", async (route) => {
        const response = await route.fetch(),
          d = await response.json();
        reads++;
        d.sessions = d.sessions.map((s) =>
          s.status === "awaiting-review"
            ? { ...s, review: stale ? initial : review }
            : s,
        );
        if (run) d.cloudSync = run;
        await route.fulfill({ json: d });
      });
      await page.getByLabel("我的回答").fill("Synthetic finished answer");
      await page.getByRole("button", { name: "结束本轮", exact: true }).click();
      await page
        .locator(".practice-aside .saved-session")
        .filter({ hasText: "已批改 · 待写入记录" })
        .first()
        .waitFor();
      run = { firedAt: startedAt, url: null, finishedAt: null };
      await refresh(page);
      await page.getByText("学习助手同步中", { exact: true }).waitFor();
      review = {
        ...initial,
        importedAt,
        items: [
          { ...initial.items[0], keyPoints: ["Synthetic corrected review"] },
        ],
      };
      run = { ...run, finishedAt: importedAt };
      await page.clock.runFor(15100);
      await page
        .getByText("已写入学习记录和 Notion。", { exact: false })
        .waitFor();
      await page
        .getByText("Synthetic corrected review", { exact: true })
        .waitFor();
      assert.equal(
        await page
          .getByRole("button", { name: "立即入账", exact: true })
          .count(),
        0,
      );
      assert.ok(
        await page
          .locator(".practice-aside .saved-session")
          .filter({ hasText: "已批改 · 已写入记录" })
          .count(),
      );
      const readsAfter = reads;
      await page.clock.runFor(30000);
      assert.equal(reads, readsAfter);
      for (let n = 0; n < 2; n++) {
        await refresh(page);
        await page
          .getByText("已写入学习记录和 Notion。", { exact: false })
          .waitFor();
      }
      stale = true;
      await refresh(page);
      await page
        .getByText("已写入学习记录和 Notion。", { exact: false })
        .waitFor();
      await page
        .getByText("Synthetic corrected review", { exact: true })
        .waitFor();
      stale = false;
      assert.equal(
        await page
          .locator(".practice-aside .saved-session")
          .filter({ hasText: "已批改 · 已写入记录" })
          .count(),
        1,
      );
      await page.reload();
      await page
        .locator(".practice-aside .saved-session")
        .filter({ hasText: "已批改 · 已写入记录" })
        .first()
        .click();
      await page
        .getByText("Synthetic corrected review", { exact: true })
        .waitFor();
    },
  );
  await check(
    "刷新服务端状态时保留正在编辑的草稿，重复读取不丢输入",
    async ({ page }) => {
      await login(page);
      await begin(page);
      await page.getByLabel("我的回答").fill("Local saved draft");
      await saved(page);
      await page.clock.install();
      await page.clock.pauseAt(new Date());
      await page.getByLabel("我的回答").fill("Local unsaved draft");
      await page.route("**/api/local/data", async (route) => {
        const response = await route.fetch(),
          d = await response.json();
        d.sessions = d.sessions.map((s) =>
          s.status === "draft"
            ? {
                ...s,
                items: s.items.map((i) => ({
                  ...i,
                  answer: "Different server draft",
                })),
              }
            : s,
        );
        await route.fulfill({ json: d });
      });
      for (let n = 0; n < 2; n++) {
        await refresh(page);
        assert.equal(
          await page.getByLabel("我的回答").inputValue(),
          "Local unsaved draft",
        );
      }
      page.once("dialog", (d) => d.dismiss());
      await page.getByRole("link", { name: "课程与资料", exact: true }).click();
      assert.equal(
        await page.getByLabel("我的回答").inputValue(),
        "Local unsaved draft",
      );
      assert.ok(new URL(page.url()).pathname.startsWith("/practice/"));
    },
  );
  await check(
    "375px preview点击当前内存草稿保留输入，刷新清空且无持久化",
    async ({ ctx, page }) => {
      await page.setViewportSize({ width: 375, height: 812 });
      await login(page, "preview");
      await begin(page);
      const writes = [];
      page.on("request", (r) => {
        if (r.method() !== "GET") writes.push(r.url());
      });
      await page.getByLabel("我的回答").fill("Preview saved memory");
      await page.getByRole("button", { name: "保存草稿", exact: true }).click();
      await page.getByLabel("我的回答").fill("Preview unsaved memory");
      await page.locator(".saved-session").first().click();
      assert.equal(
        await page.getByLabel("我的回答").inputValue(),
        "Preview unsaved memory",
      );
      await page.waitForTimeout(1100);
      assert.deepEqual(writes, []);
      assert.deepEqual(
        await page.evaluate(() => Object.keys(localStorage)),
        [],
      );
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
        true,
      );
      page.once("dialog", (d) => d.accept());
      await page.reload();
      await page.waitForSelector(".page-heading");
      assert.equal(await page.locator(".saved-session").count(), 0);
      assert.deepEqual(writes, []);
      assert.equal(
        (
          await ctx.request.post(worker.url + "/api/local/sessions", {
            data: { role: "admin", owner: "personal", items: [] },
          })
        ).status(),
        403,
      );
    },
  );
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify(
      {
        checks: results.length,
        passed: results.filter((r) => r.passed).length,
        pageErrors: errors.length,
        results,
      },
      null,
      2,
    ),
  );
  if (results.some((r) => !r.passed)) process.exitCode = 1;
} finally {
  await browser.close();
  await worker.close();
}
