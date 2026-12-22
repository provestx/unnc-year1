// Synthetic local Worker only; route overrides exercise partial and failure states.
import assert from "node:assert/strict";
import fs from "node:fs";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";

const out = "/tmp/unnc-calendar-tabs";
fs.mkdirSync(out, { recursive: true });
const fixture = await startNativeFixture({
  usernames: ["provest"],
  ownerUsername: "provest",
});
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
const context = await browser.newContext({
  viewport: { width: 1280, height: 900 },
});
const page = await context.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
const paths = [];
page.on("request", (request) => {
  const path = new URL(request.url()).pathname;
  if (
    /\/learning\/(calendar|review-plan|task-deadlines|review-preferences)$/.test(
      path,
    )
  )
    paths.push(path);
});
const today = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
}).format(new Date());
let release;
const gate = new Promise((resolve) => {
  release = resolve;
});
let releaseCalendar;
const calendarGate = new Promise((resolve) => {
  releaseCalendar = resolve;
});
let mode = "loading";
try {
  const session = await fixture.login(page, "provest");
  const previous = new Date(today + "T00:00:00Z");
  previous.setUTCDate(previous.getUTCDate() - 1);
  for (const [title, due] of [
    ["合成今日任务", today],
    ["合成逾期任务", previous.toISOString().slice(0, 10)],
  ]) {
    const response = await fixture.api(context, "/api/local/v2/tasks/save", {
      opId: crypto.randomUUID(),
      kind: "create",
      patch: { title, due },
    });
    assert.equal(response.status(), 200);
  }
  const provenance = {
    ownerId: session.account.id,
    materials: [
      {
        materialVersionId: "55555555-5555-4555-8555-555555555555",
        title: "合成日历来源资料",
        courseId: null,
      },
    ],
    activeSessionIds: ["66666666-6666-4666-8666-666666666666"],
    taskSources: [],
  };
  // Hold both reads so the independent source fallback cannot resolve the loading state.
  await page.route(
    "**/api/local/v2/learning/calendar-provenance",
    async (route) => {
      if (mode === "loading") await calendarGate;
      await route.fulfill({
        json: { contractVersion: "unnc-stage2-v1", provenance },
      });
    },
  );
  await page.route("**/api/local/v2/learning/calendar?*", async (route) => {
    const url = new URL(route.request().url());
    if (mode === "loading") await calendarGate;
    if (mode === "failure")
      return route.fulfill({ status: 503, body: "unavailable" });
    const response = await route.fetch();
    return route.fulfill({
      response,
      contentType: "application/json",
      json: {
        contractVersion: "unnc-stage2-v1",
        calendar: {
          from: url.searchParams.get("from"),
          to: url.searchParams.get("to"),
          coverage: "partial",
          provenance,
          activity:
            mode === "empty"
              ? {}
              : {
                  [today]: {
                    answered: 2,
                    dontKnow: 3,
                    // Settled activity avoids the independent 30s grading poll during request-count assertions.
                    pending: 0,
                    guidedAnswered: 0,
                    guidedPending: 0,
                    sources: [
                      {
                        materialVersionId:
                          "55555555-5555-4555-8555-555555555555",
                        sessionId: "66666666-6666-4666-8666-666666666666",
                        answered: 2,
                        dontKnow: 3,
                        pending: 0,
                        guidedAnswered: 0,
                        guidedPending: 0,
                      },
                    ],
                  },
                },
        },
      },
    });
  });
  await page.route("**/api/local/v2/learning/review-plan?*", async (route) => {
    const url = new URL(route.request().url());
    if (mode === "loading") await gate;
    if (mode === "failure")
      return route.fulfill({ status: 503, body: "unavailable" });
    const response = await route.fetch();
    return route.fulfill({
      response,
      contentType: "application/json",
      json: {
        contractVersion: "unnc-stage2-v1",
        reviewPlan: {
          from: url.searchParams.get("from"),
          to: url.searchParams.get("to"),
          coverage: "partial",
          reviews: [],
        },
      },
    });
  });
  await page.goto(fixture.url + "/", { waitUntil: "commit" });
  const calendar = page.getByRole("region", { name: "学习日历" });
  await calendar.waitFor();
  const taskPanel = calendar.getByRole("region", {
    name: "任务详情",
    includeHidden: true,
  });
  const practicePanel = calendar.getByRole("region", {
    name: "练习详情",
    includeHidden: true,
  });
  const reviewPanel = calendar.getByRole("region", {
    name: "复习详情",
    includeHidden: true,
  });
  const switches = calendar.getByRole("group", {
    name: "日历模块",
    exact: true,
  });
  const active = async (label) =>
    (await switches
      .getByRole("button", { name: label, exact: true })
      .getAttribute("aria-pressed")) === "true";
  const show = async (label) => {
    if (!(await active(label)))
      await switches.getByRole("button", { name: label, exact: true }).click();
  };
  const visible = async (key) => {
    await show({ tasks: "任务", practice: "练习记录", review: "复习" }[key]);
    return { tasks: taskPanel, practice: practicePanel, review: reviewPanel }[
      key
    ];
  };
  assert.equal(await taskPanel.isVisible(), await active("任务"));
  assert.equal(await practicePanel.isVisible(), await active("练习记录"));
  assert.equal(await reviewPanel.isVisible(), await active("复习"));
  assert.equal(await taskPanel.isVisible(), await active("任务"));
  await (await visible("tasks")).getByText("正在核对任务来源…").waitFor();
  await (await visible("practice")).getByText("正在读取练习记录…").waitFor();
  releaseCalendar();
  await (
    await visible("tasks")
  )
    .getByRole("button", { name: /合成今日任务/ })
    .waitFor();
  const taskText = await (await visible("tasks")).textContent();
  assert.ok(
    taskText.indexOf("合成今日任务") < taskText.indexOf("合成逾期任务"),
  );
  await (
    await visible("tasks")
  )
    .getByRole("button", { name: /合成今日任务/ })
    .click();
  await page.getByRole("button", { name: "返回首页", exact: true }).click();
  await page.waitForFunction(
    () =>
      Boolean(document.activeElement?.closest(".calendar-items")) &&
      document.activeElement?.textContent?.includes("合成今日任务"),
  );
  assert.equal(await practicePanel.isVisible(), await active("练习记录"));

  await (await visible("review")).getByText("正在读取复习建议…").waitFor();
  mode = "loaded";
  release();
  await (
    await visible("review")
  )
    .getByText("记录覆盖不完整，暂未找到可核实的复习建议。", { exact: true })
    .waitFor();
  await (
    await visible("review")
  )
    .getByRole("link", { name: "去检测", exact: true })
    .waitFor();
  await (
    await visible("review")
  )
    .getByRole("link", { name: "去做回忆练习", exact: true })
    .waitFor();
  await (
    await visible("review")
  )
    .getByText("每日复习上限", { exact: true })
    .click();
  const itemInput = reviewPanel.getByLabel("每天最多题数");
  await itemInput.waitFor();
  await itemInput.fill("8");
  const beforeSwitch = paths.length;
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const practice = calendar.locator(".calendar-day.is-selected:visible");
    await practice.focus();
    const scrollBeforeSwitch = await page.evaluate(() => scrollY);
    await page.keyboard.press("Space");
    assert.equal(await taskPanel.isVisible(), await active("任务"));
    assert.equal(await practicePanel.isVisible(), await active("练习记录"));
    assert.equal(await reviewPanel.isVisible(), await active("复习"));
    assert.equal(
      await practice.evaluate((el) => document.activeElement === el),
      true,
    );
    assert.equal(
      await practice.evaluate((el) => getComputedStyle(el).outlineColor),
      "rgb(25, 61, 91)",
    );
    assert.ok(
      Math.abs((await page.evaluate(() => scrollY)) - scrollBeforeSwitch) <= 2,
      `panel switch moved scroll at ${width}`,
    );
    assert.equal(await practicePanel.isVisible(), await active("练习记录"));
    assert.equal(await reviewPanel.isVisible(), await active("复习"));
    await show("练习记录");
    assert.match(
      await calendar.locator(".calendar-activity").innerText(),
      /回忆作答\s*2\s*题/,
    );
    assert.match(
      await calendar.locator(".calendar-activity").innerText(),
      /最新标记不会\s*3\s*题/,
    );
    assert.doesNotMatch(
      await calendar.locator(".calendar-activity").innerText(),
      /提示补练/,
    );
    await (
      await visible("practice")
    )
      .getByText("查看统计说明", { exact: true })
      .click();
    await (
      await visible("practice")
    )
      .getByText("理解问答未计入练习数。", { exact: true })
      .waitFor();
    assert.match(
      await (
        await visible("practice")
      )
        .locator(".calendar-activity-details dl")
        .innerText(),
      /提示补练\s*0\s*题/,
    );
    await (
      await visible("practice")
    )
      .getByText("查看统计说明", { exact: true })
      .click();
    await calendar.screenshot({ path: `${out}/practice-${width}.png` });

    assert.equal(await itemInput.inputValue(), "8");
    await calendar.screenshot({ path: `${out}/review-${width}.png` });

    assert.equal(await taskPanel.isVisible(), await active("任务"));
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth + 1,
      ),
      false,
      `overflow at ${width}`,
    );
    await calendar.screenshot({ path: `${out}/tasks-${width}.png` });
  }
  await page.waitForTimeout(200);
  assert.equal(
    paths.length,
    beforeSwitch,
    "switching panels does not fetch data",
  );
  // Let any earlier visibility-change debounce settle before measuring writes.
  await page.waitForTimeout(750);
  const beforeWrite = paths.length;
  await page.evaluate((accountId) => {
    window.dispatchEvent(
      new CustomEvent("workbench-private-write-start", {
        detail: { accountId, prefixes: ["tasks:"], deferRefresh: true },
      }),
    );
    window.dispatchEvent(
      new CustomEvent("workbench-private-write", {
        detail: { accountId, prefixes: ["queue:"] },
      }),
    );
  }, session.account.id);
  await page.waitForTimeout(750);
  assert.equal(
    paths.length,
    beforeWrite,
    "in-progress and unrelated writes do not refresh calendar",
  );
  await page.evaluate(
    (accountId) =>
      window.dispatchEvent(
        new CustomEvent("workbench-private-write", {
          detail: { accountId, prefixes: ["tasks:"] },
        }),
      ),
    session.account.id,
  );
  await page.waitForTimeout(800);
  assert.equal(
    paths.length,
    beforeWrite + 3,
    "completed related write refreshes each calendar resource once",
  );
  const beforeDate = paths.length;
  const otherDay =
    today.slice(0, 8) + (Number(today.slice(8)) <= 2 ? "15" : "01");
  if (!(await page.locator(".calendar-month").isVisible()))
    await calendar.getByRole("button", { name: "展开月历" }).click();
  await calendar
    .locator(".calendar-month")
    .getByRole("button", { name: new RegExp("^" + otherDay) })
    .click();
  assert.equal(await taskPanel.isVisible(), await active("任务"));
  assert.equal(await practicePanel.isVisible(), await active("练习记录"));
  assert.equal(await reviewPanel.isVisible(), await active("复习"));
  assert.equal(
    await calendar.locator(".calendar-summary h3").innerText(),
    otherDay,
  );

  await (
    await visible("practice")
  )
    .getByText(otherDay > today ? "尚未发生。" : "当天记录暂不完整。", {
      exact: true,
    })
    .waitFor();

  assert.equal(await itemInput.inputValue(), "8");
  assert.equal(
    paths.length,
    beforeDate,
    "changing date within the same month does not fetch data",
  );

  await (
    await visible("tasks")
  )
    .getByRole("button", { name: "查看任务中心" })
    .click();
  await page.waitForURL("**/tasks");
  await page.goBack();
  await calendar.waitFor();
  assert.equal(
    await calendar.locator(".calendar-summary h3").innerText(),
    otherDay,
  );
  assert.equal(await taskPanel.isVisible(), await active("任务"));
  assert.equal(await practicePanel.isVisible(), await active("练习记录"));
  assert.equal(await reviewPanel.isVisible(), await active("复习"));

  if (
    (await (
      await visible("review")
    )
      .locator(".review-load-settings")
      .getAttribute("open")) === null
  )
    await (
      await visible("review")
    )
      .getByText("每日复习上限", { exact: true })
      .click();
  await itemInput.waitFor();
  assert.equal(
    await itemInput.inputValue(),
    "8",
    "draft survives leaving and browser back",
  );

  await (
    await visible("practice")
  )
    .getByRole("button", { name: "进入回忆练习" })
    .click();
  await page.waitForURL("**/practice/recall**");
  await page.goBack();
  await calendar.waitFor();
  assert.equal(
    await calendar.locator(".calendar-summary h3").innerText(),
    otherDay,
  );
  assert.equal(await taskPanel.isVisible(), await active("任务"));
  assert.equal(await practicePanel.isVisible(), await active("练习记录"));
  assert.equal(await reviewPanel.isVisible(), await active("复习"));
  mode = "failure";
  await page.reload();
  await calendar.waitFor();

  await (
    await visible("practice")
  )
    .getByText("练习记录暂不可用。", { exact: true })
    .waitFor();

  await (
    await visible("review")
  )
    .getByText("复习建议暂不可用。", { exact: true })
    .waitFor();
  if (
    (await (
      await visible("review")
    )
      .locator(".review-load-settings")
      .getAttribute("open")) === null
  )
    await (
      await visible("review")
    )
      .getByText("每日复习上限", { exact: true })
      .click();
  await itemInput.waitFor();
  assert.equal(
    await itemInput.inputValue(),
    "8",
    "draft survives reload in the same tab",
  );
  await (await visible("review")).getByRole("button", { name: "取消" }).click();
  assert.equal(await itemInput.inputValue(), "10");
  mode = "empty";
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await (
    await visible("review")
  )
    .getByText("记录覆盖不完整，暂未找到可核实的复习建议。", { exact: true })
    .waitFor();
  await (
    await visible("review")
  )
    .getByRole("link", { name: "去检测", exact: true })
    .waitFor();

  await (
    await visible("practice")
  )
    .getByText("当天记录暂不完整。", { exact: true })
    .waitFor();
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      status: "PASS",
      widths: [1280, 390, 320],
      dateFocusReads: 0,
      sameMonthDateReads: 0,
      states: [
        "loading",
        "partial",
        "empty",
        "failure",
        "retry",
        "one module at a time with retained date/settings",
      ],
      out,
    }),
  );
} finally {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await context.close();
  await browser.close();
  await fixture.close();
}
