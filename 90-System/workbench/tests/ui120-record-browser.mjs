// Isolated local Worker, synthetic account and course materials. Only the
// malformed grade + no-plan pair at the end is injected for audit 03.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { launchBrowser, localPage } from "./ui120-engine.mjs";
import { startNativeFixture } from "./browser/native-fixture.mjs";
const fixture = await startNativeFixture({
  usernames: ["provest"],
  questionCount: 3,
});
const browser = await launchBrowser();
const viewport = process.env.RECORD_COMPACT
  ? { width: 320, height: 568 }
  : { width: 390, height: 844 };
const page = await localPage(browser, { viewport });
page.setDefaultTimeout(15000);
const pageErrors = [];
page.on("pageerror", (err) => pageErrors.push(err.message));
// A full document navigation interrupts reads triggered by record restoration.
// Finish the real readback before installing the synthetic report routes.
const reads = new Set();
page.on("request", (req) => {
  if (req.url().includes("/api/local/v2/")) reads.add(req);
});
page.on("requestfinished", (req) => reads.delete(req));
page.on("requestfailed", (req) => reads.delete(req));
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
  // Wait through the route restoration frames before checking the final position.
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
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
  console.log(viewport.width, mode, box);
  assert.ok(box.top >= 0 && box.bottom <= box.dock && box.hit);
}
try {
  await fixture.login(page, "provest");
  // Finish the signed-in dashboard reads before seeding a new course externally.
  await page.waitForLoadState("networkidle");
  const source = await fixture.seedLearning(page.context());
  await page
    .locator(".studio-nav-links")
    .getByRole("button", { name: "回忆练习", exact: true })
    .click();
  await page.locator(".practice-mode-guide").waitFor();
  if (await page.locator("[data-preferred-practice-source]").count()) {
    assert.equal(
      (
        await page
          .locator("[data-preferred-practice-source]")
          .first()
          .innerText()
      ).trim(),
      "开始练习",
    );
  }
  assert.equal(
    await page.getByRole("heading", { name: /开始回忆练习/ }).count(),
    0,
  );
  const picker = page.getByRole("combobox", { name: "练习课件", exact: true });
  await picker.selectOption(source.materialVersionId);
  await button("开始个人练习").click();
  await visibleEditor("scroll");
  await button("单题聚焦").click();
  await visibleEditor("focus");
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
  await page
    .locator(".studio-nav-links")
    .getByRole("button", { name: "练习记录", exact: true })
    .click();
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
  const deadline = Date.now() + 15000;
  while (reads.size && Date.now() < deadline) await page.waitForTimeout(50);
  assert.equal(reads.size, 0, "post-restore requests settled");
  let answerId;
  const operationId = randomUUID(),
    attemptId = randomUUID();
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
      operationId,
      attemptId,
      requestHash: "c".repeat(64),
      state: "complete",
      delivery: "returned",
      answerIds: [answerId],
    };
    await route.fulfill({ response, json });
  });
  await page.route("**/api/local/v2/learning/review-results?*", async (route) =>
    route.fulfill({
      response: await route.fetch(),
      json: { results: [{ answerId, state: "no_plan" }] },
    }),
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
    // A session revalidation temporarily hides the whole page. Read the
    // visible heading and body together, after the disclosure has settled.
    const snapshot = await page.waitForFunction((expanded) => {
      if (
        document.documentElement.hasAttribute("data-workbench-session-hidden")
      )
        return false;
      const question = document.querySelector("#report-question-0");
      const details = question?.querySelector(".report-feedback-details");
      const label = details?.querySelector("summary")?.innerText;
      if (details?.open !== expanded || !label || !question?.innerText)
        return false;
      return { label, text: question.innerText };
    }, expanded);
    const { label, text } = await snapshot.jsonValue();
    assert.match(label, /结果待确认/);
    assert.match(text, /暂不根据本次反馈/);
    assert.doesNotMatch(
      text,
      /正确|已答对|本次答对|无需额外安排|SYNTHETIC_CORRECT/,
    );
    if (expanded) assert.match(text, /SYNTHETIC_ORIGINAL/);
  }
  console.log(
    "Synthetic malformed report, disclosure and review advice passed",
  );
  assert.deepEqual(pageErrors, []);
} catch (error) {
  console.log(
    page.url(),
    await page.locator("body").innerText(),
    await page.evaluate(() => [
      document.documentElement.outerHTML.slice(0, 160),
      document.body.textContent.slice(0, 280),
    ]),
  );
  throw error;
} finally {
  await browser.close();
  await fixture.close();
}
