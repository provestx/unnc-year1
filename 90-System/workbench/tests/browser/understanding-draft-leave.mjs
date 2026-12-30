// Local Worker/D1 and synthetic users/materials/model only; no production access.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";

test(
  "understanding drafts remain protected after leaving their history view",
  { timeout: 120000 },
  async (t) => {
    const worker = await startNativeFixture({ usernames: ["fixture_student"] });
    t.after(() => worker.close());
    const browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CHROMIUM_EXECUTABLE || undefined,
      args: ["--no-sandbox"],
    });
    t.after(() => browser.close());
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
    });
    t.after(() => context.close());
    const external = [],
      writes = [];
    await context.route("**/*", (route) => {
      if (new URL(route.request().url()).origin === worker.url)
        return route.continue();
      external.push(route.request().url());
      return route.abort();
    });
    const page = await context.newPage();
    page.on("request", (request) => {
      if (request.method() === "POST")
        writes.push(new URL(request.url()).pathname);
    });
    await worker.login(page, "fixture_student");
    const source = await worker.seedLearning(context);
    await page.goto(worker.url + "/courses");
    await page
      .getByRole("button")
      .filter({ hasText: "Native synthetic Economics" })
      .first()
      .click();
    await page.locator(".material-library-scope select").selectOption("all");
    await page
      .getByRole("button")
      .filter({ hasText: source.filename })
      .first()
      .click();
    await page.getByRole("button", { name: "帮我理解", exact: true }).click();
    await page
      .getByLabel("针对当前资料的问题")
      .fill("A synthetic explanation request");
    await page
      .getByRole("button", { name: /^(解释这段资料|生成演示讲解)$/ })
      .click();
    await page
      .getByLabel("AI解释", { exact: true })
      .waitFor({ timeout: 20000 });
    await page.setViewportSize({ width: 390, height: 844 });
    const reads = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname.endsWith("/learning/session"))
        reads.push(url.searchParams.get("sessionId"));
    });
    await page
      .getByRole("link", { name: "查看这次理解记录", exact: true })
      .click();
    const region = page.getByRole("region", {
      name: "我的理解记录",
      exact: true,
    });
    await region.getByLabel("AI解释", { exact: true }).waitFor();
    await region.locator(".understanding-question p:focus").waitFor();
    const id = new URL(page.url()).searchParams.get("hsid");
    assert.ok(id);
    assert.deepEqual(
      reads,
      [id],
      "a completed record needs just its authenticated read",
    );
    assert.ok(
      await region.locator(".understanding-result h4").evaluate((heading) => {
        const rect = heading.getBoundingClientRect();
        return heading.contains(
          document.elementFromPoint(
            rect.left + rect.width / 2,
            rect.top + rect.height / 2,
          ),
        );
      }),
    );
    const response = page.waitForResponse((r) =>
      new URL(r.url()).pathname.endsWith("/learning/session"),
    );
    await region
      .getByRole("button", { name: "重新读取当前状态", exact: true })
      .click();
    await (await response).finished();
    assert.deepEqual(
      reads,
      [id, id],
      "a manual refresh reads the record again",
    );
    await region.getByRole("button", { name: "测一下", exact: true }).click();
    await region
      .getByLabel("理解检查答案")
      .fill("UNSAVED_LOCAL_SYNTHETIC_CHECK");
    const postsBefore = writes.length;
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "打开导航", exact: true }).click();
    await page.getByRole("link", { name: /^任务(?:中心)?$/ }).click();
    await page.waitForURL(/\/tasks/);
    const guarded = await page.evaluate(() => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    });
    assert.equal(
      guarded,
      true,
      "history draft remains protected after editor unmount",
    );
    assert.equal(
      writes.length,
      postsBefore,
      "navigation and draft must not send a write",
    );
    assert.deepEqual(external, []);
  },
);
