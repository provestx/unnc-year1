// Actual built Worker/auth/D1/R2. Synthetic users, materials and model protocol;
// external requests are blocked. No production data, credentials or paid AI.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";

test(
  "native task details and understanding records survive read errors and return navigation",
  { timeout: 120000 },
  async (t) => {
    const worker = await startNativeFixture({
      usernames: ["provest", "fixture_student"],
      ownerUsername: "provest",
      learningDelayMs: 4500,
    });
    t.after(() => worker.close());
    const browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CHROMIUM_EXECUTABLE || undefined,
      args: ["--no-sandbox"],
    });
    t.after(() => browser.close());
    const evidence = process.env.RECOVERY_EVIDENCE_DIR;
    if (evidence) fs.mkdirSync(evidence, { recursive: true });
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
    });
    t.after(() => context.close());
    const external = [],
      errors = [],
      writes = [];
    await context.route("**/*", (route) => {
      if (new URL(route.request().url()).origin === worker.url)
        return route.continue();
      external.push(route.request().url());
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (request) => {
      if (request.method() === "POST")
        writes.push(new URL(request.url()).pathname);
    });
    const capture = async (name) => {
      if (evidence)
        await page.screenshot({
          path: path.join(evidence, name + ".png"),
          fullPage: true,
        });
    };
    const modelSends = () =>
      (
        fs
          .readFileSync(path.join(worker.temp, "worker.log"), "utf8")
          .match(/SYNTHETIC_MODEL_SEND understanding/g) || []
      ).length;
    await worker.login(page, "fixture_student");

    // The new task exists only in the website task store, never duplicated into
    // the old account snapshot. Details must overlay the same authoritative data.
    await page.goto(worker.url + "/tasks");
    await page.getByRole("button", { name: "新增任务", exact: true }).click();
    await page
      .getByLabel("任务名称", { exact: true })
      .fill("SYNTHETIC_NEW_TASK");
    await page.getByLabel("截止类型", { exact: true }).selectOption("none");
    await page.getByRole("button", { name: "保存任务", exact: true }).click();
    await page
      .getByRole("dialog", { name: "新增任务" })
      .waitFor({ state: "detached" });
    await page.getByRole("button", { name: "详情", exact: true }).click();
    await page
      .getByRole("dialog", { name: "SYNTHETIC_NEW_TASK" })
      .getByRole("button", { name: "查看正文与来源", exact: true })
      .click();
    await page.waitForURL(/\/tasks\/[^/?]+/);
    await page
      .getByRole("heading", { name: "SYNTHETIC_NEW_TASK", exact: true })
      .waitFor();
    const taskUrl = page.url(),
      taskId = new URL(taskUrl).pathname.split("/").at(-1);
    await capture("task-detail-desktop");
    await page.reload();
    await page
      .getByRole("heading", { name: "SYNTHETIC_NEW_TASK", exact: true })
      .waitFor();
    await page
      .getByRole("button", { name: "返回任务中心", exact: true })
      .click();
    await page.getByRole("button", { name: "编辑", exact: true }).click();
    await page
      .getByLabel("任务名称", { exact: true })
      .fill("SYNTHETIC_UPDATED_TASK");
    await page.getByRole("button", { name: "保存任务", exact: true }).click();
    await page
      .getByRole("dialog", { name: "编辑任务" })
      .waitFor({ state: "detached" });
    const updatedTaskCard = page
      .locator("article")
      .filter({ hasText: "SYNTHETIC_UPDATED_TASK" });
    await updatedTaskCard
      .getByRole("button", { name: "完成", exact: true })
      .click();
    await page.getByLabel("任务完成状态", { exact: true }).selectOption("all");
    const completed = page.locator("details.task-completed");
    await completed.waitFor();
    if (!(await completed.evaluate((section) => section.open)))
      await completed.locator("summary").click();
    await updatedTaskCard
      .getByRole("button", { name: "重新打开", exact: true })
      .waitFor();
    await updatedTaskCard
      .getByRole("button", { name: "详情", exact: true })
      .click();
    await page
      .getByRole("dialog", { name: "SYNTHETIC_UPDATED_TASK" })
      .getByRole("button", { name: "查看正文与来源", exact: true })
      .click();
    await page.waitForURL(/\/tasks\/[^/?]+/);
    await page
      .getByRole("heading", { name: "SYNTHETIC_UPDATED_TASK", exact: true })
      .waitFor();
    assert.equal(
      await page.locator(".task-detail-status").innerText(),
      "已完成",
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await capture("task-detail-mobile");
    const detail = await context.request.get(
      worker.url + "/api/local/tasks/detail?id=" + taskId,
    );
    assert.equal(detail.status(), 200);
    assert.equal((await detail.json()).task.completed, true);

    const source = await worker.seedLearning(context);
    async function openUnderstanding() {
      await page.goto(worker.url + "/courses");
      await page
        .getByRole("button")
        .filter({ hasText: "Native synthetic Economics" })
        .first()
        .click();
      const filters = page.locator("details.material-directory-filters");
      await filters.waitFor();
      if (!(await filters.evaluate((section) => section.open)))
        await filters.locator("summary").click();
      await page.locator(".material-library-scope select").selectOption("all");
      await page
        .getByRole("button")
        .filter({ hasText: source.filename })
        .first()
        .click();
      await page.getByRole("button", { name: "帮我理解", exact: true }).click();
      await page.getByLabel("针对当前资料的问题").waitFor();
    }
    async function explain(question) {
      await page.getByLabel("针对当前资料的问题").fill(question);
      await page
        .getByRole("button", { name: /^(解释这段资料 · 1 次|生成合成讲解)$/ })
        .click();
      await page
        .getByLabel("AI解释", { exact: true })
        .waitFor({ timeout: 20000 });
      return page
        .getByRole("link", { name: "查看这次理解记录", exact: true })
        .getAttribute("href");
    }
    await openUnderstanding();
    const first = await explain("FIRST_SYNTHETIC_UNDERSTANDING_QUESTION");
    const sendsBefore = modelSends();
    await page.getByRole("button", { name: "问新问题", exact: true }).click();
    await page
      .getByLabel("针对当前资料的问题")
      .fill("SECOND_SYNTHETIC_UNDERSTANDING_QUESTION");
    await page
      .getByRole("button", { name: /^(解释这段资料 · 1 次|生成合成讲解)$/ })
      .click();
    await page.getByLabel("讲解处理状态", { exact: true }).waitFor();
    let failures = 0;
    await page.route("**/api/local/v2/learning/session?*", async (route) => {
      if (failures++ === 0)
        return route.fulfill({
          status: 503,
          json: {
            contractVersion: "unnc-stage2-v1",
            error: {
              code: "UNAVAILABLE",
              retryable: true,
              requestId: crypto.randomUUID(),
            },
          },
        });
      return route.continue();
    });
    await page
      .getByLabel("AI解释", { exact: true })
      .waitFor({ timeout: 20000 });
    assert.ok(failures >= 2, "a failed GET must be followed by another read");
    assert.equal(
      modelSends(),
      sendsBefore + 1,
      "read retries never resend the model request",
    );
    const second = await page
      .getByRole("link", { name: "查看这次理解记录", exact: true })
      .getAttribute("href");
    assert.notEqual(first, second);
    await capture("understanding-after-read-retry-mobile");
    await page.unroute("**/api/local/v2/learning/session?*");
    const documentMarker = await page.evaluate(() => {
      window.__understandingDocumentMarker = crypto.randomUUID();
      return window.__understandingDocumentMarker;
    });
    await page
      .getByRole("link", { name: "查看这次理解记录", exact: true })
      .click();
    await page
      .getByRole("region", { name: "我的理解记录", exact: true })
      .getByLabel("AI解释", { exact: true })
      .waitFor();
    assert.equal(
      await page.evaluate(() => window.__understandingDocumentMarker),
      documentMarker,
      "record entry uses app navigation, keeping in-memory operations",
    );
    assert.equal(
      await page
        .getByRole("button", { name: "刷新理解记录", exact: true })
        .count(),
      0,
      "detail uses the editor's read recovery without unmounting drafts",
    );
    const recordRegion = page.getByRole("region", {
      name: "我的理解记录",
      exact: true,
    });
    await recordRegion
      .getByRole("button", { name: "测一下", exact: true })
      .click();
    await recordRegion
      .getByLabel("理解检查答案", { exact: true })
      .fill("UNSAVED_UNDERSTANDING_CHECK");
    await recordRegion
      .getByRole("button", { name: "重新读取当前状态", exact: true })
      .click();
    assert.equal(
      await recordRegion
        .getByLabel("理解检查答案", { exact: true })
        .inputValue(),
      "UNSAVED_UNDERSTANDING_CHECK",
    );
    assert.equal(
      await page.evaluate(() => {
        const event = new Event("beforeunload", { cancelable: true });
        window.dispatchEvent(event);
        return event.defaultPrevented;
      }),
      true,
      "read recovery keeps document-exit protection",
    );
    await recordRegion.getByLabel("理解检查答案", { exact: true }).fill("");
    await page
      .getByRole("button", { name: "返回理解记录", exact: true })
      .click();
    await page
      .getByText("FIRST_SYNTHETIC_UNDERSTANDING_QUESTION", { exact: true })
      .waitFor();
    await page
      .getByText("SECOND_SYNTHETIC_UNDERSTANDING_QUESTION", { exact: true })
      .waitFor();
    await capture("understanding-record-list-mobile");
    const row = page
      .locator(".understanding-records li")
      .filter({ hasText: "FIRST_SYNTHETIC_UNDERSTANDING_QUESTION" });
    await row.getByRole("link", { name: "查看这次理解", exact: true }).click();
    await page
      .getByText("你的问题：FIRST_SYNTHETIC_UNDERSTANDING_QUESTION", {
        exact: true,
      })
      .waitFor();
    assert.equal(
      new URL(page.url()).searchParams.get("hsid"),
      new URL(first, worker.url).searchParams.get("hsid"),
    );
    await page.reload();
    await page
      .getByText("你的问题：FIRST_SYNTHETIC_UNDERSTANDING_QUESTION", {
        exact: true,
      })
      .waitFor();
    await page
      .getByRole("button", { name: "返回理解记录", exact: true })
      .click();
    await page
      .getByText("SECOND_SYNTHETIC_UNDERSTANDING_QUESTION", { exact: true })
      .waitFor();
    await page.goBack();
    await page
      .getByText("你的问题：FIRST_SYNTHETIC_UNDERSTANDING_QUESTION", {
        exact: true,
      })
      .waitFor();
    await page.goForward();
    await page
      .getByText("SECOND_SYNTHETIC_UNDERSTANDING_QUESTION", { exact: true })
      .waitFor();
    await page.setViewportSize({ width: 1440, height: 1000 });
    await capture("understanding-record-list-desktop");
    assert.equal(modelSends(), sendsBefore + 1);
    assert.equal(
      writes.filter((route) => route === "/api/local/v2/learning/grade").length,
      2,
    );
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );

    const other = await browser.newContext();
    t.after(() => other.close());
    await other.route("**/*", (route) =>
      new URL(route.request().url()).origin === worker.url
        ? route.continue()
        : route.abort(),
    );
    const otherPage = await other.newPage();
    await worker.login(otherPage, "provest");
    const deniedTask = await other.request.get(
      worker.url + "/api/local/tasks/detail?id=" + taskId,
    );
    assert.equal(deniedTask.status(), 404);
    const firstId = new URL(first, worker.url).searchParams.get("hsid");
    const deniedLearning = await worker.api(
      other,
      "/api/local/v2/learning/session?sessionId=" + firstId,
    );
    assert.ok([403, 404].includes(deniedLearning.status()));
    const history = await other.request.get(
      worker.url + "/api/local/v2/learning/history",
      { headers: { "X-Learning-History": "understanding-summary" } },
    );
    assert.equal(history.status(), 200);
    assert.equal((await history.json()).history.length, 0);
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
  },
);
