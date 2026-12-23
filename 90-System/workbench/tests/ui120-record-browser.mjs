// Isolated local Worker, synthetic account and course materials. Only the
// malformed grade + no-plan pair at the end is injected for audit 03.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";
import { startNativeFixture } from "./browser/native-fixture.mjs";
const fixture = await startNativeFixture({
  usernames: ["provest"],
  questionCount: 3,
});
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
page.setDefaultTimeout(15000);
const button = (name) => page.getByRole("button", { name, exact: true });
const go = (path) => page.goto(fixture.url + path);
const first = page.getByRole("textbox", { name: "第 1 题作答", exact: true });
async function visibleEditor(mode) {
  await first.waitFor();
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(
    () => document.activeElement?.textContent === "第 1 题",
  );
  await page.waitForFunction(
    () => {
      const e = document.querySelector("textarea[data-guide-question]");
      return (
        e &&
        e.getBoundingClientRect().top > 0 &&
        e.getBoundingClientRect().bottom < innerHeight - 60
      );
    },
    null,
    { timeout: 5000 },
  );
  const box = await first.evaluate((el) => {
    const rect = el.getBoundingClientRect(),
      dock = document.querySelector(".studio-topbar").getBoundingClientRect();
    return {
      top: rect.top,
      bottom: rect.bottom,
      dock: dock.top,
      hit:
        document.elementFromPoint(
          rect.x + rect.width / 2,
          rect.y + rect.height / 2,
        ) === el,
    };
  });
  console.log(mode, box);
  assert.ok(box.top >= 0 && box.bottom <= box.dock && box.hit);
}
try {
  await fixture.login(page, "provest");
  const source = await fixture.seedLearning(page.context());
  await go("/practice/recall");
  await page.locator(".practice-mode-guide").waitFor();
  assert.equal(
    await page.getByRole("heading", { name: /开始回忆练习/ }).count(),
    0,
  );
  const picker = page.getByRole("combobox", { name: "练习课件", exact: true });
  await picker.selectOption(source.materialVersionId);
  await button("开始个人练习").click();
  await visibleEditor("390 scroll");
  await button("单题聚焦").click();
  await visibleEditor("390 focus");
  const prev = await button("上一题").boundingBox(),
    next = await button("下一题").boundingBox();
  assert.equal(prev.y, next.y);
  const sessionId = new URL(page.url()).searchParams.get("psid");
  assert.ok(sessionId);
  const saved = page.waitForResponse(
    (res) => res.url().endsWith("/learning/answer") && res.ok(),
  );
  await first.fill("SYNTHETIC_ORIGINAL");
  await saved;
  await go("/history");
  const cards = page.locator(".learning-history-card");
  await cards.first().waitFor();
  const card = cards.first();
  await card.locator(".learning-history-open").waitFor();
  assert.equal(await button("删除记录").isVisible(), false);
  await card.locator(".history-more summary").click();
  page.once("dialog", (dialog) => dialog.dismiss());
  await button("删除记录").click();
  assert.equal(await cards.count(), 1);
  page.once("dialog", (dialog) => dialog.accept());
  await button("删除记录").click();
  await cards.first().waitFor({ state: "hidden" });
  await page.getByLabel("显示已删除记录").check();
  await card.locator(".learning-history-open").click();
  await button("恢复练习").click();
  await card.locator(".history-more").waitFor();
  console.log("History confirmation, archive and restore passed");
  let answerId;
  await page.route("**/api/local/v2/learning/session?*", async (route) => {
    const response = await route.fetch(),
      json = await response.json();
    const session = json.session,
      a = session.answers[0];
    answerId = a.answerId;
    a.grade = {
      answerId,
      questionId: a.questionId,
      verdict: "correct",
      errorKind: "none",
      feedback: "SYNTHETIC_CORRECT",
      nextPrompt: "Synthetic question?",
      sources: session.source.questions[0].sources,
      report: { missingPoints: [], allPoints: ["SYNTHETIC_POINT"] },
      formatIssues: [
        { field: "report", raw: "SYNTHETIC_ISSUE", truncated: false },
      ],
    };
    session.job = {
      operationId: randomUUID(),
      attemptId: randomUUID(),
      requestHash: "c".repeat(64),
      state: "complete",
      delivery: "returned",
      answerIds: [answerId],
    };
    await route.fulfill({ response, json });
  });
  await page.route("**/api/local/v2/learning/review-results?*", (route) =>
    route.fulfill({ json: { results: [{ answerId, state: "no_plan" }] } }),
  );
  await go("/practice/reports/" + sessionId);
  const question = page.locator("#report-question-0");
  const summary = question.locator(".report-feedback-details summary").first();
  await summary.waitFor();
  await question.getByText(/暂不根据本次反馈/).waitFor();
  for (const expanded of [true, false, true]) {
    if (
      (await question
        .locator(".report-feedback-details")
        .evaluate((e) => e.open)) !== expanded
    )
      await summary.click();
    assert.match(await summary.innerText(), /结果待确认/);
    assert.doesNotMatch(
      await question.innerText(),
      /正确|已答对|本次答对|无需额外安排|SYNTHETIC_CORRECT/,
    );
    if (expanded)
      assert.match(await question.innerText(), /SYNTHETIC_ORIGINAL/);
  }
  console.log(
    "Synthetic malformed report, disclosure and review advice passed",
  );
} catch (error) {
  console.log(page.url(), await page.locator("body").innerText());
  throw error;
} finally {
  await browser.close();
  await fixture.close();
}
