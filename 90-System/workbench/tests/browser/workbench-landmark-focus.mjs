// Actual local built Worker; only synthetic account/material state is written.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";
const dir = process.env.LANDMARK_FOCUS_EVIDENCE || "/tmp/unnc-landmark-focus";
fs.mkdirSync(dir, { recursive: true });
const names = ["landmark375", "landmark390", "landmark1280"];
const fixture = await startNativeFixture({
  usernames: names,
  emptyAccounts: names,
});
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
const results = [];
try {
  for (const [index, width] of [375, 390, 1280].entries()) {
    const context = await browser.newContext({
      viewport: { width, height: 844 },
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const errors = [],
      mutations = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        request.url().includes("/api/local/v2/")
      )
        mutations.push(new URL(request.url()).pathname);
    });
    await page.addInitScript(() => {
      window.landmarkFocusCalls = [];
      const focus = HTMLElement.prototype.focus;
      HTMLElement.prototype.focus = function (options) {
        window.landmarkFocusCalls.push({
          tag: this.tagName,
          id: this.id,
          role: this.getAttribute("role"),
        });
        return focus.call(this, options);
      };
    });
    await fixture.login(page, names[index]);
    const source = await fixture.seedLearning(context);
    const guideKey = `unnc:first-practice-guide:v2:${fixture.users[names[index]].id}`;
    const go = async (name, pathname) => {
      const link = page.getByRole("navigation", { name: "书桌主导航" });
      if (pathname === "/processing") {
        await link
          .getByRole("button", { name: "课程与资料", exact: true })
          .click();
        await page
          .locator("#course-library")
          .getByRole("button", { name, exact: true })
          .click();
      } else {
        await link.getByRole("button", { name, exact: true }).click();
      }
      await page.waitForURL((url) => url.pathname === pathname);
      await page
        .getByRole("button", { name: "关闭导航", exact: true })
        .waitFor({ state: "hidden" });
    };
    for (const reducedMotion of ["no-preference", "reduce"]) {
      await page.emulateMedia({ reducedMotion });
      for (const status of ["active", "paused"]) {
        await page.evaluate(
          ({ key, status }) =>
            localStorage.setItem(key, JSON.stringify({ status })),
          { key: guideKey, status },
        );
        await page.goto(fixture.url + "/processing");
        const heading = page.getByRole("heading", {
          name: "处理队列",
          exact: true,
        });
        await heading.waitFor();
        await heading.click();
        assert.notEqual(
          await page.evaluate(() => document.activeElement?.id),
          "workbench-main",
          "ordinary content must not focus the whole main landmark",
        );
        await page.keyboard.press("ArrowDown");
        await page.waitForTimeout(200);
        const before = await page.evaluate(() => scrollY);
        await page.evaluate(() =>
          document
            .getElementById("workbench-main")
            .focus({ preventScroll: true }),
        );
        await page.waitForTimeout(100);
        const state = await page.evaluate(() => ({
          focused: document.activeElement?.id,
          tabIndex: document
            .getElementById("workbench-main")
            .getAttribute("tabindex"),
          outline: getComputedStyle(document.getElementById("workbench-main"))
            .outlineStyle,
          y: scrollY,
        }));
        assert.notEqual(
          state.focused,
          "workbench-main",
          "unrequested program focus cannot select the landmark",
        );
        assert.equal(state.tabIndex, null);
        assert.equal(state.outline, "none");
        assert.ok(
          Math.abs(state.y - before) <= 1,
          "unrequested main focus never scrolls the page",
        );
        const skip = page.getByRole("link", {
          name: "跳到主要内容",
          exact: true,
        });
        await skip.focus();
        await page.keyboard.press("Enter");
        assert.equal(
          await page.evaluate(() => document.activeElement?.id),
          "workbench-main",
        );
        assert.equal(
          await page.locator("#workbench-main").getAttribute("tabindex"),
          "-1",
        );
        assert.equal(
          await page
            .locator("#workbench-main")
            .evaluate((element) => getComputedStyle(element).outlineStyle),
          "none",
        );
        await page.keyboard.press("Tab");
        assert.equal(
          await page.locator("#workbench-main").getAttribute("tabindex"),
          null,
          "explicit skip focus is released on blur",
        );
        assert.equal(
          await page.evaluate(() => {
            const element = document.activeElement;
            const style = getComputedStyle(element);
            return (
              element.matches("button,a[href],input,select,textarea,summary") &&
              element.matches(":focus-visible") &&
              (style.outlineStyle !== "none" || style.boxShadow !== "none")
            );
          }),
          true,
          "keyboard controls keep their own visible focus",
        );
        await go("课程与资料", "/courses");
        await page.locator("#course-library").waitFor();
        await go("练习记录", "/history");
        await page
          .getByRole("heading", { name: "最近练习记录", exact: true })
          .waitFor();
        await go("处理队列", "/processing");
        await heading.waitFor();
        assert.equal(
          await page.locator("#workbench-main").getAttribute("tabindex"),
          null,
        );
        assert.notEqual(
          await page.evaluate(() => document.activeElement?.id),
          "workbench-main",
        );
        assert.equal(
          await page.evaluate(
            () => document.documentElement.scrollWidth > innerWidth,
          ),
          false,
        );
        await page.screenshot({
          path: path.join(dir, `${width}-${status}-${reducedMotion}.png`),
          animations: "disabled",
        });
        results.push({
          width,
          guide: status,
          reducedMotion,
          pointerDoesNotFocusMain: true,
          programmaticScrollDelta: state.y - before,
          skipLinkAndKeyboardFocus: true,
          pageSwitchesDoNotRestoreMain: true,
        });
      }
    }
    // Use the real guide on a material page: locate a control, never its parent.
    await page.evaluate(
      ({ key, courseId, materialId }) =>
        localStorage.setItem(
          key,
          JSON.stringify({ status: "active", courseId, materialId }),
        ),
      {
        key: guideKey,
        courseId: source.confirmationInput.classification.courseId,
        materialId: source.materialVersionId,
      },
    );
    await page.goto(
      fixture.url +
        "/courses?course=" +
        source.confirmationInput.classification.courseId,
    );
    const locate = page.getByRole("button", {
      name: /^(定位当前操作|定位这份资料)$/,
      exact: true,
    });
    await locate.waitFor();
    await page.evaluate(() => {
      window.landmarkFocusCalls = [];
    });
    await locate.click();
    await page.waitForFunction(() =>
      document.activeElement?.matches('[data-guide-located="true"]'),
    );
    const guideFocus = await page.evaluate(() => ({
      target: document.activeElement.tagName,
      calls: window.landmarkFocusCalls,
      mainOutline: getComputedStyle(document.getElementById("workbench-main"))
        .outlineStyle,
    }));
    assert.ok(
      ["BUTTON", "INPUT", "SELECT", "TEXTAREA", "A"].includes(
        guideFocus.target,
      ),
    );
    assert.equal(
      guideFocus.calls.filter((call) => call.id === "workbench-main").length,
      0,
    );
    assert.equal(guideFocus.mainOutline, "none");
    assert.deepEqual(mutations, []);
    assert.deepEqual(errors, []);
    fs.writeFileSync(
      path.join(dir, `guide-${width}.json`),
      JSON.stringify(guideFocus, null, 2),
    );
    await context.close();
  }
  fs.writeFileSync(
    path.join(dir, "results.json"),
    JSON.stringify(results, null, 2),
  );
  console.log("PASS landmark focus", JSON.stringify(results));
} finally {
  await browser.close();
  await fixture.close();
}
