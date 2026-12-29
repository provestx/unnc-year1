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
const emptyHistory = '{"contractVersion":"unnc-stage2-v1","history":[]}';
const mockTutorialCompletion = async (context) => {
  const state = { complete: false };
  await context.route(
    "**/api/local/v2/learning/tutorial-completion",
    (route) => {
      if (route.request().method() === "POST") state.complete = true;
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          contractVersion: "unnc-stage2-v1",
          complete: state.complete,
        }),
      });
    },
  );
  return state;
};
const server = await createServer({
  root,
  configFile: false,
  appType: "custom",
  cacheDir: path.join(dir, "vite-cache"),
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
        body: emptyHistory,
      }),
    );
    const tutorialState = await mockTutorialCompletion(context);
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
    await guide.getByRole("button", { name: "知道了", exact: true }).click();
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
        body: emptyHistory,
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
    tutorialState.complete = false;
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
  for (const permanent of [true, false]) {
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });
    const seen = [];
    await ctx.route("**/api/local/v2/learning/history", (r) =>
      r.fulfill({ contentType: "application/json", body: emptyHistory }),
    );
    await ctx.route("**/api/local/v2/learning/tutorial-completion", (r) => {
      const post = r.request().method() === "POST";
      if (post) {
        seen.push(r.request().postDataJSON().sessionId);
        if (seen.length === 1)
          return r.fulfill({
            status: permanent ? 422 : 503,
            json: {
              contractVersion: "unnc-stage2-v1",
              error: {
                code: permanent ? "INVALID_INPUT" : "UNAVAILABLE",
                retryable: !permanent,
              },
            },
          });
      }
      return r.fulfill({
        json: { contractVersion: "unnc-stage2-v1", complete: post },
      });
    });
    const page = await ctx.newPage();
    await page.goto(url);
    await page.locator(".first-practice-heading").waitFor();
    await page.evaluate(() =>
      window.guideCompletion.report({
        ready: true,
        phase: "complete",
        latestGraded: true,
      }),
    );
    if (permanent) {
      const retry = page.getByRole("button", { name: "重新同步" });
      await retry.waitFor();
      await page.evaluate(() => {
        window.guideCompletion.setPage("today");
        window.guideCompletion.nextUpload();
      });
      await page.waitForTimeout(10500);
      assert.equal(
        seen.length,
        1,
        "permanent rejection must not schedule another POST",
      );
      await retry.click();
    } else {
      await page.getByRole("button", { name: "知道了" }).click();
    }
    await page.locator(".first-use-guide").waitFor({ state: "detached" });
    assert.deepEqual(
      seen,
      Array(2).fill("33333333-3333-4333-8333-333333333333"),
    );
    results.push({ permanent, retainedSession: true, postCount: seen.length });
    await ctx.close();
  }
  const missingProof = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const missingPage = await missingProof.newPage();
  await missingProof.route("**/api/local/v2/learning/history", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: emptyHistory,
    }),
  );
  await mockTutorialCompletion(missingProof);
  await missingProof.addInitScript(() => {
    localStorage.setItem(
      "unnc:first-practice-guide:v2:11111111-1111-4111-8111-111111111111",
      JSON.stringify({ status: "done" }),
    );
  });
  await missingPage.goto(url);
  await missingPage.waitForFunction(() => Boolean(window.guideCompletion));
  await missingPage.waitForTimeout(400);
  assert.equal(await missingPage.locator(".first-use-guide").count(), 0);
  assert.equal(
    await missingPage
      .getByText("因缺少该引导的可核验证明", { exact: false })
      .count(),
    0,
  );
  await missingPage.screenshot({
    path: path.join(dir, "local-done-without-session-hidden.png"),
  });
  results.push({
    width: 390,
    localDoneWithoutSessionIdHides: true,
  });
  await missingProof.close();
  fs.writeFileSync(
    path.join(dir, "results.json"),
    JSON.stringify(results, null, 2),
  );
  console.log("PASS guide completion", JSON.stringify(results));
} finally {
  await browser.close();
  await server.close();
}
