// Actual built Worker/auth/D1/R2 and practice/report/history UI. Synthetic only.
// The local model's explicit second-item fault exercises real partial validation.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";
const dir = process.env.DONT_KNOW_NATIVE_DIR || "/tmp/unnc-dont-know-native";
fs.mkdirSync(dir, { recursive: true });
const fixture = await startNativeFixture({
  usernames: ["know375", "know390", "know1280"],
  emptyAccounts: ["know375", "know390", "know1280"],
  questionCount: 4,
  gradeFault: "second-feedback-bounds",
});
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
const results = [];
const until = async (read, label) => {
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw Error("Native condition did not settle: " + label);
};
try {
  for (const width of [375, 390, 1280]) {
    const context = await browser.newContext({
        viewport: { width, height: 844 },
      }),
      page = await context.newPage();
    page.setDefaultTimeout(15000);
    const errors = [],
      posts = [];
    let hold = false,
      release;
    const gate = new Promise((resolve) => (release = resolve));
    page.on("pageerror", (error) => errors.push(error.message));
    await context.route("**/*", async (route) => {
      const request = route.request(),
        url = new URL(request.url());
      assert.equal(url.origin, fixture.url);
      if (
        request.method() === "POST" &&
        url.pathname.startsWith("/api/local/v2/learning/")
      ) {
        posts.push({ path: url.pathname, body: request.postDataJSON() });
        if (hold && url.pathname.endsWith("/answer")) await gate;
      }
      return route.continue();
    });
    const api = async (suffix) => {
      const response = await fixture.api(
        context,
        "/api/local/v2/" + suffix,
        undefined,
        suffix === "learning/history"
          ? { headers: { "X-Learning-History": "summary" } }
          : {},
      );
      assert.equal(response.status(), 200, await response.text());
      return response.json();
    };
    const choose = (n) =>
      page.getByRole("button", { name: `第 ${n} 题选择不会`, exact: true });
    const write = (n) =>
      page.getByRole("button", { name: `第 ${n} 题改为作答`, exact: true });
    const field = (n) =>
      page.getByRole("textbox", { name: `第 ${n} 题作答`, exact: true });
    const shot = async (name) => {
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        ),
        false,
      );
      await page.screenshot({
        path: path.join(dir, `${name}-${width}.png`),
        fullPage: width !== 375,
      });
    };
    const viewportShot = async (name, target) => {
      await target.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: path.join(dir, `${name}-${width}.png`),
        fullPage: false,
      });
    };
    const goMenu = async (label, pathname) => {
      if (width < 768) {
        await page
          .getByRole("button", { name: "切换导航", exact: true })
          .click();
        await page
          .getByRole("button", { name: "关闭导航", exact: true })
          .waitFor();
      }
      await page
        .locator('[aria-label="主要导航"]')
        .getByRole("link", { name: label, exact: true })
        .click();
      await page.waitForURL((url) => url.pathname === pathname);
      if (width < 768)
        await page
          .getByRole("button", { name: "关闭导航", exact: true })
          .waitFor({ state: "hidden" });
    };
    const goHistory = () => goMenu("练习记录", "/history");
    try {
      await fixture.login(page, `know${width}`);
      const source = await fixture.seedLearning(context);
      assert.equal(source.initial.questions.length, 4);
      const preparation = await fixture.openLearning(page, source, {
        start: false,
      });
      await preparation
        .getByRole("button", { name: "标准 5 题", exact: true })
        .click();
      await preparation
        .getByText("本轮 4 题 · 可用 4 题", { exact: true })
        .waitFor();
      await preparation
        .getByRole("button", { name: "开始个人练习", exact: true })
        .click();
      await field(1).waitFor();
      const pause = page.getByRole("button", { name: "暂停引导", exact: true });
      if (await pause.isVisible()) await pause.click();
      const sid = new URL(page.url()).searchParams.get("psid");
      assert.ok(sid);
      const read = async () =>
        (await api("learning/session?sessionId=" + sid)).session;
      for (const n of [1, 2, 3]) {
        await choose(n).click();
        await until(async () => {
          const answer = (await read()).answers.findLast(
            (a) => a.questionId === source.initial.questions[n - 1].questionId,
          );
          return answer?.kind === "dont_know" && answer.text === "";
        }, "do-not-know saved " + n);
      }
      hold = true;
      await choose(4).click();
      await page
        .getByRole("button", { name: "结束本次练习", exact: true })
        .first()
        .click();
      const overview = page.getByRole("region", {
        name: "本轮练习概览",
        exact: true,
      });
      await overview.waitFor();
      await shot("01-ended-while-choice-pending");
      assert.equal(posts.filter((p) => p.path.endsWith("/grade")).length, 0);
      hold = false;
      release();
      const allDontKnow = await until(async () => {
        const session = await read();
        return (
          source.initial.questions.every((q) => {
            const answer = session.answers.findLast(
              (a) => a.questionId === q.questionId,
            );
            return answer?.kind === "dont_know" && answer.text === "";
          }) && session
        );
      }, "all choices saved");
      assert.equal(allDontKnow.job, null);
      assert.equal(allDontKnow.state, "active");
      await page.reload();
      await overview.waitFor();
      await overview
        .getByRole("button", { name: "继续本轮作答", exact: true })
        .click();
      for (const n of [1, 2, 3, 4]) await write(n).waitFor();
      assert.equal(
        await page
          .getByRole("button", { name: "开始 AI 批改", exact: true })
          .count(),
        0,
      );
      await page
        .getByRole("link", { name: "查看本轮结果", exact: true })
        .click();
      await page
        .getByRole("region", { name: "批改报告", exact: true })
        .waitFor();
      await page
        .getByText("不会（已保存选择）", { exact: true })
        .first()
        .waitFor();
      const pages = page.getByRole("navigation", { name: "报告题目翻页" });
      const choices = page.getByText("不会（已保存选择）", { exact: true });
      await page.getByText("本轮选择已保存", { exact: true }).waitFor();
      assert.equal(
        await page.getByRole("button", { name: "重新读取批改状态" }).count(),
        0,
      );
      assert.equal(await choices.count(), 3);
      await pages.getByRole("button", { name: "下一页" }).click();
      await page.locator("#report-question-3").waitFor();
      assert.equal(await choices.count(), 1);
      await pages.getByRole("button", { name: "上一页" }).click();
      await page.locator("#report-question-0").waitFor();
      await page
        .getByRole("button", { name: "恢复本轮引导", exact: true })
        .click();
      const activeGuide = page.locator(".first-practice-guide");
      await activeGuide
        .getByRole("heading", { name: "本轮选择已记录", exact: true })
        .waitFor();
      assert.equal(
        await activeGuide
          .getByRole("button", { name: "返回课程资料", exact: true })
          .isEnabled(),
        true,
        "a real choice-only result offers an available next action without waiting for AI",
      );
      assert.equal(
        await activeGuide
          .getByText("本轮报告仍待完成", { exact: true })
          .count(),
        0,
      );
      await activeGuide
        .getByRole("button", { name: "暂停引导", exact: true })
        .click();
      assert.equal(posts.filter((p) => p.path.endsWith("/grade")).length, 0);
      await shot("02-all-dont-know-result");
      if (width === 375)
        await viewportShot(
          "02-all-dont-know-last-question",
          page.locator("#report-question-3"),
        );
      await page
        .getByRole("button", { name: "继续本轮作答", exact: true })
        .click();
      const original1 = `SYNTHETIC_WRITTEN_ONE_${width}`,
        original2 = `SYNTHETIC_WRITTEN_TWO_${width}`;
      await write(1).click();
      await field(1).fill(original1);
      await until(async () => {
        const answer = (await read()).answers.findLast(
          (a) => a.questionId === source.initial.questions[0].questionId,
        );
        return answer?.kind !== "dont_know" && answer.text === original1;
      }, "first actual written answer");
      await write(2).click();
      await field(2).fill(original2);
      await until(async () => {
        const answer = (await read()).answers.findLast(
          (a) => a.questionId === source.initial.questions[1].questionId,
        );
        return answer?.kind !== "dont_know" && answer.text === original2;
      }, "second actual written answer");
      await write(4).click();
      await until(async () => {
        const answer = (await read()).answers.findLast(
          (a) => a.questionId === source.initial.questions[3].questionId,
        );
        return answer?.kind !== "dont_know" && !answer.text.trim();
      }, "empty answer remains distinct");
      await page.reload();
      await field(1).waitFor();
      assert.equal(await field(1).inputValue(), original1);
      assert.equal(await field(2).inputValue(), original2);
      await write(3).waitFor();
      assert.equal(await field(4).inputValue(), "");
      const grade = page.getByRole("button", {
        name: "开始 AI 批改",
        exact: true,
      });
      assert.equal(
        await grade.isEnabled(),
        true,
        "blank/do-not-know do not block written-answer grading",
      );
      await grade.click();
      await page
        .getByRole("region", { name: "批改报告", exact: true })
        .waitFor();
      const graded = await until(async () => {
        const session = await read();
        return session.job?.state === "complete" && session;
      }, "partial grade persisted");
      fs.writeFileSync(
        path.join(dir, `session-${width}.json`),
        JSON.stringify(graded, null, 2),
      );
      assert.equal(graded.job.validatedGrade.items.length, 1);
      assert.equal(graded.job.validatedGrade.failures.length, 1);
      assert.equal(graded.job.answerIds.length, 2);
      const first = graded.answers.findLast(
          (a) => a.questionId === source.initial.questions[0].questionId,
        ),
        second = graded.answers.findLast(
          (a) => a.questionId === source.initial.questions[1].questionId,
        );
      assert.equal(first.text, original1);
      assert.ok(first.grade);
      assert.equal(second.text, original2);
      assert.equal(second.grade, null);
      assert.equal(
        graded.job.validatedGrade.failures[0].answerId,
        second.answerId,
      );
      await page
        .locator("#report-question-0")
        .getByText(original1, { exact: true })
        .waitFor();
      await page
        .locator("#report-question-0")
        .getByText("Synthetic fixture feedback", { exact: true })
        .waitFor();
      await page
        .locator("#report-question-1")
        .getByText(original2, { exact: true })
        .waitFor();
      await page
        .locator("#report-question-1")
        .getByText("该题批改未完成，原答案已保留。", { exact: true })
        .waitFor();
      await page
        .locator("#report-question-2")
        .getByText("不会（已保存选择）", { exact: true })
        .waitFor();
      await pages.getByRole("button", { name: "下一页" }).click();
      await page
        .locator("#report-question-3")
        .getByText("未作答", { exact: true })
        .first()
        .waitFor();
      await pages.getByRole("button", { name: "上一页" }).click();
      await page.locator("#report-question-0").waitFor();
      assert.match(
        await page.locator(".report-summary-count").innerText(),
        /已批改 1 \/ 4 题.*批改未完成 1 题.*不会 1 题.*未作答 1 题/,
      );
      await shot("03-partial-real-feedback");
      if (width === 375)
        await viewportShot(
          "03-partial-failed-original",
          page.locator("#report-question-1"),
        );
      const history = (await api("learning/history")).history.find(
        (item) => item.sessionId === sid,
      );
      fs.writeFileSync(
        path.join(dir, `history-${width}.json`),
        JSON.stringify(history, null, 2),
      );
      assert.ok(history);
      assert.equal(history.summary.answeredQuestions, 2);
      assert.equal(history.summary.dontKnowQuestions, 1);
      assert.equal(history.summary.gradedQuestions, 1);
      assert.equal(history.summary.totalQuestions, 4);
      assert.equal(history.summary.status, "partial");
      await goHistory();
      const card = page.locator(".learning-history-card:visible");
      await card.waitFor();
      await card.getByText("部分已批改", { exact: true }).waitFor();
      await card.getByText("不会 1 题", { exact: true }).waitFor();
      await card.getByText("已批改 1 题", { exact: true }).waitFor();
      await shot("04-partial-history");
      const monitorData = (await api("learning/monitor")).monitor;
      fs.writeFileSync(
        path.join(dir, `monitor-${width}.json`),
        JSON.stringify(monitorData, null, 2),
      );
      const material = monitorData.materials.find(
        (item) => item.materialVersionId === source.materialVersionId,
      );
      assert.ok(
        material?.available,
        "the same actual source is available in monitoring",
      );
      const evidenceFor = (n) =>
        material.evidence.find(
          (item) =>
            item.questionId === source.initial.questions[n - 1].questionId,
        );
      assert.equal(evidenceFor(1).state, "graded");
      assert.equal(evidenceFor(1).verdict, "correct");
      assert.equal(evidenceFor(2).state, "failed");
      assert.equal(evidenceFor(3).kind, "dont_know");
      const blankPoint = material.points.find(
        (item) => item.questionId === source.initial.questions[3].questionId,
      );
      assert.equal(blankPoint.state, "untested");
      assert.equal(blankPoint.pending, false);
      await card.locator(".learning-history-open").click();
      await page
        .getByRole("region", { name: "批改报告", exact: true })
        .waitFor();
      await page
        .getByRole("button", { name: "查看此资料的掌握情况", exact: true })
        .click();
      await page.waitForURL(
        (url) =>
          url.pathname === "/courses/monitor" &&
          url.searchParams.get("mid") === source.materialVersionId,
      );
      const monitor = page.getByRole("region", {
        name: "掌握情况",
        exact: true,
      });
      await monitor.locator(".monitor-evidence > li").first().waitFor();
      assert.equal(
        await page.locator(".first-use-guide:visible").count(),
        0,
        "shared guide is absent from the monitoring page",
      );
      const pointRow = (n) =>
        monitor.locator(".monitor-evidence > li").filter({
          has: page.getByRole("heading", {
            name: source.initial.questions[n - 1].prompt,
            exact: true,
          }),
        });
      await pointRow(1).getByText("本次答对", { exact: true }).waitFor();
      await pointRow(2).getByText("该题批改未完成", { exact: true }).waitFor();
      assert.match(
        await pointRow(3).locator(".monitor-state").innerText(),
        /不会/,
      );
      await pointRow(4).getByText("尚未练习", { exact: true }).waitFor();
      await viewportShot(
        "05-monitor-summary",
        monitor.locator(".monitor-summary"),
      );
      await viewportShot("06-monitor-valid-feedback", pointRow(1));
      await viewportShot("07-monitor-failed-answer", pointRow(2));
      await viewportShot("08-monitor-dont-know", pointRow(3));
      await viewportShot("09-monitor-unpracticed", pointRow(4));
      const courseSelect = monitor.locator("#monitor-course-filter");
      assert.equal(
        await courseSelect.isEnabled(),
        true,
        "the real course control remains usable in material scope",
      );
      await courseSelect.selectOption("");
      await page.waitForURL(
        (url) =>
          url.pathname === "/courses/monitor" &&
          !url.searchParams.has("mid") &&
          !url.searchParams.has("course"),
      );
      await courseSelect.selectOption(material.courseId);
      await page.waitForURL(
        (url) =>
          url.pathname === "/courses/monitor" &&
          !url.searchParams.has("mid") &&
          url.searchParams.get("course") === material.courseId,
      );
      await goHistory();
      await goMenu("掌握情况", "/courses/monitor");
      assert.equal(await page.locator(".first-use-guide:visible").count(), 0);
      await monitor.locator(".monitor-evidence > li").first().waitFor();
      await viewportShot(
        "10-monitor-course-switch",
        monitor.locator(".monitor-toolbar"),
      );
      await pointRow(1)
        .getByRole("button", { name: "回看原题、原答与报告", exact: true })
        .click();
      await page
        .getByRole("region", { name: "批改报告", exact: true })
        .waitFor();
      await page
        .getByRole("button", { name: "继续本轮作答", exact: true })
        .click();
      await field(1).waitFor();
      await choose(1).click();
      const changedSession = await until(async () => {
        const current = await read();
        const latest = current.answers.findLast(
          (answer) =>
            answer.questionId === source.initial.questions[0].questionId,
        );
        return (
          latest?.kind === "dont_know" &&
          latest.answerId !== first.answerId &&
          current
        );
      }, "latest do-not-know choice saved after a graded original");
      const newestChoice = changedSession.answers.findLast(
        (answer) =>
          answer.questionId === source.initial.questions[0].questionId,
      );
      assert.equal(
        changedSession.answers.find(
          (answer) => answer.answerId === first.answerId,
        ).grade.verdict,
        "correct",
        "the earlier graded original is retained",
      );
      const changedMonitor = (
        await api("learning/monitor")
      ).monitor.materials.find(
        (item) => item.materialVersionId === source.materialVersionId,
      );
      assert.equal(
        changedMonitor.points.find(
          (item) => item.questionId === source.initial.questions[0].questionId,
        ).answerId,
        newestChoice.answerId,
      );
      assert.equal(
        changedMonitor.evidence.find(
          (item) => item.answerId === newestChoice.answerId,
        ).kind,
        "dont_know",
      );
      assert.ok(
        changedMonitor.evidence.some(
          (item) =>
            item.answerId === first.answerId &&
            item.state === "graded" &&
            item.verdict === "correct",
        ),
      );
      await page
        .getByRole("link", { name: "查看批改报告", exact: true })
        .click();
      await page
        .getByRole("button", { name: "查看此资料的掌握情况", exact: true })
        .click();
      await page.waitForURL(
        (url) =>
          url.pathname === "/courses/monitor" &&
          url.searchParams.get("mid") === source.materialVersionId,
      );
      await pointRow(1).locator(".monitor-state").waitFor();
      assert.match(
        await pointRow(1).locator(".monitor-state").innerText(),
        /不会/,
      );
      await viewportShot("11-monitor-new-choice-over-old-grade", pointRow(1));
      fs.writeFileSync(
        path.join(dir, `monitor-after-choice-${width}.json`),
        JSON.stringify(changedMonitor, null, 2),
      );
      const gradePosts = posts.filter((p) => p.path.endsWith("/grade"));
      assert.equal(gradePosts.length, 1);
      assert.equal(
        new Set(
          posts
            .filter((p) => p.path.endsWith("/answer"))
            .map((p) => p.body.operationId),
        ).size,
        posts.filter((p) => p.path.endsWith("/answer")).length,
      );
      assert.deepEqual(errors, []);
      results.push({
        width,
        sid,
        allDontKnowNoGrade: true,
        choiceOnlyGuideTruthful: true,
        endedPendingChoiceSaved: true,
        selectionSurvivesReload: true,
        written: 2,
        dontKnow: 1,
        unanswered: 1,
        validGrades: 1,
        isolatedFailures: 1,
        gradePosts: 1,
        historyAndReportConsistent: true,
        monitorKindAndFailureContract: true,
        monitorCategoriesMatchApi: true,
        monitorSharedGuideHidden: true,
        courseChangeClearsMaterialScope: true,
        latestChoiceOverridesOlderGrade: true,
        countsAtPartialReport: true,
        writtenAfterLatestChoice: 1,
        dontKnowAfterLatestChoice: 2,
      });
    } catch (failure) {
      await page
        .screenshot({
          path: path.join(dir, `failure-${width}.png`),
          fullPage: false,
        })
        .catch(() => {});
      fs.writeFileSync(
        path.join(dir, `failure-${width}.json`),
        JSON.stringify(
          { message: failure.message, url: page.url(), pageErrors: errors },
          null,
          2,
        ),
      );
      throw failure;
    } finally {
      hold = false;
      release();
      await context.close();
    }
  }
  fs.writeFileSync(
    path.join(dir, "results.json"),
    JSON.stringify(results, null, 2),
  );
  console.log(
    "PASS native do-not-know partial grading",
    JSON.stringify(results),
  );
} finally {
  await browser.close();
  await fixture.close();
}
