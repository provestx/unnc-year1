import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { chromium } from "playwright";

test("month grids reserve six rows and the new sidebar animation respects reduced motion", async () => {
  const browser = await chromium.launch({
    executablePath:
      process.env.CHROMIUM_EXECUTABLE || chromium.executablePath(),
    headless: true,
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 1200, height: 900 },
    });
    const css =
      fs.readFileSync("app/account/today-calendar.css", "utf8") +
      "\n" +
      fs.readFileSync("app/paper-workbench.css", "utf8");
    await page.setContent(
      '<div class="paper-workbench"><main data-slot="sidebar-inset"></main></div><div class="calendar-days calendar-month"></div>',
    );
    await page.addStyleTag({ content: css });
    for (const width of [1200, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page
        .locator(".calendar-month")
        .evaluate((grid) => grid.classList.add("is-expanded"));
      const height = async (count) =>
        page.locator(".calendar-month").evaluate((grid, count) => {
          grid.replaceChildren(
            ...Array.from({ length: count }, () => {
              const item = document.createElement("div");
              item.className = "calendar-day";
              return item;
            }),
          );
          return grid.getBoundingClientRect().height;
        }, count);
      assert.equal(
        await height(35),
        await height(42),
        `calendar height at ${width}px`,
      );
      const compact = await height(42);
      assert.ok(
        compact < 420,
        `calendar month stays compact at ${width}px, got ${compact}px`,
      );
    }
    await page.emulateMedia({ reducedMotion: "reduce" });
    const reduced = await page
      .locator('[data-slot="sidebar-inset"]')
      .evaluate((element) => getComputedStyle(element).transitionDuration);
    assert.equal(reduced, "0s");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const animated = await page
      .locator('[data-slot="sidebar-inset"]')
      .evaluate(
        (element) => getComputedStyle(element).transitionTimingFunction,
      );
    assert.equal(animated, "linear, linear");
  } finally {
    await browser.close();
  }
});
