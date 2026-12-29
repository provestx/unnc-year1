// Exercise the deployed UI against an isolated synthetic Worker only.
import assert from "node:assert/strict";
import { startNativeFixture } from "./native-fixture.mjs";
import { launchBrowser, localPage } from "../ui120-engine.mjs";

const usernames = ["bookmark_test", "clock_test"];
const fixture = await startNativeFixture({
  usernames,
  emptyAccounts: usernames,
  questionCount: 8,
});
const browser = await launchBrowser();
const page = await localPage(browser, {
  viewport: { width: 390, height: 844 },
  reducedMotion: "reduce",
});
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
const button = (name) => page.getByRole("button", { name, exact: true });
const go = (path) => page.goto(fixture.url + path);
const timer = page.locator(".focus-clock time");
const key = "salistudy:focus-clock:v1";
const saved = () =>
  page.evaluate((k) => JSON.parse(sessionStorage.getItem(k)), key);
const time = async () => {
  await timer.waitFor();
  return timer.innerText();
};
const main = (label) =>
  page.locator('.studio-nav-tab[aria-label="' + label + '"]').click();
const fits = () =>
  page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

try {
  await fixture.login(page, usernames[0]);
  await button("暂停引导").click();
  await main("专注自习");
  await button("15 分钟").click();
  await button("开始计时").click();
  await page.waitForFunction(() =>
    document.querySelector(".focus-clock time")?.textContent.startsWith("14:"),
  );
  const running = await saved();
  assert.ok(running.end > 0);
  await main("课程与资料");
  await page.locator(".focus-return").click();
  await page.reload();
  assert.match(await time(), /^14:/);
  assert.equal((await saved()).end, running.end);
  await button("暂停").click();
  await button("继续").waitFor();
  const paused = await time();
  assert.equal((await saved()).end, null);
  await page.reload();
  assert.equal(await time(), paused);
  await button("继续").click();
  await button("暂停").waitFor();
  // Model a reload after the tab spent the rest of the interval in the background.
  await page.evaluate((k) => {
    const clock = JSON.parse(sessionStorage.getItem(k));
    sessionStorage.setItem(
      k,
      JSON.stringify({ ...clock, end: Date.now() - 6000 }),
    );
  }, key);
  await page.reload();
  assert.equal(await time(), "00:00");
  await button("再来一轮").waitFor();
  await button("重置").click();
  assert.equal(await time(), "15:00");
  await page.reload();
  assert.equal(await time(), "15:00");
  console.log("PASS running, paused, expired and reset reload");

  const filename = "Week 3 · 供给与需求.docx";
  const source = await fixture.seedLearning(page.context(), {
    name: "微观经济学",
    filename,
    code: "ECON1001",
  });
  await go("/courses");
  await page.getByText("微观经济学", { exact: true }).first().click();
  const row = page
    .locator(".material-directory-row-actions")
    .filter({ hasText: filename });
  const read = row.locator(".material-direct-open");
  const practice = row.locator(".material-direct-practice");
  await read.waitFor();
  const url = new URL(await read.getAttribute("href"), fixture.url);
  assert.equal(url.pathname, "/api/local/v2/materials/original");
  assert.equal(url.origin, fixture.url);
  assert.ok(url.searchParams.get("originalId"));
  assert.equal((await page.context().request.get(url.href)).status(), 200);
  assert.equal(await read.getAttribute("rel"), "noopener noreferrer");
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    const link = await read.boundingBox(),
      cta = await practice.boundingBox();
    assert.ok(
      Math.abs(link.y - cta.y) <= 4 && link.x + link.width <= cta.x,
      "side by side " + width,
    );
    assert.ok(link.height >= 40 && cta.height >= 40 && (await fits()));
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await button(filename).click();
  await page.getByRole("dialog").first().waitFor();
  await page.keyboard.press("Escape");
  await practice.click();
  await page.waitForURL(
    (url) => url.searchParams.get("mid") === source.materialVersionId,
  );
  await button("全部 8 题").click();
  await button("开始作答 · 8 题").click();
  const answer = page.getByLabel("第 5 题作答", { exact: true });
  await answer.waitFor();
  const sent = page.waitForResponse(
    (r) => r.url().endsWith("/learning/answer") && r.ok(),
  );
  await answer.fill("Synthetic saved answer");
  await sent;
  await button("单题聚焦").click();
  await button("下一题").click();
  for (const mode of ["focus", "all"]) {
    if (mode === "all") await button("全景滚动").click();
    const sixth = page.locator(".recall-question-number").nth(5);
    await sixth.waitFor();
    assert.ok(
      await sixth.evaluate((el) => {
        const bar = document.querySelector(".workbench-mobile-bar");
        const toolbar = document.querySelector(
          ".recall-view-switch[data-focus-mode]",
        );
        const dock = document.querySelector(".recall-floating-actions");
        const input = el.closest(".recall-question").querySelector("textarea");
        const top = bar.getBoundingClientRect().bottom;
        return (
          el === document.activeElement &&
          (!toolbar || toolbar.getBoundingClientRect().top >= top - 1) &&
          el.getBoundingClientRect().top >=
            (toolbar?.getBoundingClientRect().bottom ?? top) &&
          input.getBoundingClientRect().bottom <=
            dock.getBoundingClientRect().top
        );
      }),
      "sixth question and editor visible between both bars in " + mode,
    );
  }
  assert.equal(await answer.inputValue(), "Synthetic saved answer");
  await main("今天");
  const lead = page.locator(".day-lead");
  await lead.filter({ hasText: "继续作答" }).waitFor();
  assert.ok((await lead.innerText()).includes(filename));
  assert.match(await page.locator(".day-byline").innerText(), /1\/8/);
  assert.ok(
    await lead.evaluate(
      (el) => el.getBoundingClientRect().bottom <= innerHeight,
    ),
  );
  await lead.click();
  await answer.waitFor();
  assert.equal(await answer.inputValue(), "Synthetic saved answer");
  await go("/tasks");
  await button("新增任务").click();
  await page.getByLabel("任务名称", { exact: true }).fill("优先截止任务");
  await page
    .locator(".deadline-shortcuts")
    .getByText("今天", { exact: true })
    .click();
  await button("保存任务").click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await main("今天");
  await lead.filter({ hasText: "优先截止任务" }).waitFor();
  await page.locator(".today-resume-action:visible").waitFor();
  assert.match(await lead.innerText(), /优先截止任务/);
  console.log("PASS original, practice, resume saved work, due item priority");
  await button("打开导航").click();
  await button("退出登录").click();
  await button("进入工作台").waitFor();
  assert.equal(await saved(), null);
  await page.evaluate(
    ({ k, clock }) => sessionStorage.setItem(k, JSON.stringify(clock)),
    { k: key, clock: running },
  );
  await fixture.login(page, usernames[1]);
  await button("暂停引导").click();
  await main("专注自习");
  assert.equal(await time(), "25:00");
  assert.equal(await saved(), null);
  assert.deepEqual(errors, []);
  console.log("PASS logout and foreign clock isolation");
} finally {
  await browser.close();
  await fixture.close();
}
