import { navigateWorkbench } from "./navigation-helpers.mjs";
// Real configured native Worker/D1/R2 plus isolated legacy-admin regression.
// Model HTTP and legacy grading/import transitions are controlled test replies.
import assert from "node:assert/strict";
import { testWorker } from "./fixture.mjs";
import { startNativeFixture } from "./native-fixture.mjs";
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright"
);
const worker = await testWorker();
const native = await startNativeFixture();
const browser = await chromium.launch({
  headless: true,
  executablePath:
    process.env.CHROMIUM_EXECUTABLE ||
    (process.platform === "darwin"
      ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
      : undefined),
});
const results = [],
  errors = [],
  externalRequests = [],
  syncRequests = [],
  authenticatedCookies = new Map();
async function check(name, run) {
  const ctx = await browser.newContext({
      viewport: { width: 1280, height: 900 },
    }),
    page = await ctx.newPage();
  page.setDefaultTimeout(5000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (request) => {
    const pathname = new URL(request.url()).pathname;
    if (
      request.method() === "POST" &&
      ["/api/local/sync", "/api/local/sessions/import"].includes(pathname)
    )
      syncRequests.push(pathname);
  });
  await ctx.route("**/*", (route) => {
    if (
      [worker.url, native.url].some(
        (url) => new URL(route.request().url()).origin === new URL(url).origin,
      )
    )
      return route.continue();
    externalRequests.push(new URL(route.request().url()).origin);
    return route.abort();
  });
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
  const ctx = page.context(),
    cookies = authenticatedCookies.get(role);
  if (cookies) {
    await ctx.addCookies(cookies);
    const response = await ctx.request.get(worker.url + "/auth/me");
    assert.equal(response.status(), 200);
    assert.equal((await response.json()).account.role, role);
    await page.goto(worker.url);
  } else {
    await page.goto(worker.url + "/auth/login");
    await page.getByLabel("用户名").fill(role);
    await page.getByLabel("密码").fill(`synthetic-${role}-only`);
    await page.getByRole("button", { name: "进入工作台" }).click();
    await page.waitForSelector(".page-heading");
    const response = await ctx.request.get(worker.url + "/auth/me");
    assert.equal(response.status(), 200);
    assert.equal((await response.json()).account.role, role);
    authenticatedCookies.set(role, await ctx.cookies(worker.url));
  }
  await page.waitForSelector(".page-heading");
}
function dialogsFor(page, accept = false) {
  const events = [];
  page.on("dialog", async (dialog) => {
    events.push({ type: dialog.type(), message: dialog.message() });
    await (accept ? dialog.accept() : dialog.dismiss());
  });
  return { events, decide: (value) => (accept = value) };
}
async function nav(page, name) {
  const sidebar = page.locator('[aria-label="主要导航"]');
  if (name === "练习记录") {
    const history = page
      .locator(".page-heading")
      .getByRole("button", { name, exact: true });
    if (!(await history.isVisible())) await nav(page, "回忆练习");
    return history.click();
  }
  if (name === "回忆练习" || name === "精细追问") {
    const child = sidebar
      .locator(".practice-sub-menu")
      .getByRole("link", { name, exact: true });
    if (!(await child.isVisible()))
      await sidebar
        .getByRole("link", { name: "回忆练习", exact: true })
        .first()
        .click();
    return child.click();
  }
  return navigateWorkbench(page, name);
}
const documentProtected = (page) =>
  page.evaluate(() => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
const saved = (page) =>
  page.waitForFunction(() =>
    document.querySelector(".save-status")?.textContent?.includes("已保存"),
  );
async function begin(page) {
  await page.goto(worker.url + "/?view=practice");
  await page.getByRole("button", { name: "开始回忆练习", exact: true }).click();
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
      const { events } = dialogsFor(page);
      await page.getByLabel("我的回答").fill("Saved baseline");
      await saved(page);
      await page.clock.install();
      await page.clock.pauseAt(new Date());
      await page.getByLabel("我的回答").fill("Typed inside debounce");
      await page.locator(".saved-session").first().click();
      assert.equal(events.length, 0);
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
      const { events } = dialogsFor(page);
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
      assert.equal(events.length, 0);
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
    "无手动入账入口，后台入账后报告和右侧记录收敛且重复读取不回退",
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
      for (const name of ["云端同步", "重试云端同步", "立即入账"])
        assert.equal(
          await page.getByRole("button", { name, exact: true }).count(),
          0,
        );
      assert.deepEqual(syncRequests, []);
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
      const { events } = dialogsFor(page);
      await nav(page, "任务中心");
      assert.equal(events.length, 1);
      assert.equal(
        await page.getByLabel("我的回答").inputValue(),
        "Local unsaved draft",
      );
      assert.ok(new URL(page.url()).pathname.startsWith("/practice/"));
    },
  );
  await check(
    "保存成功后同页与跨页导航零确认，返回练习仍显示已保存答案",
    async ({ page }) => {
      await login(page);
      await begin(page);
      const { events } = dialogsFor(page);
      await page
        .getByLabel("我的回答")
        .fill("Synthetic saved navigation answer");
      await saved(page);
      assert.equal(await documentProtected(page), false);
      for (const label of [
        "回忆练习",
        "课程与资料",
        "任务中心",
        "练习记录",
        "回忆练习",
      ])
        await nav(page, label);
      assert.equal(events.length, 0);
      assert.equal(
        await page.getByLabel("我的回答").inputValue(),
        "Synthetic saved navigation answer",
      );
    },
  );
  await check(
    "已提交和只读读取不误拦导航，读取期间不能生成新小问",
    async ({ page }) => {
      let splitPosts = 0;
      await page.route("**/api/local/data", async (route) => {
        const response = await route.fetch(),
          d = await response.json();
        d.questions = d.questions.map((question, index) => ({
          ...question,
          mastery: index === 0 ? "模糊" : "未作答",
          drillQuestions: [],
          revisedQuestion: index === 0 ? "Synthetic unsplit question" : null,
          drillEvidence:
            index === 0
              ? {
                  verdict: "部分正确",
                  gaps: "Synthetic missing concept",
                  basis: "Synthetic grader fixture only",
                }
              : null,
        }));
        await route.fulfill({ response, json: d });
      });
      await page.route("**/api/local/questions/split", (route) => {
        assert.equal(route.request().method(), "POST");
        splitPosts++;
        return route.fulfill({ json: { ok: true } });
      });
      await login(page);
      await begin(page);
      const { events } = dialogsFor(page);
      let releaseGrade, gradeStarted;
      const started = new Promise((resolve) => (gradeStarted = resolve)),
        gradeGate = new Promise((resolve) => (releaseGrade = resolve));
      await page.route("**/api/local/sessions/grade", async (route) => {
        gradeStarted();
        await gradeGate;
        await route.fulfill({
          status: 503,
          json: { error: "Synthetic pending grader only" },
        });
      });
      try {
        await page.getByLabel("我的回答").fill("Synthetic submitted answer");
        await page
          .getByRole("button", { name: "结束本轮", exact: true })
          .click();
        await Promise.race([
          started,
          page.waitForTimeout(8000).then(() => {
            throw new Error("The synthetic grading request did not start");
          }),
        ]);
        assert.equal(await documentProtected(page), false);
        await nav(page, "课程与资料");
        await nav(page, "任务中心");
        await nav(page, "回忆练习");
        assert.equal(events.length, 0);
      } finally {
        releaseGrade();
      }
      await page
        .getByText("Synthetic pending grader only", { exact: false })
        .first()
        .waitFor();
      await nav(page, "精细追问");
      const generate = page.getByRole("button", {
        name: /^(生成精细小问|重试生成小问)$/,
      });
      await generate.waitFor();
      assert.equal(await generate.isEnabled(), true);
      assert.equal(splitPosts, 0);
      let releaseRead, readStarted, readFinished;
      const reading = new Promise((resolve) => (readStarted = resolve)),
        readGate = new Promise((resolve) => (releaseRead = resolve)),
        readDone = new Promise((resolve) => (readFinished = resolve));
      await page.route("**/api/local/history/session?*", async (route) => {
        const response = await route.fetch();
        readStarted();
        await readGate;
        await route.fulfill({ response });
        readFinished();
      });
      try {
        await page.locator(".practice-aside .saved-session").first().click();
        await Promise.race([
          reading,
          page.waitForTimeout(8000).then(() => {
            throw new Error(
              "The synthetic read-only session request did not start",
            );
          }),
        ]);
        await page.getByText("正在读取完整练习…", { exact: false }).waitFor();
        assert.equal(await generate.isDisabled(), true);
        await generate.evaluate((button) => button.click());
        await page.waitForTimeout(100);
        assert.equal(splitPosts, 0);
        assert.equal(await documentProtected(page), false);
        await nav(page, "课程与资料");
        await nav(page, "练习记录");
        await nav(page, "精细追问");
        await page.getByText("正在读取完整练习…", { exact: false }).waitFor();
        assert.equal(await generate.isDisabled(), true);
        assert.equal(events.length, 0);
      } finally {
        releaseRead();
        await Promise.race([readDone, page.waitForTimeout(8000)]);
      }
      await page
        .getByText("正在读取完整练习…", { exact: false })
        .waitFor({ state: "hidden" });
      await nav(page, "精细追问");
      await generate.waitFor();
      assert.equal(await generate.isEnabled(), true);
      await Promise.all([
        page.waitForResponse(
          (response) => new URL(response.url()).pathname === "/api/local/data",
        ),
        generate.click(),
      ]);
      await page.waitForFunction(
        () => !document.querySelector(".drill-unresolved button")?.disabled,
      );
      assert.equal(splitPosts, 1);
      assert.equal(events.length, 0);
    },
  );
  await check(
    "更换另一轮真正未保存答案只确认一次，取消保持答案和轮次",
    async ({ ctx, page }) => {
      await login(page);
      await begin(page);
      await page.getByLabel("我的回答").fill("Synthetic round A saved");
      await saved(page);
      await begin(page);
      await page.getByLabel("我的回答").fill("Synthetic round B saved");
      await saved(page);
      const rounds = (await data(ctx)).sessions.filter(
          (s) => s.mode === "recall" && s.status === "draft",
        ),
        second = rounds.find(
          (s) => s.items[0].answer === "Synthetic round B saved",
        ),
        first = rounds.find(
          (s) => s.items[0].answer === "Synthetic round A saved",
        );
      assert.ok(first && second && first.id !== second.id);
      await page.route("**/api/local/sessions", (route) =>
        route.fulfill({
          status: 503,
          json: { error: "Synthetic round B failed" },
        }),
      );
      await page.getByLabel("我的回答").fill("Synthetic round B unsaved");
      await page.getByText("保存失败：Synthetic round B failed").waitFor();
      const { events, decide } = dialogsFor(page),
        target = page.locator(".practice-aside .saved-session").nth(1),
        reads = [];
      page.on("request", (request) => {
        const url = new URL(request.url());
        if (url.pathname === "/api/local/history/session")
          reads.push(url.searchParams.get("id"));
      });
      await target.click();
      assert.equal(events.length, 1);
      assert.deepEqual(reads, []);
      assert.equal(
        await page.getByLabel("我的回答").inputValue(),
        "Synthetic round B unsaved",
      );
      decide(true);
      await target.click();
      assert.equal(events.length, 1);
      assert.deepEqual(reads, []);
      assert.equal(
        await page.getByLabel("我的回答").inputValue(),
        "Synthetic round B unsaved",
      );
      await page
        .getByRole("alert")
        .filter({ hasText: "已保留当前回答" })
        .waitFor();
      await page
        .getByLabel("我的回答")
        .fill("Synthetic round B new unsaved revision");
      await page.getByText("保存失败：Synthetic round B failed").waitFor();
      await target.click();
      assert.equal(events.length, 2);
      await page.getByLabel("我的回答").waitFor();
      await page.waitForFunction(
        () =>
          document.querySelector('textarea[id^="recall-answer-"]')?.value ===
          "Synthetic round A saved",
      );
      assert.deepEqual(reads, [first.id]);
      await page.waitForTimeout(100);
      assert.equal(events.length, 2);
    },
  );
  await check(
    "普通账号逐题导航保留各题草稿，自动保存后均可读回且互不覆盖",
    async ({ ctx, page }) => {
      await native.login(page);
      const source = await native.seedLearning(ctx);
      const panel = await native.openLearning(page, source);
      const { events } = dialogsFor(page);
      const inputs = panel.locator("textarea");
      assert.ok((await inputs.count()) >= 2);
      await page.clock.install();
      await page.clock.pauseAt(new Date());
      await inputs.nth(0).fill("Native first question retained draft");
      await panel
        .getByRole("button", { name: "第 2 题，未填写", exact: true })
        .click();
      assert.equal(
        await inputs.nth(0).inputValue(),
        "Native first question retained draft",
      );
      assert.equal(await inputs.nth(1).inputValue(), "");
      assert.equal(await documentProtected(page), true);
      await inputs.nth(1).fill("Native second question saved answer");
      await panel
        .getByRole("button", { name: "第 1 题，已填写", exact: true })
        .click();
      assert.equal(
        events.length,
        0,
        "Question navigation preserves both editors rather than replacing a draft",
      );
      assert.equal(
        await inputs.nth(0).inputValue(),
        "Native first question retained draft",
      );
      assert.equal(
        await inputs.nth(1).inputValue(),
        "Native second question saved answer",
      );
      await page.clock.runFor(850);
      await panel
        .locator('.recall-question-save-state[data-confirmed="true"]')
        .nth(0)
        .waitFor();
      await page.clock.runFor(850);
      await panel
        .locator('.recall-question-save-state[data-confirmed="true"]')
        .nth(1)
        .waitFor();
      const history = await native.api(ctx, "/api/local/v2/learning/history");
      assert.equal(history.status(), 200);
      const sessionId = (await history.json()).history[0].sessionId;
      const response = await native.api(
        ctx,
        "/api/local/v2/learning/session?sessionId=" + sessionId,
      );
      assert.equal(response.status(), 200);
      const stored = (await response.json()).session;
      assert.equal(
        stored.answers.find(
          (answer) =>
            answer.questionId === stored.source.questions[0].questionId,
        ).text,
        "Native first question retained draft",
      );
      assert.equal(
        stored.answers.find(
          (answer) =>
            answer.questionId === stored.source.questions[1].questionId,
        ).text,
        "Native second question saved answer",
      );
      assert.equal(await documentProtected(page), false);
      const cache = await page.evaluate(() => Object.entries(localStorage));
      assert.ok(
        cache.every(([key]) =>
          key.startsWith(
            `unnc:device-result:v2:${native.users.native_alice.id}:`,
          ),
        ),
      );
      assert.ok(
        !JSON.stringify(cache).includes("Native first question retained draft"),
      );
      assert.ok(
        !JSON.stringify(cache).includes("Native second question saved answer"),
      );
    },
  );
  await check(
    "静默503、网络失败和超时仅退避一次，同账号复核保留原作答DOM和离开确认",
    async ({ page }) => {
      await login(page);
      await begin(page);
      await page.route("**/api/local/sessions", (route) =>
        route.fulfill({
          status: 503,
          json: { error: "Synthetic recovery draft failure" },
        }),
      );
      const input = page.getByLabel("我的回答");
      let value = "Synthetic same-account retained answer";
      await input.fill(value);
      await page
        .getByText("保存失败：Synthetic recovery draft failure")
        .waitFor();
      const original = await input.elementHandle();
      const { events } = dialogsFor(page);
      const preserved = async () => {
        assert.equal(
          await original.evaluate(
            (element) =>
              element ===
              document.querySelector('textarea[id^="recall-answer-"]'),
          ),
          true,
        );
        assert.equal(await input.inputValue(), value);
        assert.equal(await input.isVisible(), true);
        assert.equal(await input.isEnabled(), true);
        assert.equal(
          await page.locator("#workbench-session-validation").count(),
          0,
        );
        assert.equal(
          await page
            .getByRole("heading", { name: "无法确认当前账号", exact: true })
            .count(),
          0,
        );
        assert.equal(
          await page.evaluate(
            () =>
              document.documentElement.hasAttribute(
                "data-workbench-revalidating",
              ) ||
              document.documentElement.hasAttribute(
                "data-workbench-session-hidden",
              ),
          ),
          false,
        );
        await input.click();
        assert.equal(
          await input.evaluate((element) => element === document.activeElement),
          true,
        );
        assert.equal(await documentProtected(page), true);
        assert.equal(events.length, 0);
      };
      for (const mode of ["503", "network", "timeout"]) {
        let calls = 0;
        await page.route("**/auth/me", (route) => {
          calls++;
          if (mode === "503")
            return route.fulfill({
              status: 503,
              json: { error: "Synthetic session temporarily unavailable" },
            });
          if (mode === "network") return route.abort("failed");
          // Keep the real fetch pending so its unchanged 15-second deadline aborts it.
        });
        if (mode === "timeout") {
          await page.clock.install({ time: new Date(Date.now() + 300_000) });
          await page.clock.pauseAt(new Date(Date.now() + 361_000));
          const first = page.waitForRequest(
            (request) => new URL(request.url()).pathname === "/auth/me",
          );
          await page.evaluate(() => window.dispatchEvent(new Event("focus")));
          await first;
          const firstAbort = page.waitForEvent("requestfailed", {
            predicate: (request) =>
              new URL(request.url()).pathname === "/auth/me",
          });
          await page.clock.runFor(15_000);
          await firstAbort;
          await preserved();
          const retry = page.waitForRequest(
            (request) => new URL(request.url()).pathname === "/auth/me",
          );
          await page.clock.runFor(1000);
          await retry;
          const secondAbort = page.waitForEvent("requestfailed", {
            predicate: (request) =>
              new URL(request.url()).pathname === "/auth/me",
          });
          await page.clock.runFor(15_000);
          await secondAbort;
          await page.clock.runFor(5000);
        } else {
          await page.clock.setFixedTime(
            new Date(Date.now() + (mode === "503" ? 61_000 : 181_000)),
          );
          const retry =
            mode === "503"
              ? page.waitForResponse(
                  (response) =>
                    new URL(response.url()).pathname === "/auth/me" &&
                    response.status() === 503 &&
                    calls === 2,
                )
              : page.waitForEvent("requestfailed", {
                  predicate: (request) =>
                    new URL(request.url()).pathname === "/auth/me" &&
                    calls === 2,
                });
          await page.evaluate(() => window.dispatchEvent(new Event("focus")));
          await retry;
          // More than another backoff interval must not start a third request.
          await page.waitForTimeout(1200);
        }
        assert.equal(
          calls,
          2,
          mode + " must make only the focus request and one delayed retry",
        );
        await preserved();
        value += " " + mode;
        await input.fill(value);
        await page.unroute("**/auth/me");
      }
      // A subsequent eligible focus reads the genuine same-account session.
      const recovered = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/auth/me" &&
          response.status() === 200,
      );
      await page.clock.runFor(61_000);
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      const response = await recovered;
      assert.equal((await response.json()).account.role, "admin");
      await preserved();
      await nav(page, "任务中心");
      assert.equal(events.length, 1);
      assert.ok(new URL(page.url()).pathname.startsWith("/practice/"));
      assert.equal(await input.inputValue(), value);
      // Genuine identity rejection/change remains covered by session-revalidation.mjs.
    },
  );
  await check(
    "375px普通账号自动保存可刷新恢复，保存失败的草稿仍受保护且不覆盖已保存答案",
    async ({ ctx, page }) => {
      let phase = "viewport";
      try {
        await page.setViewportSize({ width: 375, height: 812 });
        phase = "login";
        await native.login(page);
        phase = "seed-source";
        const source = await native.seedLearning(ctx);
        phase = "open-focused";
        let panel = await native.openLearning(page, source);
        const { events, decide } = dialogsFor(page);
        const input = panel.getByLabel("第 1 题作答", { exact: true });
        phase = "first-autosave";
        await input.fill("Native mobile saved answer");
        await panel
          .locator('.recall-question-save-state[data-confirmed="true"]')
          .first()
          .waitFor();
        const answerAttempts = [];
        await page.route("**/api/local/v2/learning/answer", (route) => {
          answerAttempts.push(route.request().postDataJSON());
          return route.fulfill({
            status: 503,
            json: { error: "Synthetic unconfirmed mobile answer" },
          });
        });
        phase = "lost-save-response";
        await input.fill("Native mobile unsaved answer");
        await panel
          .getByRole("button", { name: "确认上次保存结果", exact: true })
          .waitFor();
        phase = "verify-retained-draft";
        assert.equal(await input.inputValue(), "Native mobile unsaved answer");
        const back = panel.getByRole("button", {
          name: "返回回忆练习",
          exact: true,
        });
        assert.equal(await back.isDisabled(), true);
        assert.equal(events.length, 0);
        assert.equal(answerAttempts.length, 1);
        assert.equal(await documentProtected(page), true);
        assert.equal(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
          true,
        );
        const cache = await page.evaluate(() => Object.entries(localStorage));
        assert.ok(
          cache.every(([key]) =>
            key.startsWith(
              `unnc:device-result:v2:${native.users.native_alice.id}:`,
            ),
          ),
        );
        assert.ok(
          !JSON.stringify(cache).includes("Native mobile saved answer"),
        );
        assert.ok(
          !JSON.stringify(cache).includes("Native mobile unsaved answer"),
        );
        await page.unroute("**/api/local/v2/learning/answer");
        decide(true);
        phase = "reload-discard-explicitly-accepted";
        await page.reload();
        phase = "open-history";
        panel = await native.openLearning(page, source, { start: false });
        await panel
          .getByRole("button", { name: "继续作答", exact: true })
          .first()
          .click();
        const dialog = page.getByRole("dialog");
        await dialog
          .getByText("Native mobile saved answer", { exact: true })
          .waitFor();
        phase = "continue-confirmed-answer";
        await dialog
          .getByRole("button", { name: "继续答题", exact: true })
          .click();
        const restored = page.getByRole("region", {
          name: "回忆练习作答页",
          exact: true,
        });
        assert.equal(
          await restored
            .getByLabel("第 1 题作答", { exact: true })
            .inputValue(),
          "Native mobile saved answer",
        );
        assert.equal(await documentProtected(page), false);
        phase = "deny-client-claimed-legacy-write";
        assert.equal(
          (
            await native.api(ctx, "/api/local/sessions", {
              role: "admin",
              owner: "personal",
              items: [],
            })
          ).status(),
          403,
        );
      } catch (error) {
        // Only fixed synthetic phases and transport categories, never headers,
        // request payloads, response bodies or account credentials.
        console.log(
          JSON.stringify({
            event: "synthetic-browser-phase-failure",
            scenario: "mobile-autosave",
            phase,
            code:
              /ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND/.exec(
                error.message,
              )?.[0] ?? "ASSERTION_OR_UI",
          }),
        );
        throw error;
      }
    },
  );
  await check(
    "已删除preview凭据在真实configured登录被拒绝，不能获得私人学习树",
    async ({ ctx, page }) => {
      await page.goto(native.url + "/auth/login");
      await page.getByLabel("用户名", { exact: true }).fill("preview");
      await page
        .getByLabel("密码", { exact: true })
        .fill("synthetic-preview-only");
      const rejected = page.waitForResponse(
        (r) =>
          new URL(r.url()).pathname === "/auth/login" &&
          r.request().method() === "POST",
      );
      await page
        .getByRole("button", { name: "进入工作台", exact: true })
        .click();
      assert.equal((await rejected).status(), 401);
      assert.equal(
        (await ctx.request.get(native.url + "/auth/me")).status(),
        401,
      );
      assert.equal(
        (
          await ctx.request.get(native.url + "/api/local/v2/learning/history")
        ).status(),
        401,
      );
      assert.equal(await page.locator(".private-learning-panel").count(), 0);
    },
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(externalRequests, []);
  assert.deepEqual(syncRequests, []);
  console.log(
    JSON.stringify(
      {
        checks: results.length,
        passed: results.filter((r) => r.passed).length,
        pageErrors: errors.length,
        externalRequests: externalRequests.length,
        syncRequests: syncRequests.length,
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
  await native.close();
}
