// Actual built page → guide → workspace → upload form. Synthetic accounts/files.
// The upload is deliberately rejected locally before reaching the real service.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { screenshotPng } from "../fixtures/stage2-dataset.mjs";
import { startNativeFixture } from "./native-fixture.mjs";
const dir =
  process.env.TUTORIAL_ROOT_EVIDENCE_DIR || "/tmp/unnc-tutorial-upload-root";
fs.mkdirSync(dir, { recursive: true });
const names = ["tutorial375", "tutorial390", "tutorial1280"];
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
      uploads = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await context.route("**/api/local/v2/intake/upload", async (route) => {
      const body = route.request().postDataBuffer().toString("utf8");
      uploads.push(body.match(/name="generateExercises"\r\n\r\n([^\r]+)/)?.[1]);
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: '{"contractVersion":"unnc-stage2-v1","error":{"code":"UNAVAILABLE","retryable":true}}',
      });
    });
    await fixture.login(page, names[index]);
    const source = await fixture.seedLearning(context);
    for (const route of ["/sync", "/tasks", "/history"]) {
      await page.goto(fixture.url + route);
      await page.locator(".workbench-page").waitFor();
      if (route === "/sync") {
        await page.locator(".account-status-view").waitFor();
        assert.equal(
          await page
            .getByRole("button", { name: "进入回忆练习", exact: true })
            .isEnabled(),
          true,
        );
      }
      assert.doesNotMatch(
        await page.locator("body").innerText(),
        /北京时间|资料读取于|额度读取于|任务已读取：/,
      );
    }
    await page.goto(
      fixture.url +
        "/courses?course=" +
        source.confirmationInput.classification.courseId,
    );
    await page.locator(".selected-course-title").waitFor();
    const guide = page.locator(".first-practice-guide");
    await guide
      .getByRole("button", { name: "暂停引导", exact: true })
      .waitFor();
    const open = async () => {
      await page
        .locator('[data-first-practice="upload"]:visible')
        .first()
        .click();
      await page.locator("dialog.practice-upload-card[open]").waitFor();
    };
    const close = async () => {
      await page
        .getByRole("button", { name: "关闭上传卡片", exact: true })
        .click();
      await page
        .locator("dialog.practice-upload-card[open]")
        .waitFor({ state: "hidden" });
    };
    const choice = page.getByRole("checkbox", {
      name: /识别扫描页文字与整理资料/,
    });
    await open();
    await page.locator('.first-practice-guide[data-guide-step="3"]').waitFor();
    assert.equal(
      await choice.isChecked(),
      false,
      "a second file does not inherit first-upload recognition",
    );
    assert.equal(await choice.isEnabled(), true);
    await choice.check();
    await choice.uncheck();
    await page.locator('dialog[open] input[type="file"]').setInputFiles({
      name: "synthetic-tutorial-long-filename.png",
      mimeType: "image/png",
      buffer: Buffer.from(screenshotPng()),
    });
    await close();
    await open();
    assert.equal(
      await page
        .locator('dialog[open] input[type="file"]')
        .evaluate((element) => element.files[0]?.name),
      "synthetic-tutorial-long-filename.png",
    );
    await close();
    await guide.getByRole("button", { name: "暂停引导", exact: true }).click();
    await open();
    assert.equal(await choice.isEnabled(), true);
    assert.equal(
      await choice.isChecked(),
      false,
      "previous choice survives closing and pausing",
    );
    await close();
    await page
      .getByRole("button", { name: "恢复本轮引导", exact: true })
      .click();
    await open();
    assert.equal(
      await choice.isChecked(),
      false,
      "resuming must not override the selected file",
    );
    assert.equal(await choice.isEnabled(), true);
    await choice.check();
    await page.screenshot({
      path: path.join(dir, `active-upload-${width}.png`),
      animations: "disabled",
    });
    await page.locator("dialog[open] [data-guide-upload-submit]").click();
    await page
      .locator("dialog.practice-upload-card[open]")
      .waitFor({ state: "detached" });
    const queue = page.getByRole("button", {
      name: "查看处理进度",
      exact: true,
    });
    await queue.waitFor();
    assert.equal(await queue.isEnabled(), true);
    assert.equal(
      await page
        .locator('[data-first-practice="upload"]:visible')
        .first()
        .isEnabled(),
      true,
    );
    await queue.click();
    await page.waitForURL((url) => url.pathname === "/processing");
    await page.locator("[data-guide-local-upload]").waitFor();
    assert.deepEqual(
      uploads,
      ["true"],
      "the actual root-wired new upload sends generateExercises=true once",
    );
    assert.doesNotMatch(
      await page.locator("body").innerText(),
      /北京时间|资料读取于|额度读取于/,
    );
    assert.deepEqual(errors, []);
    results.push({
      width,
      secondUploadEditable: true,
      pauseRestoresOrdinaryPreference: true,
      fileSurvivesClose: true,
      rootPayloadTrue: true,
      bothNextActionsEnabled: true,
      queueReachable: true,
      readTimestampLabelsAbsent: true,
    });
    await context.close();
  }
  fs.writeFileSync(
    path.join(dir, "results.json"),
    JSON.stringify(results, null, 2),
  );
  console.log("PASS tutorial root upload", JSON.stringify(results));
} finally {
  await browser.close();
  await fixture.close();
}
