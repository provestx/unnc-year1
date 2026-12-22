import assert from "node:assert/strict";
import fs from "node:fs";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";
const dir = process.env.BROWSER_EVIDENCE_DIR || "/tmp/today-ledger";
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
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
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
    .locator("summary")
    .filter({ hasText: /今天 2 · 待补 1/ })
    .waitFor();
  assert.match(await ledger.locator("summary").innerText(), /今天 2 · 待补 1/);
  for (const width of [390, 320, 1366]) {
    await page.setViewportSize({ width, height: width === 1366 ? 900 : 844 });
    await snap("focus" + width);
    await ledger.locator("summary").click();
    await snap("ledger" + width);
    for (const [index, label] of [
      "统计推断",
      "市场均衡",
      "财务分析",
      "线性代数",
      "暂无已完成",
    ].entries()) {
      await ledger.locator(".revision-periods button").nth(index).click();
      assert.match(await ledger.innerText(), new RegExp(label));
    }
    await ledger.locator("summary").click();
  }
  await ledger.locator("summary").click();
  await page
    .getByRole("checkbox", { name: "完成任务：复习 · 需求弹性" })
    .click();
  await ledger.locator("summary").filter({ hasText: "今天 1" }).waitFor();
  await ledger.locator(".revision-periods button").nth(4).click();
  assert.match(await ledger.innerText(), /需求弹性/);
  assert.equal(
    await page.locator(".day-agenda progress").getAttribute("value"),
    "1",
  );
  await ledger.locator("footer button").click();
  await page.getByRole("region", { name: "复习详情" }).waitFor();
  await ledger.locator(".revision-periods button").nth(2).click();
  await ledger.locator("li button").first().click();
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
