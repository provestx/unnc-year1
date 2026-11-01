// Actual local Worker/D1/R2; synthetic identities, sources and answers only.
// The first answer POST is held to prove a sidebar root does not await/save-cancel it.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";
const dir =
  process.env.SIDEBAR_ROOT_EVIDENCE_DIR || "/tmp/unnc-sidebar-root-native";
fs.mkdirSync(dir, { recursive: true });
const fixture = await startNativeFixture({
  usernames: ["root375", "root390", "root1280"],
  emptyAccounts: ["root375", "root390", "root1280"],
  questionCount: 2,
});
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
const results = [];
try {
  for (const width of process.env.SIDEBAR_ROOT_BEFORE
    ? [390]
    : [375, 390, 1280]) {
    const context = await browser.newContext({
        viewport: { width, height: 844 },
      }),
      page = await context.newPage();
    page.setDefaultTimeout(15000);
    const errors = [],
      posts = [],
      dialogs = [],
      answerAborts = [];
    let hold = false,
      release,
      started;
    const gate = new Promise((resolve) => (release = resolve)),
      sent = new Promise((resolve) => (started = resolve));
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("requestfailed", (request) => {
      if (
        request.method() === "POST" &&
        new URL(request.url()).pathname.endsWith("/learning/answer")
      )
        answerAborts.push(request.failure()?.errorText);
    });
    page.on("dialog", async (dialog) => {
      dialogs.push(dialog.message());
      await dialog.accept();
    });
    await context.route("**/*", async (route) => {
      const request = route.request(),
        url = new URL(request.url());
      assert.equal(url.origin, fixture.url);
      if (
        request.method() === "POST" &&
        url.pathname.startsWith("/api/local/v2/learning/")
      ) {
        posts.push({ path: url.pathname, body: request.postDataJSON() });
        if (hold && url.pathname.endsWith("/answer")) {
          started();
          await gate;
        }
      }
      return route.continue();
    });
    const go = async (label) => {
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
      if (width < 768)
        await page
          .getByRole("button", { name: "关闭导航", exact: true })
          .waitFor({ state: "hidden" });
    };
    const shot = async (name) => {
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        ),
        false,
      );
      await page.screenshot({
        path: path.join(dir, `${name}-${width}.png`),
        fullPage: true,
      });
    };
    const read = async (sid) => {
      const response = await fixture.api(
        context,
        "/api/local/v2/learning/session?sessionId=" + sid,
      );
      assert.equal(response.status(), 200);
      return (await response.json()).session;
    };
    try {
      await fixture.login(page, `root${width}`);
      const source = await fixture.seedLearning(context);
      await fixture.openLearning(page, source);
      const sid = new URL(page.url()).searchParams.get("psid"),
        text = `Synthetic retained root draft ${width}`;
      if (process.env.SIDEBAR_ROOT_SID_ONLY) {
        await page.goto(fixture.url + "/practice/recall?psid=" + sid);
        await page
          .getByRole("textbox", { name: "第 1 题作答", exact: true })
          .waitFor();
        assert.equal(new URL(page.url()).searchParams.has("mid"), false);
      }
      await page.evaluate(() => {
        window.originalRecallInput = document.querySelector(
          ".recall-answer-page textarea",
        );
      });
      hold = true;
      await page
        .getByRole("textbox", { name: "第 1 题作答", exact: true })
        .fill(text);
      let sentTimeout;
      await Promise.race([
        sent,
        new Promise((_, reject) => {
          sentTimeout = setTimeout(
            () => reject(new Error("Synthetic answer request did not start")),
            15000,
          );
        }),
      ]).finally(() => clearTimeout(sentTimeout));
      const originalSave = posts.find((post) =>
        post.path.endsWith("/answer"),
      ).body;
      const startedAt = Date.now();
      await go("回忆练习");
      const root = page.getByRole("region", {
        name: "回忆练习首页",
        exact: true,
      });
      await root.waitFor();
      const rootBeforeReplyMs = Date.now() - startedAt;
      assert.equal(new URL(page.url()).pathname, "/practice/recall");
      assert.equal(new URL(page.url()).search, "");
      assert.equal(
        await page.evaluate(() => window.originalRecallInput?.isConnected),
        true,
        "the original editor DOM and queue owner remain mounted at the root",
      );
      assert.equal(
        await page
          .getByRole("textbox", { name: "第 1 题作答", exact: true })
          .count(),
        0,
      );
      assert.equal(
        dialogs.length,
        0,
        "explicit root visit retains the editor without a discard prompt",
      );
      assert.equal(
        await root
          .getByRole("combobox", { name: "练习课件", exact: true })
          .inputValue(),
        "",
      );
      await shot("pending-clean-root");
      if (process.env.SIDEBAR_ROOT_SID_ONLY) {
        await root
          .getByRole("button", { name: "恢复上次作答", exact: true })
          .click();
        await page
          .getByRole("textbox", { name: "第 1 题作答", exact: true })
          .waitFor();
        assert.equal(
          await page.evaluate(
            () =>
              window.originalRecallInput ===
              document.querySelector(".recall-answer-page textarea"),
          ),
          true,
          "resuming with the actual material does not replace the editor owner",
        );
        assert.equal(
          await page
            .getByRole("textbox", { name: "第 1 题作答", exact: true })
            .inputValue(),
          text,
        );
        assert.equal(
          posts.filter((post) => post.path.endsWith("/answer")).length,
          1,
        );
        await go("回忆练习");
        await root.waitFor();
        assert.equal(
          await page.evaluate(() => window.originalRecallInput?.isConnected),
          true,
        );
      }
      await page.goBack();
      await page
        .getByRole("textbox", { name: "第 1 题作答", exact: true })
        .waitFor();
      assert.equal(new URL(page.url()).searchParams.get("psid"), sid);
      assert.equal(
        await page
          .getByRole("textbox", { name: "第 1 题作答", exact: true })
          .inputValue(),
        text,
      );
      await page.goForward();
      await root.waitFor();
      assert.equal(new URL(page.url()).search, "");
      const answerResponse = page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname.endsWith("/learning/answer") &&
          response.request().postDataJSON().operationId ===
            originalSave.operationId,
      );
      const answerFinished = page.waitForEvent(
        "requestfinished",
        (request) =>
          request.method() === "POST" &&
          new URL(request.url()).pathname.endsWith("/learning/answer") &&
          request.postDataJSON().operationId === originalSave.operationId,
      );
      hold = false;
      release();
      assert.equal((await answerResponse).status(), 200);
      await answerFinished;
      const until = Date.now() + 15000;
      let saved;
      while (Date.now() < until) {
        saved = await read(sid);
        if (saved.answers.some((answer) => answer.text === text)) break;
        await page.waitForTimeout(100);
      }
      assert.equal(
        saved.answers.filter((answer) => answer.text === text).length,
        1,
      );
      assert.equal(
        new URL(page.url()).search,
        "",
        "late answer completion never reopens the old operation",
      );
      await root
        .getByRole("button", { name: "恢复上次作答", exact: true })
        .click();
      await page
        .getByRole("textbox", { name: "第 1 题作答", exact: true })
        .waitFor();
      await page.getByText("作答已自动保存并确认", { exact: true }).waitFor();
      assert.deepEqual(
        answerAborts,
        [],
        "root and immediate resume retain the original request until confirmed",
      );
      assert.equal(new URL(page.url()).searchParams.get("psid"), sid);
      assert.equal(
        new URL(page.url()).searchParams.get("mid"),
        source.materialVersionId,
      );
      assert.equal(
        await page
          .getByRole("textbox", { name: "第 1 题作答", exact: true })
          .inputValue(),
        text,
      );
      await shot("explicit-resume");
      await go("课程与资料");
      await page.locator(".course-grid").waitFor();
      assert.equal(new URL(page.url()).search, "");
      const catalog = await fixture.api(context, "/api/local/v2/courses");
      const course = (await catalog.json()).courses.find(
        (item) =>
          item.courseId === source.confirmationInput.classification.courseId,
      );
      assert.ok(course);
      await page
        .locator(".course-card")
        .filter({
          has: page.getByRole("heading", { name: course.name, exact: true }),
        })
        .click();
      await page
        .getByRole("button", { name: source.filename, exact: true })
        .click();
      await page.locator("aside.material-actions-card[role=dialog]").waitFor();
      assert.equal(
        new URL(page.url()).searchParams.get("mid"),
        source.materialVersionId,
      );
      // Close the material action panel through its Escape handler before navigating.
      await page.keyboard.press("Escape");
      await page
        .locator("aside.material-actions-card[role=dialog]")
        .waitFor({ state: "detached" });
      await page.waitForURL((url) => !url.searchParams.has("mid"));
      await go("课程与资料");
      await page.locator(".course-grid").waitFor();
      await page
        .locator("aside.material-actions-card[role=dialog]")
        .waitFor({ state: "detached" });
      assert.equal(new URL(page.url()).search, "");
      await shot("same-module-clears-card");
      await page.goBack();
      await page.waitForURL(
        (url) => url.searchParams.get("course") === course.courseId,
      );
      assert.equal(new URL(page.url()).searchParams.has("mid"), false);
      assert.equal(
        await page.locator("aside.material-actions-card[role=dialog]").count(),
        0,
      );
      await page.goForward();
      await page.locator(".course-grid").waitFor();
      await page
        .locator("aside.material-actions-card[role=dialog]")
        .waitFor({ state: "detached" });
      assert.equal(new URL(page.url()).search, "");
      assert.equal(
        posts.filter((post) => post.path.endsWith("/open")).length,
        1,
      );
      assert.equal(
        posts.filter((post) => post.path.endsWith("/answer")).length,
        1,
      );
      assert.deepEqual(
        answerAborts,
        [],
        "root and immediate resume never abort the original answer request",
      );
      assert.equal(
        posts.find((post) => post.path.endsWith("/answer")).body.operationId,
        originalSave.operationId,
      );
      assert.equal(
        posts.find((post) => post.path.endsWith("/answer")).body.answer,
        text,
      );
      assert.equal(
        posts.filter((post) => post.path.endsWith("/grade")).length,
        0,
      );
      assert.deepEqual(errors, []);
      results.push({
        width,
        sid,
        rootBeforeReplyMs,
        rootHasNoContext: true,
        sidOnly: Boolean(process.env.SIDEBAR_ROOT_SID_ONLY),
        originalEditorMounted: true,
        answerRequestAborts: 0,
        sameOperationId: true,
        retainedPendingDraft: true,
        confirmedOnce: true,
        explicitResume: true,
        sameModuleClearsCourseWithoutReopeningClosedCard: true,
        backForwardPreserveTheirOwnContext: true,
        openPosts: 1,
        answerPosts: 1,
        gradePosts: 0,
      });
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
  console.log("PASS sidebar module roots", JSON.stringify(results));
} finally {
  await browser.close();
  await fixture.close();
}
