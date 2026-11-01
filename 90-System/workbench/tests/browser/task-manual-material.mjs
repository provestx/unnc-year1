// Actual local Worker, disposable SQLite/R2, and synthetic account/material.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";
const f = await startNativeFixture({
  usernames: ["native_alice"],
  manualTaskLinks: true,
});
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
const context = await browser.newContext();
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const call = async (route, body) => {
  const r = await f.api(context, "/api/local/v2/" + route, body);
  assert.equal(r.status(), 200, await r.text());
  return r.json();
};
try {
  await f.login(page, "native_alice");
  const source = await f.seedLearning(context);
  const result = await call("tasks/save", {
    opId: randomUUID(),
    kind: "create",
    patch: {
      title: "Practice: select source",
      type: "事务",
      due: null,
      optional: false,
    },
  });
  await page.goto(f.url + "/tasks/" + result.task.id);
  await page
    .getByRole("heading", { name: result.task.title, exact: true })
    .waitFor();
  await page.getByRole("button", { name: "关联练习资料", exact: true }).click();
  const selector = page.getByRole("region", { name: "选择练习资料" });
  await selector
    .getByLabel("选择资料")
    .locator("option")
    .nth(1)
    .waitFor({ state: "attached" });
  await selector.getByRole("button", { name: "取消", exact: true }).click();
  assert.equal(await selector.count(), 0);
  await page.getByRole("button", { name: "关联练习资料", exact: true }).click();
  await selector.getByLabel("选择资料").selectOption(source.materialVersionId);
  const operations = [];
  await page.route("**/api/local/v2/tasks/save", async (route) => {
    const body = route.request().postDataJSON();
    if (body.kind !== "link-material") return route.continue();
    operations.push(body);
    if (operations.length === 1) {
      await route.fetch();
      return route.abort("failed");
    }
    if (operations.length === 2)
      return route.fulfill({
        status: 403,
        json: { error: "synthetic denied" },
      });
    return route.continue();
  });
  await selector.getByRole("button", { name: "保存关联", exact: true }).click();
  await selector
    .getByRole("alert")
    .filter({ hasText: "关联结果尚未确认" })
    .waitFor();
  await page.reload();
  await page.getByRole("button", { name: "关联练习资料", exact: true }).click();
  await selector
    .getByRole("button", { name: "重试确认", exact: true })
    .waitFor();
  await selector.getByRole("button", { name: "重试确认", exact: true }).click();
  await selector
    .getByRole("alert")
    .filter({ hasText: "账号状态无法确认" })
    .waitFor();
  const response = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === "/api/local/v2/tasks/save" &&
      r.request().method() === "POST",
  );
  await selector.getByRole("button", { name: "重试确认", exact: true }).click();
  assert.equal((await response).status(), 200);
  assert.deepEqual(operations[0], operations[1]);
  assert.deepEqual(operations[0], operations[2]);
  await page.getByText("本人选择的练习资料", { exact: true }).waitFor();
  await page.reload();
  await page.getByText("本人选择的练习资料", { exact: true }).waitFor();
  const original = page.getByRole("link", { name: /打开原资料：/ });
  assert.match(
    await original.getAttribute("href"),
    /^\/api\/local\/v2\/materials\/original\?originalId=/,
  );
  const originalHref = await original.getAttribute("href");
  await page.goto(f.url + "/tasks");
  const card = page.locator(
    `.task-center-card:has([data-task-open="${result.task.id}"])`,
  );
  await card.getByRole("button", { name: "详情", exact: true }).click();
  await page.getByText("本人选择的练习资料", { exact: true }).waitFor();
  await page.getByRole("button", { name: "关闭任务详情", exact: true }).click();
  await call("materials/withdraw", {
    operationId: randomUUID(),
    materialVersionId: source.materialVersionId,
    expectedRevision: null,
  });
  await page.goto(f.url + "/tasks/" + result.task.id);
  await page.getByText(/来源不可用/).waitFor();
  assert.equal(
    await page.getByRole("link", { name: /打开原资料：/ }).count(),
    0,
  );
  assert.equal(
    (await context.request.get(new URL(originalHref, f.url).href)).status(),
    404,
  );
  assert.deepEqual(errors, []);
  console.log(
    "PASS real Worker: choose/cancel/save/reload opens selected owned material",
  );
} finally {
  await context.close();
  await browser.close();
  await f.close();
}
