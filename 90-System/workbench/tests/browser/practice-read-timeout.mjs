import { navigateWorkbench } from "./navigation-helpers.mjs";
// Built local Worker/D1 and synthetic accounts only. No real account or service.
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
  errors = [],
  externalRequests = [];
let authenticatedCookies;
const timeoutText = "完整练习读取超时，已保留当前回答。请重新读取练习。";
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
const answer = (page) => page.getByLabel("我的回答");
const loading = (page) => page.getByText("正在读取完整练习…", { exact: false });
const retry = (page) =>
  page.getByRole("button", { name: "重新读取练习", exact: true });
const saved = (page) =>
  page.waitForFunction(() =>
    document.querySelector(".save-status")?.textContent?.includes("已保存"),
  );
const protectedDocument = (page) =>
  page.evaluate(() => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
function dialogsFor(page, accept = false) {
  const events = [];
  page.on("dialog", async (dialog) => {
    events.push({ type: dialog.type(), message: dialog.message() });
    await (accept ? dialog.accept() : dialog.dismiss());
  });
  return { events, decide: (value) => (accept = value) };
}
async function bounded(promise, message) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), 8000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
async function check(name, run) {
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 900 },
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => errors.push(error.message));
  await ctx.route("**/*", (route) => {
    const origin = new URL(route.request().url()).origin;
    if (origin === new URL(worker.url).origin) return route.continue();
    externalRequests.push(origin);
    return route.abort();
  });
  try {
    await run({ ctx, page });
    results.push({ name, passed: true });
    console.log("PASS " + name);
  } catch (error) {
    results.push({ name, passed: false, error: error.message });
    console.log("FAIL " + name + " " + error.message);
  } finally {
    await ctx.close();
  }
}
async function login(page) {
  const ctx = page.context();
  if (authenticatedCookies) {
    await ctx.addCookies(authenticatedCookies);
    const me = await ctx.request.get(worker.url + "/auth/me");
    assert.equal(me.status(), 200);
    assert.equal((await me.json()).account.role, "admin");
    await page.goto(worker.url);
  } else {
    await page.goto(worker.url + "/auth/login");
    await page.getByLabel("用户名").fill("admin");
    await page.getByLabel("密码").fill("synthetic-admin-only");
    await page.getByRole("button", { name: "进入工作台" }).click();
    await page.waitForSelector(".page-heading");
    const me = await ctx.request.get(worker.url + "/auth/me");
    assert.equal(me.status(), 200);
    assert.equal((await me.json()).account.role, "admin");
    authenticatedCookies = await ctx.cookies(worker.url);
  }
  await page.waitForSelector(".page-heading");
}
async function data(ctx) {
  const response = await ctx.request.get(worker.url + "/api/local/data");
  assert.equal(response.status(), 200);
  return response.json();
}
async function seed({ ctx, page }, prefix, extra = false) {
  await login(page);
  const rounds = [];
  for (const label of extra ? ["old", "next", "current"] : ["old", "current"]) {
    await page.goto(worker.url + "/practice/recall");
    await page
      .getByRole("button", { name: "开始回忆练习", exact: true })
      .click();
    const value = `Synthetic ${prefix} ${label} saved answer`;
    await answer(page).fill(value);
    await saved(page);
    const latest = (await data(ctx)).sessions[0];
    assert.ok(latest?.id);
    rounds.push({ id: latest.id, value });
  }
  assert.equal(new Set(rounds.map((round) => round.id)).size, rounds.length);
  return {
    old: rounds[0],
    next: extra ? rounds[1] : null,
    current: rounds.at(-1),
  };
}
async function card(page, ctx, id) {
  const drafts = (await data(ctx)).sessions
    .filter((session) => session.status === "draft")
    .sort((left, right) =>
      (right.updatedAt || "").localeCompare(left.updatedAt || ""),
    );
  const index = drafts.findIndex((session) => session.id === id);
  assert.ok(index >= 0);
  return page.locator(".practice-aside .saved-session").nth(index);
}
async function pause(page) {
  await page.clock.install();
  await page.clock.pauseAt(new Date());
}
async function hangHeaders(page, id) {
  let release, notify;
  const gate = new Promise((resolve) => (release = resolve));
  const started = new Promise((resolve) => (notify = resolve));
  const handler = async (route) => {
    if (new URL(route.request().url()).searchParams.get("id") !== id)
      return route.continue();
    const response = await route.fetch();
    notify();
    await gate;
    try {
      await route.fulfill({ response });
    } catch (error) {
      if (
        !/closed|aborted|cancelled|already handled|Invalid InterceptionId/i.test(
          error.message,
        )
      )
        throw error;
    }
  };
  await page.route("**/api/local/history/session?*", handler);
  return {
    started,
    release,
    async stop() {
      release();
      await page.unroute("**/api/local/history/session?*", handler);
    },
  };
}
async function hangBody(page, id, staleAnswer) {
  // The actual Worker returns the synthetic session. Delay only its JSON
  // consumption, deliberately ignoring abort to exercise the whole deadline.
  await page.evaluate(
    ({ id, staleAnswer }) => {
      const original = window.fetch;
      let release,
        used = false;
      const gate = new Promise((resolve) => (release = resolve));
      window.__practiceReadBodyStarted = false;
      window.__releasePracticeReadBody = release;
      window.__restorePracticeReadFetch = () => {
        window.fetch = original;
      };
      window.fetch = async (...args) => {
        const response = await original(...args);
        const url = new URL(
          typeof args[0] === "string" ? args[0] : args[0].url,
          location.href,
        );
        if (
          !used &&
          url.pathname === "/api/local/history/session" &&
          url.searchParams.get("id") === id
        ) {
          used = true;
          window.__practiceReadBodySignal = args[1].signal;
          const body = await response.json();
          if (staleAnswer)
            body.session.items[body.session.index].answer = staleAnswer;
          response.json = async () => {
            window.__practiceReadBodyStarted = true;
            await gate;
            return body;
          };
        }
        return response;
      };
    },
    { id, staleAnswer },
  );
  return {
    started: () => page.waitForFunction(() => window.__practiceReadBodyStarted),
    release: () => page.evaluate(() => window.__releasePracticeReadBody()),
    restore: () => page.evaluate(() => window.__restorePracticeReadFetch()),
  };
}
async function recovered(page, value) {
  await loading(page).waitFor({ state: "hidden" });
  await page.getByRole("alert").filter({ hasText: timeoutText }).waitFor();
  assert.equal(await answer(page).inputValue(), value);
  assert.equal(await answer(page).isEnabled(), true);
  for (const name of [
    "保存草稿",
    "结束本轮",
    "不会",
    "跳过",
    "保存并进入下一题",
  ]) {
    assert.equal(
      await page.getByRole("button", { name, exact: true }).isEnabled(),
      true,
    );
  }
  assert.equal(await retry(page).isEnabled(), true);
}
async function dirty(page, value) {
  await page.route("**/api/local/sessions", (route) =>
    route.fulfill({
      status: 503,
      json: { error: "Synthetic retained draft failure" },
    }),
  );
  await answer(page).fill(value);
  await page.getByText("保存失败：Synthetic retained draft failure").waitFor();
  assert.equal(await protectedDocument(page), true);
}

try {
  await check(
    "完整 GET 15 秒超时恢复全部控件，保留现有已保存回答",
    async ({ ctx, page }) => {
      const rounds = await seed({ ctx, page }, "headers");
      const events = dialogsFor(page).events;
      await pause(page);
      const held = await hangHeaders(page, rounds.old.id);
      try {
        await (await card(page, ctx, rounds.old.id)).click();
        await bounded(held.started, "Synthetic history GET did not begin");
        await loading(page).waitFor();
        assert.equal(await answer(page).isDisabled(), true);
        await page.clock.runFor(14_000);
        assert.equal(await loading(page).isVisible(), true);
        assert.equal(await answer(page).isDisabled(), true);
        await page.clock.runFor(1_001);
        await recovered(page, rounds.current.value);
        assert.equal(events.length, 0);
      } finally {
        await held.stop();
      }
    },
  );
  await check(
    "读取失败只显示明确重试，点击后完整读取成功且无自动重试",
    async ({ ctx, page }) => {
      const rounds = await seed({ ctx, page }, "retry");
      await pause(page);
      let calls = 0;
      await page.route("**/api/local/history/session?*", (route) => {
        if (
          new URL(route.request().url()).searchParams.get("id") !==
          rounds.old.id
        )
          return route.continue();
        calls++;
        return calls === 1
          ? route.fulfill({
              status: 503,
              json: { error: "Synthetic full read failed" },
            })
          : route.continue();
      });
      await (await card(page, ctx, rounds.old.id)).click();
      await page
        .getByRole("alert")
        .filter({ hasText: "Synthetic full read failed" })
        .waitFor();
      assert.equal(await answer(page).inputValue(), rounds.current.value);
      assert.equal(await answer(page).isEnabled(), true);
      await page.clock.runFor(30_000);
      assert.equal(calls, 1);
      await retry(page).click();
      await page.waitForFunction(
        (value) =>
          document.querySelector('textarea[id^="recall-answer-"]')?.value ===
          value,
        rounds.old.value,
      );
      assert.equal(calls, 2);
      assert.equal(await retry(page).count(), 0);
    },
  );
  await check(
    "同候选同回答延续已批准的超时读取，换候选不能复用，改答案才重新确认",
    async ({ ctx, page }) => {
      const rounds = await seed({ ctx, page }, "dirty-retry", true);
      const value = "Synthetic retained unsaved answer after timeout";
      await dirty(page, value);
      const dialogs = dialogsFor(page, true);
      const reads = [];
      page.on("request", (request) => {
        const url = new URL(request.url());
        if (url.pathname === "/api/local/history/session")
          reads.push(url.searchParams.get("id"));
      });
      await pause(page);
      const held = await hangHeaders(page, rounds.old.id);
      try {
        await (await card(page, ctx, rounds.old.id)).click();
        await bounded(
          held.started,
          "Synthetic dirty history GET did not begin",
        );
        assert.equal(dialogs.events.length, 1);
        assert.deepEqual(reads, [rounds.old.id]);
        await page.clock.runFor(15_001);
        await recovered(page, value);
        assert.equal(await protectedDocument(page), true);
        dialogs.decide(false);
        await Promise.all([
          page.waitForRequest((request) => {
            const url = new URL(request.url());
            return (
              url.pathname === "/api/local/history/session" &&
              url.searchParams.get("id") === rounds.old.id
            );
          }),
          retry(page).click(),
        ]);
        await loading(page).waitFor();
        assert.equal(dialogs.events.length, 1);
        assert.deepEqual(reads, [rounds.old.id, rounds.old.id]);
        assert.equal(await answer(page).inputValue(), value);
        await page.clock.runFor(15_001);
        await recovered(page, value);
        assert.equal(dialogs.events.length, 1);
        // Y is the saved baseline: even a clean intermediate input must revoke
        // the original read approval before returning to the old dirty X.
        await answer(page).fill(rounds.current.value);
        assert.equal(await protectedDocument(page), false);
        await answer(page).fill(value);
        assert.equal(await protectedDocument(page), true);
        await retry(page).click();
        assert.equal(dialogs.events.length, 2);
        assert.deepEqual(reads, [rounds.old.id, rounds.old.id]);
        assert.equal(await answer(page).inputValue(), value);
        assert.equal(await retry(page).isEnabled(), true);
        await (await card(page, ctx, rounds.next.id)).click();
        assert.equal(dialogs.events.length, 2);
        assert.deepEqual(reads, [rounds.old.id, rounds.old.id]);
        assert.equal(await answer(page).inputValue(), value);
        assert.equal(await protectedDocument(page), true);
        const changed =
          "Synthetic changed answer cancels previous read approval";
        await answer(page).fill(changed);
        await retry(page).click();
        assert.equal(dialogs.events.length, 3);
        assert.deepEqual(reads, [rounds.old.id, rounds.old.id]);
        assert.equal(await answer(page).inputValue(), changed);
        assert.equal(await retry(page).isEnabled(), true);
        await retry(page).click();
        assert.equal(dialogs.events.length, 3);
        assert.deepEqual(reads, [rounds.old.id, rounds.old.id]);
        assert.equal(await answer(page).inputValue(), changed);
        await held.stop();
        await answer(page).fill(
          "Synthetic new revision explicitly approved for replacement",
        );
        dialogs.decide(true);
        await retry(page).click();
        await page.waitForFunction(
          (expected) =>
            document.querySelector('textarea[id^="recall-answer-"]')?.value ===
            expected,
          rounds.old.value,
        );
        assert.equal(dialogs.events.length, 4);
        assert.deepEqual(reads, [rounds.old.id, rounds.old.id, rounds.old.id]);
      } finally {
        await held.stop();
      }
    },
  );
  await check(
    "响应正文挂起也超时，旧正文迟到不能覆盖重试结果",
    async ({ ctx, page }) => {
      const rounds = await seed({ ctx, page }, "body");
      await pause(page);
      const held = await hangBody(
        page,
        rounds.old.id,
        "Synthetic stale body must never replace retry",
      );
      try {
        await (await card(page, ctx, rounds.old.id)).click();
        await held.started();
        await page.clock.runFor(15_001);
        await recovered(page, rounds.current.value);
        assert.equal(
          await page.evaluate(() => window.__practiceReadBodySignal.aborted),
          true,
        );
        await held.restore();
        await retry(page).click();
        await page.waitForFunction(
          (expected) =>
            document.querySelector('textarea[id^="recall-answer-"]')?.value ===
            expected,
          rounds.old.value,
        );
        await held.release();
        await page.clock.runFor(50);
        assert.equal(await answer(page).inputValue(), rounds.old.value);
        assert.equal(await retry(page).count(), 0);
      } finally {
        await held.release();
        await held.restore();
      }
    },
  );
  await check(
    "课程和页面切换后读取超时仍恢复编辑且不重复确认",
    async ({ ctx, page }) => {
      await page.route("**/api/local/data", async (route) => {
        const response = await route.fetch(),
          value = await response.json();
        value.courses.push({
          ...value.courses[0],
          id: "SYNTH",
          name: "Synthetic second course",
          files: [],
          questions: 1,
          due: 1,
        });
        value.questions.push({
          ...value.questions[0],
          id: "SYNTH-W03-RQ01",
          course: "SYNTH",
          drillQuestions: ["Synthetic follow-up"],
        });
        await route.fulfill({ response, json: value });
      });
      const rounds = await seed({ ctx, page }, "navigation");
      const events = dialogsFor(page).events;
      await pause(page);
      const held = await hangHeaders(page, rounds.old.id);
      try {
        await (await card(page, ctx, rounds.old.id)).click();
        await bounded(held.started, "Synthetic navigation read did not begin");
        await nav(page, "课程与资料");
        await nav(page, "任务中心");
        await nav(page, "精细追问");
        await page.getByRole("combobox", { name: "追问课程" }).click();
        await page
          .getByRole("option", {
            name: "SYNTH · Synthetic second course",
            exact: true,
          })
          .click();
        await page.clock.runFor(15_001);
        await page
          .getByRole("alert")
          .filter({ hasText: timeoutText })
          .waitFor();
        await nav(page, "回忆练习");
        await recovered(page, rounds.current.value);
        assert.equal(events.length, 0);
      } finally {
        await held.stop();
      }
    },
  );
  await check(
    "读取期间保留编辑器的导航不重复确认，修改后替换练习仍再次保护",
    async ({ ctx, page }) => {
      const rounds = await seed({ ctx, page }, "cancel");
      const value = "Synthetic dirty navigation must retain this answer";
      await dirty(page, value);
      const dialogs = dialogsFor(page, true);
      await pause(page);
      const held = await hangHeaders(page, rounds.old.id);
      try {
        await (await card(page, ctx, rounds.old.id)).click();
        await bounded(held.started, "Synthetic protected read did not begin");
        assert.equal(dialogs.events.length, 1);
        dialogs.decide(false);
        await nav(page, "课程与资料");
        assert.equal(dialogs.events.length, 1);
        assert.equal(new URL(page.url()).pathname, "/courses");
        assert.equal(await answer(page).inputValue(), value);
        assert.equal(await protectedDocument(page), true);
        await nav(page, "回忆练习");
        await loading(page).waitFor();
        assert.equal(await answer(page).inputValue(), value);
        await page.clock.runFor(15_001);
        await recovered(page, value);
        await nav(page, "任务中心");
        assert.equal(dialogs.events.length, 1);
        assert.equal(new URL(page.url()).pathname, "/tasks");
        assert.equal(await answer(page).inputValue(), value);
        await nav(page, "回忆练习");
        const changed = "Synthetic genuinely changed dirty navigation answer";
        await answer(page).fill(changed);
        // Internal module navigation preserves the mounted editor. Exercise the
        // destructive boundary with a different round, which would replace it.
        await nav(page, "课程与资料");
        assert.equal(dialogs.events.length, 1);
        assert.equal(await answer(page).inputValue(), changed);
        assert.equal(await protectedDocument(page), true);
        await nav(page, "回忆练习");
        await (await card(page, ctx, rounds.old.id)).click();
        assert.equal(dialogs.events.length, 2);
        assert.ok(new URL(page.url()).pathname.startsWith("/practice/"));
        assert.equal(await answer(page).inputValue(), changed);
        assert.equal(await protectedDocument(page), true);
        await (await card(page, ctx, rounds.old.id)).click();
        assert.equal(dialogs.events.length, 2);
        assert.equal(await answer(page).inputValue(), changed);
        await nav(page, "课程与资料");
        assert.equal(dialogs.events.length, 2);
        assert.equal(new URL(page.url()).pathname, "/courses");
        assert.equal(await answer(page).inputValue(), changed);
      } finally {
        await held.stop();
      }
    },
  );
  await check(
    "练习记录继续另一轮取消旧读，旧正文迟到不覆盖新轮次",
    async ({ ctx, page }) => {
      const rounds = await seed({ ctx, page }, "superseded", true);
      const events = dialogsFor(page).events;
      await pause(page);
      const held = await hangBody(
        page,
        rounds.old.id,
        "Synthetic superseded body must never replace next round",
      );
      try {
        await (await card(page, ctx, rounds.old.id)).click();
        await held.started();
        await nav(page, "练习记录");
        const response = await ctx.request.get(
          worker.url + "/api/local/history?kind=rounds&pageNumber=1",
        );
        assert.equal(response.status(), 200);
        const list = await response.json();
        const index = list.records.findIndex(
          (record) => record.id === rounds.next.id,
        );
        assert.ok(index >= 0);
        await page.waitForFunction(
          (count) =>
            document.querySelectorAll(".history-record").length === count,
          list.records.length,
        );
        await page.locator(".history-record").nth(index).click();
        assert.equal(
          new URL(page.url()).searchParams.get("hsid"),
          rounds.next.id,
        );
        await page
          .getByRole("dialog")
          .getByRole("button", { name: "继续这份草稿", exact: true })
          .click();
        await page.waitForFunction(
          (expected) =>
            document.querySelector('textarea[id^="recall-answer-"]')?.value ===
            expected,
          rounds.next.value,
        );
        assert.equal(
          await page.evaluate(() => window.__practiceReadBodySignal.aborted),
          true,
        );
        await held.release();
        await page.clock.runFor(16_000);
        assert.equal(await answer(page).inputValue(), rounds.next.value);
        assert.equal(await answer(page).isEnabled(), true);
        assert.equal(await loading(page).count(), 0);
        assert.equal(await retry(page).count(), 0);
        assert.equal(events.length, 0);
      } finally {
        await held.release();
        await held.restore();
      }
    },
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(externalRequests, []);
  console.log(
    JSON.stringify(
      {
        checks: results.length,
        passed: results.filter((result) => result.passed).length,
        pageErrors: errors.length,
        externalRequests: externalRequests.length,
        results,
      },
      null,
      2,
    ),
  );
  if (results.some((result) => !result.passed)) process.exitCode = 1;
} finally {
  await browser.close();
  await worker.close({ failed: process.exitCode === 1 });
}
