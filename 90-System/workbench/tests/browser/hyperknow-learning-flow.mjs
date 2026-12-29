// Built app + real local auth/Worker/D1/R2. Synthetic provest only; no production or real AI.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";
const evidence = "/tmp/unnc-hyperknow-evidence";
fs.mkdirSync(evidence, { recursive: true });
const fixture = await startNativeFixture({
  usernames: ["provest"],
  questionCount: 6,
});
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
const context = await browser.newContext({
  viewport: { width: 1280, height: 900 },
});
const page = await context.newPage(),
  errors = [],
  external = [],
  checks = [];
page.setDefaultTimeout(20000);
page.on("pageerror", (error) => errors.push(error.message));
await context.route("**/*", (route) => {
  if (new URL(route.request().url()).origin === fixture.url)
    return route.continue();
  external.push(route.request().url());
  return route.abort();
});
async function home() {
  await page.goto(fixture.url);
  await page.locator(".today-continuation[aria-busy=false]").waitFor();
}
async function chooseSaved(sessionId) {
  const box = page.locator(".today-continuation");
  const choice = box.getByRole("combobox", {
    name: "改选本次学习",
    exact: true,
  });
  if (!(await choice.isVisible()))
    await box.locator("summary").filter({ hasText: "改选本次学习" }).click();
  await choice.selectOption(sessionId);
}
async function api(route, body) {
  const response = await fixture.api(context, "/api/local/v2/" + route, body);
  assert.equal(response.status(), 200, await response.text());
  return response.json();
}
async function shot(name) {
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
  );
  await page.screenshot({
    path: path.join(evidence, name + ".png"),
    fullPage: true,
    animations: "disabled",
  });
}
try {
  await fixture.login(page, "provest");
  await page
    .getByRole("heading", { name: "从课程资料开始", exact: true })
    .waitFor();
  await page.locator(".nav-item").filter({ hasText: "课程与资料" }).click();
  await page.waitForURL(/\/courses/);
  await page.getByRole("link", { name: "掌握情况", exact: true }).waitFor();
  await page.getByRole("link", { name: "处理队列", exact: true }).waitFor();
  checks.push(
    "course parent opens courses; monitor and processing remain linked",
  );
  const source = await fixture.seedLearning(context);
  assert.equal(source.initial.questions.length, 6);
  await page.goto(fixture.url + "/practice/recall");
  const practiceRoot = page.getByRole("region", {
    name: "回忆练习首页",
    exact: true,
  });
  await practiceRoot
    .getByRole("button", { name: "选择课程资料", exact: true })
    .waitFor();
  const materialChoice = practiceRoot.getByRole("combobox", {
    name: "练习资料",
    exact: true,
  });
  await materialChoice.selectOption(source.materialVersionId);
  await page.waitForURL(
    (url) => url.searchParams.get("mid") === source.materialVersionId,
  );
  await page.goto(
    fixture.url + "/practice/recall?mid=" + source.materialVersionId,
  );
  await page.getByRole("button", { name: "快速 3 题", exact: true }).waitFor();
  const picker = page.locator(".learning-question-picker");
  await picker.locator(".learning-question-list > summary").click();
  await page.getByText(/北京时间.*剩余.*题；练习费用余额/).waitFor();
  await page.waitForFunction(
    () =>
      document.querySelectorAll(".learning-question-picker input:checked")
        .length === 3,
  );
  assert.equal(await picker.locator("input:checked").count(), 3);
  const checkedIndices = () =>
    picker
      .locator("input[type=checkbox]")
      .evaluateAll((nodes) =>
        nodes.flatMap((node, index) => (node.checked ? [index] : [])),
      );
  assert.deepEqual(await checkedIndices(), [0, 2, 4]);
  await page.getByRole("button", { name: "快速 3 题", exact: true }).click();
  assert.deepEqual(await checkedIndices(), [1, 3, 5]);
  await picker.locator("input[type=checkbox]").nth(0).check();
  await page.getByRole("button", { name: "刷新额度", exact: true }).click();
  await page
    .getByRole("button", { name: "刷新额度", exact: true })
    .waitFor({ state: "visible" });
  assert.deepEqual(await checkedIndices(), [0, 1, 3, 5]);
  await page.getByRole("button", { name: "标准 5 题", exact: true }).click();
  assert.equal(await picker.locator("input:checked").count(), 5);
  await page
    .getByRole("button", { name: "全部 6 题", exact: true })
    .click();
  assert.equal(await picker.locator("input:checked").count(), 6);
  await page.getByRole("button", { name: "自选题目", exact: true }).click();
  assert.equal(await picker.locator("input:checked").count(), 0);
  assert.equal(
    await page
      .getByRole("button", { name: /^开始作答 · \d+ 题$/, exact: true })
      .isDisabled(),
    true,
  );
  await picker.locator("input[type=checkbox]").nth(5).check();
  await picker.getByText(/本轮 1 题/).waitFor();
  // Create an older long session via the real endpoint, then start a new short session in the UI.
  const long = await api("learning/open", {
    operationId: randomUUID(),
    source: {
      materialVersionId: source.materialVersionId,
      setId: source.initial.setId,
      setRevision: source.initial.revision,
      questionIds: source.initial.questions.map((q) => q.questionId),
    },
    mode: "recall",
  });
  let old = (await api("learning/session?sessionId=" + long.receipt.sessionId))
    .session;
  await api("learning/answer", {
    operationId: randomUUID(),
    sessionId: old.sessionId,
    expectedRevision: old.revision,
    questionId: old.source.questions[0].questionId,
    answer: "OLD_LONG_PROGRESS_PRESERVED",
  });
  await page.getByRole("button", { name: "快速 3 题", exact: true }).click();
  await shot("short-setup-desktop");
  await page.getByRole("button", { name: /^开始作答 · \d+ 题$/, exact: true }).click();
  await page
    .getByRole("textbox", { name: "第 1 题作答", exact: true })
    .waitFor();
  const shortId = new URL(page.url()).searchParams.get("psid");
  assert.notEqual(shortId, old.sessionId);
  const grade = page.getByRole("button", { name: "开始 AI 批改", exact: true });
  for (let index = 1; index <= 3; index++) {
    assert.equal(await grade.isDisabled(), index === 1);
    const savedResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/local/v2/learning/answer" &&
        response.request().method() === "POST",
    );
    await page
      .getByRole("textbox", { name: `第 ${index} 题作答`, exact: true })
      .fill(`Synthetic complete answer ${index}.`);
    assert.equal((await savedResponse).status(), 200);
    await page.getByText("作答已自动保存并确认", { exact: true }).waitFor();
    const current = (await api("learning/session?sessionId=" + shortId))
      .session;
    assert.equal(
      current.answers.find(
        (answer) =>
          answer.questionId === current.source.questions[index - 1].questionId,
      )?.text,
      `Synthetic complete answer ${index}.`,
    );
    if (index === 1) {
      await page.reload();
      await page
        .getByRole("textbox", { name: "第 2 题作答", exact: true })
        .waitFor();
      assert.equal(
        await page
          .getByRole("textbox", { name: "第 1 题作答", exact: true })
          .inputValue(),
        "Synthetic complete answer 1.",
      );
    }
  }
  assert.equal(await page.locator("textarea").count(), 3);
  await page.setViewportSize({ width: 390, height: 844 });
  await shot("short-answers-mobile");
  await grade.click();
  await page.locator("[data-report-phase=complete]").waitFor();
  await page.getByText("已批改 3 / 3 题", { exact: false }).waitFor();
  await page
    .getByRole("button", { name: "回看本轮资料", exact: true })
    .waitFor();
  await shot("three-question-report-mobile");
  old = (await api("learning/session?sessionId=" + old.sessionId)).session;
  assert.equal(old.source.questions.length, 6);
  assert.equal(old.answers[0].text, "OLD_LONG_PROGRESS_PRESERVED");
  checks.push(
    "3/5/custom/long selections; zero disabled; three-question save/reload/grade/report chain; old long progress untouched",
  );
  await home();
  const card = page.locator(".today-current-learning");
  await card
    .locator(".today-material-title")
    .getByText(source.filename, { exact: true })
    .waitFor();
  await card.getByText("继续位置：第 2/6 题", { exact: true }).waitFor();
  await card.locator("summary").filter({ hasText: "改选本次学习" }).click();
  await card.getByText(/剩余 5 题待作答/).waitFor();
  await chooseSaved(shortId);
  await card
    .getByRole("button", { name: "查看批改报告", exact: true })
    .waitFor();
  if (
    !(await card
      .getByRole("combobox", { name: "改选本次学习", exact: true })
      .isVisible())
  )
    await card.locator("summary").filter({ hasText: "改选本次学习" }).click();
  await card.getByText(/按你的改选/).waitFor();
  await chooseSaved(old.sessionId);
  await card.getByRole("button", { name: "继续作答", exact: true }).click();
  await page
    .getByRole("textbox", { name: "第 2 题作答", exact: true })
    .waitFor();
  assert.equal(
    await page
      .getByRole("textbox", { name: "第 1 题作答", exact: true })
      .inputValue(),
    "OLD_LONG_PROGRESS_PRESERVED",
  );
  checks.push(
    "homepage prioritizes saved unfinished session and allows switching/resuming exact history",
  );
  const fixtureToday = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const shiftDay = (days) => {
    const date = new Date(`${fixtureToday}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  };
  await page.route("**/api/local/data", async (route) => {
    const response = await route.fetch(),
      data = await response.json();
    data.today = fixtureToday;
    data.tasks = Array.from({ length: 8 }, (_, i) => ({
      pageId: randomUUID(),
      id: "SYN" + i,
      title: "SYNTHETIC_TASK_" + i,
      due: i < 5 ? shiftDay(-3) : i === 5 ? fixtureToday : shiftDay(2),
      completed: false,
      archived: false,
      courses: [],
      optional: false,
    }));
    await route.fulfill({ response, json: data });
  });
  await home();
  await page.getByText("5 项逾期 · 1 项当前未完成", { exact: true }).waitFor();
  await page.getByRole("button", { name: /^SYNTHETIC_TASK_5/ }).waitFor();
  await page.locator("summary").filter({ hasText: "历史逾期需关注" }).click();
  for (let i = 0; i < 6; i++)
    await page
      .getByRole("button", { name: new RegExp(`^SYNTHETIC_TASK_${i}`) })
      .waitFor();
  const expandMonth = page.getByRole("button", {
    name: "展开月历",
    exact: true,
  });
  if (await expandMonth.isVisible()) await expandMonth.click();
  await page
    .getByRole("button", { name: new RegExp(`^${shiftDay(2)}`) })
    .first()
    .click();
  for (let i = 6; i < 8; i++)
    await page
      .getByRole("button", { name: new RegExp(`^SYNTHETIC_TASK_${i}`) })
      .waitFor();
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await shot("home-groups-" + width);
  }
  await page.route("**/api/local/v2/learning/history", (route) =>
    route.fulfill({ status: 503, body: "synthetic failure" }),
  );
  await chooseSaved(shortId);
  await page
    .getByText("最近学习读取失败，暂时无法确认进度。", { exact: true })
    .waitFor();
  assert.equal(await card.getByText(/剩余 \d+ 题待作答/).count(), 0);
  assert.equal(
    await page
      .locator(".today-learning-choice option")
      .filter({ hasText: /剩余/ })
      .count(),
    0,
  );
  checks.push(
    "task groups retain all tasks with overdue expansion, both viewports fit; failed history never invents progress",
  );
  await page.unroute("**/api/local/v2/learning/history");
  const assisted = await api("learning/open", {
    operationId: randomUUID(),
    mode: "understanding",
    understanding: { question: "Explain this synthetic source." },
    source: {
      materialVersionId: source.materialVersionId,
      setId: source.initial.setId,
      setRevision: source.initial.revision,
      questionIds: [source.initial.questions[0].questionId],
    },
  });
  await home();
  assert.equal(
    await page
      .locator(
        `.today-learning-choice option[value="${assisted.receipt.sessionId}"]`,
      )
      .count(),
    0,
    "understanding remains outside normal homepage practice continuation",
  );
  await page.goto(
    fixture.url +
      "/practice/recall?mid=" +
      source.materialVersionId +
      "&psid=" +
      assisted.receipt.sessionId,
  );
  await page
    .getByRole("region", { name: "我的理解记录", exact: true })
    .waitFor();
  assert.equal(new URL(page.url()).searchParams.get("hmode"), "understanding");
  assert.equal(
    new URL(page.url()).searchParams.get("hsid"),
    assisted.receipt.sessionId,
  );
  assert.equal(
    await page
      .getByRole("textbox", { name: "第 1 题作答", exact: true })
      .count(),
    0,
  );
  await page.goto(
    fixture.url + "/courses?ctab=materials&mid=" + source.materialVersionId,
  );
  const materialCard = page.getByRole("dialog", {
    name: source.filename,
    exact: true,
  });
  await materialCard
    .getByRole("button", { name: "帮我理解", exact: true })
    .click();
  await materialCard
    .getByRole("region", { name: "帮我理解当前资料", exact: true })
    .getByText(/资料原文 · 可核对来源/)
    .waitFor();
  await shot("integrated-understanding-material-card");
  checks.push(
    "understanding omitted from ordinary continuation; recall deep link opens its exact understanding record; course modal exposes source-scoped understanding entry",
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  console.log(
    JSON.stringify({
      status: "PASS",
      checks,
      evidence,
      account: "isolated synthetic provest",
      productionWrites: 0,
      realModelCalls: 0,
    }),
  );
} finally {
  await browser.close();
  await fixture.close();
}
