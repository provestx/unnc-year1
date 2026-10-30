// Synthetic display evidence only: no Worker, account writes or AI calls.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import { chromium } from "playwright";
const server = await createServer({
  root: process.cwd(),
  configFile: false,
  appType: "custom",
  plugins: [react()],
  server: { host: "127.0.0.1", port: 0 },
});
server.middlewares.use("/queue-safety", async (_req, res, next) => {
  try {
    res.setHeader("Content-Type", "text/html");
    res.end(
      await server.transformIndexHtml(
        "/queue-safety",
        '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>:root{--primary:#5f7259;--background:#faf8f3;--border:#ccd3c8;--muted:#eee;--muted-foreground:#576351;--primary-foreground:white}*{box-sizing:border-box}body{margin:0;padding:18px;font:16px system-ui}button{min-height:44px}</style><div id="root"></div><script type="module" src="/tests/browser/fixtures/guide-queue-safety.tsx"></script>',
      ),
    );
  } catch (e) {
    next(e);
  }
});
await server.listen();
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
after(async () => {
  await browser.close();
  await server.close();
});
for (const width of [320, 390, 430, 1280, 1440])
  test(`queue never directs cancellation at ${width}`, async (t) => {
    const context = await browser.newContext({
      viewport: { width, height: 844 },
    });
    t.after(() => context.close());
    await context.route("**/api/local/v2/learning/history", (r) =>
      r.fulfill({
        contentType: "application/json",
        body: '{"contractVersion":"unnc-stage2-v1","history":[]}',
      }),
    );
    const page = await context.newPage();
    await page.goto(
      `http://127.0.0.1:${server.httpServer.address().port}/queue-safety`,
    );
    await page.locator('.first-practice-guide[data-guide-step="3"]').waitFor();
    for (const state of ["queued", "processing"]) {
      await page.evaluate((value) => window.setQueueState(value), state);
      await page.getByRole("heading", { name: "等待资料处理与归档" }).waitFor();
      await page.waitForTimeout(200);
      assert.equal(
        await page
          .locator("#cancel-processing")
          .getAttribute("data-first-practice-target"),
        null,
      );
      assert.equal(await page.locator(".first-practice-spotlight").count(), 0);
      assert.equal(
        await page.getByRole("button", { name: "正在处理…" }).isDisabled(),
        true,
      );
    }
    for (const state of ["failed", "unknown", "needs_review"]) {
      await page.evaluate((value) => window.setQueueState(value), state);
      await page.locator("#view-processing").waitFor();
      await page.waitForFunction(() =>
        document
          .querySelector("#view-processing")
          ?.hasAttribute("data-first-practice-target"),
      );
      await page.locator(".first-practice-spotlight").waitFor();
      const highlighted = await page
        .locator(".first-practice-spotlight")
        .boundingBox();
      const intended = await page.locator("#view-processing").boundingBox();
      assert.ok(
        highlighted &&
          intended &&
          highlighted.x <= intended.x &&
          highlighted.y <= intended.y &&
          highlighted.x + highlighted.width >= intended.x + intended.width &&
          highlighted.y + highlighted.height >= intended.y + intended.height,
        `${state}: highlight surrounds the actual recovery action`,
      );
      if (state === "failed") {
        const frames = await page.evaluate(async () => {
          const values = [];
          for (let i = 0; i < 15; i++) {
            await new Promise((resolve) => requestAnimationFrame(resolve));
            values.push({
              y: document
                .querySelector("#view-processing")
                .getBoundingClientRect().top,
              spotlight: Boolean(
                document.querySelector(".first-practice-spotlight"),
              ),
            });
          }
          return values;
        });
        assert.ok(
          frames.every((frame) => frame.spotlight && frame.y === frames[0].y),
          "recovery target and spotlight remain stable",
        );
      }
      assert.equal(
        await page
          .locator("#cancel-processing")
          .getAttribute("data-first-practice-target"),
        null,
      );
    }
    for (const state of ["cancelled", "deleted", "reclaimed"]) {
      await page.evaluate((value) => window.setQueueState(value), state);
      await page
        .getByRole("heading", {
          name: state === "deleted" ? "资料已移入回收站" : "这份资料已停止处理",
          exact: true,
        })
        .waitFor();
      const back = page.getByRole("button", {
        name: "返回课程资料",
        exact: true,
      });
      await back.waitFor();
      assert.equal(
        await page
          .locator("#cancel-processing")
          .getAttribute("data-first-practice-target"),
        null,
      );
      assert.equal(await page.locator(".first-practice-spotlight").count(), 0);
      if (state === "reclaimed") {
        await back.click();
        await page
          .getByRole("heading", { name: "上传一份课程资料", exact: true })
          .waitFor();
      }
    }
  });
