// Actual built local Worker/D1; all accounts, answers and downloads are synthetic.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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
  externalRequests = [],
  screenshots = [],
  cookies = new Map();
const nav = (page, name) =>
  page.getByRole("link", { name, exact: true }).first().click();
const answer = (page) => page.getByLabel("我的回答");
const documentProtected = (page) =>
  page.evaluate(() => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
async function check(name, run) {
  const ctx = await browser.newContext(),
    page = await ctx.newPage(),
    dialogs = [],
    writes = [];
  let accept = false;
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("dialog", async (dialog) => {
    dialogs.push({ type: dialog.type(), message: dialog.message() });
    await (accept ? dialog.accept() : dialog.dismiss());
  });
  await ctx.route("**/*", (route) => {
    const origin = new URL(route.request().url()).origin;
    if (origin === new URL(worker.url).origin) return route.continue();
    externalRequests.push(origin);
    return route.abort();
  });
  page.on("request", (request) => {
    if (request.method() !== "GET")
      writes.push(new URL(request.url()).pathname);
  });
  try {
    await run({
      ctx,
      page,
      dialogs,
      writes,
      decide: (value) => (accept = value),
    });
    results.push({ name, passed: true });
    console.log("PASS " + name);
  } catch (error) {
    results.push({ name, passed: false, error: error.message });
    console.log("FAIL " + name + " " + error.message);
  } finally {
    await ctx.close();
  }
}
async function login(page, role = "preview") {
  const ctx = page.context(),
    stored = cookies.get(role);
  if (stored) {
    await ctx.addCookies(stored);
    assert.equal(
      (await ctx.request.get(worker.url + "/auth/me")).status(),
      200,
    );
    await page.goto(worker.url);
  } else {
    await page.goto(worker.url);
    await page.getByLabel("用户名").fill(role);
    await page.getByLabel("密码").fill(`synthetic-${role}-only`);
    await page.getByRole("button", { name: "进入工作台", exact: true }).click();
    cookies.set(role, await ctx.cookies(worker.url));
  }
  await page.waitForSelector(".page-heading");
}
async function begin(page) {
  await nav(page, "掌握检测");
  await page.getByRole("button", { name: "开始掌握检测", exact: true }).click();
}
async function refresh(page) {
  await Promise.all([
    page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/local/data",
    ),
    page.getByRole("button", { name: "重新读取网站资料" }).click(),
  ]);
  await page.waitForFunction(
    () =>
      !document.querySelector('button[aria-label="重新读取网站资料"]').disabled,
  );
}
async function previewFinished(page, value) {
  await login(page);
  await begin(page);
  await answer(page).fill(value);
  await page.getByRole("button", { name: "结束本轮", exact: true }).click();
  await page
    .getByRole("button", { name: "导出本轮回答到本机", exact: true })
    .waitFor();
}
async function exported(page, value) {
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page
      .getByRole("button", { name: "导出本轮回答到本机", exact: true })
      .click(),
  ]);
  assert.equal(await download.failure(), null);
  assert.ok(fs.readFileSync(await download.path(), "utf8").includes(value));
}
async function noPersistence(page, writes) {
  assert.deepEqual(writes, []);
  assert.deepEqual(await page.evaluate(() => Object.keys(localStorage)), []);
}
async function failWrites(page) {
  await page.route("**/api/local/sessions", (route) =>
    route.fulfill({
      status: 503,
      json: { error: "Synthetic prompt save failure" },
    }),
  );
}
async function injectDrill(page) {
  await page.route("**/api/local/data", async (route) => {
    const response = await route.fetch(),
      value = await response.json();
    value.questions[0] = {
      ...value.questions[0],
      mastery: "模糊",
      drillQuestions: ["Synthetic two-slot drill prompt"],
    };
    await route.fulfill({ response, json: value });
  });
}
async function adminDirty(page, value) {
  await answer(page).fill(value);
  await page.getByText("保存失败：Synthetic prompt save failure").waitFor();
  assert.equal(await documentProtected(page), true);
}
async function seeded(page, label, mode, value) {
  return page.evaluate(
    async ({ label, mode, value }) => {
      const data = await (await fetch("/api/local/data")).json();
      const response = await fetch("/api/local/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(mode ? { mode } : {}),
          label,
          items: [
            { id: data.questions[0].id, answer: value, state: "pending" },
          ],
          index: 0,
        }),
      });
      if (!response.ok) throw new Error("Synthetic session seed failed");
      return response.json();
    },
    { label, mode, value },
  );
}
const record = (page, label) =>
  page.locator(".practice-aside .saved-session").filter({ hasText: label });
async function expectAnswer(page, value) {
  await page.waitForFunction(
    (value) =>
      document.querySelector('textarea[id^="recall-answer-"]')?.value === value,
    value,
  );
}

try {
  await check(
    "preview截图按钮：导出零弹框，返回列表取消后再返回仅一框且回答可重开",
    async ({ page, dialogs, writes }) => {
      const value = "Synthetic screenshot finished preview answer";
      await previewFinished(page, value);
      const directory =
        process.env.BROWSER_EVIDENCE_DIR ||
        fs.mkdtempSync(path.join(os.tmpdir(), "unnc-prompt-once-evidence-"));
      fs.mkdirSync(directory, { recursive: true });
      const screenshot = path.join(
        directory,
        "synthetic-preview-finished-prompt-once.png",
      );
      await page.screenshot({ path: screenshot, fullPage: true });
      screenshots.push({
        path: screenshot,
        synthetic: true,
        description:
          "Synthetic fixture preview finished page, not the original user screenshot",
      });
      writes.length = 0;
      await exported(page, value);
      assert.equal(dialogs.length, 0);
      const back = page.getByRole("button", {
        name: "返回练习列表",
        exact: true,
      });
      await back.click();
      assert.equal(dialogs.length, 1);
      assert.equal(await back.isVisible(), true);
      await back.click();
      assert.equal(dialogs.length, 1);
      await page
        .getByRole("button", { name: "开始掌握检测", exact: true })
        .waitFor();
      await page.locator(".practice-aside .saved-session").first().click();
      await exported(page, value);
      await nav(page, "课程与资料");
      await nav(page, "任务中心");
      await nav(page, "掌握检测");
      assert.equal(dialogs.length, 1);
      assert.equal(await documentProtected(page), true);
      await noPersistence(page, writes);
    },
  );
  await check(
    "preview选择好返回后各页面继续切换不重复提示，已完成回答仍在内存",
    async ({ page, dialogs, writes, decide }) => {
      const value = "Synthetic accepted finished preview answer";
      await previewFinished(page, value);
      writes.length = 0;
      decide(true);
      await page
        .getByRole("button", { name: "返回练习列表", exact: true })
        .click();
      assert.equal(dialogs.length, 1);
      await nav(page, "课程与资料");
      await nav(page, "掌握检测");
      await page.locator(".practice-aside .saved-session").first().click();
      await exported(page, value);
      await nav(page, "任务中心");
      assert.equal(dialogs.length, 1);
      await noPersistence(page, writes);
    },
  );
  await check(
    "preview同脏答案跨页面只提示一次，实际修改后再次提示并保留取消输入",
    async ({ page, dialogs, writes }) => {
      await login(page);
      await begin(page);
      writes.length = 0;
      await answer(page).fill("Synthetic first preview revision");
      await nav(page, "课程与资料");
      assert.equal(dialogs.length, 1);
      assert.ok(new URL(page.url()).pathname.startsWith("/practice/"));
      await nav(page, "课程与资料");
      assert.equal(new URL(page.url()).pathname, "/courses");
      await nav(page, "掌握检测");
      assert.equal(
        await answer(page).inputValue(),
        "Synthetic first preview revision",
      );
      await refresh(page);
      await nav(page, "任务中心");
      await nav(page, "掌握检测");
      assert.equal(dialogs.length, 1);
      await answer(page).fill("Synthetic second preview revision");
      await nav(page, "课程与资料");
      assert.equal(dialogs.length, 2);
      assert.equal(
        await answer(page).inputValue(),
        "Synthetic second preview revision",
      );
      assert.equal(await documentProtected(page), true);
      await noPersistence(page, writes);
    },
  );
  await check(
    "掌握和追问双槽一次提示同时确认，改一个槽只新增一次且另一答案保留",
    async ({ page, dialogs, writes }) => {
      await page.route("**/api/local/data", async (route) => {
        const response = await route.fetch(),
          value = await response.json();
        value.questions[0] = {
          ...value.questions[0],
          mastery: "模糊",
          drillQuestions: ["Synthetic two-slot drill prompt"],
        };
        await route.fulfill({ response, json: value });
      });
      await login(page);
      await begin(page);
      writes.length = 0;
      await answer(page).fill("Synthetic retained mastery slot");
      await nav(page, "精细追问");
      await page
        .getByRole("button", { name: "开始精细追问", exact: true })
        .click();
      await answer(page).fill("Synthetic retained drill slot");
      await nav(page, "课程与资料");
      assert.equal(dialogs.length, 1);
      await nav(page, "课程与资料");
      await nav(page, "掌握检测");
      assert.equal(
        await answer(page).inputValue(),
        "Synthetic retained mastery slot",
      );
      await nav(page, "精细追问");
      assert.equal(
        await answer(page).inputValue(),
        "Synthetic retained drill slot",
      );
      await answer(page).fill("Synthetic revised drill slot");
      await nav(page, "任务中心");
      assert.equal(dialogs.length, 2);
      await nav(page, "任务中心");
      await nav(page, "掌握检测");
      assert.equal(
        await answer(page).inputValue(),
        "Synthetic retained mastery slot",
      );
      await nav(page, "课程与资料");
      assert.equal(dialogs.length, 2);
      await noPersistence(page, writes);
    },
  );
  await check(
    "admin保存失败/重试请求和焦点回读不重置同内容提示，修改才重新提示",
    async ({ page, dialogs }) => {
      await login(page, "admin");
      await begin(page);
      await failWrites(page);
      await adminDirty(page, "Synthetic admin unchanged draft");
      await nav(page, "课程与资料");
      assert.equal(dialogs.length, 1);
      await nav(page, "课程与资料");
      await nav(page, "掌握检测");
      await page.getByRole("button", { name: "重试保存", exact: true }).click();
      await page
        .getByText("Synthetic prompt save failure", { exact: false })
        .first()
        .waitFor();
      await page.evaluate(() => dispatchEvent(new Event("focus")));
      await page.waitForFunction(
        () =>
          !document.documentElement.hasAttribute("data-workbench-revalidating"),
      );
      await nav(page, "任务中心");
      await nav(page, "掌握检测");
      assert.equal(dialogs.length, 1);
      assert.equal(
        await answer(page).inputValue(),
        "Synthetic admin unchanged draft",
      );
      await adminDirty(page, "Synthetic admin changed draft");
      await nav(page, "课程与资料");
      assert.equal(dialogs.length, 2);
      assert.equal(
        await answer(page).inputValue(),
        "Synthetic admin changed draft",
      );
    },
  );
  await check(
    "旧稿破坏性关闭取消后同内容再点不弹且不清稿，修改后可明确接受",
    async ({ page, dialogs, decide }) => {
      await login(page, "admin");
      await seeded(
        page,
        "Synthetic legacy prompt-once",
        undefined,
        "Synthetic old legacy saved",
      );
      await nav(page, "掌握检测");
      await refresh(page);
      await record(page, "Synthetic legacy prompt-once").click();
      await expectAnswer(page, "Synthetic old legacy saved");
      await failWrites(page);
      await adminDirty(page, "Synthetic legacy cancelled content");
      const close = page.getByRole("button", {
        name: "返回当前模式",
        exact: true,
      });
      await close.click();
      assert.equal(dialogs.length, 1);
      await close.click();
      assert.equal(dialogs.length, 1);
      assert.equal(
        await answer(page).inputValue(),
        "Synthetic legacy cancelled content",
      );
      assert.equal(await close.isVisible(), true);
      await adminDirty(page, "Synthetic legacy newly confirmed content");
      decide(true);
      await close.click();
      assert.equal(dialogs.length, 2);
      await close.waitFor({ state: "hidden" });
    },
  );
  await check(
    "安全导航的一次提示不能授权换轮丢弃，取消后新内容才重新确认替换",
    async ({ page, dialogs, decide }) => {
      await login(page, "admin");
      await seeded(
        page,
        "Synthetic prompt replacement A",
        "mastery",
        "Synthetic A saved",
      );
      await seeded(
        page,
        "Synthetic prompt replacement B",
        "mastery",
        "Synthetic B saved",
      );
      await nav(page, "掌握检测");
      await refresh(page);
      await record(page, "Synthetic prompt replacement A").click();
      await expectAnswer(page, "Synthetic A saved");
      await failWrites(page);
      await adminDirty(page, "Synthetic A must survive navigation warning");
      await nav(page, "课程与资料");
      assert.equal(dialogs.length, 1);
      await record(page, "Synthetic prompt replacement B").click();
      assert.equal(dialogs.length, 1);
      assert.equal(
        await answer(page).inputValue(),
        "Synthetic A must survive navigation warning",
      );
      await adminDirty(page, "Synthetic A explicitly replaced revision");
      decide(true);
      await record(page, "Synthetic prompt replacement B").click();
      await expectAnswer(page, "Synthetic B saved");
      assert.equal(dialogs.length, 2);
    },
  );
  await check(
    "preview追问同答案检查、失败重试和新增attempt不重新允许提示",
    async ({ page, dialogs, writes }) => {
      await injectDrill(page);
      let calls = 0;
      await page.route("**/api/local/preview/drill-answer", async (route) => {
        calls++;
        const input = route.request().postDataJSON();
        await route.fulfill(
          calls === 2
            ? {
                status: 503,
                json: { error: "Synthetic drill retry failure" },
              }
            : {
                json: {
                  answer: input.items[input.index].answer,
                  checkedAt: new Date().toISOString(),
                  verdict: "部分正确",
                  gaps: "Synthetic gap",
                  misconceptions: "",
                  keyPoints: ["Synthetic unchanged answer point " + calls],
                  uncertain: "",
                },
              },
        );
      });
      await login(page);
      await nav(page, "精细追问");
      await page
        .getByRole("button", { name: "开始精细追问", exact: true })
        .click();
      writes.length = 0;
      await answer(page).fill("Synthetic unchanged checked drill answer");
      await nav(page, "课程与资料");
      assert.equal(dialogs.length, 1);
      await nav(page, "课程与资料");
      await nav(page, "精细追问");
      await page
        .getByRole("button", { name: "提交并查看要点", exact: true })
        .click();
      const checkAgain = page.getByRole("button", {
        name: "补答并检查",
        exact: true,
      });
      await checkAgain.waitFor();
      await page
        .getByText("Synthetic unchanged answer point 1", { exact: true })
        .waitFor();
      await nav(page, "课程与资料");
      assert.equal(dialogs.length, 1);
      await nav(page, "精细追问");
      await checkAgain.click();
      await page
        .getByRole("alert")
        .filter({ hasText: "Synthetic drill retry failure" })
        .waitFor();
      await checkAgain.click();
      await page
        .getByText("Synthetic unchanged answer point 3", { exact: true })
        .waitFor();
      await page.waitForFunction(() => {
        const button = [...document.querySelectorAll("button")].find(
          (button) => button.textContent.trim() === "补答并检查",
        );
        return !!button && !button.disabled;
      });
      await nav(page, "任务中心");
      await nav(page, "精细追问");
      assert.equal(dialogs.length, 1);
      assert.equal(calls, 3);
      assert.equal(
        await answer(page).inputValue(),
        "Synthetic unchanged checked drill answer",
      );
      assert.equal(await documentProtected(page), true);
      assert.deepEqual(
        writes,
        Array(3).fill("/api/local/preview/drill-answer"),
      );
      assert.deepEqual(
        await page.evaluate(() => Object.keys(localStorage)),
        [],
      );
    },
  );
  await check(
    "preview追问未提交草稿在掌握完成返回列表后仍可继续，不能被begin覆盖",
    async ({ page, dialogs, writes }) => {
      await injectDrill(page);
      await login(page);
      await nav(page, "精细追问");
      await page
        .getByRole("button", { name: "开始精细追问", exact: true })
        .click();
      writes.length = 0;
      await answer(page).fill(
        "Synthetic unsubmitted drill must survive mastery list",
      );
      await begin(page);
      await answer(page).fill("Synthetic finished mastery beside drill draft");
      await page.getByRole("button", { name: "结束本轮", exact: true }).click();
      const back = page.getByRole("button", {
        name: "返回练习列表",
        exact: true,
      });
      await back.click();
      assert.equal(dialogs.length, 1);
      await back.click();
      assert.equal(dialogs.length, 1);
      await nav(page, "精细追问");
      await expectAnswer(
        page,
        "Synthetic unsubmitted drill must survive mastery list",
      );
      assert.equal(
        await page
          .getByRole("button", { name: "开始精细追问", exact: true })
          .count(),
        0,
      );
      assert.equal(await answer(page).isEnabled(), true);
      assert.equal(await documentProtected(page), true);
      await nav(page, "掌握检测");
      await page.locator(".practice-aside .saved-session").first().click();
      await exported(page, "Synthetic finished mastery beside drill draft");
      assert.equal(dialogs.length, 1);
      await noPersistence(page, writes);
    },
  );
  await check(
    "普通账号合成UI保持练习禁用，不出现离开提示或练习写请求",
    async ({ page, dialogs, writes }) => {
      // Frontend identity projection only; real registered-account authentication
      // and server isolation remain covered by multiuser-accounts.mjs.
      const accountId = "33333333-3333-4333-8333-333333333333",
        username = "Prompt_User_1";
      let trustedIdentityChecks = 0;
      await login(page, "admin");
      await page.route("**/auth/me", async (route) => {
        const response = await route.fetch(),
          value = await response.json();
        value.account = {
          ...value.account,
          id: accountId,
          role: "user",
          username,
        };
        value.accountPreview = true;
        await route.fulfill({ response, json: value });
      });
      await page.route("**/api/local/v2/me", async (route) => {
        assert.equal(route.request().method(), "GET");
        trustedIdentityChecks += 1;
        await route.fulfill({
          json: {
            contractVersion: "unnc-stage2-v1",
            kind: "account",
            accountId,
            dataOwner: accountId,
            username,
            role: "user",
            capabilities: [],
            grantRevision: "synthetic-prompt-readonly-1",
          },
        });
      });
      await page.route("**/api/local/data", async (route) => {
        const response = await route.fetch(),
          value = await response.json();
        value.account = {
          ...value.account,
          id: accountId,
          role: "user",
          username,
        };
        value.userRole = "user";
        value.accountPreview = true;
        await route.fulfill({ response, json: value });
      });
      writes.length = 0;
      await page.reload();
      await page.getByText("我的课程空间", { exact: true }).first().waitFor();
      await page
        .locator(".account-preview-banner")
        .getByText(username, { exact: true })
        .waitFor();
      await page.goto(worker.url + "/practice/mastery");
      await page
        .getByRole("heading", { name: "回忆练习与批改暂未开放", exact: true })
        .waitFor();
      assert.equal(
        await page
          .getByRole("button", { name: "开始掌握检测", exact: true })
          .count(),
        0,
      );
      assert.equal(await documentProtected(page), false);
      assert.equal(dialogs.length, 0);
      assert.deepEqual(writes, []);
      assert.ok(
        trustedIdentityChecks > 0,
        "trusted user identity must be checked",
      );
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
        screenshots,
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
