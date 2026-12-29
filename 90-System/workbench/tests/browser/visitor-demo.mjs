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
const output =
  process.env.VISITOR_DEMO_EVIDENCE || "/tmp/unnc-visitor-source-format";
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
  await page.clock.install({ time: new Date("2026-10-29T00:00:00Z") });
  await page.clock.pauseAt(new Date("2026-10-29T00:00:01Z"));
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
const ink = (page) => page.locator(".demo-ink").allTextContents();
const copy = (page) => page.locator(".demo-copy").allTextContents();
const copyOpacity = (page) =>
  page
    .locator(".demo-copy")
    .evaluateAll((elements) =>
      elements.map((element) => getComputedStyle(element).opacity),
    );
const geometry = (page) =>
  page.locator(".visitor-demo").evaluate((root) =>
    [root, ...root.querySelectorAll("section")].map((element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x, y, width, height };
    }),
  );
const waitTimer = (page) =>
  page.waitForFunction(() => window.demoTimers.size === 1);
async function check(name, run) {
  await run();
  results.push(name);
  console.log("PASS " + name);
}
try {
  await check("mobile login and first-screen shortcuts", async () => {
    for (const width of [320, 390]) {
      const { page, context } = await fixture({
        viewport: { width, height: width === 320 ? 568 : 844 },
      });
      try {
        const brand = await page.locator("header strong").boundingBox();
        const login = await page.locator("header .nav-login").boundingBox();
        assert.ok(
          login.y <= brand.y &&
            login.y + login.height >= brand.y + brand.height - 1,
        );
        assert.ok(login.height >= 44);
        assert.ok(
          await page
            .locator(".mobile-shortcuts a[href='/hub']")
            .evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight),
        );
        assert.ok(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        );
        await page.keyboard.press("Tab");
        assert.equal(await page.locator(":focus").textContent(), "登录");
        await page
          .locator(".mobile-shortcuts a[href='#how-it-works']")
          .press("Enter");
        assert.equal(new URL(page.url()).hash, "#how-it-works");
      } finally {
        await context.close();
      }
    }
  });
  await check(
    "three widths: blank initial copy, sequential text, finite animation and stable geometry",
    async () => {
      for (const width of [1440, 768, 390]) {
        const { page, context } = await fixture({
          viewport: { width, height: 1000 },
        });
        try {
          await waitTimer(page);
          const initial = await geometry(page);
          const hero = await page.locator(".hero").boundingBox();
          if (width > 680)
            assert.ok(
              initial[0].x > hero.x + hero.width / 2,
              "original right column",
            );
          assert.equal(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
            true,
          );
          assert.equal(
            await page.locator("header strong").textContent(),
            "SaliStudy",
          );
          assert.equal(
            await page
              .locator(
                ".visitor-demo button, .visitor-demo [hidden], .visitor-demo [role=tab], .sample-label",
              )
              .count(),
            0,
          );
          for (const title of [
            "回忆题",
            "示例作答",
            "概念理解",
            "简短例子",
            "要点提示",
            "示例反馈",
          ]) {
            assert.ok(
              await page
                .getByRole("heading", { name: title, exact: true })
                .isVisible(),
            );
          }
          const completeCopy = await copy(page);
          assert.equal(completeCopy.length, 4);
          assert.ok(completeCopy.every((text) => text.length > 25));
          assert.ok(await page.locator(".demo-points").isVisible());
          assert.equal(
            await page.locator(".demo-source").textContent(),
            "示例课件：导数与变化率",
          );
          assert.ok(await page.locator(".demo-source").isVisible());
          const source = await page.locator(".demo-source").boundingBox();
          const questionTitle = await page
            .locator("#demo-question-title")
            .boundingBox();
          assert.ok(
            source.y + source.height <= questionTitle.y,
            "source is above the question",
          );
          assert.deepEqual(await ink(page), ["", "", "", ""]);
          assert.deepEqual(await copyOpacity(page), ["0", "0", "0", "0"]);
          await page.screenshot({
            path: `${output}/${width}-initial.png`,
            fullPage: true,
          });
          await page.clock.runFor(200);
          assert.ok(
            (await ink(page))[0].length > 0 &&
              (await ink(page))[0].length < completeCopy[0].length,
          );
          assert.deepEqual(
            await copy(page),
            completeCopy,
            "complete text still reserves the same layout space",
          );
          assert.deepEqual(
            (await ink(page)).slice(1),
            ["", "", ""],
            "later paragraphs stay blank",
          );
          assert.deepEqual(await copyOpacity(page), ["0", "0", "0", "0"]);
          assert.deepEqual(await geometry(page), initial);
          await page.screenshot({
            path: `${output}/${width}-typing.png`,
            fullPage: true,
          });
          for (let step = 0; step < 100; step++) {
            if ((await ink(page))[2].length) break;
            await page.clock.runFor(100);
          }
          const partial = (await ink(page))[2];
          assert.ok(
            partial.length > 0 && partial.length < completeCopy[2].length,
            "feedback arrives in finite chunks",
          );
          assert.deepEqual(await geometry(page), initial);
          await page.screenshot({
            path: `${output}/${width}-feedback.png`,
            fullPage: true,
          });
          await page.clock.runFor(15000);
          assert.deepEqual(await ink(page), completeCopy);
          assert.equal(
            await page.evaluate(() => {
              const style = (selector) =>
                getComputedStyle(document.querySelector(selector));
              const points = style(".demo-points p"),
                feedback = style(".demo-feedback .demo-ink");
              const keys = [
                "fontFamily",
                "fontSize",
                "fontWeight",
                "lineHeight",
                "color",
              ];
              return (
                keys.every((key) => points[key] === feedback[key]) &&
                style("#demo-points-title").fontWeight ===
                  style("#demo-feedback-title").fontWeight &&
                style(".demo-points p+p").marginTop ===
                  style(".demo-feedback p+p").marginTop
              );
            }),
            true,
            "points and feedback share type hierarchy and paragraph spacing",
          );
          assert.equal(
            await page
              .locator(".demo-source strong")
              .evaluate(
                (element) =>
                  parseFloat(getComputedStyle(element).fontSize) >
                    parseFloat(
                      getComputedStyle(element.parentElement).fontSize,
                    ) && parseInt(getComputedStyle(element).fontWeight) >= 600,
              ),
            true,
            "the example courseware name is prominent",
          );
          assert.deepEqual(await copyOpacity(page), ["1", "1", "1", "1"]);
          assert.equal(await timers(page), 0);
          assert.equal(await page.locator('[data-typing="true"]').count(), 0);
          assert.deepEqual(await geometry(page), initial);
          await page.screenshot({
            path: `${output}/${width}-complete.png`,
            fullPage: true,
          });
          await page.clock.runFor(30000);
          assert.equal(
            await timers(page),
            0,
            "no replay or infinite animation",
          );
          console.log(
            `  ${width}px card: ${initial[0].width} × ${initial[0].height}`,
          );
        } finally {
          await context.close();
        }
      }
    },
  );
  await check(
    "adjacent responsive breakpoints preserve wrapping, spacing and animation slots",
    async () => {
      for (const width of [349, 350, 351, 679, 680, 681, 1024]) {
        const { page, context } = await fixture({
          viewport: { width, height: 1000 },
        });
        try {
          await waitTimer(page);
          const initial = await geometry(page);
          assert.equal(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
            true,
          );
          for (let i = 2; i < initial.length; i++) {
            assert.ok(
              initial[i].y >= initial[i - 1].y + initial[i - 1].height,
              "expanded modules never overlap",
            );
          }
          assert.deepEqual(
            await page
              .locator(
                ".visitor-demo h3, .visitor-demo h4, .visitor-demo h5, .visitor-demo p",
              )
              .evaluateAll((elements) =>
                elements
                  .filter(
                    (element) => element.scrollWidth > element.clientWidth + 1,
                  )
                  .map((element) => element.textContent),
              ),
            [],
            "titles and paragraphs wrap inside the card",
          );
          const introduction = await page.locator(".hero > div").boundingBox();
          if (width > 680)
            assert.ok(
              introduction.x + introduction.width <= initial[0].x,
              "original side-by-side layout",
            );
          else
            assert.ok(
              initial[0].y >= introduction.y + introduction.height,
              "original stacked mobile layout",
            );
          await page.clock.runFor(200);
          assert.deepEqual(await geometry(page), initial);
          await page.clock.runFor(15000);
          assert.deepEqual(await geometry(page), initial);
          assert.deepEqual(await copyOpacity(page), ["1", "1", "1", "1"]);
          if ([350, 680, 681].includes(width))
            await page.screenshot({
              path: `${output}/${width}-breakpoint.png`,
              fullPage: true,
            });
        } finally {
          await context.close();
        }
      }
    },
  );
  await check(
    "remount clears stale text and starts one animation without changing layout",
    async () => {
      const { page, context } = await fixture({
        viewport: { width: 390, height: 1000 },
      });
      try {
        await waitTimer(page);
        const initial = await geometry(page);
        for (const finishFirst of [false, true]) {
          await page.clock.runFor(finishFirst ? 15000 : 200);
          await page.evaluate(() => {
            const originalScript = document.querySelector("script[nonce]");
            const root = document.querySelector(".visitor-demo");
            root.replaceWith(root.cloneNode(true));
            const script = document.createElement("script");
            script.nonce = originalScript.nonce;
            script.textContent = originalScript.textContent;
            document.body.append(script);
            script.remove();
          });
          await waitTimer(page);
          assert.deepEqual(await ink(page), ["", "", "", ""]);
          assert.deepEqual(await copyOpacity(page), ["0", "0", "0", "0"]);
          assert.deepEqual(await geometry(page), initial);
          await page.clock.runFor(35);
          assert.equal(
            (await ink(page))[0].length,
            1,
            "one character from one active timer",
          );
          assert.deepEqual((await ink(page)).slice(1), ["", "", ""]);
        }
        await page.clock.runFor(15000);
        assert.deepEqual(await ink(page), await copy(page));
        assert.deepEqual(await copyOpacity(page), ["1", "1", "1", "1"]);
        assert.equal(await timers(page), 0);
      } finally {
        await context.close();
      }
    },
  );
  await check(
    "visibility, offscreen, bfcache, removal and unload stop timers",
    async () => {
      const { page, context } = await fixture({
        viewport: { width: 1280, height: 1000 },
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
        const paused = await ink(page),
          readable = await copy(page);
        await page.clock.runFor(30000);
        assert.deepEqual(await ink(page), paused);
        assert.deepEqual(await copy(page), readable);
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
        assert.equal(await timers(page), 0);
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
        const offscreen = await ink(page);
        await page.clock.runFor(10000);
        assert.deepEqual(await ink(page), offscreen);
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
        const unloaded = await ink(other.page);
        await other.page.evaluate(() => {
          window.dispatchEvent(new PageTransitionEvent("pageshow"));
          document.dispatchEvent(new Event("visibilitychange"));
        });
        await other.page.clock.runFor(10000);
        assert.deepEqual(await ink(other.page), unloaded);
        assert.equal(await timers(other.page), 0);
      } finally {
        await other.context.close();
      }
    },
  );
  await check(
    "reduced motion displays everything immediately and never restarts; keyboard links retained",
    async () => {
      const { page, context } = await fixture({ reducedMotion: "reduce" });
      try {
        assert.deepEqual(await ink(page), await copy(page));
        assert.deepEqual(await copyOpacity(page), ["1", "1", "1", "1"]);
        assert.equal(await timers(page), 0);
        await page.emulateMedia({ reducedMotion: "no-preference" });
        await page.clock.runFor(15000);
        assert.equal(await timers(page), 0);
        await page.keyboard.press("Tab");
        assert.equal(await page.locator(":focus").textContent(), "UNNC 工具箱");
        assert.equal(await page.locator(":focus").getAttribute("href"), "/hub");
        await page.keyboard.press("Tab");
        assert.equal(await page.locator(":focus").textContent(), "如何使用");
        await page.keyboard.press("Tab");
        assert.equal(await page.locator(":focus").textContent(), "登录");
      } finally {
        await context.close();
      }
      const other = await fixture();
      try {
        await waitTimer(other.page);
        await other.page.emulateMedia({ reducedMotion: "reduce" });
        await other.page.waitForFunction(() => window.demoTimers.size === 0);
        assert.deepEqual(await ink(other.page), await copy(other.page));
        assert.deepEqual(await copyOpacity(other.page), ["1", "1", "1", "1"]);
      } finally {
        await other.context.close();
      }
    },
  );
  await check(
    "no-JS fallback, nonce CSP and no model/submission/upload requests",
    async () => {
      const { page, context } = await fixture({ javaScriptEnabled: false });
      try {
        assert.equal((await copy(page)).length, 4);
        assert.deepEqual(await copyOpacity(page), ["1", "1", "1", "1"]);
        assert.ok(
          await page
            .getByRole("heading", { name: "要点提示", exact: true })
            .isVisible(),
        );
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
