// Built application, isolated local Worker and synthetic account. No AI calls.
import assert from "node:assert/strict";
import { launchBrowser, localPage } from "./ui120-engine.mjs";
import { startNativeFixture } from "./browser/native-fixture.mjs";

const fixture = await startNativeFixture({
  usernames: ["provest"],
  questionCount: 6,
});
const browser = await launchBrowser();
const page = await localPage(browser);
page.setDefaultTimeout(15000);
try {
  await fixture.login(page, "provest");
  const source = await fixture.seedLearning(page.context());
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto(
    fixture.url + "/practice/recall?mid=" + source.materialVersionId,
  );
  const start = page.getByRole("button", {
    name: /^开始作答 · \d+ 题$/,
    exact: true,
  });
  await start.waitFor();
  await page.waitForFunction(
    () =>
      document.querySelectorAll(".learning-question-picker input:checked")
        .length === 3,
  );
  await page.waitForFunction(() => {
    const start = document
      .querySelector(".learning-start-practice")
      ?.getBoundingClientRect();
    const dock = document
      .querySelector(".studio-topbar")
      ?.getBoundingClientRect();
    return start && dock && start.top >= 0 && start.bottom <= dock.top;
  });
  assert.equal(await page.getByText(/选择本轮题目/).count(), 1);
  assert.equal((await start.innerText()).trim(), "开始作答 · 3 题");
  await page.getByRole("button", { name: "全部 6 题", exact: true }).click();
  assert.equal(
    await page.locator(".learning-question-picker input:checked").count(),
    6,
  );
  assert.equal((await start.innerText()).trim(), "开始作答 · 6 题");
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
        overflow:
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      };
    });
    console.log(width, geometry);
    assert.ok(geometry.top >= 0 && geometry.bottom <= geometry.dock);
    assert.ok(geometry.overflow <= 0);
  }
  await page.getByRole("button", { name: "自选题目", exact: true }).click();
  assert.ok(await start.isDisabled());
  await page.locator(".learning-question-picker input").last().check();
  await page.locator(".learning-question-picker input").first().check();
  assert.equal((await start.innerText()).trim(), "开始作答 · 2 题");
  await start.click();
  await page
    .getByRole("textbox", { name: "第 1 题作答", exact: true })
    .waitFor();
  const second = page.getByRole("textbox", {
    name: "第 2 题作答",
    exact: true,
  });
  const searchNav = page.locator(".recall-question-links");
  await second.focus();
  await searchNav
    .locator('[aria-current="step"]')
    .filter({ hasText: "2" })
    .waitFor();
  const before = await second.evaluate((el) => el.clientHeight);
  const draft = "Synthetic draft with a formula $x^2$.\n".repeat(12);
  await second.fill(draft);
  assert.ok((await second.evaluate((el) => el.clientHeight)) > before);
  await page.getByRole("button", { name: "单题聚焦", exact: true }).click();
  assert.ok(await second.isVisible());
  assert.equal(await second.inputValue(), draft);
  await page.getByRole("button", { name: "全景滚动", exact: true }).click();
  assert.equal(await second.inputValue(), draft);
  await second
    .locator("..")
    .getByText("预览文字和公式", { exact: true })
    .click();
  await second.locator("..").locator(".katex").first().waitFor();
} catch (error) {
  console.log(await page.locator("body").innerText());
  console.log(
    await page
      .locator(".learning-start-practice, .studio-topbar")
      .evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect())),
  );
  throw error;
} finally {
  await browser.close();
  await fixture.close();
}
