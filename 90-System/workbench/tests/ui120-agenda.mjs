import assert from "node:assert/strict";
import { launchBrowser, localPage } from "./ui120-engine.mjs";
import { startNativeFixture } from "./browser/native-fixture.mjs";

const user = "agenda_ui";
const fixture = await startNativeFixture({
  usernames: [user, "owner_ui"],
  ownerUsername: "owner_ui",
  emptyAccounts: [user, "owner_ui"],
  questionCount: 2,
});
let browser, page;
try {
  browser = await launchBrowser();
  page = await localPage(browser, {
    viewport: { width: 390, height: 844 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(15000);
  const button = (name) =>
    page.getByRole("button", { name, exact: true }).first();
  await fixture.login(page, user);
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  const contrast = async (selector) => {
    const result = await page
      .locator(selector)
      .first()
      .evaluate((el) => {
        let parent = el;
        while (
          parent &&
          getComputedStyle(parent).backgroundColor === "rgba(0, 0, 0, 0)"
        )
          parent = parent.parentElement;
        const bg = getComputedStyle(parent).backgroundColor,
          fg = getComputedStyle(el).color;
        const luminance = (color) =>
          color
            .match(/[0-9.]+/g)
            .slice(0, 3)
            .reduce((v, x, i) => {
              const c = Number(x) / 255;
              return (
                v +
                [0.2126, 0.7152, 0.0722][i] *
                  (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
              );
            }, 0.05);
        return [fg, bg, luminance(bg) / luminance(fg)];
      });
    console.log(selector, result);
    assert.ok(result[2] >= 4.5);
  };
  await button("暂停引导").click();
  const trigger = button("打开导航");
  await trigger.focus();
  await trigger.press("Enter");
  const drawer = page.locator('[data-sidebar="sidebar"][data-mobile="true"]');
  await drawer.waitFor();
  assert.deepEqual(
    (await drawer.locator(".nav-item").allTextContents())
      .slice(0, 7)
      .map((x) => x.trim()),
    [
      "今天",
      "课程与资料",
      "任务中心",
      "日常回忆与错题",
      "备考 · 讲义与模拟卷",
      "专注自习",
      "练习记录",
    ],
  );
  for (const label of [
    "处理队列",
    "掌握情况",
    "错题追问",
    "工具箱",
    "状态与设置",
    "今日批改额度",
  ])
    await drawer.getByText(label, { exact: true }).first().waitFor();
  await page.keyboard.press("Escape");
  await drawer.waitFor({ state: "hidden" });
  await page.waitForFunction(
    () => document.activeElement?.getAttribute("aria-label") === "打开导航",
  );
  console.log("drawer order, secondary links, Escape and focus");
  await page.locator(".calendar-summary-overview").first().waitFor();
  assert.match(
    await page.locator(".calendar-summary-overview").first().innerText(),
    /截止.*复习/,
  );
  const days = page.locator(".calendar-days:visible .calendar-day");
  assert.equal(await days.count(), 7);
  await days.first().press("End");
  assert.ok(await days.last().evaluate((el) => el === document.activeElement));
  await page.keyboard.press("Home");
  assert.ok(await days.first().evaluate((el) => el === document.activeElement));
  await page.keyboard.press("Enter");
  assert.equal(await days.first().getAttribute("aria-pressed"), "true");
  assert.equal(
    await page
      .locator('.calendar-days:visible .calendar-day[tabindex="0"]')
      .count(),
    1,
  );
  await page.goto(fixture.url + "/tasks");
  const create = button("新增任务");
  await create.press("Enter");
  await page.getByLabel("任务名称", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await page.waitForFunction(
    () => document.activeElement?.innerText?.trim() === "新增任务",
  );
  assert.ok(await create.evaluate((el) => document.activeElement === el));
  await create.click();
  await page.getByLabel("任务名称", { exact: true }).fill("复习 · 带教材");
  await page
    .locator(".deadline-shortcuts")
    .getByText("今天", { exact: true })
    .click();
  await button("保存任务").click();
  await page.getByText("复习 · 带教材", { exact: true }).first().waitFor();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  assert.equal(
    await page.getByText("复习 · 带教材", { exact: true }).count(),
    1,
  );
  const next = page.locator(".task-center-card[data-next]");
  await next.waitFor();
  await page.evaluate(() => window.scrollTo(0, 0));
  assert.ok(
    await next
      .locator(".task-tick")
      .evaluate(
        (button) =>
          button.getBoundingClientRect().bottom <=
          document.querySelector(".studio-topbar").getBoundingClientRect().top,
      ),
  );
  await contrast(".task-next-label");
  await contrast(".task-next-actions > button:nth-child(2)");
  const filters = page.locator(".task-filter-disclosure");
  assert.equal(await filters.getAttribute("aria-expanded"), "false");
  await filters.click();
  await page.getByText("复习安排", { exact: true }).first().click();
  assert.equal(
    await page.getByText("复习 · 带教材", { exact: true }).count(),
    0,
  );
  await page.getByText("普通待办", { exact: true }).first().click();
  await page.getByText("复习 · 带教材", { exact: true }).first().waitFor();
  await page.getByText("全部来源", { exact: true }).first().click();
  await button("看板").click();
  await page.locator(".task-jumps button:enabled").first().click();
  assert.equal(
    await page.evaluate(() => document.activeElement.id),
    "task-board-soon",
  );
  await contrast(".task-result-count");
  const search = page.getByLabel("任务搜索", { exact: true });
  if (!(await search.isVisible()))
    await page.locator(".task-filter-disclosure").click();
  await search.fill("NO_MATCH");
  await page.waitForFunction(() =>
    document
      .querySelector(".task-result-count")
      ?.textContent.includes("NO_MATCH"),
  );
  await page.locator(".task-filter-disclosure").click();
  assert.match(
    await page.locator(".task-receipt").innerText(),
    /已保存，当前筛选未显示/,
  );
  await button("清除筛选").click();
  assert.ok(
    await page
      .locator(".task-filter-disclosure")
      .evaluate((el) => el === document.activeElement),
    "task reset focus",
  );
  await page.locator(".task-jumps button:enabled").waitFor();
  await button("日历").click();
  const day = page.locator(".task-day-summary select");
  const today = await day.inputValue();
  assert.match(
    await page.locator(".task-day-summary").innerText(),
    /截止 1 项/,
  );
  await day.selectOption({ index: today.endsWith("01") ? 1 : 0 });
  assert.match(
    await page.locator(".task-day-summary").innerText(),
    /截止 0 项/,
  );
  await day.selectOption(today);
  await page
    .locator(".task-agenda-day[data-selected=true]")
    .getByText("复习 · 带教材", { exact: true })
    .waitFor();
  console.log("task save, board focus, no match, clear, calendar date count");
  await page.goto(fixture.url + "/sync");
  await page.locator(".account-status-view").waitFor();
  assert.match(await page.title(), /状态与设置/);
  await page.goto(fixture.url + "/hub");
  await contrast(".hub-footer");
  const campus = page.locator(".hub-link-item");
  assert.equal(await campus.count(), 5);
  assert.match(await campus.first().innerText(), /Moodle/);
  assert.ok(
    await campus
      .first()
      .evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight),
  );
  for (const link of await campus.all()) {
    assert.equal(await link.getAttribute("target"), "_blank");
    assert.equal(await link.getAttribute("rel"), "noopener noreferrer");
  }
  const plans = page.locator(".hub-plans summary");
  assert.equal(await page.locator(".hub-card:visible").count(), 0);
  await plans.press("Enter");
  assert.equal(await page.locator(".hub-card:visible").count(), 3);
  assert.equal(
    await plans.evaluate((el) => el === document.activeElement),
    true,
  );
  await page.close();
  page = await localPage(browser, {
    viewport: { width: 390, height: 844 },
    reducedMotion: "reduce",
  });
  page.on("pageerror", (err) => errors.push(err.message));
  await fixture.login(page, "owner_ui");
  await page.goto(fixture.url + "/admin");
  await page
    .locator('#admin-maintenance-host [aria-label="维护设置"]')
    .waitFor();
  assert.equal(
    await page
      .locator(".first-practice-heading,.first-practice-overlay")
      .count(),
    0,
  );
  assert.equal(
    await page.getByRole("heading", { name: "网站管理", exact: true }).count(),
    1,
  );
  console.log("owner maintenance first, no student guide");
  assert.deepEqual(errors, []);
  console.log("PASS");
} catch (e) {
  console.log(
    page?.url(),
    (await page?.locator("body").innerText())?.slice(0, 600),
  );
  throw e;
} finally {
  await browser?.close();
  await fixture.close();
}
