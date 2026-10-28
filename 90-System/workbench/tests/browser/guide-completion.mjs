// Real guide component; synthetic display evidence only. No Worker/model calls.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
const root = path.resolve(import.meta.dirname, "../..");
const dir = process.env.GUIDE_COMPLETION_DIR || "/tmp/unnc-guide-completion";
fs.mkdirSync(dir, { recursive: true });
const server = await createServer({
  root,
  configFile: false,
  appType: "custom",
  plugins: [react()],
  server: { host: "127.0.0.1", port: 0 },
});
server.middlewares.use("/__completion", async (_req, response, next) => {
  try {
    const html = await server.transformIndexHtml(
      "/__completion",
      '<!doctype html><html lang="zh"><meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:20px;background:#faf8f3;color:#24302a;font:16px system-ui}button{min-height:40px}</style><div id="root"></div><script type="module" src="/tests/browser/fixtures/guide-completion.tsx"></script></html>',
    );
    response.setHeader("Content-Type", "text/html");
    response.end(html);
  } catch (error) {
    next(error);
  }
});
await server.listen();
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
const results = [];
try {
  const url = `http://127.0.0.1:${server.httpServer.address().port}/__completion`;
  for (const width of [375, 390, 1280]) {
    const context = await browser.newContext({
      viewport: { width, height: 844 },
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await context.route("**/api/local/v2/learning/history", (route) =>
      route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          contractVersion: "unnc-stage2-v1",
          history: [],
        }),
      }),
    );
    await page.goto(url);
    await page.waitForFunction(() => Boolean(window.guideCompletion));
    const guide = page.locator(".first-use-guide");
    await guide.locator(".first-practice-heading").waitFor();
    await guide.getByRole("button", { name: "暂停引导", exact: true }).click();
    await guide.getByText("练习引导已暂停", { exact: true }).waitFor();
    await page.evaluate(() =>
      window.guideCompletion.report({ ready: true, phase: "failed" }),
    );
    await guide.getByText("练习引导已暂停", { exact: true }).waitFor();
    await page.evaluate(() =>
      window.guideCompletion.report({
        ready: true,
        phase: "complete",
        latestGraded: false,
      }),
    );
    await guide.getByText("练习引导已暂停", { exact: true }).waitFor();
    await guide
      .getByRole("button", { name: "恢复本轮引导", exact: true })
      .click();
    await guide.locator(".first-practice-heading").waitFor();
    await page.evaluate(() =>
      window.guideCompletion.report({
        ready: false,
        phase: "complete",
        latestGraded: true,
      }),
    );
    assert.equal(
      await guide.count(),
      1,
      "unresolved report cannot complete guide",
    );
    await page.evaluate(() =>
      window.guideCompletion.report({
        ready: true,
        phase: "complete",
        latestGraded: true,
      }),
    );
    await guide.waitFor({ state: "detached" });
    await page.waitForFunction(
      () =>
        JSON.parse(
          localStorage.getItem(
            `unnc:first-practice-guide:v2:${window.guideCompletion.account}`,
          ),
        ).status === "done",
    );
    for (const view of ["today", "courses", "report"]) {
      await page.evaluate((next) => window.guideCompletion.setPage(next), view);
      assert.equal(await guide.count(), 0);
    }
    // Reload drops all report evidence and delays history. A completed account
    // still must never render even an idle/completed strip during that read.
    await context.route("**/api/local/v2/learning/history", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 500));
      await route.fulfill({
        contentType: "application/json",
        body: '{"contractVersion":"unnc-stage2-v1","history":[]}',
      });
    });
    await context.addInitScript(() => {
      window.guideFlashes = 0;
      new MutationObserver((records) => {
        for (const record of records)
          for (const node of record.addedNodes)
            if (
              node instanceof Element &&
              (node.matches(".first-use-guide") ||
                node.querySelector(".first-use-guide"))
            )
              window.guideFlashes++;
      }).observe(document, { childList: true, subtree: true });
    });
    await page.reload();
    await page.waitForFunction(() => Boolean(window.guideCompletion));
    await page.waitForTimeout(650);
    assert.equal(await guide.count(), 0);
    assert.equal(await page.evaluate(() => window.guideFlashes), 0);
    await page.screenshot({
      path: path.join(dir, `completed-hidden-${width}.png`),
    });
    await page.evaluate(() => window.guideCompletion.setAccount(1));
    await guide.locator(".first-practice-heading").waitFor();
    assert.deepEqual(errors, []);
    results.push({
      width,
      pendingAndPartialRemain: true,
      confirmedReportHides: true,
      persistedWithoutReadFlash: true,
      accountIsolated: true,
    });
    await context.close();
  }
  fs.writeFileSync(
    path.join(dir, "results.json"),
    JSON.stringify(results, null, 2),
  );
  console.log("PASS guide completion", JSON.stringify(results));
} finally {
  await browser.close();
  await server.close();
}
