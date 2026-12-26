// Actual registered-account Worker + v2 receipts; synthetic tasks only.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";
const f = await startNativeFixture({
    usernames: ["provest"],
    ownerUsername: "provest",
  }),
  browser = await chromium.launch({
    executablePath: "/usr/bin/chromium",
    args: ["--no-sandbox"],
  }),
  context = await browser.newContext(),
  page = await context.newPage();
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
    const title = "CHECKBOX_" + mode;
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
      assert.equal(await box.isChecked(), false);
      // A physical second click must stay blocked while disabled. Playwright
      // otherwise waits for re-enabling, which exercises the later retry instead.
      await box.locator("..").click({ force: true });
      assert.equal(calls.length, 1);
      assert.equal(await box.count(), 1);
      release();
    } else {
      await box.focus();
      await page.keyboard.press("Space");
      await page
        .getByText("保存尚未确认。请重试同一操作，或刷新后核对。", {
          exact: true,
        })
        .waitFor();
      assert.equal(await box.isChecked(), false);
      assert.equal(await box.isEnabled(), true);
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
    await page
      .locator(".task-center-card")
      .filter({ hasText: title })
      .waitFor();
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
