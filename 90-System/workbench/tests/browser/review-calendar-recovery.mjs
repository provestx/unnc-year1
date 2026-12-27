// Local Worker, disposable D1 and Chromium. No paid model or external accounts.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";
const f = await startNativeFixture({
  usernames: ["native_alice"],
  reviewSuggestions: true,
  manualTaskLinks: true,
});
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
});
try {
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 920 },
    locale: "zh-CN",
    timeZone: "Asia/Shanghai",
  });
  const p = await ctx.newPage(),
    url = f.url;
  await f.login(p);
  const source = await f.seedLearning(ctx);
  const tasks = async () =>
    (await (await ctx.request.get(url + "/api/local/data")).json()).tasks;
  const button = (name, page = p) =>
    page
      .getByRole("button", { name, exact: true })
      .filter({ visible: true })
      .first();
  const post = (suffix, page = p) =>
    page.waitForResponse(
      (r) => r.url().endsWith("/" + suffix) && r.request().method() === "POST",
    );
  const now = Date.now();
  const day = (n = 0) =>
    new Date(now + 8 * 3600000 + n * 86400000).toISOString().slice(0, 10);
  const practice = await f.openLearning(p, source);
  for (const i of [1, 2]) {
    const response = post("learning/answer");
    await practice
      .getByRole("button", { name: "第 " + i + " 题选择不会" })
      .click();
    assert.equal((await response).status(), 200);
    await practice
      .getByText("已保存：不会", { exact: true })
      .nth(i - 1)
      .waitFor();
  }
  assert.equal((await tasks()).length, 0);
  const enter = async (page) => {
    await page.goto(url + "/");
    const calendar = page.getByRole("region", { name: "学习日历" });
    await calendar.locator(".day-agenda:not(.agenda-loading)").waitFor();
    if (!(await calendar.locator(".calendar-month").isVisible()))
      await calendar.getByRole("button", { name: /展开月历|显示整月/ }).click();
    const target = calendar
      .locator(".calendar-month")
      .getByRole("button", { name: new RegExp("^" + day(1)) });
    if (!(await target.count())) await button("下个月", page).click();
    await target.click();
    await button("复习", page).click();
    await calendar.locator(".calendar-schedule-primary").waitFor();
  };
  await enter(p);
  const other = await ctx.newPage();
  await enter(other);
  const adjust = async (page, newDate) => {
    await page.locator(".calendar-scheduling summary").click();
    await page.getByLabel("安排日期", { exact: true }).fill(newDate);
  };
  await adjust(p, "");
  const reqs = [];
  p.on("request", (r) => {
    if (r.url().endsWith("/learning/arrange-review"))
      reqs.push(r.postDataJSON());
  });
  const save = button("保存安排");
  const date = p.getByLabel("安排日期", { exact: true });
  for (const invalid of ["", day(-1)]) {
    await date.fill(invalid);
    await p.getByText("请选择北京时间今天或之后的日期。").waitFor();
    assert.equal(await save.isDisabled(), true);
    assert.equal(await date.getAttribute("min"), day());
    assert.equal(reqs.length, 0);
  }
  await date.fill(day(1));
  await p.route(
    "**/learning/arrange-review",
    (r) => r.abort("connectionfailed"),
    { times: 1 },
  );
  await save.click();
  const retry = button("按原日期重试");
  await retry.waitFor();
  const original = reqs[0];
  assert.equal((await tasks()).length, 0);
  await adjust(other, day());
  const saved = post("learning/arrange-review", other);
  await button("保存安排", other).click();
  const ok = await saved;
  assert.equal(ok.request().postDataJSON().answerId, original.answerId);
  assert.equal(ok.status(), 200);
  // An unverified result for another material must not resolve the old write.
  const otherId = ok.request().postDataJSON().operationId;
  let mismatched = false;
  await p.route("**/learning/review-arrangement-receipt?*", async (route) => {
    if (
      new URL(route.request().url()).searchParams.get("operationId") !==
        otherId ||
      mismatched
    )
      return route.continue();
    const res = await route.fetch();
    const data = await res.json();
    assert.equal(data.saved, true);
    (data.committedTask ?? data.task).reviewLink.materialVersionId =
      crypto.randomUUID();
    mismatched = true;
    await route.fulfill({ response: res, json: data });
  });
  const otherCheck = p.waitForResponse(
    (r) =>
      r.url().includes("/review-arrangement-receipt?") &&
      new URL(r.url()).searchParams.get("operationId") === otherId,
  );
  const replay = post("learning/arrange-review");
  await retry.click();
  const conflict = await replay;
  assert.equal(conflict.status(), 409);
  assert.equal((await conflict.json()).error.code, "REVISION_CONFLICT");
  assert.deepEqual(conflict.request().postDataJSON(), original);
  await otherCheck;
  await retry.waitFor();
  assert.equal(mismatched, true);
  await button("核对原复习安排").click();
  await p
    .getByText("这道题已在另一处安排到 " + day() + "，无需重复添加。")
    .waitFor();
  await retry.waitFor({ state: "hidden" });
  const primary = p.locator(".calendar-schedule-primary");
  await primary.waitFor();
  assert.equal(await primary.isEnabled(), true);

  await p.reload();
  await p.getByRole("region", { name: "学习日历" }).waitFor();
  await enter(p);
  assert.equal(await retry.count(), 0);
  assert.equal(await primary.isEnabled(), true);
  const before = await tasks();
  assert.equal(before.length, 1);
  assert.equal(before[0].due, day());
  await adjust(p, day());
  const assigned = post("learning/arrange-review");
  await save.click();
  const success = await assigned;
  assert.equal(success.status(), 200);
  assert.notEqual(success.request().postDataJSON().answerId, original.answerId);
  assert.equal(reqs.length, 3);
  const active = await tasks();
  assert.equal(active.length, 2);
  assert.equal(
    active.every((t) => t.due === day()),
    true,
  );

  await p.goto(url + "/");
  const cal = p.locator(".today-calendar");
  const card = cal.locator(".review-note");
  await card.waitFor();
  await button("复习", cal).click();
  await cal.getByText(/今天已安排 2 项复习/).waitFor();
  const titles = [];
  for (const i of [1, 2]) {
    const id = await card
      .locator("[data-task-open]")
      .getAttribute("data-task-open");
    const row = active.find((t) => t.id === id);
    const text = await card.locator(".review-open").innerText();
    assert.ok(text.includes(row.title.split(" · ").at(-1)), text);
    titles.push(text);
    if (i === 1)
      await cal.locator('.revision-ledger button[aria-label="下一张"]').click();
  }
  assert.notEqual(titles[0], titles[1]);
  const currentId = await card
    .locator("[data-task-open]")
    .getAttribute("data-task-open");
  const completion = post("tasks/save");
  await card.getByRole("checkbox").click();
  assert.equal((await completion).status(), 200);
  const final = await tasks();
  assert.deepEqual(
    final.filter((t) => t.completed).map((t) => t.id),
    [currentId],
  );
  console.log(
    "PASS invalid dates, lost arrangement, exact cross-tab receipt, second assignment and distinct same-day cards.",
  );
} finally {
  await browser.close();
  await f.close();
}
