// Real local Worker and synthetic account; only task-read responses and browser clock are controlled.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";
const fixture = await startNativeFixture({
  usernames: ["provest"],
  ownerUsername: "provest",
});
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  headless: true,
  args: ["--no-sandbox"],
});
const context = await browser.newContext({
  viewport: { width: 1280, height: 900 },
});
const page = await context.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
const addDay = (day, amount) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + amount);
  return d.toISOString().slice(0, 10);
};
try {
  const session = await fixture.login(page, "provest");
  const current = await (await fixture.api(context, "/api/local/data")).json();
  const today = current.today,
    tomorrow = addDay(today, 1),
    following = addDay(today, 2),
    future = addDay(today, 6);
  const task = await fixture.api(context, "/api/local/v2/tasks/save", {
    opId: crypto.randomUUID(),
    kind: "create",
    patch: { title: "Synthetic rollover task", due: today },
  });
  assert.equal(task.status(), 200);
  await page.clock.install();
  await page.reload();
  await page
    .locator(".calendar-summary-heading h3")
    .getByText("今天", { exact: true })
    .waitFor();
  await page.clock.setFixedTime(new Date(`${today}T15:59:00Z`));
  let nextDay = tomorrow,
    fail = true,
    reads = 0,
    hold = false,
    releaseHeld,
    signalHeld;
  const heldStarted = new Promise((resolve) => {
    signalHeld = resolve;
  });
  const held = new Promise((resolve) => {
    releaseHeld = resolve;
  });
  await page.route("**/api/local/tasks/data", async (route) => {
    reads++;
    if (fail) {
      fail = false;
      return route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "synthetic unavailable" }),
      });
    }
    const headers = await route.request().allHeaders();
    delete headers["if-none-match"];
    const response = await route.fetch({ headers });
    const json = await response.json();
    if (hold) {
      hold = false;
      const staleDay = addDay(today, 3);
      signalHeld();
      await held;
      return route.fulfill({ response, json: { ...json, today: staleDay } });
    }
    return route.fulfill({ response, json: { ...json, today: nextDay } });
  });
  await page.clock.setFixedTime(new Date(`${today}T16:01:00Z`));
  await page.clock.runFor(60_001);
  await page.getByText(/任务状态读取失败/).waitFor();
  assert.equal(
    await page.locator(".calendar-summary-heading h3").innerText(),
    "今天",
  );
  await page.clock.runFor(60_001);
  await page
    .getByRole("button", { name: new RegExp(`^${tomorrow} 今天`) })
    .first()
    .waitFor();
  assert.equal(
    await page.locator(".calendar-summary-heading h3").innerText(),
    "今天",
  );
  await page
    .getByRole("button", { name: new RegExp(`^${future}`) })
    .first()
    .click();
  nextDay = following;
  await page.clock.setFixedTime(new Date(`${tomorrow}T16:01:00Z`));
  await page.clock.runFor(60_001);
  await page
    .getByRole("button", { name: new RegExp(`^${following} 今天`) })
    .first()
    .waitFor();
  assert.equal(
    await page.locator(".calendar-summary-heading h3").innerText(),
    future,
  );
  await page
    .getByRole("button", { name: new RegExp(`^${tomorrow}`) })
    .first()
    .click();
  nextDay = addDay(today, 3);
  await page.clock.setFixedTime(new Date(`${following}T16:01:00Z`));
  await page.clock.runFor(60_001);
  await page
    .getByRole("button", { name: new RegExp(`^${nextDay} 今天`) })
    .first()
    .waitFor();
  assert.equal(
    await page.locator(".calendar-summary-heading h3").innerText(),
    tomorrow,
  );
  await page.getByRole("button", { name: "回到今天", exact: true }).click();
  await page.locator("summary").filter({ hasText: "历史逾期需关注" }).click();
  const taskCheckbox = page.getByRole("checkbox", {
    name: "完成任务：Synthetic rollover task",
    exact: true,
  });
  await taskCheckbox.waitFor();
  nextDay = addDay(today, 4);
  hold = true;
  await page.clock.setFixedTime(new Date(`${addDay(today, 3)}T16:01:00Z`));
  await page.clock.runFor(60_001);
  await Promise.race([
    heldStarted,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error("rollover read did not start")), 10000),
    ),
  ]);
  const taskSaved = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/local/v2/tasks/save" &&
      response.request().method() === "POST",
  );
  await taskCheckbox.click();
  assert.equal((await taskSaved).status(), 200);
  await page
    .getByRole("button", { name: new RegExp(`^${nextDay} 今天`) })
    .first()
    .waitFor();
  releaseHeld();
  await page.waitForTimeout(500);
  assert.equal(
    await page
      .getByRole("button", { name: new RegExp(`^${nextDay} 今天`) })
      .first()
      .isVisible(),
    true,
  );
  const reviewDate = nextDay;
  const materialId = "55555555-5555-4555-8555-555555555555",
    sessionId = "66666666-6666-4666-8666-666666666666",
    answerId = "77777777-7777-4777-8777-777777777777";
  await page.route("**/api/local/v2/learning/calendar?*", async (route) => {
    const url = new URL(route.request().url()),
      response = await route.fetch();
    return route.fulfill({
      response,
      json: {
        contractVersion: "unnc-stage2-v1",
        calendar: {
          from: url.searchParams.get("from"),
          to: url.searchParams.get("to"),
          coverage: "complete",
          activity: {},
          provenance: {
            ownerId: session.account.id,
            materials: [
              {
                materialVersionId: materialId,
                title: "Synthetic source",
                courseId: null,
              },
            ],
            activeSessionIds: [sessionId],
            taskSources: [],
          },
        },
      },
    });
  });
  await page.route("**/api/local/v2/learning/review-plan?*", async (route) => {
    const url = new URL(route.request().url()),
      response = await route.fetch();
    return route.fulfill({
      response,
      json: {
        contractVersion: "unnc-stage2-v1",
        reviewPlan: {
          from: url.searchParams.get("from"),
          to: url.searchParams.get("to"),
          coverage: "complete",
          reviews: [
            {
              id: "synthetic-review",
              title: "Synthetic review",
              reason: "Synthetic",
              date: reviewDate,
              originalDate: reviewDate,
              deferred: false,
              deferReason: null,
              scheduled: false,
              materialVersionId: materialId,
              sessionId,
              answerId,
            },
          ],
        },
      },
    });
  });
  await page.evaluate(
    (accountId) =>
      window.dispatchEvent(
        new CustomEvent("workbench-private-write", {
          detail: { accountId, prefixes: ["learning:"] },
        }),
      ),
    session.account.id,
  );
  await page.getByRole("button", { name: "回到今天", exact: true }).click();
  await page.getByRole("button", { name: "复习", exact: true }).click();
  await page.getByText("Synthetic review", { exact: true }).waitFor();
  await page.getByText("调整日期", { exact: true }).click();
  const draftDate = addDay(today, 6);
  await page.getByLabel("安排日期", { exact: true }).fill(draftDate);
  nextDay = addDay(today, 5);
  await page.clock.setFixedTime(new Date(`${reviewDate}T16:01:00Z`));
  await page.clock.runFor(60_001);
  await page
    .getByRole("button", { name: new RegExp(`^${nextDay} 今天`) })
    .first()
    .waitFor();
  assert.equal(
    await page.locator(".calendar-summary-heading h3").innerText(),
    reviewDate,
  );
  await page.getByText("Synthetic review", { exact: true }).waitFor();
  const details = page.locator(".calendar-scheduling details");
  if (!(await details.getAttribute("open")))
    await details.locator("summary").click();
  assert.equal(
    await page.getByLabel("安排日期", { exact: true }).inputValue(),
    draftDate,
  );
  assert.ok(reads >= 3);
  assert.deepEqual(errors, []);
  console.log(
    "PASS Beijing midnight, failure/retry, wake, selected dates, unsaved schedule and late-response fencing (local synthetic Worker)",
  );
} finally {
  await context.close();
  await browser.close();
  await fixture.close();
}
