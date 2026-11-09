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
    const css = [
      "app/design-tokens.css",
      "app/account/today-calendar.css",
      "app/today-workspace.css",
      "app/tasks.css",
      "app/paper-workbench.css",
    ]
      .map((file) => fs.readFileSync(file, "utf8"))
      .join("\n");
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
    await page.setViewportSize({ width: 1200, height: 900 });
    const placed = await page.evaluate(() => {
      const workspace = document.createElement("section");
      workspace.className = "today-workspace";
      workspace.style.width = "1000px";
      workspace.innerHTML =
        '<div class="learning-calendar-container"></div><section class="today-current-learning"></section>';
      document.body.append(workspace);
      const learning = workspace.querySelector(".today-current-learning");
      const calendar = workspace.querySelector(".learning-calendar-container");
      const full = Math.round(workspace.getBoundingClientRect().width);
      const used = Math.round(learning.getBoundingClientRect().width);
      const calendarWidth = Math.round(calendar.getBoundingClientRect().width);
      const columns =
        getComputedStyle(workspace).gridTemplateColumns.split(" ").length;
      const grid = document.createElement("div");
      grid.className = "task-calendar";
      grid.style.width = "700px";
      grid.innerHTML =
        '<div class="calendar-day"><strong>1</strong></div><div class="calendar-day"><strong>2</strong><button type="button">task</button></div>';
      document.body.append(grid);
      const [empty, busy] = [...grid.querySelectorAll(".calendar-day")].map(
        (element) => Math.round(element.getBoundingClientRect().height),
      );
      workspace.remove();
      grid.remove();
      const narrow = document.createElement("div");
      narrow.className = "learning-calendar-container";
      narrow.style.width = "700px";
      narrow.innerHTML = '<section class="today-calendar"></section>';
      document.body.append(narrow);
      const sideBySide =
        getComputedStyle(narrow.querySelector(".today-calendar"))
          .gridTemplateColumns.split(" ")
          .filter(Boolean).length > 1;
      narrow.remove();
      return { full, used, calendarWidth, columns, sideBySide, empty, busy };
    });
    assert.ok(
      placed.used < placed.full && placed.calendarWidth < placed.full,
      "calendar and continuation keep their own columns",
    );
    assert.equal(placed.columns, 2, "today workspace stays two columns");
    assert.equal(
      placed.sideBySide,
      true,
      "a 700px calendar keeps the detail beside the month",
    );
    assert.equal(
      placed.empty,
      placed.busy,
      "task days in one row share a height",
    );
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
