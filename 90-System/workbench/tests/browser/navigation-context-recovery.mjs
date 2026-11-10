// Real local Worker/D1; all courses, source files and answers are synthetic.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";
const dir =
  process.env.NAV_CONTEXT_EVIDENCE_DIR ||
  "/tmp/unnc-navigation-context-recovery";
fs.mkdirSync(dir, { recursive: true });
const fixture = await startNativeFixture({
  usernames: ["context_user"],
  emptyAccounts: ["context_user"],
});
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
const results = [];
try {
  for (const width of [375, 390, 1280]) {
    const context = await browser.newContext({
        viewport: { width, height: 844 },
      }),
      page = await context.newPage();
    page.setDefaultTimeout(15000);
    const errors = [],
      writes = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("dialog", async (dialog) => dialog.accept());
    await context.route("**/*", async (route) => {
      const request = route.request(),
        url = new URL(request.url());
      assert.equal(url.origin, fixture.url);
      if (
        request.method() === "POST" &&
        url.pathname.startsWith("/api/local/v2/learning/")
      )
        writes.push(url.pathname);
      return route.continue();
    });
    const go = async (label, view) => {
      if (width < 768) {
        await page
          .getByRole("button", { name: "切换导航", exact: true })
          .click();
        await page
          .getByRole("button", { name: "关闭导航", exact: true })
          .waitFor();
      }
      await page
        .locator('[aria-label="主要导航"]')
        .getByRole("link", { name: label, exact: true })
        .click();
      await page.waitForFunction(
        (v) =>
          document
            .querySelector(".workbench-page")
            ?.dataset.page.startsWith(v + ":"),
        view,
      );
      if (width < 768)
        await page
          .getByRole("button", { name: "关闭导航", exact: true })
          .waitFor({ state: "hidden" });
    };
    const shot = async (name) => {
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        ),
        false,
      );
      await page.screenshot({
        path: path.join(dir, `${name}-${width}.png`),
        fullPage: true,
        animations: "disabled",
      });
    };
    try {
      await fixture.login(page, "context_user");
      const a = await fixture.seedLearning(context),
        b = await fixture.seedLearning(context);
      const mine = await (
        await fixture.api(context, "/api/local/v2/materials/mine", undefined, {
          headers: { "X-Workbench-Material-Course": "1" },
        })
      ).json();
      const materialB = mine.materials.find(
        (m) => m.materialVersionId === b.materialVersionId,
      );
      const catalog = await (
        await fixture.api(context, "/api/local/v2/courses")
      ).json();
      const courseB = catalog.courses.find(
        (item) => item.courseId === materialB.courseId,
      );
      await fixture.openLearning(page, a);
      const pause = page.getByRole("button", { name: "暂停引导", exact: true });
      if (await pause.isVisible()) await pause.click();
      const answer = page.getByRole("textbox", {
        name: "第 1 题作答",
        exact: true,
        includeHidden: true,
      });
      const sid = new URL(page.url()).searchParams.get("psid"),
        text = `Synthetic answer retained while browsing another material ${width}`;
      await answer.fill(text);
      await page
        .locator(".recall-answer-status")
        .getByText("作答已自动保存并确认", { exact: true })
        .waitFor();
      const browseB = async (enterPractice = false) => {
        await go("课程与资料", "courses");
        const close = page.getByRole("button", {
          name: "关闭资料操作",
          exact: true,
        });
        if (new URL(page.url()).searchParams.get("mid")) {
          await close.waitFor();
          await close.click();
        }
        if (await page.locator(".course-grid").isVisible())
          await page
            .locator(".course-card")
            .filter({
              has: page.getByRole("heading", {
                name: courseB.name,
                exact: true,
              }),
            })
            .click();
        else
          await page
            .getByRole("combobox", { name: "切换课程", exact: true })
            .selectOption(courseB.courseId);
        await page
          .getByRole("button", { name: b.filename, exact: true })
          .click();
        await page.locator("dialog.material-actions-card[open]").waitFor();
        assert.equal(
          new URL(page.url()).searchParams.get("mid"),
          b.materialVersionId,
        );
        await shot("browsing-material-b");
        if (enterPractice) {
          await page
            .locator("dialog.material-actions-card[open]")
            .getByRole("button", { name: "练习本资料", exact: true })
            .click();
          await page.waitForURL(
            (url) =>
              url.pathname === "/practice/recall" &&
              url.searchParams.get("mid") === b.materialVersionId,
          );
          await page
            .getByRole("heading", { name: "练习准备", exact: true })
            .waitFor();
          return;
        }
        await close.click();
        await page.waitForURL((url) => !url.searchParams.has("mid"));
      };
      await browseB();
      await go("回忆练习", "practice");
      await answer.waitFor();
      assert.equal(new URL(page.url()).searchParams.get("psid"), sid);
      assert.equal(
        new URL(page.url()).searchParams.get("mid"),
        a.materialVersionId,
      );
      assert.equal(await answer.inputValue(), text);
      await shot("returned-original-round");

      await page
        .locator(".recall-answer-status")
        .getByText("作答已自动保存并确认", { exact: true })
        .waitFor();
      assert.equal(writes.filter((url) => url.endsWith("/answer")).length, 1);
      // The long current page has not navigated since the user changed scroll.
      await page.evaluate(() => scrollTo(0, 700));
      assert.equal(await page.evaluate(() => scrollY), 700);
      await page.reload();
      await answer.waitFor();
      await page.waitForFunction(() => Math.abs(scrollY - 700) < 2);
      assert.equal(await answer.inputValue(), text);
      await shot("reload-keeps-reading-position");
      // An intervening document reload must preserve the inactive practice pair.
      await browseB();
      await page.reload();
      await page.locator(".course-picker-disclosure > summary").waitFor();
      assert.equal(
        await page.locator("dialog.material-actions-card[open]").count(),
        0,
      );
      await go("回忆练习", "practice");
      await answer.waitFor();
      assert.equal(new URL(page.url()).searchParams.get("psid"), sid);
      assert.equal(
        new URL(page.url()).searchParams.get("mid"),
        a.materialVersionId,
      );
      assert.equal(await answer.inputValue(), text);
      assert.equal(writes.filter((url) => url.endsWith("/open")).length, 1);
      assert.equal(writes.filter((url) => url.endsWith("/answer")).length, 1);
      await browseB(true);
      assert.equal(
        new URL(page.url()).searchParams.get("mid"),
        b.materialVersionId,
        "closing the old card cannot clear a new practice target",
      );
      assert.equal(writes.filter((url) => url.endsWith("/open")).length, 1);
      assert.deepEqual(errors, []);
      results.push({
        width,
        round: sid,
        material: a.materialVersionId,
        browsed: b.materialVersionId,
        retainedSavedAnswer: true,
        refreshPosition: 700,
        interveningCourseReload: true,
        explicitNewTargetWins: true,
        openPosts: 1,
        answerPosts: 1,
      });
    } catch (error) {
      await shot("failure").catch(() => {});
      fs.writeFileSync(
        path.join(dir, `failure-${width}.json`),
        JSON.stringify({ url: page.url(), errors, writes }, null, 2),
      );
      throw error;
    } finally {
      await context.close();
    }
  }
  console.log("PASS navigation context recovery", JSON.stringify(results));
} finally {
  fs.writeFileSync(
    path.join(dir, "results.json"),
    JSON.stringify(results, null, 2),
  );
  await browser.close();
  await fixture.close();
}
