// Actual built Worker, account and D1. All course/questions/answers are synthetic.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";

const evidence =
  process.env.NAVIGATION_EVIDENCE_DIR || "/tmp/unnc-navigation-after";
fs.mkdirSync(evidence, { recursive: true });
const fixture = await startNativeFixture({
  usernames: ["nav_user"],
  emptyAccounts: ["nav_user"],
});
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
const results = [],
  errors = [],
  external = [];

try {
  for (const width of [375, 390, 1280]) {
    const context = await browser.newContext({
      viewport: { width, height: 844 },
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on("pageerror", (error) => errors.push(error.message));
    const writes = [],
      dialogs = [];
    let releaseSave,
      saveStarted,
      holdSave = false;
    const saveGate = new Promise((resolve) => (releaseSave = resolve));
    const started = new Promise((resolve) => (saveStarted = resolve));
    page.on("dialog", async (dialog) => {
      dialogs.push(dialog.type());
      await dialog.dismiss();
    });
    await context.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== fixture.url) {
        external.push(url.href);
        return route.abort();
      }
      if (
        route.request().method() === "POST" &&
        url.pathname === "/api/local/v2/learning/answer"
      ) {
        writes.push(route.request().postDataJSON());
        if (holdSave) {
          saveStarted();
          await saveGate;
        }
      }
      return route.continue();
    });
    const capture = async (name) => {
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        ),
        false,
        name + " fits",
      );
      await page.screenshot({
        path: path.join(evidence, `${name}-${width}.png`),
        fullPage: true,
        animations: "disabled",
      });
    };
    const openMenu = async () => {
      if (
        width >= 768 ||
        (await page
          .getByRole("button", { name: "关闭导航", exact: true })
          .isVisible())
      )
        return;
      await page.getByRole("button", { name: "切换导航", exact: true }).click();
      await page
        .getByRole("button", { name: "关闭导航", exact: true })
        .waitFor();
    };
    const go = async (label, view) => {
      await openMenu();
      await page
        .locator('[aria-label="主要导航"]')
        .getByRole("link", { name: label, exact: true })
        .first()
        .click();
      await page.waitForFunction(
        (view) =>
          document
            .querySelector(".workbench-page")
            ?.dataset.page.startsWith(view + ":"),
        view,
      );
      if (width < 768)
        await page
          .getByRole("button", { name: "关闭导航", exact: true })
          .waitFor({ state: "hidden" });
    };
    try {
      await fixture.login(page, "nav_user");
      const pause = page.getByRole("button", { name: "暂停引导", exact: true });
      if (await pause.isVisible()) await pause.click();
      await openMenu();
      for (const label of ["处理队列", "练习记录", "精细追问"]) {
        await page
          .locator('[aria-label="主要导航"]')
          .getByRole("link", { name: label, exact: true })
          .waitFor();
      }
      await capture("fixed-navigation");
      const index = await page.evaluate(() => history.state.workbenchIndex);
      await go("处理队列", "processing");
      assert.equal(
        await page.evaluate(() => history.state.workbenchIndex),
        index + 1,
        "queue is one accepted navigation",
      );
      const queueIndex = await page.evaluate(
        () => history.state.workbenchIndex,
      );
      await go("处理队列", "processing");
      assert.equal(
        await page.evaluate(() => history.state.workbenchIndex),
        queueIndex,
        "repeat route doesn't add history",
      );
      await go("练习记录", "history");
      await openMenu();
      assert.equal(
        await page
          .locator('[aria-label="主要导航"]')
          .getByRole("link", { name: "练习记录", exact: true })
          .getAttribute("aria-current"),
        "page",
      );
      await capture("record-location");
      await page
        .getByRole("link", { name: "我的状态与设置", exact: true })
        .click();
      await page.waitForFunction(() =>
        document
          .querySelector(".workbench-page")
          ?.dataset.page.startsWith("sync:"),
      );
      if (width < 768)
        await page
          .getByRole("button", { name: "关闭导航", exact: true })
          .waitFor({ state: "hidden" });
      assert.equal(
        await page
          .getByRole("heading", { name: "我的状态", exact: true })
          .count(),
        1,
      );
      await go("精细追问", "practice");
      await go("回忆练习", "practice");
      assert.equal(
        new URL(page.url()).pathname,
        "/practice/recall",
        "recall label matches its destination",
      );
      if (width === 375) {
        const preparation = page.getByRole("region", {
          name: "回忆练习准备",
          exact: true,
        });
        await preparation
          .getByRole("button", { name: "前往课程资料", exact: true })
          .waitFor();
        await capture("empty-recall-next-step");
        await preparation
          .getByRole("button", { name: "前往课程资料", exact: true })
          .click();
        await page.waitForURL((url) => url.pathname === "/courses");
      }
      const source = await fixture.seedLearning(context);
      await fixture.openLearning(page, source);
      const first = page.getByRole("textbox", {
        name: "第 1 题作答",
        exact: true,
        includeHidden: true,
      });
      const second = page.getByRole("textbox", {
        name: "第 2 题作答",
        exact: true,
        includeHidden: true,
      });
      await first.evaluate((element) => {
        window.retainedAnswer = element;
      });
      const firstText = `Synthetic retained first answer ${width}`;
      const secondText = `Synthetic retained second answer ${width}`;
      holdSave = true;
      await first.fill(firstText);
      await second.fill(secondText);
      await started;
      // A retained editor owns its same in-flight request, operation ID and drafts.
      for (const [label, view] of [
        ["任务中心", "tasks"],
        ["练习记录", "history"],
        ["今天", "today"],
      ]) {
        await go(label, view);
        assert.equal(
          await page.evaluate(() => window.retainedAnswer?.isConnected),
          true,
          view + " retains the editor node",
        );
        assert.equal(await first.inputValue(), firstText);
        assert.equal(await second.inputValue(), secondText);
        assert.equal(
          await first.isVisible(),
          false,
          view + " conceals the editor",
        );
        if (view === "today") {
          assert.equal(
            await page.locator(".material-learning-heading:visible").count(),
            0,
            "home doesn't expose retained preparation",
          );
          await capture("home-with-retained-draft");
        }
      }
      // Browser traversal keeps the same scope, without an extra request or prompt.
      await page.goBack();
      await page.waitForFunction(() =>
        document
          .querySelector(".workbench-page")
          ?.dataset.page.startsWith("history:"),
      );
      await page.goForward();
      await page.waitForFunction(() =>
        document
          .querySelector(".workbench-page")
          ?.dataset.page.startsWith("today:"),
      );
      const retainedUrl = page.url();
      await page.evaluate(() => setTimeout(() => location.reload(), 0));
      await page.waitForTimeout(300);
      assert.ok(
        dialogs.includes("beforeunload"),
        "refresh warns while answers are unconfirmed",
      );
      assert.equal(page.url(), retainedUrl);
      await go("回忆练习", "practice");
      await first.waitFor();
      assert.equal(
        await first.evaluate((element) => window.retainedAnswer === element),
        true,
      );
      await capture("returned-pending-answers");
      holdSave = false;
      releaseSave();
      await page.waitForFunction(() => {
        const button = document.querySelector(".recall-grade-button");
        return button && !button.disabled;
      });
      assert.equal(
        writes.length,
        2,
        "one ordered save per dirty question, no route resend",
      );
      assert.equal(new Set(writes.map((write) => write.operationId)).size, 2);
      const sessionId = new URL(page.url()).searchParams.get("psid");
      const response = await fixture.api(
        context,
        "/api/local/v2/learning/session?sessionId=" + sessionId,
      );
      const saved = (await response.json()).session;
      assert.ok(saved.answers.some((answer) => answer.text === firstText));
      assert.ok(saved.answers.some((answer) => answer.text === secondText));
      await page.reload();
      await first.waitFor();
      assert.equal(await first.inputValue(), firstText);
      assert.equal(writes.length, 2, "confirmed reload is read-only");
      await capture("confirmed-answers");
      // Both record types expose selection; no ambiguous equal outline buttons.
      await go("练习记录", "history");
      const modes = page.getByRole("group", {
        name: "学习记录类型",
        exact: true,
      });
      assert.equal(
        await modes
          .getByRole("button", { name: "回忆与追问记录", exact: true })
          .getAttribute("aria-pressed"),
        "true",
      );
      await modes
        .getByRole("button", { name: "理解记录", exact: true })
        .click();
      await page.waitForURL(
        (url) => url.searchParams.get("hmode") === "understanding",
      );
      assert.equal(
        await modes
          .getByRole("button", { name: "理解记录", exact: true })
          .getAttribute("aria-pressed"),
        "true",
      );
      results.push({
        width,
        directQueue: true,
        repeatRouteNoEntry: true,
        directHistory: true,
        mobileSettingsCloses: width < 768,
        retainedAcross: ["tasks", "history", "today", "back", "forward"],
        orderedAnswerWrites: writes.length,
        confirmedReload: true,
      });
    } catch (error) {
      await page
        .screenshot({
          path: path.join(evidence, `failure-${width}.png`),
          fullPage: true,
        })
        .catch(() => {});
      fs.writeFileSync(
        path.join(evidence, `failure-${width}.json`),
        JSON.stringify(
          {
            url: page.url(),
            dialogs,
            notices: await page.locator(".sync-warning").allTextContents(),
          },
          null,
          2,
        ),
      );
      throw error;
    } finally {
      holdSave = false;
      releaseSave();
      await context.close();
    }
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  console.log("PASS navigation continuity", JSON.stringify(results));
} finally {
  fs.writeFileSync(
    path.join(evidence, "results.json"),
    JSON.stringify({ results, errors, external }, null, 2),
  );
  await browser.close();
  await fixture.close();
}
