import { navigateWorkbench } from "./navigation-helpers.mjs";
// Real configured native Worker/D1/R2 plus isolated legacy-admin regression.
// Accounts/files are synthetic; only the external model protocol is controlled.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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
  screenshots = [],
  cookies = new Map();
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
    if ([worker.url, native.url].some((url) => origin === new URL(url).origin))
      return route.continue();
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
async function login(page, role = "admin") {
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
    await page.goto(worker.url + "/auth/login");
    await page.getByLabel("用户名").fill(role);
    await page.getByLabel("密码").fill(`synthetic-${role}-only`);
    await page.getByRole("button", { name: "进入工作台", exact: true }).click();
    await page.waitForSelector(".page-heading");
    const response = await ctx.request.get(worker.url + "/auth/me");
    assert.equal(response.status(), 200);
    assert.equal((await response.json()).account.role, role);
    cookies.set(role, await ctx.cookies(worker.url));
  }
  await page.waitForSelector(".page-heading");
}
async function begin(page) {
  await nav(page, "回忆练习");
  await page.getByRole("button", { name: "开始回忆练习", exact: true }).click();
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
async function failWrites(page) {
  await page.route("**/api/local/sessions", (route) =>
    route.fulfill({
      status: 503,
      json: { error: "Synthetic prompt save failure" },
    }),
  );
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

async function beginNative(page, ctx, username = "native_alice") {
  await native.login(page, username);
  const source = await native.seedLearning(ctx);
  const panel = await native.openLearning(page, source);
  const response = await native.api(ctx, "/api/local/v2/learning/history");
  assert.equal(response.status(), 200);
  const { history } = await response.json();
  const sessionId = history[0].sessionId;
  const stored = await nativeSession(ctx, sessionId);
  assert.equal(
    stored.source.selection.materialVersionId,
    source.materialVersionId,
  );
  return { panel, source, sessionId };
}
async function nativeSession(ctx, sessionId) {
  const response = await native.api(
    ctx,
    "/api/local/v2/learning/session?sessionId=" + sessionId,
  );
  assert.equal(response.status(), 200, await response.text());
  return (await response.json()).session;
}
async function saveNative(panel, value) {
  const inputs = panel.locator("textarea");
  const count = await inputs.count();
  assert.ok(count >= 2);
  for (let index = 0; index < count; index++)
    await inputs.nth(index).fill(value);
  for (let index = 0; index < count; index++)
    await panel
      .locator('.recall-question-save-state[data-confirmed="true"]')
      .nth(index)
      .waitFor();
  assert.equal(await documentProtected(panel.page()), false);
}

try {
  await check(
    "已删除preview真实登录拒绝，截图不包含私人练习或写入入口",
    async ({ ctx, page, dialogs, writes }) => {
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
      const directory =
        process.env.BROWSER_EVIDENCE_DIR ||
        fs.mkdtempSync(path.join(os.tmpdir(), "unnc-prompt-once-evidence-"));
      fs.mkdirSync(directory, { recursive: true });
      const screenshot = path.join(directory, "synthetic-preview-rejected.png");
      await page.screenshot({ path: screenshot, fullPage: true });
      screenshots.push({
        path: screenshot,
        synthetic: true,
        description:
          "Real configured Worker rejected removed preview credentials",
      });
      assert.deepEqual(writes, ["/auth/login"]);
      assert.equal(dialogs.length, 0);
    },
  );
  await check(
    "普通账号逐题自动保存和AI评分刷新可读回，已保存内容不触发离开确认",
    async ({ ctx, page, dialogs }) => {
      const { panel, source, sessionId } = await beginNative(page, ctx);
      await saveNative(panel, "Native saved and graded answer");
      await panel
        .getByRole("button", { name: "开始 AI 批改", exact: true })
        .click();
      await page
        .getByText("Synthetic fixture feedback", { exact: true })
        .first()
        .waitFor();
      const stored = await nativeSession(ctx, sessionId);
      assert.equal(stored.answers.length, stored.source.questions.length);
      for (const answer of stored.answers) {
        assert.equal(answer.text, "Native saved and graded answer");
        assert.equal(answer.grade.verdict, "correct");
      }
      assert.equal(dialogs.length, 0);
      assert.equal(await documentProtected(page), false);
      await page.reload();
      const restored = await native.openLearning(page, source, {
        start: false,
      });
      await restored
        .getByRole("button", { name: "查看批改报告", exact: true })
        .first()
        .click();
      await page
        .getByText("Synthetic fixture feedback", { exact: true })
        .first()
        .waitFor();
      const reread = await nativeSession(ctx, sessionId);
      assert.deepEqual(reread.answers, stored.answers);
      assert.equal(dialogs.length, 0);
    },
  );
  await check(
    "普通账号逐题导航保留两份脏作答，自动保存按题隔离且不丢稿",
    async ({ ctx, page, dialogs }) => {
      const { panel, sessionId } = await beginNative(page, ctx);
      const inputs = panel.locator("textarea");
      assert.ok((await inputs.count()) >= 2);
      await page.clock.install();
      await page.clock.pauseAt(new Date());
      await inputs.nth(0).fill("Native unchanged retained draft");
      await panel
        .getByRole("button", { name: "第 2 题，未填写", exact: true })
        .click();
      assert.equal(
        await inputs.nth(0).inputValue(),
        "Native unchanged retained draft",
      );
      assert.equal(await documentProtected(page), true);
      await inputs.nth(1).fill("Native independently retained second draft");
      await panel
        .getByRole("button", { name: "第 1 题，已填写", exact: true })
        .click();
      await panel
        .getByRole("button", { name: "第 2 题，已填写", exact: true })
        .click();
      assert.equal(
        await inputs.nth(0).inputValue(),
        "Native unchanged retained draft",
      );
      assert.equal(
        await inputs.nth(1).inputValue(),
        "Native independently retained second draft",
      );
      assert.equal(
        dialogs.length,
        0,
        "Question navigation preserves both editors instead of discarding an answer",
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
      const stored = await nativeSession(ctx, sessionId);
      assert.equal(stored.answers.length, 2);
      assert.equal(
        stored.answers.find(
          (answer) =>
            answer.questionId === stored.source.questions[0].questionId,
        ).text,
        "Native unchanged retained draft",
      );
      assert.equal(
        stored.answers.find(
          (answer) =>
            answer.questionId === stored.source.questions[1].questionId,
        ).text,
        "Native independently retained second draft",
      );
      assert.equal(await documentProtected(page), false);
    },
  );
  await check(
    "掌握和追问双槽按内容版本提示一次，改一个槽才再提示且另一答案保留",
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
      await failWrites(page);
      writes.length = 0;
      await adminDirty(page, "Synthetic retained mastery slot");
      await nav(page, "精细追问");
      assert.equal(dialogs.length, 1);
      assert.equal(
        await answer(page).inputValue(),
        "Synthetic retained mastery slot",
      );
      await nav(page, "精细追问");
      assert.equal(dialogs.length, 1, "Same mounted draft is warned only once");
      await page
        .getByRole("button", { name: "开始精细追问", exact: true })
        .click();
      await adminDirty(page, "Synthetic retained drill slot");
      await nav(page, "任务中心");
      assert.equal(
        dialogs.length,
        2,
        "A newly dirty second slot gets one warning for both implicated slots",
      );
      await nav(page, "任务中心");
      await nav(page, "回忆练习");
      assert.equal(
        await answer(page).inputValue(),
        "Synthetic retained mastery slot",
      );
      await nav(page, "精细追问");
      assert.equal(
        await answer(page).inputValue(),
        "Synthetic retained drill slot",
      );
      await adminDirty(page, "Synthetic revised drill slot");
      await nav(page, "任务中心");
      assert.equal(dialogs.length, 3);
      await nav(page, "任务中心");
      await nav(page, "回忆练习");
      assert.equal(
        await answer(page).inputValue(),
        "Synthetic retained mastery slot",
      );
      await nav(page, "课程与资料");
      assert.equal(dialogs.length, 3);
      assert.ok(writes.length >= 2);
      assert.ok(writes.every((route) => route === "/api/local/sessions"));
      assert.deepEqual(
        await page.evaluate(() => Object.keys(localStorage)),
        [],
      );
    },
  );
  await check(
    "admin保存失败/重试请求和焦点回读不重置同内容提示，修改才重新提示",
    async ({ page, dialogs }) => {
      await login(page, "admin");
      await begin(page);
      await failWrites(page);
      await adminDirty(page, "Synthetic admin unchanged draft");
      await nav(page, "任务中心");
      assert.equal(dialogs.length, 1);
      await nav(page, "任务中心");
      await nav(page, "回忆练习");
      await page.getByRole("button", { name: "重试保存", exact: true }).click();
      await page
        .getByText("Synthetic prompt save failure", { exact: false })
        .first()
        .waitFor();
      await page.clock.setFixedTime(new Date(Date.now() + 61_000));
      const revalidated = page.waitForResponse(
        (response) => new URL(response.url()).pathname === "/auth/me",
      );
      await page.evaluate(() => dispatchEvent(new Event("focus")));
      assert.equal((await revalidated).status(), 200);
      await page.waitForFunction(
        () =>
          !document.documentElement.hasAttribute("data-workbench-revalidating"),
      );
      await nav(page, "任务中心");
      await nav(page, "回忆练习");
      assert.equal(dialogs.length, 1);
      assert.equal(
        await answer(page).inputValue(),
        "Synthetic admin unchanged draft",
      );
      await adminDirty(page, "Synthetic admin changed draft");
      await nav(page, "任务中心");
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
      await nav(page, "回忆练习");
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
    "安全导航不授权换轮丢弃，取消后新内容才重新确认替换",
    async ({ page, dialogs, decide }) => {
      await login(page, "admin");
      await seeded(
        page,
        "Synthetic prompt replacement A",
        "recall",
        "Synthetic A saved",
      );
      await seeded(
        page,
        "Synthetic prompt replacement B",
        "recall",
        "Synthetic B saved",
      );
      await nav(page, "回忆练习");
      await refresh(page);
      await record(page, "Synthetic prompt replacement A").click();
      await expectAnswer(page, "Synthetic A saved");
      await failWrites(page);
      await adminDirty(page, "Synthetic A must survive navigation warning");
      await nav(page, "课程与资料");
      assert.equal(dialogs.length, 0);
      await nav(page, "回忆练习");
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
    "普通账号批改响应丢失核对同一操作，保留所有已保存作答且不重复批改",
    async ({ ctx, page, dialogs }) => {
      const { panel, sessionId } = await beginNative(page, ctx);
      await saveNative(panel, "Native saved answer before retry");
      const before = await nativeSession(ctx, sessionId);
      const attempts = [];
      await page.route("**/api/local/v2/learning/grade", async (route) => {
        attempts.push(route.request().postDataJSON());
        const response = await route.fetch();
        if (attempts.length === 1)
          await route.fulfill({
            status: 503,
            json: { error: "Synthetic lost grade response" },
          });
        else await route.fulfill({ response });
      });
      await panel
        .getByRole("button", { name: "开始 AI 批改", exact: true })
        .click();
      const retry = panel.getByRole("button", {
        name: "查看上次批改状态",
        exact: true,
      });
      await retry.waitFor();
      const inputs = panel.locator("textarea");
      for (let index = 0; index < (await inputs.count()); index++) {
        assert.equal(
          await inputs.nth(index).inputValue(),
          "Native saved answer before retry",
        );
        assert.equal(await inputs.nth(index).isDisabled(), true);
      }
      await retry.click();
      await retry.waitFor({ state: "hidden" });
      await page
        .getByText("Synthetic fixture feedback", { exact: true })
        .first()
        .waitFor();
      assert.equal(attempts.length, 2);
      assert.deepEqual(attempts[0], attempts[1]);
      assert.equal(dialogs.length, 0);
      assert.equal(await documentProtected(page), false);
      const stored = await nativeSession(ctx, sessionId);
      assert.equal(stored.answers.length, before.answers.length);
      for (const answer of stored.answers) {
        assert.equal(answer.text, "Native saved answer before retry");
        assert.equal(answer.grade.verdict, "correct");
      }
      assert.equal(stored.job.state, "complete");
    },
  );
  await check(
    "普通账号脏稿不能离开作答页，删除已保存练习须明确确认且保留原答",
    async ({ ctx, page, dialogs }) => {
      const { panel, sessionId } = await beginNative(page, ctx);
      await saveNative(panel, "Native saved answer before archive");
      await page.clock.install();
      await page.clock.pauseAt(new Date());
      const input = panel.getByLabel("第 1 题作答", { exact: true });
      await input.fill("Native archive retained unsaved draft");
      const back = panel.getByRole("button", {
        name: "返回回忆练习",
        exact: true,
      });
      assert.equal(await back.isDisabled(), true);
      assert.equal(await documentProtected(page), true);
      assert.equal(
        await input.inputValue(),
        "Native archive retained unsaved draft",
      );
      assert.equal((await nativeSession(ctx, sessionId)).state, "active");
      // The current page blocks leaving a dirty editor. Revert deliberately to
      // the confirmed value before using the actual history deletion action.
      await input.fill("Native saved answer before archive");
      assert.equal(await documentProtected(page), false);
      await page.clock.resume();
      await back.click();
      const list = page.getByRole("region", {
        name: "我的私人练习",
        exact: true,
      });
      await list
        .getByRole("button", { name: /^(继续作答|查看作答记录)$/, exact: true })
        .first()
        .click();
      const dialog = page.getByRole("dialog");
      for (let attempt = 0; attempt < 2; attempt++) {
        await dialog
          .getByRole("button", { name: "删除该练习", exact: true })
          .click();
        const confirm = page.getByRole("alertdialog");
        await confirm
          .getByRole("button", { name: "保留练习", exact: true })
          .click();
        assert.equal((await nativeSession(ctx, sessionId)).state, "active");
        await dialog
          .getByText("Native saved answer before archive", { exact: true })
          .first()
          .waitFor();
      }
      await dialog
        .getByRole("button", { name: "删除该练习", exact: true })
        .click();
      await page
        .getByRole("alertdialog")
        .getByRole("button", { name: "确认删除练习", exact: true })
        .click();
      await dialog.waitFor({ state: "hidden" });
      const archived = await nativeSession(ctx, sessionId);
      assert.equal(archived.state, "archived");
      assert.ok(
        archived.answers.every(
          (answer) => answer.text === "Native saved answer before archive",
        ),
      );
      assert.equal(dialogs.length, 0);
    },
  );
  await check(
    "真实普通账号可在本人网站练习，不能向旧正式入账接口自报admin写入",
    async ({ ctx, page, dialogs, writes }) => {
      const { panel, sessionId } = await beginNative(page, ctx, "native_bob");
      writes.length = 0;
      await saveNative(panel, "Native Bob private persisted answer");
      assert.equal(await documentProtected(page), false);
      assert.equal(dialogs.length, 0);
      const session = await nativeSession(ctx, sessionId);
      assert.equal(session.ownerId, native.users.native_bob.id);
      assert.equal(
        session.answers[0].text,
        "Native Bob private persisted answer",
      );
      const forged = await native.api(ctx, "/api/local/sessions", {
        role: "admin",
        owner: "personal",
        items: [],
      });
      assert.equal(forged.status(), 403);
      assert.ok(writes.includes("/api/local/v2/learning/answer"));
      assert.ok(
        !writes.some((route) =>
          [
            "/api/local/sync",
            "/api/local/sessions/import",
            "/api/local/preview/drill-answer",
          ].includes(route),
        ),
      );
      const cache = await page.evaluate(() => Object.entries(localStorage));
      assert.ok(
        cache.every(([key]) =>
          key.startsWith(
            `unnc:device-result:v2:${native.users.native_bob.id}:`,
          ),
        ),
      );
      assert.ok(
        !JSON.stringify(cache).includes("Native Bob private persisted answer"),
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
  await native.close({ failed: process.exitCode === 1 });
}
