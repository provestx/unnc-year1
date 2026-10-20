// Actual maintenance response in a local browser; no remote resources or AI.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import { stage2Api } from "../fixtures/stage2-api.mjs";

test("maintenance HTML stays styled without assets or JavaScript on desktop and mobile", async (t) => {
  const api = await stage2Api(t, {
    additionalExports: 'export * from "./cloud/access/site-maintenance.ts";',
  });
  const state = {
    enabled: true,
    message: "正在进行网站后台架构修改。",
    estimatedRestoreAt: "稍后",
    retryAfter: 23,
  };
  const response = api.siteMaintenanceResponse(state, true);
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("Retry-After"), "23");
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  assert.equal(response.headers.get("X-Workbench-Maintenance"), "1");
  assert.match(
    response.headers.get("Content-Type"),
    /text\/html;charset=utf-8/,
  );
  assert.equal(await api.siteMaintenanceResponse(state, true, true).text(), "");
  const json = api.siteMaintenanceResponse(state);
  assert.equal(json.status, 503);
  assert.equal((await json.json()).error.code, "UNAVAILABLE");

  const server = http.createServer(async (_request, outgoing) => {
    const result = api.siteMaintenanceResponse(state, true);
    outgoing.writeHead(result.status, Object.fromEntries(result.headers));
    outgoing.end(await result.text());
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  t.after(() => browser.close());
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  const unexpectedRequests = [];
  await page.route("**/*", (route) => {
    if (route.request().url() === origin + "/") return route.continue();
    unexpectedRequests.push(route.request().url());
    return route.abort();
  });
  const evidence = path.resolve(
    process.env.MAINTENANCE_PAGE_EVIDENCE_DIR ||
      "/tmp/unnc-maintenance-page-evidence",
  );
  await fs.mkdir(evidence, { recursive: true });
  for (const [name, width, height] of [
    ["desktop", 1440, 900],
    ["mobile", 390, 844],
    ["narrow-mobile", 320, 568],
  ]) {
    await page.setViewportSize({ width, height });
    assert.equal((await page.goto(origin)).status(), 503);
    await page
      .getByRole("heading", { name: "网站正在升级，预计稍后恢复" })
      .waitFor();
    assert.equal(await page.locator(".message").textContent(), state.message);
    const login = page.getByRole("link", { name: "管理员登录", exact: true });
    assert.equal(await login.getAttribute("href"), "/auth/login");
    await page.keyboard.press("Tab");
    assert.equal(
      await login.evaluate((element) => element === document.activeElement),
      true,
    );
    const layout = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth > innerWidth,
      cardWidth: document.querySelector("main").getBoundingClientRect().width,
      background: getComputedStyle(document.body).backgroundColor,
      font: getComputedStyle(document.body).fontFamily,
      focus: getComputedStyle(document.activeElement).outlineStyle,
      externalAssets: document.querySelectorAll(
        "link, script, img, iframe, [src]",
      ).length,
    }));
    assert.equal(layout.overflow, false);
    assert.ok(layout.cardWidth <= Math.min(760, width - 32));
    assert.equal(layout.background, "rgb(244, 246, 245)");
    assert.match(layout.font, /sans-serif/);
    assert.equal(layout.focus, "solid");
    assert.equal(layout.externalAssets, 0);
    await page.mouse.click(0, 0);
    await page.screenshot({
      path: path.join(evidence, `${name}.png`),
      fullPage: true,
    });
  }
  // Owner-provided text must remain inert, preserve line breaks and fit at the
  // configured maximum lengths, including a single unbroken word on a phone.
  state.estimatedRestoreAt = '<script>alert("x")</script>' + "x".repeat(71);
  state.message =
    '<img src="https://example.invalid/x" onerror="alert(1)">\n' +
    "x".repeat(240);
  state.message = state.message.slice(0, 300);
  await page.reload();
  assert.equal(
    await page.locator("h1").textContent(),
    `网站正在升级，预计${state.estimatedRestoreAt}恢复`,
  );
  assert.equal(await page.locator(".message").textContent(), state.message);
  assert.equal(await page.locator("script, img").count(), 0);
  assert.equal(
    await page
      .locator(".message")
      .evaluate((element) => getComputedStyle(element).whiteSpace),
    "pre-wrap",
  );
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );
  assert.deepEqual(unexpectedRequests, []);
  console.log(`Maintenance screenshots: ${evidence}`);
});
