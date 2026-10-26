// Built native Worker/auth/D1/R2; all accounts, source files and model replies are synthetic.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";
const evidence =
  process.env.PAPER_STUDY_EVIDENCE_DIR ||
  "/workspace/audit-artifacts/paper-study-flow/screenshots";
fs.mkdirSync(evidence, { recursive: true });
test(
  "paper study: exact saved continuation, answer confirmation gates and responsive feedback retain original data",
  { timeout: 180000 },
  async (t) => {
    const f = await startNativeFixture({
      usernames: ["provest", "paper_peer"],
      questionCount: 3,
      reviewSuggestions: true,
    });
    t.after(() => f.close());
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
      args: ["--no-sandbox"],
      headless: true,
    });
    t.after(() => browser.close());
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
    });
    t.after(() => context.close());
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    const external = [],
      errors = [],
      posts = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => {
      if (r.method() === "POST") posts.push(new URL(r.url()).pathname);
    });
    await context.route("**/*", (route) => {
      if (new URL(route.request().url()).origin === f.url)
        return route.continue();
      external.push(route.request().url());
      return route.abort();
    });
    const api = async (suffix, body) => {
      const r = await f.api(context, "/api/local/v2/" + suffix, body);
      assert.equal(r.status(), 200, await r.text());
      return r.json();
    };
    const until = async (read) => {
      const deadline = Date.now() + 20000;
      while (Date.now() < deadline) {
        const v = await read();
        if (v) return v;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw Error("Local confirmed state did not settle");
    };
    const snapshot = async (name) => {
      await page.screenshot({
        path: path.join(evidence, name + ".png"),
        fullPage: true,
        animations: "disabled",
      });
    };
    const noOverflow = async () =>
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        "body must fit viewport",
      );
    const choose = async (id) => {
      const box = page.locator(".today-continuation");
      const select = box.getByLabel("改选本次学习", { exact: true });
      if (!(await select.isVisible()))
        await box
          .locator("summary")
          .filter({ hasText: "改选本次学习" })
          .click();
      await select.selectOption(id);
      await box.locator(".today-material-title").waitFor();
    };
    await f.login(page, "provest");
    const source = await f.seedLearning(context);
    const open = async () =>
      (
        await api("learning/open", {
          operationId: randomUUID(),
          mode: "recall",
          source: {
            materialVersionId: source.materialVersionId,
            setId: source.initial.setId,
            setRevision: source.initial.revision,
            questionIds: source.initial.questions.map((q) => q.questionId),
          },
        })
      ).receipt.sessionId;
    const sessionId = await open();
    const read = async () =>
      (await api("learning/session?sessionId=" + sessionId)).session;
    let session = await read();
    // A noncontiguous confirmed answer proves continuation is not merely answeredCount+1.
    await api("learning/answer", {
      operationId: randomUUID(),
      sessionId,
      expectedRevision: session.revision,
      questionId: session.source.questions[1].questionId,
      answer: "PAPER_SAVED_SECOND_ANSWER",
    });
    const newerId = await open();
    await page.goto(f.url + "/");
    await page
      .locator(".today-continuation[aria-busy=false] .today-material-title")
      .waitFor();
    await choose(sessionId);
    await page
      .locator(".today-saved-progress")
      .getByText("继续位置：第 1/3 题", { exact: true })
      .waitFor();
    await page
      .locator(".today-saved-progress")
      .getByText("已确认保存 1/3 题", { exact: true })
      .waitFor();
    await page.locator(".today-learning-alternatives > summary").click();
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({
        width,
        height: width === 1440 ? 1000 : 844,
      });
      await noOverflow();
      await page.evaluate(() => scrollTo(0, 0));
      await snapshot("home-" + width);
    }
    const postsBeforeResume = posts.length;
    await page.getByRole("button", { name: "继续作答", exact: true }).click();
    assert.equal(new URL(page.url()).searchParams.get("psid"), sessionId);
    assert.equal(
      (await read()).source.selection.materialVersionId,
      source.materialVersionId,
    );
    const first = page.getByRole("textbox", {
      name: "第 1 题作答",
      exact: true,
    });
    await first.waitFor();
    await page.waitForFunction(
      () => document.activeElement?.textContent === "第 1 题",
    );
    assert.equal(
      await page
        .getByRole("textbox", { name: "第 2 题作答", exact: true })
        .inputValue(),
      "PAPER_SAVED_SECOND_ANSWER",
    );
    assert.equal(
      posts.length,
      postsBeforeResume,
      "continuation must not create a new session or write",
    );
    const grade = page.getByRole("button", {
      name: "开始 AI 批改",
      exact: true,
    });
    assert.equal(await grade.isDisabled(), true);
    await first.fill("PAPER_FIRST_ANSWER $x^2 + \\frac{1}{2}$");
    await until(async () =>
      (await read()).answers.some(
        (a) =>
          a.questionId === source.initial.questions[0].questionId &&
          a.text.startsWith("PAPER_FIRST_ANSWER"),
      ),
    );
    assert.equal(
      await grade.isDisabled(),
      true,
      "one remaining question still blocks grading",
    );
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({
        width,
        height: width === 1440 ? 1000 : 844,
      });
      await noOverflow();
      await snapshot("answer-" + width);
    }
    const finalAnswer =
      "PAPER_LONG_FINAL_ANSWER " +
      "Long source-based explanation with precise conditions. ".repeat(20) +
      "\n$$\\sum_{i=1}^{n}x_i = \\frac{n(n+1)}{2}$$";
    await page
      .getByRole("textbox", { name: "第 3 题作答", exact: true })
      .fill(finalAnswer);
    await page.getByText("作答已自动保存并确认", { exact: false }).waitFor();
    await grade.waitFor({ state: "visible" });
    await until(async () => !(await grade.isDisabled()));
    const savedBefore = (await read()).answers.map((a) => ({
      questionId: a.questionId,
      text: a.text,
    }));
    assert.equal(savedBefore.length, 3);
    await grade.click();
    await until(async () => (await read()).job?.state === "complete");
    await page.goto(f.url + "/practice/reports/" + sessionId);
    await page
      .getByRole("heading", { name: "批改报告", exact: true })
      .waitFor();
    await page
      .getByText("PAPER_SAVED_SECOND_ANSWER", { exact: true })
      .waitFor();
    await page
      .locator(".grading-report-page .report-question")
      .first()
      .waitFor();
    const postsBeforeView = posts.length;
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({
        width,
        height: width === 1440 ? 1000 : 844,
      });
      await noOverflow();
      await page.evaluate(() => scrollTo(0, 0));
      await snapshot("report-" + width);
    }
    // CSS zoom is an explicit rendering stress check, not physical-device/browser certification.
    await page.evaluate(() => {
      document.body.style.zoom = "2";
    });
    await noOverflow();
    await snapshot("report-css-zoom-200");
    await page.evaluate(() => {
      document.body.style.zoom = "";
    });
    assert.deepEqual(
      (await read()).answers.map((a) => ({
        questionId: a.questionId,
        text: a.text,
      })),
      savedBefore,
    );
    assert.equal(
      posts.length,
      postsBeforeView,
      "reading/resize/report presentation must not mutate",
    );
    await page.reload();
    await page
      .getByText("PAPER_SAVED_SECOND_ANSWER", { exact: true })
      .waitFor();
    await page.goto(f.url + "/");
    await page
      .locator(".today-continuation[aria-busy=false] .today-material-title")
      .waitFor();
    await choose(sessionId);
    await page
      .getByRole("button", { name: "查看批改报告", exact: true })
      .click();
    assert.equal(
      new URL(page.url()).pathname,
      "/practice/reports/" + sessionId,
    );
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
    fs.writeFileSync(
      path.join(evidence, "native-results.json"),
      JSON.stringify(
        {
          sessionId,
          newerId,
          noncontiguousFirstMissing: 1,
          savedQuestions: 3,
          viewports: [1440, 390, 320],
          cssZoom200: true,
          originalAnswersUnchanged: true,
          noViewWrites: true,
          errors,
          external,
          model: "local synthetic protocol only",
        },
        null,
        2,
      ),
    );
  },
);
