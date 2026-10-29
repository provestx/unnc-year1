// Actual FirstUseGuide with synthetic evidence; no Worker, user data or AI.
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
server.middlewares.use("/__guide-scopes", async (_req, res, next) => {
  try {
    res.setHeader("Content-Type", "text/html");
    res.end(
      await server.transformIndexHtml(
        "/__guide-scopes",
        '<!doctype html><meta name="viewport" content="width=device-width"><style>:root{--primary:#5f7259;--background:#faf8f3;--border:#ccd3c8;--muted-foreground:#576351;--ring:#5f7259;--primary-foreground:white}*{box-sizing:border-box}body{margin:0;padding:18px;font:16px system-ui}button{min-height:44px}</style><div id="root"></div><script type="module" src="/tests/browser/fixtures/guide-locate.tsx"></script>',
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
const url = `http://127.0.0.1:${server.httpServer.address().port}/__guide-scopes`;
async function ready(width = 390, reducedMotion = "no-preference") {
  const ctx = await browser.newContext({
    viewport: { width, height: 844 },
    reducedMotion,
  });
  await ctx.route("**/api/local/v2/learning/history", (r) =>
    r.fulfill({
      contentType: "application/json",
      body: '{"contractVersion":"unnc-stage2-v1","history":[]}',
    }),
  );
  const page = await ctx.newPage();
  await page.goto(url);
  await page.locator('.first-practice-guide[data-guide-step="1"]').waitFor();
  await page.waitForTimeout(250);
  return { ctx, page };
}
test(
  "Escape is reserved for the current dialog or editor, and pauses only from the guide",
  { timeout: 20000 },
  async (t) => {
    const { ctx, page } = await ready();
    t.after(() => ctx.close());
    await page.evaluate(() => {
      const d = document.createElement("dialog");
      d.id = "scope-dialog";
      d.innerHTML = "<label>Dialog draft<textarea></textarea></label>";
      document.body.append(d);
      d.showModal();
      d.querySelector("textarea").focus();
    });
    await page.keyboard.press("Escape");
    assert.equal(
      await page.locator("#scope-dialog").evaluate((el) => el.open),
      false,
      "native dialog closes",
    );
    assert.equal(
      await page.locator('.first-practice-guide[data-guide-step="1"]').count(),
      1,
      "guide remains active",
    );
    await page.locator("#draft").fill("synthetic retained");
    await page.keyboard.press("Escape");
    assert.equal(
      await page.locator("#draft").inputValue(),
      "synthetic retained",
    );
    assert.equal(
      await page.locator('.first-practice-guide[data-guide-step="1"]').count(),
      1,
      "editor Escape does not pause guide",
    );
    await page.getByRole("button", { name: "暂停引导", exact: true }).focus();
    await page.keyboard.press("Escape");
    await page
      .getByRole("button", { name: "恢复本轮引导", exact: true })
      .waitFor();
  },
);
test(
  "confirmed advancement focuses and briefly emphasizes once; typing and dialog defer it",
  { timeout: 30000 },
  async (t) => {
    const { ctx, page } = await ready();
    t.after(() => ctx.close());
    await page.evaluate(() => {
      window.guideLocate.trace.length = 0;
      window.guideLocate.mode("upload");
    });
    const guide = page.locator('.first-practice-guide[data-guide-step="2"]');
    await guide.waitFor();
    try {
      await page.waitForFunction(
        () =>
          document.querySelector(".first-practice-guide h2") ===
          document.activeElement,
        null,
        { timeout: 5000 },
      );
    } catch (error) {
      throw new Error(
        `${error}\n${JSON.stringify(await page.evaluate(() => ({ active: document.activeElement?.outerHTML, guide: document.querySelector(".first-practice-guide")?.outerHTML, trace: window.guideLocate.trace })))}`,
      );
    }
    assert.equal(await guide.getAttribute("data-guide-attention"), "true");
    const headingId = await guide.locator("h2").getAttribute("id");
    await page.evaluate(() => window.guideLocate.rerender());
    await page.waitForTimeout(250);
    assert.equal(
      await page.evaluate(
        (id) =>
          window.guideLocate.trace.filter(
            (x) => x.kind === "focus" && x.id === id,
          ).length,
        headingId,
      ),
      1,
      "polling does not refocus",
    );
    await page.waitForTimeout(2300);
    assert.equal(
      await guide.getAttribute("data-guide-attention"),
      null,
      "emphasis expires",
    );
  },
);

test(
  "an input retains focus and text during a real guide step transition",
  { timeout: 20000 },
  async (t) => {
    const { ctx, page } = await ready(375);
    t.after(() => ctx.close());
    await page.evaluate(() => {
      const input = document.createElement("textarea");
      input.id = "external-draft";
      input.style.cssText =
        "position:fixed;bottom:0;left:0;width:150px;height:48px";
      document.body.append(input);
    });
    await page.locator("#external-draft").fill("synthetic draft");
    const before = await page.evaluate(() => scrollY);
    await page.evaluate(() => {
      window.guideLocate.trace.length = 0;
      window.guideLocate.mode("upload");
    });
    await page.locator('.first-practice-guide[data-guide-step="2"]').waitFor();
    await page.waitForTimeout(400);
    assert.equal(
      await page.evaluate(() => document.activeElement?.id),
      "external-draft",
    );
    assert.equal(
      await page.locator("#external-draft").inputValue(),
      "synthetic draft",
    );
    assert.equal(
      await page.evaluate(() => scrollY),
      before,
      "typing does not scroll",
    );
    assert.equal(
      await page.evaluate(
        () =>
          window.guideLocate.trace.filter((x) => x.kind === "scroll").length,
      ),
      0,
    );
    await page.locator("#external-draft").evaluate((el) => el.blur());
    await page.waitForFunction(
      () =>
        document.activeElement ===
        document.querySelector(".first-practice-guide h2"),
      null,
      { timeout: 5000 },
    );
    assert.equal(
      await page
        .locator(".first-practice-guide")
        .getAttribute("data-guide-attention"),
      "true",
    );
  },
);

test(
  "an open modal receives Escape before the deferred guide step takes focus",
  { timeout: 20000 },
  async (t) => {
    const { ctx, page } = await ready(1280);
    t.after(() => ctx.close());
    await page.evaluate(() => {
      const d = document.createElement("dialog");
      d.id = "step-modal";
      d.innerHTML = '<textarea aria-label="Modal draft"></textarea>';
      document.body.append(d);
      d.showModal();
      d.querySelector("textarea").focus();
      window.guideLocate.trace.length = 0;
      window.guideLocate.mode("upload");
    });
    await page.locator('.first-practice-guide[data-guide-step="2"]').waitFor();
    await page.waitForTimeout(400);
    assert.equal(
      await page.evaluate(() =>
        document.activeElement?.getAttribute("aria-label"),
      ),
      "Modal draft",
    );
    assert.equal(
      await page.evaluate(
        () =>
          window.guideLocate.trace.filter((x) => x.kind === "scroll").length,
      ),
      0,
    );
    await page.keyboard.press("Escape");
    assert.equal(
      await page.locator("#step-modal").evaluate((el) => el.open),
      false,
    );
    await page.waitForFunction(
      () =>
        document.activeElement ===
        document.querySelector(".first-practice-guide h2"),
      null,
      { timeout: 5000 },
    );
    assert.equal(
      await page
        .locator(".first-practice-guide")
        .getAttribute("data-guide-attention"),
      "true",
    );
  },
);

test(
  "reduced motion preserves focus and uses immediate scrolling",
  { timeout: 20000 },
  async (t) => {
    const { ctx, page } = await ready(390, "reduce");
    t.after(() => ctx.close());
    await page.evaluate(() => {
      window.guideLocate.trace.length = 0;
      window.guideLocate.mode("upload");
    });
    const guide = page.locator('.first-practice-guide[data-guide-step="2"]');
    await guide.waitFor();
    await page.waitForFunction(
      () =>
        document.activeElement ===
        document.querySelector(".first-practice-guide h2"),
      null,
      { timeout: 5000 },
    );
    assert.equal(
      await guide.evaluate((el) => getComputedStyle(el).animationName),
      "none",
    );
    assert.equal(
      await page.evaluate(
        () =>
          window.guideLocate.trace.find((x) => x.kind === "scroll")?.options
            ?.behavior,
      ),
      "instant",
    );
  },
);
