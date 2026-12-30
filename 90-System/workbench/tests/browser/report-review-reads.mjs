// Built Worker, synthetic data and model, no production credentials. Separate
// the cached report, current session and follow-up responses so that accidental
// reads on successive renders cannot hide behind in-flight coalescing.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";

const fixture = await startNativeFixture({
  usernames: ["native_alice"],
  questionCount: 3,
  reviewSuggestions: true,
});
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
});
try {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  const errors = [],
    writes = [],
    reads = [];
  page.on("pageerror", (error) => errors.push(error.message));
  let warm = false;
  await context.route("**/*", async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    assert.equal(url.origin, fixture.url);
    if (request.method() === "POST") writes.push(url.pathname);
    if (url.pathname.endsWith("/learning/review-results")) {
      reads.push(url.searchParams.get("sessionId"));
    } else if (warm && /\/learning\/(session|followups)$/.test(url.pathname)) {
      await new Promise((resolve) => setTimeout(resolve, 350));
    }
    await route.continue();
  });
  await fixture.login(page);
  const seed = await fixture.seedLearning(context);
  await fixture.openLearning(page, seed);
  const id = new URL(page.url()).searchParams.get("psid");
  assert.ok(id);
  for (let n = 1; n <= 3; n++)
    await page
      .getByLabel(`第 ${n} 题作答`, { exact: true })
      .fill("Answer " + n);
  await page.getByText("作答已自动保存并确认", { exact: true }).waitFor();
  const complete = page.locator(".report-summary-count:visible");
  // This fresh fixture completes its first-use guide on the first grade.
  // That write legitimately invalidates the report. Prime a clean, read-only
  // document after the receipt, so no previous SPA reads count towards reload.
  const tutorial = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname.endsWith(
        "/learning/tutorial-completion",
      ),
  );
  await page.getByRole("button", { name: "开始 AI 批改" }).click();
  await page.waitForURL((url) => url.pathname === "/practice/reports/" + id);
  await complete.filter({ hasText: /已批改\s*3\s*\/\s*3/ }).waitFor();
  const receipt = await tutorial;
  assert.equal(receipt.status(), 200);
  await receipt.finished();
  await page.reload();
  await complete.waitFor();
  await page.waitForLoadState("networkidle");
  assert.equal(writes.filter((url) => url.endsWith("/grade")).length, 1);
  warm = true;
  writes.length = 0;
  const check = async (navigate) => {
    reads.length = 0;
    const ready = page.waitForResponse((response) =>
      new URL(response.url()).pathname.endsWith("/learning/followups"),
    );
    await navigate();
    await (await ready).finished();
    await complete.waitFor();
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    assert.deepEqual(
      reads,
      [id],
      "one projection for a verified report revision",
    );
  };
  await check(() => page.reload());
  await page
    .getByRole("navigation", { name: "书桌主导航" })
    .getByRole("button", { name: "练习记录", exact: true })
    .click();
  await page.waitForURL((url) => url.pathname === "/history");
  await check(() => page.locator(".learning-history-open").first().click());
  // A later confirmed write must still invalidate the displayed projection.
  const refreshed = page.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith("/learning/review-results"),
  );
  await page.evaluate(() =>
    window.dispatchEvent(new Event("workbench-private-write")),
  );
  await refreshed;
  assert.deepEqual(reads, [id, id]);
  // The report points at one document in the complete dashboard. Start far
  // enough down the list to catch a highlight left outside the viewport.
  await page.route("**/learning/dashboard*", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const [target] = body.dashboard.materials;
    assert.equal(target.materialVersionId, seed.materialVersionId);
    body.dashboard.materials.unshift(
      ...Array.from({ length: 20 }, (_, index) => ({
        ...target,
        title: "Synthetic lecture " + index + ".docx",
        materialVersionId: crypto.randomUUID(),
      })),
    );
    await route.fulfill({ response, json: body });
  });
  const mastery = page.getByRole("button", {
    name: "查看此资料的掌握情况",
  });
  await mastery.scrollIntoViewIfNeeded();
  await mastery.press("Enter");
  const target = page.locator('tr[data-current="true"]');
  await target.locator(".mastery-title:focus").waitFor();
  assert.equal(await target.getAttribute("data-expanded"), "true");
  assert.ok(
    await target.locator(".mastery-title").evaluate((button) => {
      const rect = button.getBoundingClientRect();
      return rect.top >= 0 && rect.bottom < innerHeight;
    }),
  );
  await page.keyboard.press("Tab");
  await target.locator(".mastery-toggle:focus").waitFor();
  await page.keyboard.press("Enter");
  assert.equal(await target.getAttribute("data-expanded"), "false");
  await check(() => page.goBack());
  assert.ok(
    await mastery.evaluate((button) => document.activeElement === button),
  );
  assert.ok(await page.evaluate(() => scrollY > 0));
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
  console.log(
    "PASS warm reload and history use one review read, write notification revalidates",
  );
} finally {
  await browser.close();
  await fixture.close();
}
