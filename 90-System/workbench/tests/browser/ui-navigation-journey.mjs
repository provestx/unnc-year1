// Focused built-app checks. Local Worker/D1 and synthetic empty accounts only.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";
const evidence = process.env.UI_JOURNEY_EVIDENCE || "/tmp/unnc-ui-root";
fs.mkdirSync(evidence, { recursive: true });
const fixture = await startNativeFixture({
  usernames: ["ui_empty"],
  emptyAccounts: ["ui_empty"],
});
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  headless: true,
  args: ["--no-sandbox"],
});
const results = [];
try {
  for (const width of [375, 390, 1280]) {
    const ctx = await browser.newContext({ viewport: { width, height: 844 } });
    const page = await ctx.newPage();
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await ctx.route("**/*", (route) =>
      new URL(route.request().url()).origin === new URL(fixture.url).origin
        ? route.continue()
        : route.abort(),
    );
    const capture = (name) =>
      page.screenshot({
        path: path.join(evidence, `after-${name}-${width}.png`),
        fullPage: true,
        animations: "disabled",
      });
    await page.goto(fixture.url);
    await capture("guest");
    await fixture.login(page, "ui_empty");
    await page
      .getByRole("button", { name: "选择课程资料", exact: true })
      .waitFor();
    await capture("home");
    const skip = page.getByRole("link", { name: "跳到主要内容" });
    await skip.focus();
    await page.keyboard.press("Enter");
    assert.equal(
      await page.evaluate(() => document.activeElement?.id),
      "workbench-main",
    );
    if (width < 768) {
      const toggle = page.getByRole("button", {
        name: "切换导航",
        exact: true,
      });
      await toggle.click();
      const close = page.getByRole("button", { name: "关闭导航", exact: true });
      await close.waitFor({ state: "visible" });
      const box = await close.boundingBox();
      assert.ok(box.width >= 44 && box.height >= 44);
      await capture("nav");
      await close.click();
      await close.waitFor({ state: "detached" });
      assert.equal(
        await toggle.evaluate((el) => el === document.activeElement),
        true,
      );
      await toggle.click();
    }
    await page
      .getByRole("link", { name: "课程与资料", exact: true })
      .first()
      .click();
    await page
      .getByRole("heading", { name: "建一门课，开始整理资料" })
      .waitFor();
    await page.getByRole("button", { name: "新建课程", exact: true }).waitFor();
    assert.equal(
      await page
        .getByRole("checkbox", { name: "全选当前页", exact: true })
        .count(),
      0,
    );
    assert.equal(
      await page
        .getByRole("navigation", { name: "资料分页", exact: true })
        .count(),
      0,
    );
    await capture("courses");
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    assert.deepEqual(errors, []);
    results.push({
      width,
      checks: [
        "guest",
        "empty-home",
        "keyboard-skip",
        ...(width < 768 ? ["mobile-navigation-close-focus"] : []),
        "empty-materials",
        "no-overflow",
        "no-pageerror",
      ],
    });
    await ctx.close();
  }
  fs.writeFileSync(
    path.join(evidence, "after.json"),
    JSON.stringify(results, null, 2),
  );
  console.log(JSON.stringify(results));
} finally {
  await browser.close();
  await fixture.close();
}
