// Native built Worker and synthetic provest. No external traffic or live model.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";

function contrast(foreground, background) {
  const luminance = (value) => {
    const [r, g, b] = value
      .match(/[\d.]+/g)
      .slice(0, 3)
      .map(Number)
      .map((channel) => {
        const c = channel / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
    return r * 0.2126 + g * 0.7152 + b * 0.0722;
  };
  const a = luminance(foreground),
    b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
async function textColors(page, selectors) {
  const colors = await page.evaluate(
    (selectors) =>
      selectors.flatMap((selector) =>
        [...document.querySelectorAll(selector)]
          .filter((element) => element.checkVisibility())
          .map((element) => {
            const style = getComputedStyle(element);
            let node = element,
              background = "rgba(0, 0, 0, 0)";
            while (node && background === "rgba(0, 0, 0, 0)") {
              background = getComputedStyle(node).backgroundColor;
              node = node.parentElement;
            }
            return {
              selector,
              text: element.textContent.slice(0, 100),
              foreground: style.color,
              background,
              fontSize: style.fontSize,
              opacity: style.opacity,
            };
          }),
      ),
    selectors,
  );
  assert.ok(colors.length);
  for (const value of colors) {
    value.ratio = contrast(value.foreground, value.background);
    assert.equal(value.opacity, "1");
    assert.ok(value.ratio >= 4.5, JSON.stringify(value));
  }
  return colors;
}

for (const width of [1440, 390, 320]) {
  test(
    `native material Back, search status and small text contrast at ${width}px`,
    { timeout: 120000 },
    async (t) => {
      const f = await startNativeFixture({
        usernames: ["provest"],
        ownerUsername: "provest",
      });
      t.after(() => f.close());
      const browser = await chromium.launch({
        executablePath: process.env.CHROMIUM_EXECUTABLE ?? "/usr/bin/chromium",
        args: ["--no-sandbox"],
      });
      t.after(() => browser.close());
      const context = await browser.newContext({
        viewport: { width, height: 1000 },
      });
      const external = [],
        errors = [],
        dialogs = [],
        writes = [];
      await context.route("**/*", (route) => {
        if (new URL(route.request().url()).origin === f.url)
          return route.continue();
        external.push(route.request().url());
        return route.abort();
      });
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("dialog", async (dialog) => {
        dialogs.push(dialog.message());
        await dialog.dismiss();
      });
      page.on("request", (request) => {
        if (
          request.method() === "POST" &&
          new URL(request.url()).pathname.startsWith("/api/local/v2/materials/")
        )
          writes.push(request.url());
      });
      await f.login(page, "provest");
      const source = await f.seedLearning(context);
      await page.goto(f.url + "/courses");
      await page.locator(".material-library-scope select").selectOption("all");
      const search = page.getByRole("searchbox", {
        name: "搜索本人资料",
        exact: true,
      });
      const status = page
        .locator(".material-library-heading")
        .getByRole("status");
      await search.fill("missing-name-synthetic-no-match");
      await status.filter({ hasText: "找到 0" }).waitFor();
      assert.match(await status.innerText(), /没有匹配的资料/);
      assert.equal(await status.getAttribute("aria-live"), "polite");
      assert.equal(await status.getAttribute("aria-atomic"), "true");
      assert.equal(
        await search.evaluate((element) => document.activeElement === element),
        true,
      );
      assert.equal(
        await page.locator(".material-library-list [aria-live]").count(),
        0,
        "the result list itself is not a live region",
      );
      await search.fill("");
      await status.filter({ hasText: "1 份已归档资料" }).waitFor();
      const row = page.getByRole("button", {
        name: source.filename,
        exact: true,
      });
      const modal = page.locator("dialog.material-actions-card[open]");
      await row.click();
      await modal.waitFor();
      assert.equal(
        new URL(page.url()).searchParams.get("mid"),
        source.materialVersionId,
      );
      await page.goBack();
      await page.waitForURL((url) => !url.searchParams.has("mid"));
      await modal.waitFor({ state: "detached" });
      assert.equal(
        await row.evaluate((element) => document.activeElement === element),
        true,
        "accepted Back closes the modal and restores its entry",
      );
      assert.equal(dialogs.length, 0);
      await page.goForward();
      await page.waitForURL(
        (url) => url.searchParams.get("mid") === source.materialVersionId,
      );
      await modal.waitFor();
      await page.goBack();
      await page.waitForURL((url) => !url.searchParams.has("mid"));
      await modal.waitFor({ state: "detached" });
      assert.equal(
        await row.evaluate((element) => document.activeElement === element),
        true,
      );

      await row.click();
      await modal.waitFor();
      await modal
        .getByRole("button", { name: "编辑资料名称", exact: true })
        .click();
      const name = modal.getByRole("textbox", {
        name: "资料显示名称",
        exact: true,
      });
      await name.fill("Unsent synthetic name draft");
      const prompt = page.waitForEvent("dialog");
      await page.goBack();
      await prompt;
      await page.waitForURL(
        (url) => url.searchParams.get("mid") === source.materialVersionId,
      );
      assert.equal(
        await name.inputValue(),
        "Unsent synthetic name draft",
        "cancelled Back retains the name editor and draft",
      );
      assert.equal(await modal.count(), 1);
      await modal
        .getByRole("button", { name: "取消编辑", exact: true })
        .click();
      await name.waitFor({ state: "detached" });
      await page.goBack();
      await page.waitForURL((url) => !url.searchParams.has("mid"));
      await modal.waitFor({ state: "detached" });
      assert.equal(
        await row.evaluate((element) => document.activeElement === element),
        true,
      );
      assert.equal(
        dialogs.length,
        1,
        "only the cancelled dirty Back asks for discard consent",
      );
      assert.deepEqual(writes, []);

      await row.click();
      await modal.waitFor();
      await page.setViewportSize({ width, height: 480 });
      const normal = await modal.evaluate((element) => {
        element.scrollTop = 0;
        const close = element
          .querySelector('[aria-label="关闭资料操作"]')
          .getBoundingClientRect();
        const rect = element.getBoundingClientRect();
        const scrollable = element.scrollHeight > element.clientHeight;
        element.scrollTop = element.scrollHeight;
        const reachedBottom = element.scrollTop > 0;
        element.scrollTop = 0;
        return {
          top: rect.top,
          bottom: rect.bottom,
          closeTop: close.top,
          closeBottom: close.bottom,
          height: innerHeight,
          scrollWidth: document.documentElement.scrollWidth,
          scrollable,
          reachedBottom,
        };
      });
      assert.ok(normal.top >= 0 && normal.bottom <= normal.height);
      assert.ok(normal.closeTop >= 0 && normal.closeBottom <= normal.height);
      assert.equal(normal.scrollWidth, width);
      assert.equal(normal.scrollable, true);
      assert.equal(normal.reachedBottom, true);
      await page.setViewportSize({ width, height: 1000 });
      // CSS 200% stress is deliberately not claimed as real browser zoom.
      await page.evaluate(() => {
        document.body.style.zoom = "2";
      });
      const stress = await modal.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const close = element
          .querySelector('[aria-label="关闭资料操作"]')
          .getBoundingClientRect();
        return {
          viewport: { width: innerWidth, height: innerHeight },
          scrollWidth: document.documentElement.scrollWidth,
          dialog: { top: rect.top, bottom: rect.bottom },
          close: {
            top: close.top,
            bottom: close.bottom,
            left: close.left,
            right: close.right,
          },
          zoom: getComputedStyle(document.body).zoom,
          visualScale: visualViewport.scale,
        };
      });
      assert.ok(
        stress.dialog.top >= 0 &&
          stress.dialog.bottom <= stress.viewport.height,
      );
      assert.ok(
        stress.close.top >= 0 && stress.close.bottom <= stress.viewport.height,
      );
      assert.ok(
        stress.close.left >= 0 && stress.close.right <= stress.viewport.width,
      );
      assert.equal(stress.scrollWidth, width);
      assert.equal(stress.visualScale, 1);
      await modal
        .getByRole("button", { name: "关闭资料操作", exact: true })
        .click();
      await modal.waitFor({ state: "detached" });
      await page.evaluate(() => {
        document.body.style.zoom = "";
      });

      if (width < 768)
        await page
          .getByRole("button", { name: "切换导航", exact: true })
          .click();
      const colors = await textColors(page, [
        ".paper-sidebar-header .brand span",
        ".sidebar-note p",
        ".practice-sub-item",
      ]);
      const inactive = page
        .getByRole("link", { name: "处理队列", exact: true })
        .first();
      await inactive.hover();
      await page.waitForFunction(() => {
        const link = document.querySelector(".practice-sub-item:hover");
        return (
          link &&
          getComputedStyle(link).color === "rgb(46, 81, 157)" &&
          getComputedStyle(link).backgroundColor === "rgb(230, 236, 248)"
        );
      });
      const hover = await textColors(page, [".practice-sub-item:hover"]);
      if (width < 768) {
        await page.keyboard.press("Escape");
        await page
          .locator('[data-mobile="true"]')
          .waitFor({ state: "detached" });
      }
      await page.goto(f.url + "/today");
      await page.locator(".today-practice").waitFor();
      const today = await textColors(page, [
        ".today-practice p",
        ".page-footer",
      ]);
      assert.deepEqual(external, []);
      assert.deepEqual(errors, []);
      console.log(
        JSON.stringify({
          width,
          colors,
          hover,
          today,
          normalShortViewport: normal,
          cssStress: stress,
          dialogs: dialogs.length,
          writes,
          external,
          errors,
        }),
      );
    },
  );
}
