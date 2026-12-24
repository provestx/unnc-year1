// Synthetic local Worker and D1/R2; no production account or paid model.
import assert from "node:assert/strict";
import fs from "node:fs";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";

const out = process.env.BROWSER_EVIDENCE_DIR || "/tmp/unnc-today-calendar";
fs.mkdirSync(out, { recursive: true });
const fixture = await startNativeFixture({
  usernames: ["provest"],
  ownerUsername: "provest",
  questionCount: 2,
});
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  headless: true,
  args: ["--no-sandbox"],
});
const context = await browser.newContext({
  viewport: { width: 1280, height: 900 },
});
const page = await context.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
try {
  const session = await fixture.login(page, "provest");
  const source = await fixture.seedLearning(context);
  const practice = await fixture.openLearning(page, source);
  const firstWrite = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === "/api/local/v2/learning/answer" &&
      r.request().method() === "POST",
  );
  await practice
    .getByLabel("第 1 题作答", { exact: true })
    .fill("Synthetic answer");
  assert.equal((await firstWrite).status(), 200);
  await practice.getByText("已确认保存", { exact: true }).first().waitFor();
  const secondWrite = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === "/api/local/v2/learning/answer" &&
      r.request().method() === "POST",
  );
  await practice.getByRole("button", { name: "第 2 题选择不会" }).click();
  assert.equal((await secondWrite).status(), 200);
  await practice.getByText("已保存：不会", { exact: true }).waitFor();
  await page.goto(fixture.url + "/");
  const calendar = page.getByRole("region", { name: "学习日历" });
  await calendar.waitFor();
  await calendar.getByRole("button", { name: "练习记录", exact: true }).click();
  await calendar
    .getByRole("region", { name: "练习详情" })
    .getByText("回忆作答", { exact: true })
    .waitFor();
  assert.match(
    await calendar.locator(".calendar-activity").innerText(),
    /回忆作答\s*1\s*题/,
  );
  assert.match(
    await calendar.locator(".calendar-activity").innerText(),
    /最新标记不会\s*1\s*题/,
  );
  assert.match(
    await calendar.locator(".calendar-activity").innerText(),
    /待反馈\s*1\s*题/,
  );
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const date = new Date(today + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() + 1);
  const tomorrow = date.toISOString().slice(0, 10);
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    if (!(await page.locator(".calendar-month").isVisible()))
      await calendar.getByRole("button", { name: /展开月历|显示整月/ }).click();
    const tomorrowButton = calendar
      .locator(".calendar-month")
      .getByRole("button", { name: new RegExp("^" + tomorrow) });
    if (!(await tomorrowButton.count()))
      await calendar.getByRole("button", { name: "下个月" }).click();
    await calendar
      .locator(".calendar-month")
      .getByRole("button", { name: new RegExp("^" + tomorrow) })
      .click();
    await calendar.getByRole("button", { name: "复习", exact: true }).click();
    await calendar
      .getByText(/建议，未添加待办 · 上次标记了不会/)
      .first()
      .waitFor();
    await calendar
      .getByText("上次标记了不会", { exact: false })
      .first()
      .waitFor();
    await calendar
      .getByText("记录覆盖不完整，仅显示可核实的复习建议。", { exact: true })
      .waitFor();
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth + 1,
      ),
      false,
      `overflow at ${width}`,
    );
    await page.screenshot({
      path: `${out}/calendar-${width}.png`,
      fullPage: true,
    });
    await calendar.getByRole("button", { name: "回到今天" }).click();
  }
  await calendar
    .locator(".calendar-month")
    .getByRole("button", { name: new RegExp("^" + tomorrow) })
    .click();
  await calendar.getByText("调整日期", { exact: true }).first().click();
  const arrangedResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname ===
        "/api/local/v2/learning/arrange-review" &&
      response.request().method() === "POST",
  );
  await calendar
    .getByRole("button", { name: "保存安排", exact: true })
    .first()
    .click();
  const arranged = await arrangedResponse;
  assert.equal(arranged.status(), 200);
  const receipt = await arranged.json();
  await calendar.locator(`[data-task-open="${receipt.task.id}"]`).waitFor();
  await calendar.locator(`[data-task-open="${receipt.task.id}"]`).click();
  const refreshReview = () =>
    page.evaluate((accountId) => {
      window.dispatchEvent(
        new CustomEvent("workbench-private-write", {
          detail: {
            accountId,
            prefixes: ["learning:"],
            writePath: "/api/local/v2/learning/arrange-review",
          },
        }),
      );
    }, session.account.id);
  // Returning to Today may start a read. A private-write event cancels it.
  // Delay the subsequent refresh, never wait on the superseded request.
  const delayRefresh = async () => {
    await page.getByRole("button", { name: "返回首页", exact: true }).click();
    await calendar.waitFor();
    let intercepted;
    await page.route(
      "**/api/local/v2/learning/review-plan?*",
      async (route) => {
        intercepted = route.request();
        await new Promise((resolve) => setTimeout(resolve, 800));
        await route.continue();
      },
      { times: 1 },
    );
    const response = page.waitForResponse((r) => r.request() === intercepted);
    await refreshReview();
    return { response };
  };
  const { response: firstResponse } = await delayRefresh();
  await calendar.waitFor();
  assert.equal(
    await calendar.locator(".calendar-summary h3").innerText(),
    tomorrow,
  );
  await page.waitForFunction(
    (task) =>
      document.activeElement?.dataset?.taskOpen === task.id &&
      !!document.activeElement?.closest(".today-calendar") &&
      document.activeElement?.querySelector(".calendar-review-title")
        ?.textContent === task.displayTitle,
    { id: receipt.task.id, displayTitle: `复测 · ${source.filename}` },
  );
  assert.ok((await firstResponse).ok());
  await calendar.locator(`[data-task-open="${receipt.task.id}"]`).click();
  const { response: delayedReview } = await delayRefresh();
  const tasksTab = calendar.locator(".calendar-day.is-selected:visible");
  await tasksTab.click();
  assert.ok((await delayedReview).ok());
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  assert.equal(
    await tasksTab.evaluate((element) => document.activeElement === element),
    true,
  );
  await calendar.locator(`[data-task-open="${receipt.task.id}"]`).waitFor();
  const moved = new Date(date);
  moved.setUTCDate(moved.getUTCDate() + 1);
  const movedDay = moved.toISOString().slice(0, 10);
  const editedResponse = await fixture.api(
    context,
    "/api/local/v2/tasks/save",
    {
      opId: crypto.randomUUID(),
      kind: "update",
      pageId: receipt.task.id,
      baseVersion: receipt.task.version,
      patch: { due: movedDay },
    },
  );
  assert.equal(editedResponse.status(), 200, await editedResponse.text());
  const edited = await editedResponse.json();
  const query = new URLSearchParams({ from: today, to: movedDay });
  const planResponse = await fixture.api(
    context,
    "/api/local/v2/learning/review-plan?" + query,
  );
  assert.equal(planResponse.status(), 200);
  const plan = await planResponse.json();
  const item = plan.reviewPlan.reviews.find(
    (row) => row.taskId === receipt.task.id,
  );
  assert.equal(item.date, movedDay);
  assert.equal(item.scheduled, true);
  assert.equal(edited.task.due, movedDay);
  const undatedResponse = await fixture.api(
    context,
    "/api/local/v2/tasks/save",
    {
      opId: crypto.randomUUID(),
      kind: "update",
      pageId: receipt.task.id,
      baseVersion: edited.task.version,
      patch: { due: null },
    },
  );
  assert.equal(undatedResponse.status(), 200);
  const undatedTask = (await undatedResponse.json()).task;
  assert.equal(undatedTask.due, null);
  const refreshTrigger = await fixture.api(
    context,
    "/api/local/v2/tasks/save",
    {
      opId: crypto.randomUUID(),
      kind: "create",
      patch: { title: "Synthetic refresh trigger", due: today },
    },
  );
  assert.equal(refreshTrigger.status(), 200);
  await page.goto(fixture.url + "/");
  await calendar.waitFor();
  await calendar.getByRole("button", { name: "复习", exact: true }).click();
  const undatedReview = calendar.getByRole("region", { name: "复习与复测" });
  async function showUndated() {
    const toggle = undatedReview.locator(".ledger-toggle");
    await toggle.waitFor();
    if ((await toggle.getAttribute("aria-expanded")) === "false")
      await toggle.click();
    await undatedReview.getByRole("button", { name: /未定日/ }).click();
  }
  await showUndated();
  await undatedReview
    .locator(`[data-task-open="${receipt.task.id}"]`)
    .waitFor();
  await undatedReview.locator(`[data-task-open="${receipt.task.id}"]`).click();
  await page.getByRole("button", { name: "开始复习", exact: true }).click();
  await page.getByRole("region", { name: "到期复测作答页" }).waitFor();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page
    .locator(".studio-nav-tab:visible")
    .filter({ hasText: "今天" })
    .first()
    .click();
  await calendar.waitFor();
  await showUndated();
  await undatedReview
    .locator(`[data-task-open="${receipt.task.id}"]`)
    .waitFor();
  await undatedReview
    .getByRole("button", { name: "调整日期", exact: true })
    .click();
  const editor = calendar.getByRole("region", {
    name: "调整复习日期",
    exact: true,
  });
  await editor.getByLabel("复习日期").fill(movedDay);

  // Another real tab commits a different date after this editor read its base version.
  const otherPage = await context.newPage();
  await otherPage.goto(fixture.url + "/");
  const concurrent = await otherPage.evaluate(
    async ({ csrf, task }) => {
      const response = await fetch("/api/local/v2/tasks/save", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "X-Workbench-CSRF": csrf,
        },
        body: JSON.stringify({
          opId: crypto.randomUUID(),
          kind: "update",
          pageId: task.id,
          baseVersion: task.version,
          patch: { due: task.due },
        }),
      });
      return { status: response.status, body: await response.json() };
    },
    {
      csrf: session.csrfToken,
      task: { id: undatedTask.id, version: undatedTask.version, due: today },
    },
  );
  assert.equal(concurrent.status, 200);
  const conflict = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/local/v2/tasks/save" &&
      response.request().method() === "POST",
  );
  await editor.getByRole("button", { name: "保存日期" }).click();
  assert.equal((await conflict).status(), 409);
  await editor
    .getByText("任务已更新，请刷新列表后再安排。", { exact: true })
    .waitFor();
  assert.equal(await editor.getByLabel("复习日期").inputValue(), movedDay);
  const afterConflict = await (
    await context.request.get(fixture.url + "/api/local/data", {
      maxRetries: 2,
    })
  ).json();
  assert.equal(
    afterConflict.tasks.find((task) => task.id === receipt.task.id).due,
    today,
  );
  await undatedReview
    .locator(".revision-periods")
    .getByRole("button", { name: /今天/ })
    .click();
  await undatedReview
    .locator(`[data-task-open="${receipt.task.id}"]`)
    .waitFor();

  const dispatched = [];
  await page.route(
    "**/api/local/v2/tasks/save",
    async (route) => {
      dispatched.push(route.request().postDataJSON());
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      await new Promise((resolve) => setTimeout(resolve, 400));
      await route.abort("failed");
    },
    { times: 1 },
  );
  const captureRetry = (request) => {
    if (
      new URL(request.url()).pathname === "/api/local/v2/tasks/save" &&
      request.method() === "POST"
    )
      dispatched.push(request.postDataJSON());
  };
  // Capture the retry separately; the first intercepted request is recorded above.
  await editor.getByRole("button", { name: "保存日期" }).click();
  assert.equal(
    await editor.getByRole("button", { name: "保存日期" }).isDisabled(),
    true,
    await editor.innerText(),
  );
  await editor
    .getByRole("button", { name: "保存日期" })
    .evaluate((button) => button.click());
  await editor
    .getByText("排期结果尚未确认，请重试原操作。", { exact: true })
    .waitFor();
  const terminalState = process.env.SYNTHETIC_TERMINAL_STATE;
  if (terminalState) {
    assert.ok(["completed", "archived"].includes(terminalState));
    const current = (
      await (
        await context.request.get(fixture.url + "/api/local/data", {
          maxRetries: 2,
        })
      ).json()
    ).tasks.find((task) => task.id === receipt.task.id);
    const later = await otherPage.evaluate(
      async ({ csrf, current, terminalState, tomorrow }) => {
        const response = await fetch("/api/local/v2/tasks/save", {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            "X-Workbench-CSRF": csrf,
          },
          body: JSON.stringify({
            opId: crypto.randomUUID(),
            kind: "update",
            pageId: current.id,
            baseVersion: current.version,
            patch: { [terminalState]: true, due: tomorrow },
          }),
        });
        return { status: response.status, body: await response.json() };
      },
      { csrf: session.csrfToken, current, terminalState, tomorrow },
    );
    assert.equal(later.status, 200);
  }
  // The write committed, but the response was lost. Refresh the actual app
  // task list via an independent task completion before retrying the receipt.
  await calendar.getByRole("button", { name: "任务", exact: true }).click();
  const trigger = calendar.getByRole("checkbox", {
    name: "完成任务：Synthetic refresh trigger",
  });
  await trigger.waitFor();
  const triggerSaved = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/local/v2/tasks/save" &&
      response.request().method() === "POST",
  );
  await trigger.click();
  assert.equal((await triggerSaved).status(), 200);
  await calendar.getByRole("button", { name: "复习", exact: true }).click();
  await undatedReview
    .locator(`[data-task-open="${receipt.task.id}"]`)
    .waitFor({ state: "detached" });
  if (terminalState) {
    const pending = calendar.getByRole("region", { name: "待确认的复习排期" });
    await pending.getByRole("button", { name: "确认之前的排期" }).waitFor();
    await page.reload();
    await calendar.waitFor();
    await calendar.getByRole("button", { name: "复习", exact: true }).click();
    await pending.getByRole("button", { name: "确认之前的排期" }).waitFor();
    if (process.env.SYNTHETIC_RETRY_FORBIDDEN === "1") {
      await page.route(
        "**/api/local/v2/tasks/save",
        async (route) => {
          await route.fulfill({
            status: 403,
            contentType: "application/json",
            body: JSON.stringify({
              contractVersion: "unnc-stage2-v1",
              error: {
                code: "FORBIDDEN",
                retryable: false,
                requestId: "11111111-1111-4111-8111-111111111111",
              },
            }),
          });
        },
        { times: 1 },
      );
      await pending.getByRole("button", { name: "确认之前的排期" }).click();
      await pending.getByText(/重新登录.*核对/).waitFor();
      await page.reload();
      await calendar.waitFor();
      await calendar.getByRole("button", { name: "复习", exact: true }).click();
      await pending.getByRole("button", { name: "确认之前的排期" }).waitFor();
    }
    page.on("request", captureRetry);
    const retry = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/local/v2/tasks/save" &&
        response.request().method() === "POST",
    );
    await pending.getByRole("button", { name: "确认之前的排期" }).click();
    const result = await retry;
    assert.equal(result.status(), 200);
    const replay = await result.json();
    assert.equal(replay.committedTask.due, movedDay);
    assert.equal(replay.task.due, tomorrow);
    assert.equal(replay.task[terminalState], true);
    await calendar
      .getByText("已确认原排期，任务当前状态以最新记录为准。", { exact: true })
      .waitFor();
    page.off("request", captureRetry);
    assert.deepEqual(dispatched[1], dispatched[0]);
    const latest = (
      await (
        await context.request.get(fixture.url + "/api/local/data", {
          maxRetries: 2,
        })
      ).json()
    ).tasks.find((task) => task.id === receipt.task.id);
    assert.equal(latest[terminalState], true);
    assert.equal(latest.due, tomorrow);
    assert.deepEqual(errors, []);
    console.log(
      JSON.stringify({
        status: "PASS",
        terminalState,
        source: "synthetic local worker",
      }),
    );
  } else {
    assert.equal(
      (
        await (
          await context.request.get(fixture.url + "/api/local/data", {
            maxRetries: 2,
          })
        ).json()
      ).tasks.find((task) => task.id === receipt.task.id).due,
      movedDay,
    );
    await editor.getByLabel("复习日期").fill(tomorrow);
    await editor.getByRole("button", { name: "保存日期" }).click();
    await editor
      .getByText("上次排期尚未确认，请先重试原操作。", { exact: true })
      .waitFor();
    await editor.getByLabel("复习日期").fill(movedDay);
    page.on("request", captureRetry);
    const reschedule = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/local/v2/tasks/save" &&
        response.request().method() === "POST",
    );
    await editor.getByRole("button", { name: "保存日期" }).click();
    const rescheduled = await reschedule;
    page.off("request", captureRetry);
    assert.equal(rescheduled.status(), 200);
    assert.equal((await rescheduled.json()).task.id, receipt.task.id);
    assert.equal(dispatched.length, 2);
    assert.deepEqual(dispatched[1], dispatched[0]);
    const finalSnapshot = await (
      await context.request.get(fixture.url + "/api/local/data", {
        maxRetries: 2,
      })
    ).json();
    assert.equal(
      finalSnapshot.tasks.filter(
        (task) =>
          task.reviewLink?.answerId === receipt.task.reviewLink.answerId,
      ).length,
      1,
    );
    assert.equal(
      finalSnapshot.tasks.find((task) => task.id === receipt.task.id).due,
      movedDay,
    );
    await otherPage.close();
    const movedButton = calendar
      .locator(".calendar-month")
      .getByRole("button", { name: new RegExp("^" + movedDay) });
    if (!(await calendar.locator(".calendar-month").isVisible()))
      await calendar.getByRole("button", { name: /展开月历|显示整月/ }).click();
    if (!(await movedButton.count()))
      await calendar.getByRole("button", { name: "下个月" }).click();
    await movedButton.click();
    await calendar.locator(`[data-task-open="${receipt.task.id}"]`).waitFor();
    await calendar.locator(`[data-task-open="${receipt.task.id}"]`).click();
    const taskStart = page.getByRole("button", {
      name: "开始复习",
      exact: true,
    });
    await taskStart.waitFor();
    await taskStart.click();
    const retryPractice = page.getByRole("region", { name: "到期复测作答页" });
    await retryPractice.waitFor();
    const autoComplete = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/local/v2/learning/answer" &&
        response.request().method() === "POST",
    );
    await retryPractice
      .getByRole("button", { name: "第 1 题选择不会", exact: true })
      .click();
    assert.equal((await autoComplete).status(), 200);
    const snapshotResponse = await context.request.get(
      fixture.url + "/api/local/data",
      { maxRetries: 2 },
    );
    assert.equal(snapshotResponse.status(), 200);
    const snapshot = await snapshotResponse.json();
    assert.equal(
      snapshot.tasks.find((task) => task.id === receipt.task.id)?.completed,
      true,
    );
    await page.setViewportSize({ width: 1280, height: 900 });
    await page
      .locator(".studio-nav-tab:visible")
      .filter({ hasText: "今天" })
      .first()
      .click();
    await calendar.waitFor();
    assert.equal(
      await calendar.locator(".calendar-summary h3").innerText(),
      movedDay,
    );
    assert.equal(
      await calendar
        .getByRole("region", { name: "复习详情", exact: true })
        .isVisible(),
      true,
    );
    await page.locator(".calendar-summary").waitFor();
    await page.waitForFunction(
      (title) =>
        !document
          .querySelector(".calendar-summary")
          ?.textContent.includes(title),
      receipt.task.title,
    );

    const afterComplete = await (
      await fixture.api(context, "/api/local/v2/learning/review-plan?" + query)
    ).json();
    assert.equal(
      afterComplete.reviewPlan.reviews.some(
        (row) => row.taskId === receipt.task.id,
      ),
      false,
    );
    await page.goto(fixture.url + "/tasks/" + receipt.task.id);
    const records = page.getByRole("region", { name: "复习记录" });
    await records
      .getByRole("link", { name: "查看安排依据的原答与报告" })
      .waitFor();
    const attemptRecord = records.getByRole("link", {
      name: "查看本次复习的原答与报告",
    });
    await attemptRecord.waitFor();
    await attemptRecord.click();
    await page.waitForURL(/\/practice\/reports\//);
    const toReview = page
      .getByRole("link", { name: "在今天页查看复习" })
      .first();
    await toReview.waitFor();
    const planRow = page.locator(".plan-rows button").first();
    await planRow.getByText(/^建议 · \d{4}-\d{2}-\d{2}$/).waitFor();
    assert.match(await planRow.innerText(), /不会/);
    await planRow.click();
    assert.ok(
      await page.evaluate(() => document.activeElement.id.startsWith("plan-")),
    );
    await page.evaluate(() => {
      window.__syntheticNavigationMarker = "same-document";
    });
    await toReview.click();
    await calendar.waitFor();
    await calendar.locator('[data-review-target="true"]').waitFor();
    assert.equal(
      await page.evaluate(() => window.__syntheticNavigationMarker),
      "same-document",
    );
    const targetUrl = page.url();
    await page.goBack();
    await page.waitForURL(/\/practice\/reports\//);
    await page.goForward();
    await page.waitForURL(targetUrl);
    await calendar.locator('[data-review-target="true"]').waitFor();
    await page.goBack();
    await page.waitForURL(/\/practice\/reports\//);
    const schedule = page.getByRole("region", { name: "复习安排" }).first();
    const dateToggle = schedule.getByText("选择其他日期", { exact: true });
    await dateToggle.waitFor();
    if (!(await schedule.getByLabel("复习日期").isVisible()))
      await dateToggle.click();
    await schedule.getByLabel("复习日期").fill(movedDay);
    const fromReport = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname ===
          "/api/local/v2/learning/arrange-review" &&
        response.request().method() === "POST",
    );
    await schedule
      .getByRole("button", { name: "保存安排", exact: true })
      .click();
    const reportReceipt = await fromReport;
    assert.equal(reportReceipt.status(), 200);
    const reportTask = (await reportReceipt.json()).task;
    assert.equal(reportTask.due, movedDay);
    await schedule
      .getByText(`已安排复习：${movedDay}`, { exact: false })
      .waitFor();
    await planRow.getByText("已排期 · " + movedDay, { exact: true }).waitFor();
    await page.reload();
    await planRow.getByText("已排期 · " + movedDay, { exact: true }).waitFor();
    assert.equal(
      await schedule.getByRole("button", { name: "按建议安排复习" }).count(),
      0,
    );
    const finalPlan = await (
      await fixture.api(context, "/api/local/v2/learning/review-plan?" + query)
    ).json();
    assert.equal(
      finalPlan.reviewPlan.reviews.find((row) => row.taskId === reportTask.id)
        ?.date,
      movedDay,
    );
    assert.deepEqual(errors, []);
    console.log(
      JSON.stringify({
        status: "PASS",
        widths: [1280, 390, 320],
        source: "synthetic local worker",
        out,
      }),
    );
  }
} finally {
  await context.close();
  await browser.close();
  await fixture.close();
}
