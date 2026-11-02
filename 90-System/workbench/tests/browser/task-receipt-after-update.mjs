// Actual isolated Worker/D1 with synthetic account and task; no production data.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";
const f = await startNativeFixture({
  usernames: ["provest"],
  ownerUsername: "provest",
  emailLoginFixture: true,
});
const browser = await chromium.launch({
  executablePath: "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
const context = await browser.newContext(),
  page = await context.newPage();
try {
  await f.login(page, "provest");
  const today = (
    await (await context.request.get(f.url + "/api/local/data")).json()
  ).today;
  const createdResponse = await f.api(context, "/api/local/v2/tasks/save", {
    opId: randomUUID(),
    kind: "create",
    patch: { title: "Synthetic concurrent task", due: today },
  });
  assert.equal(createdResponse.status(), 200);
  const created = (await createdResponse.json()).task;
  await page.goto(f.url + "/");
  const box = page.getByRole("checkbox", {
    name: "完成任务：Synthetic concurrent task",
    exact: true,
  });
  await box.waitFor();
  const calls = [];
  await page.route("**/api/local/v2/tasks/save", async (route) => {
    const input = route.request().postDataJSON();
    calls.push(input);
    const response = await route.fetch();
    const body = await response.json();
    assert.equal(response.status(), 200);
    if (calls.length === 1) {
      const later = await f.api(context, "/api/local/v2/tasks/save", {
        opId: randomUUID(),
        kind: "update",
        pageId: created.pageId || created.id,
        baseVersion: body.task.version,
        patch: { completed: false },
      });
      assert.equal(later.status(), 200, await later.text());
      await route.fulfill({
        response,
        json: { ...body, operationId: randomUUID() },
      });
    } else await route.fulfill({ response, json: body });
  });
  await box.click();
  await page
    .getByText("保存尚未确认。请重试同一操作，或刷新后核对。", { exact: true })
    .waitFor();
  await box.click();
  await page
    .getByText("原操作已保存，任务随后又有更新，请核对当前状态。", {
      exact: true,
    })
    .waitFor();
  assert.deepEqual(calls[1], calls[0]);
  const data = await (
    await context.request.get(f.url + "/api/local/tasks/data")
  ).json();
  assert.equal(
    data.tasks.find((task) => task.id === created.id).completed,
    false,
  );
} finally {
  await context.close();
  await browser.close();
  await f.close();
}
