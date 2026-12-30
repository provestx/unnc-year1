import assert from "node:assert/strict";
import fs from "node:fs";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";
const dir = process.env.BROWSER_EVIDENCE_DIR || "/tmp/today-cards";
fs.mkdirSync(dir, { recursive: true });
const fixture = await startNativeFixture({
  usernames: ["folio"],
  emptyAccounts: ["folio"],
});
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
try {
  const page = await browser.newPage({
    hasTouch: true,
    viewport: { width: 390, height: 844 },
  });
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await fixture.login(page, "folio");
  const day = (offset) =>
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(Date.now() + 86400000 * offset);
  const ledger = page.locator(".revision-ledger");
  const snap = async (name) => {
    await page.waitForTimeout(300);
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await page.screenshot({ path: dir + "/" + name + ".png" });
  };
  await ledger.waitFor();
  const pause = page.getByRole("button", { name: "暂停引导" });
  if (await pause.isVisible()) await pause.click();
  await snap("empty");
  for (const [title, due] of [
    ["交计量经济学报告", day(0)],
    ["复习 · 统计推断", day(-1)],
    ["复测 · 市场均衡", day(0)],
    ["复习 · 财务分析", day(1)],
    ["复习 · 线性代数", null],
    ["复习 · 需求弹性", day(0)],
  ]) {
    const res = await fixture.api(page.context(), "/api/local/v2/tasks/save", {
      opId: crypto.randomUUID(),
      kind: "create",
      patch: { title, due },
    });
    assert.equal(res.status(), 200, await res.text());
  }
  await page.reload();
  // The device snapshot can render before the newly saved tasks arrive.
  await ledger
    .locator(".ledger-toggle")
    .filter({ hasText: /今天 2 · 待补 1/ })
    .waitFor();
  assert.match(
    await ledger.locator(".ledger-toggle").innerText(),
    /今天 2 · 待补 1/,
  );
  const card = ledger.locator(".review-open");
  const deck = ledger.locator(".review-deck");
  const turn = async (delta) => {
    const box = await card.boundingBox();
    const session = await page.context().newCDPSession(page);
    const x = box.x + box.width / 2,
      y = box.y + box.height / 2;
    for (const [type, portion] of [
      ["touchStart", 0],
      ["touchMove", 0.5],
      ["touchMove", 1],
      ["touchEnd", 1],
    ]) {
      await session.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: type === "touchEnd" ? [] : [{ x: x + delta * portion, y }],
      });
    }
    await session.detach();
  };
  assert.equal(await page.locator(".calendar-task-row").count(), 1);
  assert.match(await page.locator(".day-lead").innerText(), /计量经济学/);
  const grid = page.locator(".calendar-grid-panel");
  const selected = grid.locator('.calendar-day[aria-pressed="true"]:visible');
  const visible = (element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return element.contains(
      document.elementFromPoint(x + width / 2, y + height / 2),
    );
  };
  const keyTo = async (key, expected) => {
    await page.keyboard.press(key);
    const active = grid.locator(".calendar-day:focus");
    assert.equal(await active.count(), 1, key);
    assert.equal(
      (await active.getAttribute("aria-label")).slice(0, 10),
      expected,
      key,
    );
    assert.ok(await active.evaluate(visible), key);
    assert.equal(
      await grid.locator('.calendar-day[tabindex="0"]:visible').count(),
      1,
    );
  };
  const reads = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.endsWith("/learning/calendar"))
      reads.push(request.url());
  });
  await selected.focus();
  const beforeBrowse = reads.length;
  await keyTo("ArrowDown", day(7));
  await keyTo("ArrowLeft", day(6));
  await keyTo("ArrowUp", day(-1));
  await keyTo("ArrowRight", day(0));
  await keyTo("ArrowDown", day(7));
  assert.equal(reads.length, beforeBrowse);
  assert.equal(
    await page.locator(".calendar-summary h3").innerText(),
    "今日明细",
  );
  await page.keyboard.press("Tab");
  assert.equal(await grid.locator(".calendar-day:focus").count(), 0);
  assert.ok(await selected.getAttribute("aria-current"));
  await page.setViewportSize({ width: 320, height: 568 });
  await selected.focus();
  await keyTo("ArrowDown", day(7));
  await page.keyboard.press("Enter");
  assert.equal(await page.locator(".calendar-summary h3").innerText(), day(7));
  assert.ok(await selected.evaluate((el) => el === document.activeElement));
  const todayButton = grid.getByRole("button", { name: "回到今天" });
  await todayButton.tap();
  await ledger.waitFor();
  await snap("today-return");
  assert.ok(await selected.evaluate(visible), "today is clear of the dock");
  assert.ok(
    await todayButton.evaluate(visible),
    "return control stays in view",
  );
  await grid.getByRole("button", { name: "展开月历" }).tap();
  assert.ok(
    await selected.evaluate(visible),
    "month opens on the current date",
  );
  await selected.focus();
  const monday = -((new Date(day(0)).getUTCDay() + 6) % 7);
  await keyTo("Home", day(monday));
  await keyTo("ArrowLeft", day(monday - 1));
  await keyTo("ArrowRight", day(monday));
  await keyTo("End", day(monday + 6));
  await keyTo("ArrowRight", day(monday + 7));
  await page.keyboard.press("Shift+Tab");
  assert.ok(await todayButton.evaluate((el) => el === document.activeElement));
  await grid.getByRole("button", { name: "收起月历" }).tap();
  await page.setViewportSize({ width: 390, height: 844 });
  // The agenda is above the date we just reached. Swipe the actual card.
  await card.evaluate((el) =>
    el.scrollIntoView({ block: "center", behavior: "instant" }),
  );
  assert.ok(await card.evaluate(visible));
  const original = await card.innerText();
  assert.equal(await card.count(), 1);
  await turn(-85);
  await ledger.locator("output").filter({ hasText: "2 / 2" }).waitFor();
  assert.notEqual(await card.innerText(), original);
  await turn(85);
  await ledger.locator("output").filter({ hasText: "1 / 2" }).waitFor();
  assert.equal(await card.innerText(), original);
  await deck.press("ArrowRight");
  assert.equal(await ledger.locator("output").innerText(), "2 / 2");
  await ledger.getByRole("button", { name: "上一张" }).click();
  assert.equal(await card.innerText(), original);
  for (const width of [390, 320, 1366]) {
    await page.setViewportSize({ width, height: width === 1366 ? 900 : 844 });
    await snap("focus" + width);
    await ledger.locator(".ledger-toggle").click();
    await snap("ledger" + width);
    for (const [index, label] of [
      "统计推断",
      original.trim(),
      "财务分析",
      "线性代数",
      "暂无已完成",
    ].entries()) {
      await ledger.locator(".revision-periods button").nth(index).click();
      if (index === 1 && !(await ledger.innerText()).includes(label))
        await ledger.getByRole("button", { name: "下一张" }).click();
      assert.match(await ledger.innerText(), new RegExp(label));
    }
    await ledger.locator(".ledger-toggle").click();
  }
  await ledger.locator(".ledger-toggle").click();
  if (!(await card.innerText()).includes("需求弹性"))
    await ledger.getByRole("button", { name: "下一张" }).click();
  await page
    .getByRole("checkbox", { name: "完成任务：复习 · 需求弹性" })
    .click();
  await ledger
    .locator(".ledger-toggle")
    .filter({ hasText: "今天 1" })
    .waitFor();
  await ledger.locator(".revision-periods button").nth(4).click();
  assert.match(await ledger.innerText(), /需求弹性/);
  assert.equal(
    await page.locator(".day-agenda progress").getAttribute("value"),
    "1",
  );
  await ledger.locator(".revision-periods button").nth(1).click();
  assert.match(await card.innerText(), /市场均衡/);
  await ledger.getByRole("button", { name: "调整日期" }).click();
  await page.getByRole("dialog", { name: "调整复习日期" }).waitFor();
  await page.getByRole("button", { name: "关闭日期调整" }).click();
  await ledger.locator("footer button").click();
  await page.getByRole("region", { name: "复习详情" }).waitFor();
  await ledger.locator(".revision-periods button").nth(2).click();
  await card.click();
  await page.locator(".task-detail-heading").waitFor();
  assert.match(
    await page.locator(".task-detail-heading").innerText(),
    /财务分析/,
  );
  assert.deepEqual(errors, []);
  console.log("Today focus, periods, suggestions and task navigation passed");
} finally {
  await browser.close();
  await fixture.close();
}
