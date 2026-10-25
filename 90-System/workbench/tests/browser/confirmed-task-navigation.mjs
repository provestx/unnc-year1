// Real built Worker/auth/D1/R2; model HTTP is local synthetic protocol only.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";

test(
  "confirmed review task navigation and cancelled mobile navigation preserve their source",
  { timeout: 180000 },
  async (t) => {
    const fixture = await startNativeFixture({
      usernames: ["provest"],
      ownerUsername: "provest",
      reviewSuggestions: true,
    });
    t.after(() => fixture.close());
    const browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
      args: ["--no-sandbox"],
    });
    t.after(() => browser.close());
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
    });
    t.after(() => context.close());
    const external = [],
      errors = [],
      requests = [],
      results = [];
    await context.route("**/*", (route) => {
      if (new URL(route.request().url()).origin === fixture.url)
        return route.continue();
      external.push(route.request().url());
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (request) =>
      requests.push({
        path: new URL(request.url()).pathname,
        method: request.method(),
        body:
          request.method() === "POST" &&
          new URL(request.url()).pathname.startsWith("/api/local/")
            ? request.postDataJSON()
            : null,
      }),
    );
    const evidence = process.env.B1_NAVIGATION_EVIDENCE_DIR;
    if (evidence) fs.mkdirSync(evidence, { recursive: true });
    const capture = async (name) => {
      if (evidence)
        await page.screenshot({
          path: path.join(evidence, name + ".png"),
          fullPage: true,
        });
    };
    t.after(() => {
      if (evidence)
        fs.writeFileSync(
          path.join(evidence, "results.json"),
          JSON.stringify({ results, requests, errors, external }, null, 2),
        );
    });
    const api = async (route, body) => {
      const response = await fixture.api(
        context,
        "/api/local/v2/" + route,
        body,
      );
      assert.equal(response.status(), 200, await response.text());
      return response.json();
    };
    const session = async (id) =>
      (await api("learning/session?sessionId=" + id)).session;
    const until = async (read) => {
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        const value = await read();
        if (value) return value;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw Error("Expected isolated state did not settle");
    };
    const sidebar = page.locator(
      '[data-sidebar="sidebar"][data-mobile="true"]',
    );
    const navigate = async (name) => {
      if (page.viewportSize().width < 768)
        await page
          .getByRole("button", { name: "切换导航", exact: true })
          .click();
      await page.getByRole("link", { name, exact: true }).first().click();
      if (page.viewportSize().width < 768)
        await sidebar.waitFor({ state: "hidden" });
    };
    await fixture.login(page, "provest");
    const source = await fixture.seedLearning(context);
    const open = async () =>
      (
        await api("learning/open", {
          operationId: randomUUID(),
          mode: "recall",
          source: {
            materialVersionId: source.materialVersionId,
            setId: source.initial.setId,
            setRevision: source.initial.revision,
            questionIds: source.initial.questions.map(
              (question) => question.questionId,
            ),
          },
        })
      ).receipt.sessionId;
    const sessionId = await open();
    for (let i = 0; i < source.initial.questions.length; i++) {
      const current = await session(sessionId);
      await api("learning/answer", {
        operationId: randomUUID(),
        sessionId,
        expectedRevision: current.revision,
        questionId: current.source.questions[i].questionId,
        answer: "B1_SYNTHETIC_SAVED_" + i,
      });
    }
    const current = await session(sessionId),
      gradeOperation = randomUUID();
    await api("learning/grade", {
      operationId: gradeOperation,
      sessionId,
      expectedRevision: current.revision,
    });
    const graded = await until(async () => {
      const value = await session(sessionId);
      return value.job?.state === "complete" ? value : null;
    });
    await page.goto(fixture.url + "/practice/reports/" + sessionId);
    const recommendation = page
      .getByRole("region", { name: "选择复测时间", exact: true })
      .first();
    await recommendation.waitFor();
    // Transparently capture the real Worker receipt. Chromium may release its
    // response-body handle during the concurrent account workspace refresh.
    let receipt;
    await page.route(
      "**/api/local/v2/learning/schedule-review",
      async (route) => {
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        receipt = await response.json();
        await route.fulfill({ response });
      },
    );
    await recommendation.getByRole("button", { name: /AI 推荐/ }).click();
    const taskLink = page
      .getByRole("link", { name: "在任务中心查看或调整", exact: true })
      .first();
    await taskLink.waitFor();
    assert.equal(receipt.saved, true);
    const taskId = receipt.task.id;
    const navigationPosts = requests.filter(
      (request) => request.method === "POST",
    ).length;

    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
      if (width === 1440) {
        await page.goto(
          fixture.url + "/tasks?tq=NO_MATCH_B1&tshow=done&tpage=2",
        );
        await page
          .getByRole("textbox", { name: "任务搜索", exact: true })
          .waitFor();
        await navigate("回忆练习");
        await page
          .getByRole("button", { name: "查看批改报告", exact: true })
          .first()
          .click();
      } else {
        await page.goto(
          fixture.url +
            "/practice/reports/" +
            sessionId +
            "?rop=" +
            gradeOperation +
            "&raid=" +
            graded.answers[1].answerId,
        );
      }
      await taskLink.waitFor();
      assert.equal(await taskLink.getAttribute("href"), "/tasks/" + taskId);
      await taskLink.scrollIntoViewIfNeeded();
      const sourceUrl = page.url();
      let sourceScroll = await page.evaluate(() => scrollY);
      await page.evaluate(() => {
        window.__b1Document = "same-document";
      });
      if (width === 1440) {
        const tabPromise = context.waitForEvent("page");
        await taskLink.click({ modifiers: ["Control"] });
        const tab = await tabPromise;
        await tab
          .getByRole("heading", { name: receipt.task.title, exact: true })
          .waitFor();
        assert.equal(new URL(tab.url()).pathname, "/tasks/" + taskId);
        assert.equal(page.url(), sourceUrl);
        await tab.close();
        await page.bringToFront();
      }
      await taskLink.scrollIntoViewIfNeeded();
      sourceScroll = await page.evaluate(() => scrollY);
      await taskLink.click();
      await page
        .getByRole("heading", { name: receipt.task.title, exact: true })
        .waitFor();
      assert.equal(new URL(page.url()).pathname, "/tasks/" + taskId);
      assert.equal(new URL(page.url()).search, "");
      assert.equal(
        await page.evaluate(() => window.__b1Document),
        "same-document",
      );
      const returnSource = await page.evaluate(
        () => history.state.workbenchTaskSource,
      );
      assert.equal(returnSource.location.view, "report");
      assert.equal(returnSource.location.rroute, sessionId);
      assert.ok(
        Math.abs(returnSource.scrollY - sourceScroll) <= 2,
        JSON.stringify({ width, sourceScroll, recorded: returnSource.scrollY }),
      );
      if (width === 390) {
        // A fresh document has no in-memory report. Remove only its synthetic
        // device read model and delay the real GET to exercise async focus restore.
        await page.evaluate(() => {
          for (const key of Object.keys(localStorage))
            if (key.includes("learning:reports:")) localStorage.removeItem(key);
        });
        await page.reload();
        await page
          .getByRole("heading", { name: receipt.task.title, exact: true })
          .waitFor();
        await page.route(
          "**/api/local/v2/learning/session?sessionId=" + sessionId,
          async (route) => {
            await new Promise((resolve) => setTimeout(resolve, 800));
            await route.continue();
          },
        );
      }
      await capture("task-detail-" + width);
      await page
        .getByRole("button", { name: "返回批改报告", exact: true })
        .click();
      await taskLink.waitFor();
      assert.equal(page.url(), sourceUrl);
      await page.waitForFunction(
        (id) => document.activeElement?.dataset?.taskOpen === id,
        taskId,
      );
      await until(
        async () =>
          Math.abs((await page.evaluate(() => scrollY)) - sourceScroll) <= 2,
      );
      await capture("returned-report-" + width);
      await page.goForward();
      await page
        .getByRole("heading", { name: receipt.task.title, exact: true })
        .waitFor();
      await page.goBack();
      await taskLink.waitFor();
      assert.equal(page.url(), sourceUrl);
      await page.waitForFunction(
        (id) => document.activeElement?.dataset?.taskOpen === id,
        taskId,
      );
      await until(
        async () =>
          Math.abs((await page.evaluate(() => scrollY)) - sourceScroll) <= 2,
      );
      results.push({
        width,
        taskId,
        sourceUrl,
        sourceScroll,
        restoredScroll: await page.evaluate(() => scrollY),
        exactTarget: true,
      });
    }
    // User interaction cancels delayed restoration for this history location.
    // A subsequent global workspace read must not reactivate that focus request.
    await taskLink.click();
    await page
      .getByRole("heading", { name: receipt.task.title, exact: true })
      .waitFor();
    await page.evaluate(() => {
      for (const key of Object.keys(localStorage))
        if (key.includes("learning:reports:")) localStorage.removeItem(key);
    });
    await page.reload();
    await page
      .getByRole("heading", { name: receipt.task.title, exact: true })
      .waitFor();
    const reportRead =
      "**/api/local/v2/learning/session?sessionId=" + sessionId;
    await page.unroute(reportRead);
    await page.route(reportRead, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1800));
      await route.continue();
    });
    await page
      .getByRole("button", { name: "返回批改报告", exact: true })
      .click();
    const refresh = page.getByRole("button", {
      name: "刷新我的资料",
      exact: true,
    });
    const refreshed = page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/local/data",
    );
    await refresh.click();
    assert.equal((await refreshed).status(), 200);
    // Refresh temporarily disables its button (native browser blur). Restore
    // the user's control after it is enabled, without a second pointer/key event
    // that could conceal an incorrectly restarted restoration observer.
    await until(() => refresh.isEnabled());
    await refresh.focus();
    await taskLink.waitFor();
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    assert.equal(
      await refresh.evaluate((element) => document.activeElement === element),
      true,
    );
    results.push({
      delayedFocusCancelledByUser: true,
      laterWorkspaceReadDoesNotStealFocus: true,
    });
    assert.equal(
      requests.filter((request) => request.method === "POST").length,
      navigationPosts,
      "Navigation never schedules again or calls the model",
    );

    // Real pending answer, real sidebar and real leave guard. Only its first
    // transport is interrupted; retry must retain the original operation/body.
    const pendingSession = await open();
    await page.goto(fixture.url + "/practice/recall?psid=" + pendingSession);
    // The modal sidebar correctly hides the underlying editor from the ARIA
    // tree. Keep a DOM locator to verify its retained value while concealed.
    const input = page.locator('textarea[aria-label="第 1 题作答"]');
    await input.waitFor();
    const pendingBodies = [];
    await page.route("**/api/local/v2/learning/answer", async (route) => {
      pendingBodies.push(route.request().postDataJSON());
      if (pendingBodies.length === 1) return route.abort("failed");
      return route.continue();
    });
    await input.fill("B1_KEEP_UNCONFIRMED_INPUT");
    await page
      .getByRole("button", { name: "确认上次保存结果", exact: true })
      .waitFor();
    await page.getByRole("button", { name: "切换导航", exact: true }).click();
    const target = sidebar.getByRole("link", { name: "任务中心", exact: true });
    await target.focus();
    const unchangedUrl = page.url(),
      beforeCancel = requests.length;
    const dialog = page.waitForEvent("dialog");
    const click = target.click();
    await (await dialog).dismiss();
    await click;
    assert.equal(page.url(), unchangedUrl);
    assert.equal(await sidebar.isVisible(), true);
    assert.equal(await input.inputValue(), "B1_KEEP_UNCONFIRMED_INPUT");
    assert.equal(
      await target.evaluate((element) => document.activeElement === element),
      true,
    );
    assert.equal(
      requests
        .slice(beforeCancel)
        .some((request) => request.path.includes("/tasks/")),
      false,
    );
    await capture("mobile-cancel-keeps-sidebar");
    await page.keyboard.press("Escape");
    await sidebar.waitFor({ state: "hidden" });
    await page
      .getByRole("button", { name: "确认上次保存结果", exact: true })
      .click();
    await until(
      async () => (await session(pendingSession)).answers.length === 1,
    );
    await page.getByText("作答已自动保存并确认", { exact: false }).waitFor();
    assert.deepEqual(pendingBodies[0], pendingBodies[1]);
    await navigate("任务中心");
    await page
      .getByRole("textbox", { name: "任务搜索", exact: true })
      .waitFor();
    assert.equal(new URL(page.url()).pathname, "/tasks");
    results.push({
      mobileCancelled: true,
      sidebarRetained: true,
      inputRetained: true,
      acceptedNavigationClosesSidebar: true,
      sameOperationRetry: true,
    });
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
  },
);
