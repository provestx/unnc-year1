// Real local Worker/D1 with a disposable account and a synthetic material.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";

test(
  "Today reveals verified tasks before the catalog, and continuation reads the full session only on open",
  { timeout: 120000 },
  async (t) => {
    const fixture = await startNativeFixture({ usernames: ["provest"] });
    t.after(() => fixture.close());
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
      args: ["--no-sandbox"],
    });
    t.after(() => browser.close());
    const setup = await browser.newContext();
    t.after(() => setup.close());
    const setupPage = await setup.newPage();
    await fixture.login(setupPage, "provest");
    const source = await fixture.seedLearning(setup);
    const call = async (path, body) => {
      const response = await fixture.api(setup, "/api/local/v2/" + path, body);
      assert.equal(response.status(), 200, await response.text());
      return response.json();
    };
    const opened = await call("learning/open", {
      operationId: randomUUID(),
      source: {
        materialVersionId: source.materialVersionId,
        setId: source.initial.setId,
        setRevision: source.initial.revision,
        questionIds: source.initial.questions.map((q) => q.questionId),
      },
      mode: "recall",
    });
    await call("learning/answer", {
      operationId: randomUUID(),
      sessionId: opened.receipt.sessionId,
      expectedRevision: opened.receipt.revision,
      questionId: source.initial.questions[0].questionId,
      answer: "synthetic answer",
    });
    const today = new Intl.DateTimeFormat("sv-SE", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
    await call("tasks/save", {
      opId: randomUUID(),
      kind: "create",
      patch: { title: "Synthetic first paint task", due: today },
    });
    const context = await browser.newContext();
    t.after(() => context.close());
    await context.addCookies(await setup.cookies());
    const page = await context.newPage();
    let releaseAuth, authStarted;
    const authGate = new Promise((resolve) => {
      releaseAuth = resolve;
    });
    const authPending = new Promise((resolve) => {
      authStarted = resolve;
    });
    t.after(() => releaseAuth());
    await page.route("**/auth/me", async (route) => {
      authStarted();
      await authGate;
      await route.continue().catch(() => {});
    });
    let releaseData;
    const gate = new Promise((resolve) => {
      releaseData = resolve;
    });
    t.after(() => releaseData());
    let taskReads = 0;
    let held = false,
      sessionReads = 0;
    await page.route("**/api/local/data", async (route) => {
      held = true;
      await gate;
      await route.continue().catch(() => {});
    });
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/local/tasks/data")
        taskReads++;
      if (new URL(request.url()).pathname === "/api/local/v2/learning/session")
        sessionReads++;
    });
    await page.goto(fixture.url);
    await authPending;
    await page.waitForTimeout(300);
    assert.equal(await page.locator(".today-workspace:visible").count(), 0);
    assert.equal(
      taskReads,
      1,
      "cold task read overlaps the held identity check",
    );
    releaseAuth();
    await page.unroute("**/auth/me");
    await page.getByRole("region", { name: "学习日历", exact: true }).waitFor();
    await page
      .getByRole("button", {
        name: "Synthetic first paint task 打开",
        exact: true,
      })
      .waitFor();
    await page.getByText("继续到第 2/2 题", { exact: true }).waitFor();
    assert.equal(held, true);
    assert.equal(taskReads, 1, "cold task result adopted once");
    assert.equal(sessionReads, 0);
    // A task save supersedes the original full read. The catalog must be
    // requested again instead of leaving the page on a permanent partial shell.
    const catalogRetry = page.waitForRequest(
      (request) => new URL(request.url()).pathname === "/api/local/data",
    );
    await page
      .getByRole("checkbox", { name: "完成任务：Synthetic first paint task" })
      .click();
    await catalogRetry;
    releaseData();
    await page.unrouteAll({ behavior: "wait" });
    await page
      .locator(".studio-nav-links")
      .getByRole("button", { name: "课程与资料", exact: true })
      .first()
      .click();
    await page.locator("#course-library").waitFor();
    await page
      .locator(".studio-nav-links")
      .getByRole("button", { name: "今天", exact: true })
      .first()
      .click();
    await page.getByRole("button", { name: "继续作答", exact: true }).click();
    await page
      .getByRole("textbox", { name: "第 2 题作答", exact: true })
      .waitFor();
    assert.ok(sessionReads > 0);
  },
);
