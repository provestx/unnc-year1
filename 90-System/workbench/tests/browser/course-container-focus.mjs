// Built app and isolated real Worker. Synthetic accounts/materials only.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";

const dir = process.env.COURSE_FOCUS_EVIDENCE_DIR || "/tmp/unnc-course-focus";
fs.mkdirSync(dir, { recursive: true });
const names = ["focus375", "focus390", "focus1280"];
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
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await fixture.login(page, names[index]);
    const source = await fixture.seedLearning(context);
    const courseId = source.confirmationInput.classification.courseId;
    for (const status of ["active", "paused"]) {
      await page.evaluate(
        ({ id, status }) =>
          localStorage.setItem(
            `unnc:first-practice-guide:v2:${id}`,
            JSON.stringify({ status }),
          ),
        { id: fixture.users[names[index]].id, status },
      );
      await page.goto(fixture.url + "/courses?course=" + courseId);
      const title = page.locator(".selected-course-title");
      await title.waitFor();
      await page.locator(".first-use-guide").waitFor();
      await page.waitForTimeout(250);
      await title.scrollIntoViewIfNeeded();
      const before = await page.evaluate(() => scrollY);
      await title.click();
      await page.waitForTimeout(100);
      const state = await page.evaluate(() => ({
        active: document.activeElement?.id,
        scrollY,
        sectionOutline: getComputedStyle(
          document.querySelector("#course-library"),
        ).outlineStyle,
      }));
      assert.notEqual(
        state.active,
        "course-library",
        "clicking ordinary course content must not focus its entire wrapper",
      );
      assert.equal(state.sectionOutline, "none");
      assert.ok(
        Math.abs(state.scrollY - before) <= 1,
        "ordinary pointer focus does not scroll the page",
      );
      const summary = page.locator(".course-picker-disclosure > summary");
      await summary.focus();
      await page.keyboard.press("Enter");
      await page.keyboard.press("Tab");
      assert.equal(
        await page.locator(".course-picker-card:focus-visible").count(),
        1,
        "keyboard course selection retains its visible focus indicator",
      );
      await page.keyboard.press("Enter");
      const input = page.getByPlaceholder("查找文件名或资料名称");
      await input.focus();
      await page.keyboard.type("synthetic");
      assert.equal(
        await input.evaluate(
          (element) =>
            element.matches(":focus-visible") &&
            getComputedStyle(element.closest(".material-directory-search"))
              .outlineStyle !== "none",
        ),
        true,
        "keyboard text input keeps the search-field focus outline",
      );
      await input.fill("");
      // A stale generic focus restoration must also fail to select this
      // presentational section, rather than painting a page-sized native ring.
      await page.evaluate(() =>
        document
          .querySelector("#course-library")
          .focus({ preventScroll: true }),
      );
      assert.equal(
        await input.evaluate((element) => element === document.activeElement),
        true,
      );
      await page
        .getByRole("button", { name: source.filename, exact: true })
        .click();
      await page.locator("dialog.material-actions-card[open]").waitFor();
      await page.keyboard.press("Escape");
      await page
        .locator("dialog.material-actions-card[open]")
        .waitFor({ state: "detached" });
      assert.notEqual(
        await page.evaluate(() => document.activeElement?.id),
        "course-library",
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
        "explicit skip navigation retains its accessible main target",
      );
      await title.click();
      await page
        .getByRole("button", { name: "← 所有课程", exact: true })
        .click();
      await page.locator(".course-picker-grid").waitFor();
      await page
        .locator(`.course-picker-card[data-course-id="${courseId}"]`)
        .click();
      await title.waitFor();
      assert.notEqual(
        await page.evaluate(() => document.activeElement?.id),
        "course-library",
      );
      await page.screenshot({
        path: path.join(dir, `course-${status}-${width}.png`),
      });
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        ),
        false,
      );
      results.push({
        width,
        guide: status,
        contentNeverFocusedAsWrapper: true,
        pointerScrollDelta: state.scrollY - before,
        keyboardControlsVisible: true,
        dialogReturnAndSkipLink: true,
      });
    }
    assert.deepEqual(errors, []);
    await context.close();
  }
  fs.writeFileSync(
    path.join(dir, "results.json"),
    JSON.stringify(results, null, 2),
  );
  console.log("PASS course container focus", JSON.stringify(results));
} finally {
  await browser.close();
  await fixture.close();
}
