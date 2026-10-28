// Real built Worker and empty synthetic account. Only read timing is delayed.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";
const dir =
  process.env.NAVIGATION_PRESENTATION_DIR ||
  "/tmp/unnc-navigation-presentation";
fs.mkdirSync(dir, { recursive: true });
const fixture = await startNativeFixture({
  usernames: ["nav_empty"],
  emptyAccounts: ["nav_empty"],
});
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
const results = [],
  errors = [],
  writes = [];
try {
  for (const width of [375, 390, 1280]) {
    const context = await browser.newContext({
      viewport: { width, height: 844 },
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on("pageerror", (error) => errors.push(error.message));
    let hold = false,
      release;
    const gate = new Promise((resolve) => (release = resolve));
    await context.route("**/*", async (route) => {
      const request = route.request(),
        url = new URL(request.url());
      assert.equal(url.origin, fixture.url, "no external service requests");
      if (
        request.method() === "POST" &&
        url.pathname.startsWith("/api/local/v2/")
      )
        writes.push(url.pathname);
      if (hold && url.pathname === "/api/local/v2/materials/mine") await gate;
      return route.continue();
    });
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
        animations: "disabled",
      });
    };
    const menu = async () => {
      if (
        width < 768 &&
        !(await page
          .getByRole("button", { name: "关闭导航", exact: true })
          .isVisible())
      ) {
        await page
          .getByRole("button", { name: "切换导航", exact: true })
          .click();
        await page
          .getByRole("button", { name: "关闭导航", exact: true })
          .waitFor();
      }
    };
    try {
      await fixture.login(page, "nav_empty");
      const pause = page.getByRole("button", { name: "暂停引导", exact: true });
      await pause.waitFor();
      await pause.click();
      hold = true;
      await page.goto(fixture.url + "/practice/recall");
      const preparation = page.getByRole("region", {
        name: "回忆练习准备",
        exact: true,
      });
      await preparation
        .getByText("正在读取可练习的资料…", { exact: true })
        .waitFor();
      assert.equal(await preparation.getAttribute("aria-busy"), "true");
      const indicator = preparation.locator(".recall-preparation-waiting");
      assert.notEqual(
        await indicator.evaluate(
          (element) => getComputedStyle(element).animationName,
        ),
        "none",
      );
      assert.equal(
        await preparation
          .getByRole("button", { name: "前往课程资料", exact: true })
          .count(),
        0,
        "unknown is not empty",
      );
      await shot("local-waiting");
      await page.emulateMedia({ reducedMotion: "reduce" });
      assert.equal(
        await indicator.evaluate(
          (element) => getComputedStyle(element).animationName,
        ),
        "none",
      );
      await shot("reduced-motion-waiting");
      hold = false;
      release();
      await preparation
        .getByRole("button", { name: "前往课程资料", exact: true })
        .waitFor();
      assert.equal(
        await preparation.locator(".recall-preparation-waiting").count(),
        0,
        "animation stops on ready",
      );
      await preparation
        .getByRole("button", { name: "前往课程资料", exact: true })
        .click();
      await page.waitForURL((url) => url.pathname === "/courses");
      await menu();
      await page
        .locator('[aria-label="主要导航"]')
        .getByRole("link", { name: "练习记录", exact: true })
        .click();
      const history = page.locator(".learning-records .learning-history");
      await history.waitFor();
      assert.equal(
        await history.evaluate((element) => element.tagName),
        "SECTION",
      );
      assert.equal(
        await history.locator("summary,h4").count(),
        0,
        "primary records have no duplicate disclosure headings",
      );
      await page
        .getByRole("heading", { name: "全部练习记录", exact: true })
        .waitFor();
      await history.getByText("暂无练习记录。", { exact: true }).waitFor();
      await history
        .getByRole("checkbox", { name: "显示已删除记录", exact: true })
        .check();
      assert.equal(
        await history
          .getByRole("checkbox", { name: "显示已删除记录", exact: true })
          .isChecked(),
        true,
      );
      await history
        .getByRole("button", { name: "刷新练习列表", exact: true })
        .click();
      await history.getByText("暂无练习记录。", { exact: true }).waitFor();
      await shot("records-hierarchy");
      // A short screen scrolls the whole navigation surface, not an inner menu.
      await page.setViewportSize({ width, height: 400 });
      await menu();
      const settings = page.getByRole("link", {
        name: "我的状态与设置",
        exact: true,
      });
      await settings.scrollIntoViewIfNeeded();
      assert.equal(
        await page
          .locator('[data-slot="sidebar-content"]')
          .evaluate((element) => getComputedStyle(element).overflowY),
        "visible",
      );
      await shot("short-navigation-settings");
      await settings.click();
      await page.waitForFunction(() =>
        document
          .querySelector(".workbench-page")
          ?.dataset.page.startsWith("sync:"),
      );
      if (width < 768)
        await page
          .getByRole("button", { name: "关闭导航", exact: true })
          .waitFor({ state: "hidden" });
      results.push({
        width,
        localPending: true,
        reducedMotion: true,
        readyStopsAnimation: true,
        emptyAction: true,
        recordsPrimarySection: true,
        shortSettingsReachable: true,
      });
    } finally {
      hold = false;
      release();
      await context.close();
    }
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(writes, []);
  console.log("PASS navigation presentation", JSON.stringify(results));
} finally {
  fs.writeFileSync(
    path.join(dir, "results.json"),
    JSON.stringify({ results, errors, writes }, null, 2),
  );
  await browser.close();
  await fixture.close();
}
