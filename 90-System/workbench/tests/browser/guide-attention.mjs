// Standalone synthetic React page; no account, Worker, upload or model calls.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";

const root = fileURLToPath(new URL("../..", import.meta.url));
const output =
  process.env.GUIDE_ATTENTION_EVIDENCE_DIR ||
  path.join(root, "outputs/guide-attention");
await mkdir(output, { recursive: true });
const server = await createServer({
  configFile: false,
  appType: "custom",
  root,
  plugins: [react()],
  server: { host: "127.0.0.1", port: 5197, strictPort: true },
});
server.middlewares.use(
  "/__guide-attention",
  async (_request, response, next) => {
    try {
      const html = await server.transformIndexHtml(
        "/__guide-attention",
        `<!doctype html><html lang="zh"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>:root{--primary:#5f7259;--border:#ccd3c8;--background:#fafbf7;--ring:#47665f;--muted-foreground:#455044;--primary-foreground:white}*{box-sizing:border-box}body{margin:0;padding:16px;background:#fafbf7;color:#24302a;font-family:system-ui}textarea{display:block;width:100%;min-height:90px}button{min-height:44px}#editor{border:1px solid #ccd3c8;padding:12px}dialog{max-width:90vw}#custom-dialog:not([hidden]){position:fixed;inset:30%;background:white;padding:16px}</style></head><body><div id="root"></div><script type="module" src="/tests/browser/fixtures/guide-attention.tsx"></script></body></html>`,
      );
      response.setHeader("Content-Type", "text/html");
      response.end(html);
    } catch (error) {
      next(error);
    }
  },
);
let browser;
const results = [];
try {
  await server.listen();
  const port = server.httpServer.address().port;
  const url = `http://127.0.0.1:${port}/__guide-attention`;
  browser = await chromium.launch({
    ...(process.env.CHROMIUM_EXECUTABLE
      ? { executablePath: process.env.CHROMIUM_EXECUTABLE }
      : {}),
    headless: true,
  });
  for (const width of [375, 390, 1280]) {
    for (const reducedMotion of ["no-preference", "reduce"]) {
      const context = await browser.newContext({
        viewport: { width, height: 844 },
        reducedMotion,
      });
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await context.route("**/*", (route) =>
        new URL(route.request().url()).origin === new URL(url).origin
          ? route.continue()
          : route.abort(),
      );
      const update = async (patch) => {
        await page.evaluate((p) => window.guideFixture.update(p), patch);
        await page.waitForTimeout(70);
      };
      const count = () =>
        page.evaluate(() => window.guideFixture.scrolls.length);
      const settle = () => page.waitForTimeout(120);
      const expectAttention = async (expected) => {
        await page.waitForFunction(
          (n) => window.guideFixture.scrolls.length === n,
          expected,
        );
        assert.equal(
          await page
            .locator("h2")
            .evaluate((el) => el === document.activeElement),
          true,
        );
        assert.equal(
          await page.locator("section").getAttribute("data-guide-attention"),
          "true",
        );
      };
      await page.goto(url);
      await page.waitForFunction(() => Boolean(window.guideFixture));
      await update({ ready: true });
      assert.equal(await count(), 0, "initial resolved evidence is a baseline");
      await page.evaluate(() => window.scrollTo(0, 1100));
      await update({ step: 2, stepKey: "upload" });
      await expectAttention(1);
      await page.waitForTimeout(650);
      const bounds = await page.locator("section").boundingBox();
      assert.ok(
        bounds.y >= 0 && bounds.y + bounds.height <= 844,
        "guide visible after transition",
      );
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
        "no horizontal overflow",
      );
      assert.equal(
        await page
          .locator("section")
          .evaluate((el) => getComputedStyle(el).animationName),
        reducedMotion === "reduce" ? "none" : "guide-attention-wash",
      );
      const regionStyle = await page.locator("section").evaluate((el) => ({
        outline: getComputedStyle(el).outlineStyle,
        shadow: getComputedStyle(el).boxShadow,
        iterations: getComputedStyle(el).animationIterationCount,
      }));
      assert.deepEqual(regionStyle, {
        outline: "none",
        shadow: "none",
        iterations: "1",
      });
      assert.equal(
        await page.evaluate(() => window.guideFixture.scrolls[0].behavior),
        reducedMotion === "reduce" ? "instant" : "smooth",
      );
      await page.screenshot({
        path: path.join(output, `${width}-${reducedMotion}.png`),
      });
      await update({ step: 2, stepKey: "upload" });
      await update({ step: 2, stepKey: "upload" });
      assert.equal(await count(), 1, "polling and rerenders do not repeat");
      await page.waitForTimeout(1700);
      assert.equal(
        await page.locator("section").getAttribute("data-guide-attention"),
        null,
        "highlight expires",
      );

      await page.locator("#answer").fill("draft retained");
      const editingScroll = await page.evaluate(() => scrollY);
      await update({ step: 3, stepKey: "processing", deferred: true });
      await update({ step: 3, stepKey: "processing", deferred: true });
      assert.equal(await count(), 1, "waiting stays quiet");
      await update({ step: 4, stepKey: "archive", deferred: false });
      assert.equal(
        await page
          .locator("#answer")
          .evaluate((el) => el === document.activeElement),
        true,
        "typing keeps focus",
      );
      assert.equal(
        await page.evaluate(() => scrollY),
        editingScroll,
        "typing does not scroll",
      );
      await page.locator("#outside").click();
      await expectAttention(2);
      assert.equal(
        await page.locator("#answer").inputValue(),
        "draft retained",
      );

      await page.evaluate(() =>
        document.querySelector("#native-dialog").showModal(),
      );
      await page
        .getByRole("textbox", { name: "对话框编辑", exact: true })
        .fill("modal draft");
      await update({ step: 4, stepKey: "generate-questions" });
      assert.equal(
        await count(),
        2,
        "a future semantic substep also defers in a dialog",
      );
      assert.equal(
        await page.locator("#native-dialog").evaluate((el) => el.open),
        true,
      );
      await page.evaluate(() =>
        document.querySelector("#native-dialog").close(),
      );
      await expectAttention(3);

      await page.locator("#editor").focus();
      await update({ step: 5, stepKey: "answer" });
      assert.equal(await count(), 3, "contenteditable keeps focus");
      await page.locator("#outside").click();
      await expectAttention(4);

      await page.evaluate(() => {
        document.querySelector("#custom-dialog").hidden = false;
        document.querySelector("#outside").focus();
      });
      await update({ step: 6, stepKey: "grade", deferred: true });
      await update({ deferred: false });
      assert.equal(
        await count(),
        4,
        "visible custom dialog blocks even when focus is outside",
      );
      await page.evaluate(() => {
        document.querySelector("#custom-dialog").hidden = true;
      });
      await expectAttention(5);

      await update({ step: 5, stepKey: "answer" });
      await update({ step: 6, stepKey: "grade" });
      assert.equal(
        await count(),
        5,
        "returning to seen steps does not reannounce",
      );
      await page.locator("#answer").focus();
      await update({ step: 7, stepKey: "report", deferred: true });
      await update({ deferred: false });
      await page.evaluate(() => dispatchEvent(new PopStateEvent("popstate")));
      await page.locator("#outside").click();
      await settle();
      assert.equal(
        await count(),
        5,
        "back navigation cancels deferred attention",
      );
      await page.reload();
      await page.waitForFunction(() => Boolean(window.guideFixture));
      await update({ ready: true });
      assert.equal(await count(), 0, "refresh is a quiet baseline");
      await update({ ready: false, step: 8, stepKey: "complete" });
      assert.equal(
        await count(),
        0,
        "unconfirmed / failed evidence stays quiet",
      );
      await update({ ready: true });
      await expectAttention(1);
      await page.locator("#answer").focus();
      await update({ step: 9, stepKey: "next-action" });
      await page
        .getByRole("button", { name: "定位当前操作", exact: true })
        .click();
      await settle();
      assert.equal(
        await page
          .locator("#next-action")
          .evaluate((el) => el === document.activeElement),
        true,
        "explicitly locating the next action wins over deferred guide focus",
      );
      assert.equal(
        await count(),
        1,
        "explicit locate does not trigger a second automatic scroll",
      );
      await update({ active: false });
      await update({ active: true });
      assert.equal(await count(), 1, "resume rebaselines");
      assert.deepEqual(errors, []);
      results.push({
        width,
        reducedMotion,
        passed: true,
        scenarios: [
          "initial/refresh",
          "confirmed transition",
          "poll/rerender dedupe",
          "temporary highlight",
          "input and contenteditable",
          "waiting/failure",
          "native/custom dialogs",
          "semantic generation substep",
          "back/return",
          "resume",
          "visibility and overflow",
          "explicit next action wins over deferred focus",
        ],
      });
      await context.close();
    }
  }
  await writeFile(
    path.join(output, "results.json"),
    JSON.stringify({ results }, null, 2) + "\n",
  );
  console.log(JSON.stringify({ passed: results.length, output, results }));
} finally {
  await browser?.close();
  await server.close();
}
