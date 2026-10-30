// Built app + real isolated Worker; a genuine saved round with delayed/failed GET.
// Synthetic identity/source/answer only. No grading or generation requests.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { startNativeFixture } from "./native-fixture.mjs";
const dir =
  process.env.GUIDE_SESSION_EVIDENCE_DIR || "/tmp/unnc-guide-session-read";
fs.mkdirSync(dir, { recursive: true });
const fixture = await startNativeFixture({
  usernames: ["guide375", "guide390", "guide1280"],
  emptyAccounts: ["guide375", "guide390", "guide1280"],
  questionCount: 2,
});
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
const results = [];
try {
  for (const width of process.env.GUIDE_BASELINE ? [390] : [375, 390, 1280]) {
    const context = await browser.newContext({
        viewport: { width, height: 844 },
      }),
      page = await context.newPage();
    page.setDefaultTimeout(12000);
    const errors = [],
      posts = [];
    let hold = false,
      rejectRead = false,
      release;
    let gate = Promise.resolve();
    await context.route("**/*", async (route) => {
      const request = route.request(),
        url = new URL(request.url());
      assert.equal(url.origin, fixture.url);
      if (request.method() === "POST") posts.push(url.pathname);
      if (url.pathname === "/api/local/v2/learning/session" && hold) {
        await gate;
        if (rejectRead)
          return route.fulfill({
            status: 503,
            contentType: "application/json",
            body: JSON.stringify({
              contractVersion: "unnc-stage2-v1",
              error: { code: "UNAVAILABLE", retryable: true },
            }),
          });
      }
      return route.continue();
    });
    page.on("pageerror", (e) => errors.push(e.message));
    const shot = async (name) =>
      page.screenshot({
        path: path.join(dir, `${name}-${width}.png`),
        fullPage: true,
      });
    try {
      await fixture.login(page, `guide${width}`);
      const source = await fixture.seedLearning(context);
      const editor = await fixture.openLearning(page, source);
      await editor
        .getByRole("textbox", { name: "第 1 题作答", exact: true })
        .fill("SYNTHETIC_GUIDE_SAVED_ANSWER");
      await editor.getByText("作答已自动保存并确认", { exact: true }).waitFor();
      const sid = new URL(page.url()).searchParams.get("psid");
      const guide = page.locator(".first-practice-guide");
      hold = true;
      rejectRead = true;
      gate = new Promise((resolve) => (release = resolve));
      await page.reload();
      await guide.waitFor();
      // Observe the settled first frame while the actual session GET is held.
      await page.waitForTimeout(150);
      await shot("01-held-session");
      fs.writeFileSync(
        path.join(dir, `held-${width}.json`),
        JSON.stringify(
          {
            heading: await guide.locator("h2").innerText(),
            step: await guide.getAttribute("data-guide-step"),
            url: page.url(),
          },
          null,
          2,
        ),
      );
      await guide
        .getByRole("heading", { name: "正在读取本轮练习", exact: true })
        .waitFor();
      assert.equal(
        await guide
          .getByRole("button", { name: "正在读取…", exact: true })
          .isDisabled(),
        true,
      );
      release();
      await guide
        .getByRole("heading", { name: "本轮练习暂未读到", exact: true })
        .waitFor();
      const retry = page.locator('[data-first-practice="session-read-retry"]');
      await retry.waitFor();
      await shot("02-failed-session");
      await guide
        .getByRole("button", { name: "定位当前操作", exact: true })
        .click();
      await page.waitForFunction(
        () =>
          document.querySelector(
            '[data-first-practice="session-read-retry"]',
          ) === document.activeElement,
      );
      assert.equal(
        await retry.evaluate((el) => el === document.activeElement),
        true,
      );
      await guide
        .getByRole("button", { name: "暂停引导", exact: true })
        .click();
      rejectRead = false;
      hold = false;
      await retry.click();
      await editor
        .getByRole("textbox", { name: "第 1 题作答", exact: true })
        .waitFor();
      assert.equal(
        await editor
          .getByRole("textbox", { name: "第 1 题作答", exact: true })
          .inputValue(),
        "SYNTHETIC_GUIDE_SAVED_ANSWER",
      );
      await page
        .getByRole("button", { name: "恢复本轮引导", exact: true })
        .click();
      await guide
        .getByRole("heading", { name: "完成作答并确认保存", exact: true })
        .waitFor();
      assert.match(await guide.innerText(), /已确认保存 1\/2 题/);
      await shot("03-recovered-session");
      assert.equal(posts.filter((p) => p.endsWith("/learning/open")).length, 1);
      assert.equal(
        posts.filter((p) => p.endsWith("/learning/answer")).length,
        1,
      );
      assert.equal(
        posts.filter((p) => p.endsWith("/learning/grade")).length,
        0,
      );
      assert.equal(
        posts.filter((p) => p.endsWith("/materials/regenerate-questions"))
          .length,
        0,
      );
      assert.deepEqual(errors, []);
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        ),
        false,
      );
      results.push({
        width,
        sid,
        loadingNotCompleted: true,
        failedReadHasRetry: true,
        pausedBusinessRecovery: true,
        posts,
      });
    } finally {
      hold = false;
      release?.();
      await context.close();
    }
  }
  console.log("PASS guide session read consistency", JSON.stringify(results));
  fs.writeFileSync(
    path.join(dir, "results.json"),
    JSON.stringify(results, null, 2),
  );
} finally {
  await browser.close();
  await fixture.close();
}
