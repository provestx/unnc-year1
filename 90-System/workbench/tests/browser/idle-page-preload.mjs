// Built Workbench and local Worker/D1. Measure with a controlled dashboard delay.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";

test(
  "Today preloads real course and monitor routes and hands off first reads",
  { timeout: 120000 },
  async (t) => {
    const fixture = await startNativeFixture({ usernames: ["provest"] });
    t.after(() => fixture.close());
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
      args: ["--no-sandbox"],
    });
    t.after(() => browser.close());
    const setup = await browser.newContext();
    await fixture.login(await setup.newPage(), "provest");
    await fixture.seedLearning(setup);
    const cookies = await setup.cookies();
    await setup.close();
    for (const [warm, guide, handoff] of [
      [false, false],
      [true, false],
      [true, true],
      [true, false, true],
    ]) {
      const ctx = await browser.newContext();
      await ctx.addCookies(cookies);
      const page = await ctx.newPage();
      page.setDefaultTimeout(15000);
      const counts = {
        dashboard: 0,
        library: 0,
        catalog: 0,
        auth: 0,
        access: 0,
      };
      const dashboard = "/api/local/v2/learning/dashboard";
      let release;
      const held = new Promise((resolve) => {
        release = resolve;
      });
      t.after(() => release());
      await page.route("**" + dashboard, async (r) => {
        if (handoff) await held;
        await new Promise((resolve) => setTimeout(resolve, 250));
        await r.continue().catch(() => {});
      });
      page.on("request", (r) => {
        const path = new URL(r.url()).pathname;
        if (path === "/auth/me") counts.auth++;
        if (path === "/api/local/v2/me") counts.access++;
        if (path === dashboard) counts.dashboard++;
        if (path === "/api/local/v2/materials/mine") counts.library++;
        if (path === "/api/local/v2/courses") counts.catalog++;
      });
      await page.addInitScript((warm) => {
        Object.defineProperty(navigator, "connection", {
          value: { saveData: !warm },
        });
        const idle = window.requestIdleCallback.bind(window);
        window.budgets = 0;
        window.requestIdleCallback = (callback, options) =>
          idle((d) => {
            if (++window.budgets === 1)
              callback({ timeRemaining: () => 0, didTimeout: false });
            else callback(d);
          }, options);
      }, warm);
      if (!guide)
        await page.addInitScript(
          (id) =>
            localStorage.setItem("unnc:first-use-guide:v1:" + id, "dismissed"),
          fixture.users.provest.id,
        );
      const documentResponse = await page.goto(fixture.url);
      // Identity requests must use current cookies, even if a different
      // account signed in while the application bundle was downloading.
      assert.doesNotMatch(
        documentResponse.headers().link ?? "",
        /<\/(?:api\/local\/v2|auth)\/me>/,
      );
      await page.locator(".today-workspace:visible").first().waitFor();
      const shown = await page.evaluate(() => performance.now());
      if (warm && !guide && !handoff) {
        await page.waitForFunction(() =>
          ["/learning/dashboard", "/materials/mine", "/v2/courses"].every(
            (path) =>
              performance
                .getEntriesByType("resource")
                .some(
                  (r) =>
                    r.name.endsWith(path) &&
                    r.responseEnd &&
                    r.responseStatus === 200,
                ),
          ),
        );
        assert.ok(
          await page.evaluate(
            (start) => performance.now() - start < 5000,
            shown,
          ),
          "Today first reads should finish within five seconds",
        );
      }
      assert.equal(counts.auth, 1);
      assert.equal(counts.access, 1);
      if (handoff)
        await page.waitForFunction(() =>
          performance
            .getEntriesByType("resource")
            .some(
              (r) =>
                r.name.endsWith("/api/local/v2/courses") &&
                r.responseStatus === 200,
            ),
        );
      else if (warm)
        await page.waitForFunction(
          (path) =>
            performance
              .getEntriesByType("resource")
              .some((r) => r.name.endsWith(path) && r.responseEnd),
          dashboard,
        );
      await page.waitForTimeout(warm ? 750 : 2000);
      t.diagnostic(JSON.stringify({ warm, guide, before: { ...counts } }));
      assert.equal(
        await page.locator(".first-practice-guide[data-guide-step]").count(),
        guide ? 1 : 0,
      );
      assert.equal(counts.dashboard, warm ? 1 : 0);
      if (warm) assert.equal(counts.library, 1);
      const courses = page
        .locator(".studio-nav-links")
        .getByRole("button", { name: "课程与资料", exact: true })
        .first();
      await courses.click();
      await page.locator("#course-library").waitFor();
      // The course shell can paint before its lazy material workspace mounts.
      // Let the control finish its first read before navigating away.
      await page.waitForFunction(() =>
        performance
          .getEntriesByType("resource")
          .some(
            (r) =>
              r.name.endsWith("/api/local/v2/materials/mine") && r.responseEnd,
          ),
      );
      const monitor = page
        .getByRole("button", { name: "掌握情况", exact: true })
        .first();
      await monitor.waitFor();
      await monitor.evaluate((el) =>
        el.addEventListener(
          "click",
          () => (window.clicked = performance.now()),
          { once: true },
        ),
      );
      await monitor.click();
      if (handoff) {
        await page.locator(".mastery-dashboard").waitFor();
        assert.equal(counts.dashboard, 1);
        release();
      }
      await page.waitForFunction(
        () =>
          document.querySelector(".mastery-overview")?.getBoundingClientRect()
            .height > 0,
      );
      const elapsed = await page.evaluate(() =>
        Math.round(performance.now() - window.clicked),
      );
      await page.waitForTimeout(300);
      t.diagnostic(
        JSON.stringify({ warm, guide, monitorMs: elapsed, after: counts }),
      );
      assert.equal(counts.dashboard, 1);
      assert.equal(counts.library, 1);
      if (warm) assert.equal(counts.catalog, 1);
      await ctx.close();
    }
  },
);
