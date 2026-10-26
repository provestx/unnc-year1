// Actual built Worker, native auth and owned PDF. No clock or forced events.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";

const fixture = await startNativeFixture();
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  headless: true,
  args: ["--no-sandbox"],
});
const evidence = process.env.BROWSER_EVIDENCE_DIR;
if (evidence) fs.mkdirSync(evidence, { recursive: true });
let failed = true;
try {
  console.log("Browser " + browser.version());
  for (const width of [375, 390, 1280]) {
    const context = await browser.newContext({
      viewport: { width, height: 900 },
      ...(width < 600 ? { isMobile: true, hasTouch: true } : {}),
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(10000);
    await context.route("**/*", (route) => {
      assert.equal(new URL(route.request().url()).origin, fixture.url);
      return route.continue();
    });
    try {
      await fixture.login(page);
      await page.goto(fixture.url + "/courses?course=CALC");
      const file = page.locator(".file-row").filter({ hasText: "intro.pdf" });
      await file.waitFor();
      assert.equal(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <= innerWidth &&
            innerWidth === document.documentElement.clientWidth,
        ),
        true,
        "Long course titles must fit before opening a reader",
      );
      await file.click();
      const dialog = page.locator(".reader-dialog");
      const ready = async () => {
        await dialog.waitFor();
        await page.waitForFunction(() => {
          const dialog = document.querySelector(".reader-dialog");
          return (
            dialog &&
            dialog
              .getAnimations()
              .every((animation) => animation.playState === "finished") &&
            document.querySelector(".pdf-jump button")?.disabled === false
          );
        });
      };
      await ready();
      await page.getByLabel("跳转页码").fill("2");
      await dialog.getByRole("button", { name: "跳转", exact: true }).click();
      await page.getByRole("img", { name: /第 2 页/ }).waitFor();
      await ready();
      const close = dialog.getByRole("button", {
        name: "关闭资料",
        exact: true,
      });
      const metrics = await close.evaluate((button) => {
        const box = button.getBoundingClientRect();
        return {
          innerWidth,
          scrollWidth: document.documentElement.scrollWidth,
          viewportWidth: visualViewport.width,
          viewportScale: visualViewport.scale,
          close: { x: box.x, y: box.y, width: box.width, height: box.height },
          hit: document.elementFromPoint(
            box.x + box.width / 2,
            box.y + box.height / 2,
          )?.outerHTML,
          dialog: document
            .querySelector(".reader-dialog")
            .getBoundingClientRect()
            .toJSON(),
        };
      });
      console.log(JSON.stringify({ width, ...metrics }));
      if (evidence) {
        fs.writeFileSync(
          path.join(evidence, `pdf-${width}.json`),
          JSON.stringify(metrics, null, 2),
        );
        await page.screenshot({
          path: path.join(evidence, `pdf-${width}.png`),
        });
      }
      assert.ok(metrics.close.width >= 44 && metrics.close.height >= 44);
      if (width < 600) await close.tap();
      else await close.click();
      await dialog.waitFor({ state: "detached" });
      assert.equal(new URL(page.url()).searchParams.has("file"), false);
      await page.waitForFunction(() =>
        document.activeElement?.classList.contains("file-row"),
      );
      await page.goBack();
      await ready();
      assert.equal(new URL(page.url()).searchParams.get("page"), "2");
      await page.getByRole("img", { name: /第 2 页/ }).waitFor();
      await page.goForward();
      await dialog.waitFor({ state: "detached" });
      await file.click();
      await ready();
      await dialog.getByRole("button", { name: "放大", exact: true }).click();
      await ready();
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
      assert.ok(
        await page
          .locator(".pdf-pages")
          .evaluate((element) => element.scrollWidth > element.clientWidth),
      );
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      assert.equal(
        metrics.scrollWidth <= width,
        true,
        "PDF must not widen the document or touch viewport",
      );
      assert.equal(metrics.innerWidth, width);
      assert.equal(metrics.viewportScale, 1);
      assert.deepEqual(errors, []);
      console.log(
        `PASS ${width}px real close, focus, Back/Forward, PDF page and contained zoom`,
      );
    } finally {
      await context.close();
    }
  }
  failed = false;
} finally {
  await browser.close();
  await fixture.close({ failed });
}
