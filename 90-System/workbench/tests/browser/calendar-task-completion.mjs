// Actual registered-account Worker + v2 receipts; synthetic tasks only.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { launchBrowser, localPage } from "../ui120-engine.mjs";
import { startNativeFixture } from "./native-fixture.mjs";

// Compare the actual title hit area with and without the save receipt.
async function mobileTitleWidths(page, row, withReceipt) {
  const original = page.viewportSize();
  const widths = [];
  for (const [width, height] of [
    [320, 568],
    [375, 667],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => document.fonts.ready);
    await row.evaluate((el) =>
      el.scrollIntoView({ block: "center", behavior: "instant" }),
    );
    const layout = await row.evaluate((el) => {
      const title = el.querySelector("[data-task-open]");
      const area = title.getBoundingClientRect();
      const toggle = el
        .querySelector(".task-completion-check, .task-tick")
        .getBoundingClientRect();
      const status = el
        .querySelector('[role="status"]')
        ?.getBoundingClientRect();
      const css = getComputedStyle(el);
      return {
        availableWidth:
          el.clientWidth -
          parseFloat(css.paddingLeft) -
          parseFloat(css.paddingRight) -
          toggle.width -
          parseFloat(css.columnGap),
        titleWidth: Math.round(area.width),
        hitArea: Math.min(toggle.width, toggle.height),
        overflow: el.scrollWidth - el.clientWidth,
        statusBelow: status && status.top >= area.bottom - 1,
        titleAccessible: title.contains(
          document.elementFromPoint(area.left + area.width / 2, area.top + 12),
        ),
      };
    });
    assert.ok(
      layout.titleWidth >= layout.availableWidth - 1,
      JSON.stringify(layout),
    );
    assert.ok(layout.hitArea >= 44);
    assert.ok(layout.overflow <= 1);
    assert.equal(layout.titleAccessible, true);
    if (withReceipt) assert.equal(layout.statusBelow, true);
    widths.push(layout.titleWidth);
  }
  await page.setViewportSize(original);
  return widths;
}

const f = await startNativeFixture({
    usernames: ["provest"],
    ownerUsername: "provest",
  }),
  browser = await launchBrowser(),
  page = await localPage(browser),
  context = page.context();
const errors = [],
  results = [];
page.on("pageerror", (e) => errors.push(e.message));
let release = () => {},
  failed = true,
  closing = false;
try {
  await f.login(page, "provest");
  const today = (
    await (await context.request.get(f.url + "/api/local/data")).json()
  ).today;
  for (const [mode, width] of [
    ["held", 1280],
    ["failure", 390],
    ["receipt", 390],
  ]) {
    await page.setViewportSize({ width, height: 900 });
    const title =
      mode === "failure"
        ? "复核会计报表 · Accounting and Finance 第 16 章"
        : "CHECKBOX_" + mode;
    const created = await (
      await f.api(context, "/api/local/v2/tasks/save", {
        opId: randomUUID(),
        kind: "create",
        patch: { title, due: today },
      })
    ).json();
    await page.goto(f.url + "/");
    const box = page.getByRole("checkbox", {
      name: "完成任务：" + title,
      exact: true,
    });
    await box.waitFor();
    const calls = [];
    let arrive;
    const arrival = new Promise((resolve) => (arrive = resolve)),
      gate = new Promise((resolve) => (release = resolve));
    const intercept = async (route) => {
      try {
        const input = route.request().postDataJSON();
        calls.push(input);
        assert.equal(
          route.request().headers()["x-workbench-csrf"]?.length > 0,
          true,
        );
        if (mode === "failure" && calls.length === 1) {
          await route.fulfill({
            status: 503,
            json: { error: "synthetic unavailable" },
          });
          return;
        }
        const response = await route.fetch(),
          body = await response.json();
        assert.equal(response.status(), 200);
        assert.equal(body.operationId, input.opId);
        assert.equal(body.task.completed, true);
        if (mode === "held" && calls.length === 1) {
          arrive();
          await gate;
        }
        await route.fulfill({
          response,
          json:
            mode === "receipt" && calls.length === 1
              ? { ...body, operationId: randomUUID() }
              : body,
        });
      } catch (error) {
        if (!closing)
          console.error(
            "INTERCEPT_FAILURE",
            mode,
            error.message.split("\n")[0],
          );
        arrive();
        await route.abort().catch(() => {});
      }
    };
    await page.route("**/api/local/v2/tasks/save", intercept);
    await box.scrollIntoViewIfNeeded();
    await box.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    assert.equal(
      await box.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return (
          document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) ===
          el
        );
      }),
      true,
    );
    if (mode === "held") {
      await box.click();
      await arrival;
      console.log("CHECKBOX_PENDING", mode, {
        disabled: await box.isDisabled(),
        checked: await box.isChecked(),
        calls: calls.length,
      });
      assert.equal(await box.isDisabled(), true);
      assert.equal(
        await box.isChecked(),
        true,
        "optimistic check while saving",
      );
      assert.match(await box.locator("..").innerText(), /正在保存/);
      // A physical second click must stay blocked while disabled. Playwright
      // otherwise waits for re-enabling, which exercises the later retry instead.
      await box.locator("..").click({ force: true });
      assert.equal(calls.length, 1);
      assert.equal(await box.count(), 1);
      release();
    } else {
      const row = page.locator(".calendar-task-row").filter({ has: box });
      const widths = await mobileTitleWidths(page, row, false);
      await box.focus();
      await page.keyboard.press("Space");
      await page
        .getByText("保存尚未确认。请重试同一操作，或刷新后核对。", {
          exact: true,
        })
        .waitFor();
      assert.equal(await box.isChecked(), false);
      assert.equal(await box.isEnabled(), true);
      assert.deepEqual(await mobileTitleWidths(page, row, true), widths);
      await box.focus();
      await page.keyboard.press("Space");
    }
    await box.waitFor({ state: "detached" });
    if (mode !== "held") {
      assert.equal(calls.length, 2);
      assert.deepEqual(calls[0], calls[1]);
    } else assert.equal(calls.length, 1);
    await page.unroute("**/api/local/v2/tasks/save", intercept);
    const data = await (
      await context.request.get(f.url + "/api/local/tasks/data")
    ).json();
    assert.equal(
      data.tasks.find((task) => task.id === created.task.id).completed,
      true,
    );
    assert.equal(data.courses, undefined);
    await page.goto(f.url + "/tasks");
    const completion = page.getByLabel("任务完成状态", { exact: true });
    await completion.waitFor({ state: "attached" });
    if (!(await completion.isVisible()))
      await page.getByRole("button", { name: /搜索与筛选/ }).click();
    await completion.selectOption("done");
    const card = page.locator(".task-center-card").filter({ hasText: title });
    await card.waitFor();
    if (mode === "failure") {
      const widths = await mobileTitleWidths(page, card, false);
      const failReopen = (route) =>
        route.fulfill({
          status: 503,
          json: { error: "synthetic unavailable" },
        });
      await page.route("**/api/local/v2/tasks/save", failReopen);
      await card.locator(".task-tick").click();
      await card.locator(".task-sync-status.failed").waitFor();
      assert.equal(await card.getAttribute("data-completed"), "true");
      assert.deepEqual(await mobileTitleWidths(page, card, true), widths);
      await page.unroute("**/api/local/v2/tasks/save", failReopen);
    }
    results.push({
      mode,
      width,
      posts: calls.length,
      matchingReceiptRequired: true,
      calendarRemoved: true,
      taskCenterDone: true,
    });
  }
  assert.deepEqual(errors, []);
  console.log(
    "PASS calendar checkbox click/Space, no overlay, pending row retained, duplicate click blocked, failed/mismatched receipt retries exact original operation, task-centre consistency",
    JSON.stringify(results),
  );
  failed = false;
} catch (error) {
  console.error("CHECKBOX_ASSERTION", error.message);
  throw error;
} finally {
  closing = true;
  release();
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await browser.close();
  await f.close({ failed });
}
