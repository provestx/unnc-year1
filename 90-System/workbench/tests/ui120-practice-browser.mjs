// Built application, isolated local Worker and synthetic account. No AI calls.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { startNativeFixture } from "./browser/native-fixture.mjs";

const fixture = await startNativeFixture({
  usernames: ["provest"],
  questionCount: 6,
});
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
const page = await browser.newPage();
page.setDefaultTimeout(15000);
try {
  await fixture.login(page, "provest");
  const source = await fixture.seedLearning(page.context());
  await page.goto(
    fixture.url + "/practice/recall?mid=" + source.materialVersionId,
  );
  const start = page.getByRole("button", { name: "开始个人练习", exact: true });
  await start.waitFor();
  await page.waitForFunction(
    () =>
      document.querySelectorAll(".learning-question-picker input:checked")
        .length === 3,
  );
  assert.equal(await page.getByText(/选择本轮题目/).count(), 1);
  for (const [width, height] of [
    [1280, 850],
    [768, 850],
    [390, 844],
    [320, 568],
  ]) {
    await page.setViewportSize({ width, height });
    await page.getByRole("button", { name: "快速 3 题", exact: true }).click();
    await start.evaluate((button) =>
      button.scrollIntoView({ block: "end", behavior: "instant" }),
    );
    await start.click({ trial: true, timeout: 3000 });
    const geometry = await start.evaluate((button) => {
      const rect = button.getBoundingClientRect();
      const dock = document
        .querySelector(".studio-topbar")
        ?.getBoundingClientRect();
      return {
        bottom: rect.bottom,
        top: rect.top,
        dock: innerWidth <= 768 ? dock?.top : innerHeight,
        overflow: document.documentElement.scrollWidth - innerWidth,
      };
    });
    console.log(width, geometry);
    assert.ok(geometry.top >= 0 && geometry.bottom <= geometry.dock);
    assert.equal(geometry.overflow, 0);
  }
  await page.getByRole("button", { name: "自选题目", exact: true }).click();
  assert.ok(await start.isDisabled());
  await page.locator(".learning-question-picker input").last().check();
  await start.click();
  await page
    .getByRole("textbox", { name: "第 1 题作答", exact: true })
    .waitFor();
} finally {
  await browser.close();
  await fixture.close();
}
