// Actual visitor response and CSP, served only on loopback. No account/model calls.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const temp = await fs.mkdtemp(path.join(os.tmpdir(), "visitor-demo-test-"));
await build({
  entryPoints: [
    path.resolve(import.meta.dirname, "../../cloud/visitor-page.ts"),
  ],
  outfile: path.join(temp, "page.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
});
const { visitorPage } = await import(
  pathToFileURL(path.join(temp, "page.mjs"))
);

const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright"
);
const requests = [],
  errors = [],
  results = [];
const output = process.env.VISITOR_DEMO_EVIDENCE || "/tmp/unnc-visitor-demo";
await fs.mkdir(output, { recursive: true });
const server = http.createServer(async (_request, response) => {
  const page = visitorPage();
  response.writeHead(page.status, Object.fromEntries(page.headers));
  response.end(await page.text());
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
});
async function fixture(options = {}) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) =>
    requests.push({ url: request.url(), method: request.method() }),
  );
  await context.route("**/*", (route) =>
    route.request().url() === origin + "/" ? route.continue() : route.abort(),
  );
  await page.clock.install();
  await page.addInitScript(() => {
    const active = new Set();
    const set = window.setTimeout,
      clear = window.clearTimeout;
    window.setTimeout = (callback, delay, ...args) => {
      const id = set(() => {
        active.delete(id);
        callback(...args);
      }, delay);
      active.add(id);
      return id;
    };
    window.clearTimeout = (id) => {
      active.delete(id);
      clear(id);
    };
    window.demoTimers = active;
  });
  await page.goto(origin);
  return { page, context };
}
const timers = (page) => page.evaluate(() => window.demoTimers.size);
const status = (page) => page.locator(".demo-state").textContent();
const answer = (page) => page.locator("[data-demo-answer]").textContent();
const height = (page) =>
  page
    .locator(".visitor-demo")
    .evaluate((element) => element.getBoundingClientRect().height);
const waitTimer = (page) =>
  page.waitForFunction(() => window.demoTimers.size === 1);
async function check(name, run) {
  await run();
  results.push(name);
  console.log("PASS " + name);
}
try {
  await check(
    "three widths: typing, incremental feedback, hint, replay, stable card and no overflow",
    async () => {
      for (const width of [1440, 768, 390]) {
        const { page, context } = await fixture({
          viewport: { width, height: 1000 },
        });
        try {
          await waitTimer(page);
          const initialHeight = await height(page);
          const hero = await page.locator(".hero").boundingBox();
          const card = await page.locator(".visitor-demo").boundingBox();
          if (width > 680)
            assert.ok(
              card.x > hero.x + hero.width / 2,
              "existing right column",
            );
          assert.equal(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
            true,
          );
          await page.clock.runFor(250);
          assert.ok(
            (await answer(page)).length > 0 && (await answer(page)).length < 18,
          );
          await page.screenshot({
            path: `${output}/${width}-typing.png`,
            fullPage: true,
          });
          await page
            .getByRole("button", { name: "要点提示", exact: true })
            .click();
          assert.equal(await timers(page), 0);
          assert.equal(
            await page
              .getByRole("button", { name: "返回作答" })
              .getAttribute("aria-expanded"),
            "true",
          );
          assert.equal(await status(page), "要点提示");
          assert.ok(await page.getByText("追问示例 · 理解要点").isVisible());
          assert.equal(await height(page), initialHeight);
          const paused = await answer(page);
          await page.clock.runFor(5000);
          assert.equal(await answer(page), paused);
          await page.screenshot({
            path: `${output}/${width}-hint.png`,
            fullPage: true,
          });
          await page.getByRole("button", { name: "返回作答" }).click();
          for (let step = 0; step < 50; step++) {
            if (await page.locator("[data-demo-feedback]").textContent()) break;
            await page.clock.runFor(100);
          }
          assert.equal(await status(page), "正在演示反馈");
          assert.equal(
            await page.locator("[data-demo-feedback]").textContent(),
            "还可以补充：",
          );
          await page.screenshot({
            path: `${output}/${width}-feedback.png`,
            fullPage: true,
          });
          await page.clock.runFor(4000);
          assert.equal(await status(page), "演示完成");
          assert.equal(await timers(page), 0);
          assert.equal(await height(page), initialHeight);
          await page.screenshot({
            path: `${output}/${width}-complete.png`,
            fullPage: true,
          });
          await page.getByRole("button", { name: "重播", exact: true }).click();
          assert.equal(await answer(page), "");
          await waitTimer(page);
          await page.getByRole("button", { name: "跳过动画" }).click();
          assert.equal(await status(page), "演示完成");
          assert.equal(await timers(page), 0);
          assert.equal(await height(page), initialHeight);
          await page.clock.runFor(30000);
          assert.equal(await status(page), "演示完成");
          assert.equal(await timers(page), 0);
          console.log(`  ${width}px card height ${initialHeight}px`);
        } finally {
          await context.close();
        }
      }
    },
  );
  await check(
    "visibility, offscreen, bfcache, removal and unload stop timers",
    async () => {
      const { page, context } = await fixture({
        viewport: { width: 1280, height: 900 },
      });
      try {
        await waitTimer(page);
        await page.evaluate(() => {
          Object.defineProperty(document, "hidden", {
            configurable: true,
            get: () => true,
          });
          document.dispatchEvent(new Event("visibilitychange"));
        });
        assert.equal(await timers(page), 0);
        const paused = await answer(page);
        await page.clock.runFor(30000);
        assert.equal(await answer(page), paused);
        await page.evaluate(() => {
          Object.defineProperty(document, "hidden", {
            configurable: true,
            get: () => false,
          });
          document.dispatchEvent(new Event("visibilitychange"));
        });
        await waitTimer(page);
        await page.evaluate(() =>
          window.dispatchEvent(
            new PageTransitionEvent("pagehide", { persisted: true }),
          ),
        );
        assert.equal(await timers(page), 0);
        await page.evaluate(() =>
          document.dispatchEvent(new Event("visibilitychange")),
        );
        assert.equal(
          await timers(page),
          0,
          "bfcache remains paused until pageshow",
        );
        await page.evaluate(() =>
          window.dispatchEvent(
            new PageTransitionEvent("pageshow", { persisted: true }),
          ),
        );
        await waitTimer(page);
        await page.evaluate(() => {
          const spacer = document.createElement("div");
          spacer.style.height = "1800px";
          document.body.append(spacer);
          scrollTo(0, document.body.scrollHeight);
        });
        await page.waitForFunction(() => window.demoTimers.size === 0);
        await page.clock.runFor(10000);
        await page.locator(".visitor-demo").scrollIntoViewIfNeeded();
        await waitTimer(page);
        await page.evaluate(() =>
          document.querySelector(".visitor-demo").remove(),
        );
        assert.equal(await timers(page), 0);
        await page.clock.runFor(10000);
        assert.equal(await timers(page), 0);
      } finally {
        await context.close();
      }
      const other = await fixture();
      try {
        await waitTimer(other.page);
        await other.page.evaluate(() =>
          window.dispatchEvent(new PageTransitionEvent("pagehide")),
        );
        assert.equal(await timers(other.page), 0);
        await other.page
          .getByRole("button", { name: "重播", exact: true })
          .click();
        assert.equal(
          await timers(other.page),
          0,
          "event handlers removed on unload",
        );
      } finally {
        await other.context.close();
      }
    },
  );
  await check(
    "reduced motion initially and while running; keyboard-operable hint",
    async () => {
      const { page, context } = await fixture({ reducedMotion: "reduce" });
      try {
        assert.equal(await status(page), "演示完成");
        assert.equal(await timers(page), 0);
        await page.getByRole("button", { name: "重播", exact: true }).click();
        assert.equal(await timers(page), 0);
        const hint = page.locator("[data-demo-hint]");
        await hint.focus();
        await page.keyboard.press("Enter");
        assert.equal(await hint.getAttribute("aria-expanded"), "true");
        await page.keyboard.press("Space");
        assert.equal(await hint.getAttribute("aria-expanded"), "false");
        await page.emulateMedia({ reducedMotion: "no-preference" });
        await page.getByRole("button", { name: "重播", exact: true }).click();
        await waitTimer(page);
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.waitForFunction(() => window.demoTimers.size === 0);
        assert.equal(await status(page), "演示完成");
      } finally {
        await context.close();
      }
    },
  );
  await check(
    "no-JS fallback and nonce CSP preserve static content and block arbitrary scripts",
    async () => {
      const { page, context } = await fixture({ javaScriptEnabled: false });
      try {
        assert.equal(await answer(page), "函数在某一点附近的变化速度。");
        assert.equal(await page.getByRole("button").count(), 0);
      } finally {
        await context.close();
      }
      const other = await fixture();
      try {
        await other.page.evaluate(() => {
          const script = document.createElement("script");
          script.textContent = "window.untrustedScriptRan = true";
          document.body.append(script);
        });
        assert.equal(
          await other.page.evaluate(() => window.untrustedScriptRan),
          undefined,
        );
      } finally {
        await other.context.close();
      }
      assert.ok(
        requests.every(
          (request) => request.url === origin + "/" && request.method === "GET",
        ),
        JSON.stringify(requests),
      );
      assert.deepEqual(errors, []);
    },
  );
  await fs.writeFile(
    `${output}/results.json`,
    JSON.stringify({ results, requests, errors }, null, 2),
  );
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  await fs.rm(temp, { recursive: true, force: true });
}
