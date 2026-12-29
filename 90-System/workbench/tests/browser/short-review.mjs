// Built site with a local Worker and disposable account. No external provider or production data.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";

const fixture = await startNativeFixture({
  usernames: ["native_alice"],
  exams: true,
  questionCount: 4,
  reviewSuggestions: true,
});
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
});
const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
  locale: "zh-CN",
  timezoneId: "Asia/Shanghai",
});
const errors = [],
  external = [],
  writes = [];
const page = await context.newPage();
page.setDefaultTimeout(45000);
page.on("pageerror", (error) => errors.push(error.message));
await context.route("**/*", (r) => {
  const u = new URL(r.request().url());
  if (u.origin !== fixture.url) {
    external.push(u.origin);
    return r.abort();
  }
  if (r.request().method() === "POST") writes.push(u.pathname);
  return r.continue();
});
const api = async (route, data) => {
  const response = await fixture.api(context, "/api/local/v2/" + route, data);
  assert.equal(response.status(), 200, await response.text());
  return response.json();
};
const shots = process.env.SHORT_REVIEW_EVIDENCE;
if (shots) fs.mkdirSync(shots, { recursive: true });
async function capture(name) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((r) =>
      requestAnimationFrame(() => requestAnimationFrame(r)),
    );
  });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    name + " overflows",
  );
  if (shots)
    await page.screenshot({
      path: path.join(shots, name + ".png"),
      animations: "disabled",
    });
}
const button = (name, root = page) =>
  root.getByRole("button", { name, exact: typeof name === "string" });
const visit = (route) => page.goto(fixture.url + route);
const today = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai",
}).format(new Date());
try {
  await fixture.login(page);
  const seed = await fixture.seedLearning(context);
  const { receipt } = await api("learning/open", {
    operationId: randomUUID(),
    mode: "recall",
    source: {
      materialVersionId: seed.materialVersionId,
      setId: seed.initial.setId,
      setRevision: seed.initial.revision,
      questionIds: seed.initial.questions.map((q) => q.questionId),
    },
  });
  const id = receipt.sessionId;
  const read = async (sid) =>
    (await api("learning/session?sessionId=" + sid)).session;
  for (const q of seed.initial.questions) {
    await api("learning/answer", {
      operationId: randomUUID(),
      sessionId: id,
      expectedRevision: (await read(id)).revision,
      questionId: q.questionId,
      answerKind: "dont_know",
      answer: "",
      draft: true,
    });
  }
  const original = await read(id);
  await visit("/practice/reports/" + id);
  const quick = page.locator(".short-review-box");
  await quick.waitFor();
  await button(
    "回看或修改作答",
    page.locator(".report-summary-actions"),
  ).waitFor();
  const schedule = button(/安排.*复测.*2 题/, quick);
  await schedule.waitFor();
  assert.equal(await quick.locator(".short-review-targets button").count(), 2);
  assert.match(await quick.innerText(), /约 5 分钟/);
  await button("安排本轮剩余 4 题").waitFor();
  for (const [width, height] of [
    [320, 568],
    [1280, 900],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    await capture("report-" + width);
    const box = await schedule.boundingBox();
    assert.ok(box.height >= 44);
    assert.ok(
      await schedule.evaluate((el) => {
        const { top, bottom, left, width } = el.getBoundingClientRect();
        return [top + 2, bottom - 2].every((y) =>
          el.contains(document.elementFromPoint(left + width / 2, y)),
        );
      }),
      `Review action must clear both nav bars at ${width}×${height} (y=${box.y}, height=${box.height})`,
    );
  }
  assert.equal(writes.filter((p) => p.endsWith("/arrange-review")).length, 0);
  await schedule.click();
  await page.getByText(/已安排短复测.*2\/2/).waitFor();
  await button("安排本轮剩余 2 题").waitFor();
  assert.equal(writes.filter((p) => p.endsWith("/arrange-review")).length, 2);
  const results = (await api("learning/review-results?sessionId=" + id))
    .results;
  const planned = results.filter((r) => r.scheduled);
  assert.equal(planned.length, 2);
  assert.ok(
    planned.every((x) => x.shortReviewId === original.answers[0].answerId),
  );
  assert.deepEqual(
    planned.map((x) => x.answerId),
    original.answers.slice(0, 2).map((a) => a.answerId),
  );
  console.log("PASS two confirmed tasks from four questions; no third write");
  // Bring both dates forward explicitly in this disposable fixture.
  for (const row of planned) {
    const result = await api(
      "learning/review-arrangement-receipt?" +
        new URLSearchParams({
          operationId: row.taskId.slice(5),
          sessionId: id,
          answerId: row.answerId,
          date: row.scheduledDate,
        }),
    );
    await api("tasks/save", {
      opId: randomUUID(),
      kind: "update",
      pageId: row.taskId,
      baseVersion: result.task.version,
      patch: { due: today },
    });
  }
  await visit("/today");
  const card = page.locator(".short-review-card").first();
  await card.getByText(/剩余 2 题/).waitFor();
  const start = button("开始复测", card);
  await start.first().waitFor();
  assert.equal(await start.count(), 2);
  await capture("today");
  await start.first().click();
  await button("第 1 题选择不会").waitFor();
  const firstId = new URL(page.url()).searchParams.get("psid");
  assert.equal((await read(firstId)).reviewBasis.answerId, planned[0].answerId);
  await button("第 1 题选择不会").click();
  await button("继续下一题").waitFor();
  await visit("/practice/reports/" + firstId);
  await button("继续下一题").waitFor();
  await page.locator(".review-comparison summary").click();
  await page.getByRole("heading", { name: "上次 · 不会" }).waitFor();
  await page.getByRole("heading", { name: "这次 · 不会" }).waitFor();
  await capture("compare");
  await button("继续下一题").click();
  await button("第 1 题选择不会").waitFor();
  const secondId = new URL(page.url()).searchParams.get("psid");
  assert.notEqual(secondId, firstId);
  assert.equal(
    (await read(secondId)).reviewBasis.answerId,
    planned[1].answerId,
  );
  await page.reload();
  await page
    .locator(
      ".recall-answer-page, .practice-overview, .saved-practice, .private-learning",
    )
    .first()
    .waitFor();
  assert.equal(new URL(page.url()).searchParams.get("psid"), secondId);
  await visit("/today");
  await card.getByText(/剩余 1 题/).waitFor();
  await button("继续复测", card).waitFor();
  await capture("resume");
  await button("继续复测", card).click();
  await button("第 1 题选择不会").waitFor();
  assert.equal(new URL(page.url()).searchParams.get("psid"), secondId);
  await button("第 1 题选择不会").click();
  await page.getByText(/已记录“不会”。查看本轮结果/).waitFor();
  for (const sessionId of [firstId, secondId]) {
    const { results } = await api(
      "learning/review-results?sessionId=" + sessionId,
    );
    assert.equal(results.length, 1);
    assert.equal(results[0].round, "completed");
    assert.equal(results[0].nextReview, undefined);
  }
  assert.equal(writes.filter((p) => p.endsWith("/arrange-review")).length, 2);
  console.log(
    "PASS today, linked review, comparison, next question, resume on refresh, both tasks completed",
  );
  await visit("/exams");
  const course = page.getByLabel("考试课程", { exact: true });
  await course.waitFor();
  if (
    (await course.inputValue()) !==
    seed.confirmationInput.classification.courseId
  )
    await course.selectOption(seed.confirmationInput.classification.courseId);
  await page.locator(".exam-sprint>summary").click();
  const plan = page.locator(".exam-sprint");
  await plan.getByLabel("每天可用时间").selectOption("15");
  const available = plan.getByRole("checkbox");
  assert.equal(await available.count(), 7);
  await available.nth(2).uncheck();
  await plan.getByText("休息日", { exact: true }).waitFor();
  await plan.getByText(/未排入的建议 · 1 项/).waitFor();
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await plan.scrollIntoViewIfNeeded();
    await capture("sprint-" + width);
  }
  await page.getByRole("checkbox", { name: /Opportunity cost/ }).check();
  await page.getByLabel("资料用途", { exact: true }).selectOption("course");
  await button("用现有题练习").waitFor();
  assert.ok(
    !writes.some(
      (p) =>
        p.endsWith("/exams") ||
        p.endsWith("/tasks/save") ||
        p.endsWith("/grade"),
    ),
  );
  await button(/新增待办/, plan)
    .first()
    .click();
  await page.waitForURL(/\/tasks/);
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll("input,textarea")).some((el) =>
      el.value.includes("复测上次没答出的题"),
    ),
  );
  assert.ok(!writes.some((p) => p.endsWith("/tasks/save")));
  await capture("task-draft");
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  console.log(
    "PASS 7-day preview, rest day, no writes without explicit save, existing-question fallback",
  );
} catch (error) {
  console.log("FAILED", String(error).slice(0, 400), errors, external);
  console.log((await page.locator("body").innerText()).slice(0, 1850));
  if (shots)
    await page
      .screenshot({ path: path.join(shots, "error.png") })
      .catch(() => {});
  throw error;
} finally {
  await browser.close();
  await fixture.close();
}
