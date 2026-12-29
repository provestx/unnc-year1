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
const nav = (name) =>
  page
    .locator(".studio-nav-links")
    .getByRole("button", { name, exact: true })
    .click();
const calendar = (request) =>
  new URL(request.url()).pathname === "/api/local/v2/learning/calendar";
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
  const source = await fixture.seedLearning(page.context());
  await nav("日常回忆与错题");
  await page.locator(".practice-mode-guide").waitFor();
  if (await page.locator("[data-preferred-practice-source]").count()) {
    assert.equal(
      (
        await page
          .locator("[data-preferred-practice-source]")
          .first()
          .innerText()
      ).trim(),
      "选择题目",
    );
  }
  assert.equal(
    await page.getByRole("heading", { name: /开始回忆练习/ }).count(),
    0,
  );
  const picker = page.getByRole("combobox", { name: "练习资料", exact: true });
  const materialSearch = page.getByLabel("搜索练习资料", { exact: true });
  await materialSearch.fill("no-matching-practice");
  await button("清空搜索").click();
  assert.ok(
    await materialSearch.evaluate((el) => el === document.activeElement),
  );
  await picker.selectOption(source.materialVersionId);
  await button(/^开始作答 · \d+ 题$/).click();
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
  await nav("练习记录");
  const cards = page.locator(".learning-history-card");
  await cards.first().waitFor();
  const card = cards.first();
  await card.locator(".learning-history-open").waitFor();
  const journal = page.locator(".folio-search");
  await journal.fill("回忆作答");
  assert.equal(await cards.count(), 1);
  await journal.fill("missing-search-term");
  await button("清空搜索").click();
  assert.equal(await journal.inputValue(), "");
  assert.ok(await journal.evaluate((el) => el === document.activeElement));
  const archive = card.getByRole("button", { name: "移入回收站", exact: true });
  assert.equal(await archive.isVisible(), false);
  await card.locator(".history-more summary").click();
  await archive.click();
  await button("保留练习").click();
  assert.equal(await cards.count(), 1);
  await archive.click();
  await button("确认移入回收站").click();
  await cards.first().waitFor({ state: "hidden" });
  await page.getByLabel("显示回收站记录").check();
  await card.locator(".learning-history-open").click();
  await button("恢复练习").click();
  await card.locator(".history-more").waitFor();
  console.log("History confirmation, archive and restore passed");
  // Refresh as soon as Restore is reflected. Do not drain background reads.
  await page.reload({ waitUntil: "domcontentloaded" });
  await card.locator(".history-more").waitFor();
  // Interrupt a real calendar request, first by switching tabs, then by
  // reloading the active page. Only synchronize on dispatch, not completion.
  for (const action of ["switch", "reload"]) {
    const started = page.waitForRequest(calendar);
    await nav("今天");
    const interrupted = await started;
    if (action === "reload") {
      const nextRead = page.waitForResponse(
        (res) =>
          res.request() !== interrupted &&
          calendar(res.request()) &&
          (res.ok() || res.status() === 304),
      );
      await page.reload({ waitUntil: "domcontentloaded" });
      await nextRead;
      await page.locator(".calendar-summary-overview").first().waitFor();
    }
    await nav("练习记录");
    await card.locator(".history-more").waitFor();
    const response = await fixture.api(
      page.context(),
      "/api/local/v2/learning/session?sessionId=" + sessionId,
    );
    assert.ok(response.ok());
    const { session } = await response.json();
    assert.equal(session.state, "active");
    assert.equal(session.answers[0].text, "SYNTHETIC_ORIGINAL");
    console.log("Restored session and answer intact after", action);
  }
  assert.deepEqual(pageErrors, []);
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
  await button("需复习或未完成").click();
  await page.getByText(/当前显示 .* 题/).waitFor();
  assert.ok(await question.isVisible());
  await button("全部题目").click();
  await question.getByText(/暂不根据本次反馈/).waitFor();
  const receipt = page.locator(".plan-rows button").first();
  await receipt.getByText("暂不根据本次反馈安排", { exact: true }).waitFor();
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.evaluate(() => window.scrollTo(0, 0));
  const spread = await question.evaluate((first) => {
    const box = first.getBoundingClientRect();
    const plan = document
      .querySelector(".plan-receipt")
      .getBoundingClientRect();
    return (
      plan.right <= box.left && box.top >= 0 && box.top + 100 <= innerHeight
    );
  });
  assert.ok(spread, "first question starts alongside the review schedule");
  await page.setViewportSize(viewport);
  assert.doesNotMatch(await receipt.innerText(), /已排期|建议 ·/);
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
