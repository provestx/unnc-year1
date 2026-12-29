// The default synthetic model includes a forbidden sources field. This yields
// saved feedback with formatIssues, not a confirmed grade or a blank answer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { launchBrowser, localPage } from "../ui120-engine.mjs";
import { startNativeFixture } from "./native-fixture.mjs";

test(
  "history and report agree on a malformed grade and a blank after a real submission",
  { timeout: 160000 },
  async (t) => {
    const user = "grade_counts";
    const fixture = await startNativeFixture({
      usernames: [user],
      emptyAccounts: [user],
      questionCount: 2,
    });
    t.after(() => fixture.close());
    const browser = await launchBrowser();
    t.after(() => browser.close());
    const page = await localPage(browser, {
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      reducedMotion: "reduce",
    });
    const errors = [];
    let submissions = 0;
    page.on("pageerror", (e) => errors.push(e.message));
    await page.context().route("**/*", (route) => {
      const request = route.request(),
        url = new URL(request.url());
      if (url.origin !== fixture.url) return route.abort();
      if (
        request.method() === "POST" &&
        url.pathname.endsWith("/learning/grade")
      )
        submissions++;
      return route.continue();
    });
    const button = (name, scope = page) =>
      scope.getByRole("button", { name, exact: true }).first();
    await fixture.login(page, user);
    await button("暂停引导").click();
    await button("恢复本轮引导").waitFor();
    const source = await fixture.seedLearning(page.context());
    await page.goto(
      fixture.url + "/practice/recall?mid=" + source.materialVersionId,
    );
    await button(/^开始作答 · \d+ 题$/).click();
    await page
      .getByLabel("第 1 题作答", { exact: true })
      .fill("合成练习：借方增加资产。");
    await page
      .getByText("作答已自动保存并确认", { exact: true })
      .first()
      .waitFor();
    await button("开始 AI 批改").click();
    const verifyReport = async () => {
      await page
        .getByText("部分反馈格式异常", { exact: true })
        .first()
        .waitFor();
      assert.match(
        await page.locator(".report-summary-count").innerText(),
        /已批改 0 \/ 2 题.*批改未完成 1 题.*未作答 1 题/,
      );
    };
    await verifyReport();
    const response = await fixture.api(
      page.context(),
      "/api/local/v2/learning/history",
      undefined,
      { headers: { "X-Learning-History": "summary" } },
    );
    assert.equal(response.status(), 200);
    const { summary } = (await response.json()).history[0];
    assert.equal(summary.answeredQuestions, 1);
    assert.equal(summary.totalQuestions, 2);
    assert.equal(summary.gradedQuestions, 0);
    assert.equal(summary.hasFeedback, false);
    assert.equal(summary.status, "unknown");
    await button(
      "练习记录",
      page.getByRole("navigation", { name: "书桌主导航" }),
    ).click();
    const history = page.locator(".learning-history-meta").first();
    for (const label of ["已批改 0 题", "待核对 1 题", "未作答 1 题"])
      await history.getByText(label, { exact: true }).waitFor();
    await page.locator(".learning-history-open").first().click();
    await verifyReport();
    assert.equal(submissions, 1);
    assert.deepEqual(errors, []);
  },
);
