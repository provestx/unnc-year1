// Configured local Worker/D1/R2, ordinary synthetic accounts and fixture model only.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";
const fixture = await startNativeFixture({
    usernames: ["provest", "ux_bob"],
    ownerUsername: "provest",
  }),
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
    headless: true,
    args: ["--no-sandbox"],
  });
const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
  }),
  page = await context.newPage(),
  errors = [];
page.on("pageerror", (e) => errors.push(e.message));
let failed = true;
const json = async (response, status = 200) => {
  assert.equal(response.status(), status);
  return status === 200 ? response.json() : null;
};
const dayPlus = (day, n) =>
  new Date(Date.parse(day + "T00:00:00Z") + n * 86400000)
    .toISOString()
    .slice(0, 10);
const taskWrite = () =>
  page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === "/api/local/v2/tasks/save" &&
      r.request().method() === "POST",
  );
const calendar = page.getByRole("region", { name: "学习日历", exact: true });
try {
  const me = await fixture.login(page, "provest"),
    data = await json(
      await context.request.get(fixture.url + "/api/local/data"),
    ),
    today = data.today;
  const created = await json(
    await fixture.api(context, "/api/local/v2/tasks/save", {
      opId: randomUUID(),
      kind: "create",
      patch: { title: "NATIVE_UNDATED_RECEIPT", due: null },
    }),
  );
  await page.goto(fixture.url + "/");
  await calendar.getByRole("button", { name: /随身备忘箱/ }).waitFor();
  await calendar.getByRole("button", { name: /随身备忘箱/ }).click();
  let response = taskWrite();
  await calendar.getByRole("button", { name: "纳入今日", exact: true }).click();
  let saved = await json(await response);
  assert.equal(saved.saved, true);
  assert.equal(saved.task.due, today);
  assert.equal(
    saved.operationId,
    (await response).request().postDataJSON().opId,
  );
  await calendar.locator(".dock-toast").waitFor();
  response = taskWrite();
  await calendar.getByRole("button", { name: "撤销", exact: true }).click();
  const undone = await json(await response);
  assert.equal(undone.task.due, null);
  assert.equal(
    (await response).request().postDataJSON().baseVersion,
    saved.task.version,
  );
  await calendar
    .getByRole("button", { name: "纳入明天", exact: true })
    .waitFor();
  response = taskWrite();
  await calendar.getByRole("button", { name: "纳入明天", exact: true }).click();
  saved = await json(await response);
  await calendar.locator(".dock-toast").waitFor();
  const manualDay = dayPlus(today, 3),
    manual = await json(
      await fixture.api(context, "/api/local/v2/tasks/save", {
        opId: randomUUID(),
        kind: "update",
        pageId: created.task.id,
        baseVersion: saved.task.version,
        patch: { due: manualDay },
      }),
    );
  response = taskWrite();
  await calendar.getByRole("button", { name: "撤销", exact: true }).click();
  await json(await response, 409);
  const after = await json(
    await context.request.get(fixture.url + "/api/local/data"),
  );
  assert.equal(
    after.tasks.find((t) => t.id === created.task.id).due,
    manualDay,
  );
  assert.equal(manual.task.due, manualDay);
  const source = await fixture.seedLearning(context);
  let panel = await fixture.openLearning(page, source);
  let answer = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname.endsWith("/learning/answer") &&
      r.request().method() === "POST",
  );
  await panel
    .getByRole("button", { name: "第 1 题选择不会", exact: true })
    .click();
  const answered = await json(await answer),
    sid = answered.receipt.sessionId;
  const query = new URLSearchParams({ from: today, to: dayPlus(today, 30) });
  let plan = (
    await json(
      await fixture.api(context, "/api/local/v2/learning/review-plan?" + query),
    )
  ).reviewPlan;
  const item = plan.reviews.find((r) => r.sessionId === sid);
  assert.ok(item);
  const arranged = await json(
    await fixture.api(context, "/api/local/v2/learning/arrange-review", {
      operationId: randomUUID(),
      sessionId: sid,
      answerId: item.answerId,
      date: item.date,
    }),
  );
  await page.goto(fixture.url + "/");
  await calendar.waitFor();
  await calendar.getByRole("button", { name: "显示整月" }).click();
  await calendar
    .locator(".calendar-month")
    .getByRole("button", { name: new RegExp("^" + item.date) })
    .click();
  await calendar
    .getByRole("group", { name: "日历模块" })
    .getByRole("button", { name: "复习", exact: true })
    .click();
  await calendar.locator(`[data-task-open="${arranged.task.id}"]`).waitFor();
  assert.match(
    await calendar.innerText(),
    new RegExp(source.filename.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
  );
  const current = (
    await json(
      await fixture.api(
        context,
        "/api/local/v2/learning/session?sessionId=" + sid,
      ),
    )
  ).session;
  await json(
    await fixture.api(context, "/api/local/v2/learning/archive", {
      operationId: randomUUID(),
      sessionId: sid,
      expectedRevision: current.revision,
    }),
  );
  await page.evaluate(
    ({ accountId, resourceId }) =>
      window.dispatchEvent(
        new CustomEvent("workbench-result-removed", {
          detail: { accountId, resourceId },
        }),
      ),
    { accountId: me.account.id, resourceId: sid },
  );
  await calendar
    .locator(`[data-task-open="${arranged.task.id}"]`)
    .waitFor({ state: "detached" });
  const historical = (
    await json(
      await fixture.api(
        context,
        "/api/local/v2/learning/session?sessionId=" + sid,
      ),
    )
  ).session;
  assert.equal(historical.state, "archived");
  assert.ok(
    historical.answers.length > 0,
    "archive preserves original answers",
  );
  panel = await fixture.openLearning(page, source);
  answer = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname.endsWith("/learning/answer") &&
      r.request().method() === "POST",
  );
  await panel
    .getByRole("button", { name: "第 1 题选择不会", exact: true })
    .click();
  const second = await json(await answer);
  assert.notEqual(second.receipt.sessionId, sid);
  await page.goto(fixture.url + "/");
  await calendar
    .locator(".calendar-activity-sources")
    .getByText(source.filename, { exact: true })
    .waitFor();
  const lifecycle = (
    await json(
      await fixture.api(
        context,
        "/api/local/v2/materials/lifecycle?materialVersionId=" +
          source.materialVersionId,
      ),
    )
  ).lifecycle;
  await json(
    await fixture.api(context, "/api/local/v2/materials/withdraw", {
      operationId: randomUUID(),
      materialVersionId: source.materialVersionId,
      expectedRevision: lifecycle.revision,
    }),
  );
  await page.evaluate(
    ({ accountId, resourceId }) =>
      window.dispatchEvent(
        new CustomEvent("workbench-result-removed", {
          detail: { accountId, resourceId },
        }),
      ),
    { accountId: me.account.id, resourceId: source.materialVersionId },
  );
  await calendar
    .locator(".calendar-activity-sources")
    .waitFor({ state: "detached" });
  await page.reload();
  await calendar.waitFor();
  const projected = (
    await json(
      await fixture.api(context, "/api/local/v2/learning/calendar?" + query),
    )
  ).calendar;
  assert.equal(
    projected.provenance.materials.some(
      (m) => m.materialVersionId === source.materialVersionId,
    ),
    false,
  );
  assert.equal(
    Object.values(projected.activity).some((day) =>
      day.sources?.some(
        (row) => row.materialVersionId === source.materialVersionId,
      ),
    ),
    false,
    "withdrawn materials leave no derived day counters",
  );
  const surviving = await json(
    await context.request.get(fixture.url + "/api/local/data"),
  );
  assert.equal(
    surviving.tasks.find((t) => t.id === created.task.id).due,
    manualDay,
    "independent manual task is never deleted by source cleanup",
  );
  const bob = await browser.newContext(),
    bobPage = await bob.newPage();
  await fixture.login(bobPage, "ux_bob");
  const isolated = (
    await json(
      await fixture.api(bob, "/api/local/v2/learning/calendar?" + query),
    )
  ).calendar;
  assert.notEqual(isolated.provenance.ownerId, me.account.id);
  assert.deepEqual(isolated.provenance.materials, []);
  assert.deepEqual(isolated.activity, {});
  await bob.close();
  assert.deepEqual(errors, []);
  failed = false;
  console.log(
    "PASS real Worker: v2 matching receipts, last-item six-second undo uses confirmed version, manual CAS race rejected; source names, archived practice exclusion with original retained, withdrawn source cleared, manual task retained, second account isolated.",
  );
} finally {
  await context.close();
  await browser.close();
  await fixture.close({ failed });
}
