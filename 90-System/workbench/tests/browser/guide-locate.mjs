import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
const root = path.resolve(import.meta.dirname, "../..");
const dir = process.env.GUIDE_LOCATE_DIR || "/tmp/unnc-guide-locate";
const baseline = Boolean(process.env.GUIDE_LOCATE_BASELINE);
fs.mkdirSync(dir, { recursive: true });
const server = await createServer({
  root,
  configFile: false,
  appType: "custom",
  plugins: [
    react(),
    ...(baseline
      ? [
          {
            name: "frozen-guide-baseline",
            enforce: "pre",
            load(id) {
              if (id === path.join(root, "app/account/FirstUseGuide.tsx"))
                return execFileSync(
                  "git",
                  [
                    "show",
                    "a00b674:90-System/workbench/app/account/FirstUseGuide.tsx",
                  ],
                  { cwd: root, encoding: "utf8" },
                );
            },
          },
        ]
      : []),
  ],
  server: { host: "127.0.0.1", port: 0 },
});
server.middlewares.use("/__guide-locate", async (_req, res, next) => {
  try {
    res.setHeader("Content-Type", "text/html");
    res.end(
      await server.transformIndexHtml(
        "/__guide-locate",
        '<!doctype html><html lang="zh"><meta name="viewport" content="width=device-width,initial-scale=1"><style>:root{--primary:#5f7259;--background:#faf8f3;--border:#ccd3c8;--muted-foreground:#576351;--ring:#5f7259;--primary-foreground:white}*{box-sizing:border-box}body{margin:0;padding:18px;background:#faf8f3;color:#24302a;font:16px system-ui}button{min-height:44px}textarea{display:block;min-height:90px;max-width:100%}</style><div id="root"></div><script type="module" src="/tests/browser/fixtures/guide-locate.tsx"></script></html>',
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
const results = [];
try {
  const url = `http://127.0.0.1:${server.httpServer.address().port}/__guide-locate`;
  for (const width of process.env.GUIDE_LOCATE_WIDTH
    ? [Number(process.env.GUIDE_LOCATE_WIDTH)]
    : [375, 390, 1280])
    for (const reducedMotion of process.env.GUIDE_LOCATE_MOTION
      ? [process.env.GUIDE_LOCATE_MOTION]
      : ["no-preference", "reduce"]) {
      const context = await browser.newContext({
        viewport: { width, height: 844 },
        reducedMotion,
      });
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await context.route("**/api/local/v2/learning/history", (r) =>
        r.fulfill({
          contentType: "application/json",
          body: '{"contractVersion":"unnc-stage2-v1","history":[]}',
        }),
      );
      await context.route("**/api/local/v2/learning/tutorial-completion", (r) =>
        r.fulfill({
          contentType: "application/json",
          body: '{"contractVersion":"unnc-stage2-v1","complete":false}',
        }),
      );
      await page.goto(url);
      await page.waitForFunction(() => Boolean(window.guideLocate));
      const locate = page.getByRole("button", {
        name: "定位当前操作",
        exact: true,
      });
      await locate.waitFor();
      await page.evaluate(() => (window.guideLocate.trace.length = 0));
      const initial = await page.evaluate(() => ({
        y: scrollY,
        rect: document
          .getElementById("target-0")
          .getBoundingClientRect()
          .toJSON(),
      }));
      await locate.click();
      await page.waitForTimeout(800);
      const visibleTrace = await page.evaluate(() => window.guideLocate.trace);
      const after = await page.evaluate(() => ({
        y: scrollY,
        active: document.activeElement.id,
      }));
      if (!baseline) {
        assert.equal(after.y, initial.y, "visible control must not scroll");
        assert.equal(visibleTrace.filter((x) => x.kind === "scroll").length, 0);
        assert.equal(after.active, "target-0");
      }
      const output = { width, reducedMotion, initial, after, visibleTrace };
      if (baseline) {
        results.push(output);
        await context.close();
        continue;
      }
      await page.evaluate(() => {
        window.guideLocate.far(true);
        window.scrollTo(0, 0);
        window.guideLocate.trace.length = 0;
      });
      await locate.click();
      await page.waitForFunction(
        () => document.activeElement.id === "target-0",
      );
      const farTrace = await page.evaluate(() => window.guideLocate.trace);
      assert.equal(farTrace.filter((x) => x.kind === "scroll").length, 1);
      assert.equal(
        farTrace.find((x) => x.kind === "scroll").options.behavior,
        reducedMotion === "reduce" ? "instant" : "smooth",
      );
      assert.equal(
        farTrace.filter((x) => x.kind === "focus" && x.id === "target-0")
          .length,
        1,
      );
      assert.equal(farTrace.filter((x) => x.kind === "target-click").length, 0);
      await page.screenshot({
        path: path.join(dir, `located-${width}-${reducedMotion}.png`),
      });
      await page.evaluate(() => {
        window.scrollTo(0, 0);
        window.guideLocate.trace.length = 0;
      });
      await locate.focus();
      await locate.dispatchEvent("click");
      await locate.dispatchEvent("click");
      await page.waitForTimeout(900);
      assert.equal(
        await page.evaluate(
          () =>
            window.guideLocate.trace.filter(
              (x) => x.kind === "focus" && x.id === "target-0",
            ).length,
        ),
        1,
        "repeat requests have a single final focus",
      );
      await page.evaluate(() => {
        window.scrollTo(0, 0);
        window.guideLocate.trace.length = 0;
      });
      await locate.click();
      await page.locator("#draft").click();
      const editingY = await page.evaluate(() => scrollY);
      await page.waitForTimeout(900);
      assert.equal(
        await page
          .locator("#draft")
          .evaluate((el) => el === document.activeElement),
        true,
        "new editing wins over pending locate",
      );
      assert.equal(
        await page.evaluate(() => scrollY),
        editingY,
        "cancelled locate does not continue scrolling",
      );
      await page.locator("#draft").fill("保留的合成输入");
      await page.waitForTimeout(2300);
      assert.equal(await page.locator(".guide-locate-cue").count(), 0);
      assert.equal(await page.locator("#draft").inputValue(), "保留的合成输入");
      await page.evaluate(() => {
        window.scrollTo(0, 0);
        window.guideLocate.trace.length = 0;
      });
      await locate.click();
      await page.evaluate(() => window.guideLocate.replace());
      await page.waitForTimeout(900);
      assert.equal(
        await page
          .locator("#target-1")
          .evaluate((el) => el === document.activeElement),
        false,
        "replacement never receives an old locate callback",
      );
      await page.evaluate(() => {
        window.guideLocate.far(false);
        window.scrollTo(0, 0);
      });
      await locate.focus();
      await page.keyboard.press("Enter");
      await page.waitForFunction(
        () => document.activeElement.id === "target-1",
      );
      assert.equal(
        await page
          .locator("#target-1")
          .evaluate((el) => el.matches(":focus-visible")),
        true,
        "keyboard focus remains visible",
      );
      await page.evaluate(() => {
        window.scrollTo(0, 0);
        window.guideLocate.mode("upload");
      });
      await page.waitForFunction(() =>
        Boolean(document.querySelector("#upload-control")),
      );
      await locate.click();
      await page.waitForFunction(
        () => document.activeElement.id === "upload-control",
      );
      assert.equal(
        await page.locator("#large-region").getAttribute("tabindex"),
        null,
        "large region never becomes a fake control",
      );
      assert.equal(
        await page
          .locator("#upload-control")
          .getAttribute("data-first-practice-target"),
        "true",
      );
      await page.evaluate(() => {
        window.guideLocate.mode("course");
        window.guideLocate.far(true);
        window.scrollTo(0, 0);
      });
      await page.locator("#target-1").waitFor();
      await locate.click();
      await page.evaluate(() => window.guideLocate.mode("upload"));
      await page.waitForTimeout(900);
      assert.notEqual(
        await page.evaluate(() => document.activeElement.id),
        "target-1",
        "step change cancels old destination",
      );
      if (width === 390 && reducedMotion === "no-preference") {
        await page.evaluate(() => {
          window.guideLocate.mode("dialog");
          window.guideLocate.far(false);
          window.scrollTo(0, 0);
        });
        const file = page.locator("#dialog-file");
        await file.waitFor({ state: "attached" });
        const clipped = await file.evaluate((el) => {
          const a = el.getBoundingClientRect(),
            b = el.closest("dialog").getBoundingClientRect();
          return a.top < innerHeight && a.bottom > b.bottom;
        });
        assert.equal(
          clipped,
          true,
          "fixture target is window-visible but clipped by dialog scrollport",
        );
        await locate.click();
        await page.waitForFunction(
          () => document.activeElement.id === "dialog-file",
        );
        assert.equal(
          await page.locator("dialog").evaluate((el) => el.scrollTop > 0),
          true,
          "locate scrolls the containing dialog",
        );
        assert.equal(
          await file.evaluate((el) => {
            const a = el.getBoundingClientRect(),
              b = el.closest("dialog").getBoundingClientRect();
            return a.top >= b.top && a.bottom <= b.bottom;
          }),
          true,
          "located control actually visible inside scrollport",
        );
        assert.equal(
          await page.locator(".first-practice-dialog-hint").count(),
          0,
          "dialog layout has no injected explanation block",
        );
        await page.screenshot({
          path: path.join(dir, "dialog-clipped-390.png"),
        });
        await page.evaluate(() => window.guideLocate.mode("upload"));
      }
      const active = () => page.evaluate(() => window.guideLocate.active);
      assert.deepEqual(await active(), [false, true]);
      await page.evaluate(() => window.guideLocate.rerender());
      await page.waitForTimeout(50);
      assert.deepEqual(
        await active(),
        [false, true],
        "inline callback identity does not retrigger parent",
      );
      await page
        .locator(".first-practice-guide")
        .getByRole("button", { name: "暂停引导", exact: true })
        .click();
      assert.deepEqual(await active(), [false, true, false]);
      await page
        .getByRole("button", { name: "恢复本轮引导", exact: true })
        .click();
      assert.deepEqual(await active(), [false, true, false, true]);
      await page.evaluate(() => window.guideLocate.finish());
      await page.getByRole("button", { name: "知道了", exact: true }).click();
      await page
        .locator(".first-practice-guide")
        .waitFor({ state: "detached" });
      assert.deepEqual(
        await active(),
        [false, true, false, true, false],
        "confirmed completion notifies inactive",
      );
      await page.evaluate(() => window.guideLocate.shown(false));
      await page.waitForTimeout(50);
      assert.deepEqual(await active(), [
        false,
        true,
        false,
        true,
        false,
        false,
      ]);
      assert.deepEqual(errors, []);
      results.push({ ...output, farTrace, passed: true });
      await context.close();
    }
  fs.writeFileSync(
    path.join(dir, "results.json"),
    JSON.stringify(results, null, 2),
  );
  console.log(JSON.stringify({ baseline, cases: results.length, dir }));
} finally {
  await browser.close();
  await server.close();
}
