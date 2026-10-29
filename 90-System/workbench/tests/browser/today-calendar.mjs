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
  await fixture.login(page, "provest");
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
  await calendar
    .getByText(/回忆作答 1 题 · 最新标记不会 1 题 · 待反馈 1 题/)
    .waitFor();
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
    if (width < 700 && !(await page.locator(".calendar-month").isVisible()))
      await calendar.getByRole("button", { name: "展开月历" }).click();
    const tomorrowButton = calendar
      .locator(".calendar-month")
      .getByRole("button", { name: new RegExp("^" + tomorrow) });
    if (!(await tomorrowButton.count()))
      await calendar.getByRole("button", { name: "下个月" }).click();
    await calendar
      .locator(".calendar-month")
      .getByRole("button", { name: new RegExp("^" + tomorrow) })
      .click();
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
  await calendar.getByText("加入任务中心", { exact: true }).first().click();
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
  assert.equal(arranged.status(), 200, await arranged.text());
  const receipt = await arranged.json();
  await calendar
    .getByRole("button", { name: "在任务中心查看", exact: true })
    .waitFor();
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
  await page.goto(fixture.url + "/tasks/" + receipt.task.id);
  const taskStart = page.getByRole("button", { name: "开始复习", exact: true });
  await taskStart.waitFor();
  await taskStart.click();
  const retryPractice = page.getByRole("region", { name: "回忆练习作答页" });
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
  );
  assert.equal(snapshotResponse.status(), 200);
  const snapshot = await snapshotResponse.json();
  assert.equal(
    snapshot.tasks.find((task) => task.id === receipt.task.id)?.completed,
    true,
  );
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole("link", { name: "今天", exact: true }).first().click();
  await page.locator(".today-tasks").waitFor();
  await page.waitForFunction(
    (title) =>
      !document.querySelector(".today-tasks")?.textContent.includes(title),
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
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      status: "PASS",
      widths: [1280, 390, 320],
      source: "synthetic local worker",
      out,
    }),
  );
} finally {
  await context.close();
  await browser.close();
  await fixture.close();
}
