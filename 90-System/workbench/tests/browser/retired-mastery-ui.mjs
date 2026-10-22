// Built Worker plus disposable synthetic D1; login is local and no model is invoked.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";
const evidence =
  process.env.BROWSER_EVIDENCE_DIR ||
  fs.mkdtempSync(path.join(os.tmpdir(), "unnc-retired-ui-"));
fs.mkdirSync(evidence, { recursive: true });
const worker = await startNativeFixture({
  usernames: ["provest"],
  ownerUsername: "provest",
});
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
});
const context = await browser.newContext({
  viewport: { width: 1280, height: 900 },
});
const page = await context.newPage();
const errors = [],
  retiredRequests = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("request", (request) => {
  if (new URL(request.url()).pathname === "/api/local/v2/learning/mastery")
    retiredRequests.push(request.url());
});
await context.route("**/*", (route) =>
  new URL(route.request().url()).origin === new URL(worker.url).origin
    ? route.continue()
    : route.abort(),
);
try {
  await worker.login(page, "provest");
  const authority = await (
    await context.request.get(worker.url + "/api/local/v2/me")
  ).json();
  assert.equal(authority.role, "platform_owner");
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    for (const [route, name] of [
      ["/courses", "courses"],
      ["/courses/monitor", "evidence"],
      ["/practice/recall", "recall"],
      ["/history", "history"],
    ]) {
      await page.goto(worker.url + route);
      await page.waitForSelector(".page-heading");
      await page.waitForFunction(
        () =>
          !document
            .querySelector(".page-heading")
            ?.textContent.includes("读取中"),
      );
      assert.equal(
        await page.locator(".mastery-track,.mastery-legend").count(),
        0,
      );
      assert.doesNotMatch(
        await page.locator("main").first().innerText(),
        /掌握度|初步掌握|连续正确|掌握百分比/,
      );
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth + 1,
      );
      assert.equal(overflow, false, `${name} at ${width}px`);
      await page.screenshot({
        path: path.join(evidence, `${name}-${width}.png`),
        fullPage: true,
      });
    }
  }
  const id = "11111111-1111-4111-8111-111111111111";
  const response = await context.request.get(
    worker.url + "/practice/mastery?psid=" + id,
    { maxRedirects: 0 },
  );
  assert.equal(response.status(), 308);
  assert.equal(
    new URL(response.headers().location).pathname,
    "/practice/recall",
  );
  assert.equal(
    new URL(response.headers().location).searchParams.get("psid"),
    id,
  );
  assert.deepEqual(retiredRequests, []);
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      status: "PASS",
      identity: "synthetic provest / owner; no production login",
      widths: [390, 1280],
      screens: ["courses", "evidence", "recall", "history"],
      retiredMetricRequests: 0,
      oldBookmark: 308,
      evidence,
    }),
  );
} finally {
  await context.close();
  await browser.close();
  await worker.close();
}
