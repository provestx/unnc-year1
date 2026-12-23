// Built course page, local Worker/D1 and synthetic account. No paid upload.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { screenshotPng } from "./fixtures/stage2-dataset.mjs";
import { startNativeFixture } from "./browser/native-fixture.mjs";

const username = "upload_layout";
const fixture = await startNativeFixture({
  usernames: [username],
  emptyAccounts: [username],
});
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  });
  const page = await browser.newPage({ reducedMotion: "reduce" });
  await fixture.login(page, username);
  const source = await fixture.seedLearning(page.context());
  const course = source.confirmationInput.classification.courseId;
  for (let n = 1; n <= 6; n++) {
    const response = await fixture.api(
      page.context(),
      "/api/local/v2/courses",
      {
        operationId: crypto.randomUUID(),
        name: "Synthetic History " + n,
        code: "HIST" + n,
        academicYear: "2026-2027",
        term: "semester_1",
      },
    );
    assert.equal(response.status(), 200);
  }
  await page.goto(fixture.url + "/courses?course=" + course);
  await page.locator(".selected-course-title").waitFor();
  await page
    .getByRole("button", { name: "暂停引导", exact: true })
    .first()
    .click();
  const dialog = page.locator("dialog.practice-upload-card[open]");
  const details = dialog.locator(".upload-entry-details");
  const summary = details.locator("summary");
  const submit = dialog.locator("[data-guide-upload-submit]");
  const filename = "synthetic-" + "lecture".repeat(14) + ".png";
  for (const [width, height] of [
    [320, 568],
    [375, 667],
    [390, 844],
    [480, 640],
    [640, 480],
    [768, 512],
    [1280, 800],
  ]) {
    await page.setViewportSize({ width, height });
    await page
      .locator('[data-first-practice="upload"]:visible')
      .first()
      .click();
    await dialog.waitFor();
    const file = dialog.locator('input[type="file"]');
    if (width === 320) {
      assert.ok(await submit.isDisabled());
      const change = dialog.getByRole("button", { name: "更换课程" });
      await change.click();
      const search = dialog.getByRole("searchbox", {
        name: "搜索课程名称或代码",
      });
      const select = dialog.getByLabel("课程", { exact: true });
      await search.fill("no results");
      await dialog.getByText(/未找到课程/).waitFor();
      assert.equal(await select.inputValue(), course);
      await dialog.getByRole("button", { name: "清空", exact: true }).click();
      await search.fill("hist3");
      const next = await select
        .locator("option")
        .filter({ hasText: "HIST3" })
        .getAttribute("value");
      await select.selectOption(next);
      await change.click();
      assert.equal(
        await select
          .locator('optgroup[label="最近选择"] option')
          .getAttribute("value"),
        next,
      );
      await select.selectOption(course);
      await file.setInputFiles({
        name: "empty.pdf",
        mimeType: "application/pdf",
        buffer: Buffer.alloc(0),
      });
      await dialog.getByRole("alert").filter({ hasText: "文件为空" }).waitFor();
      assert.ok(await submit.isDisabled());
      await file.setInputFiles({
        name: "draft.png",
        mimeType: "image/png",
        buffer: Buffer.from(screenshotPng()),
      });
      await file.setInputFiles({
        name: "invalid-replacement.pdf",
        mimeType: "application/pdf",
        buffer: Buffer.alloc(0),
      });
      assert.equal(
        await file.evaluate((input) => input.files[0]?.name),
        "draft.png",
      );
      assert.ok(await submit.isDisabled());
      await dialog.getByRole("button", { name: "继续使用原文件" }).click();
      assert.ok(await submit.isEnabled());
      await dialog.getByRole("button", { name: "移除文件" }).click();
      assert.ok(
        await file.evaluate(
          (input) =>
            input.files.length === 0 && document.activeElement === input,
        ),
      );
      assert.ok(await submit.isDisabled());
      await file.setInputFiles({
        name: filename,
        mimeType: "image/png",
        buffer: Buffer.from(screenshotPng()),
      });
    }
    await dialog
      .locator(".upload-file-meta")
      .filter({ hasText: "PNG" })
      .waitFor();
    assert.equal(
      await file.evaluate((input) => input.files[0]?.name),
      filename,
    );
    assert.ok(await submit.isEnabled());
    await summary.click();
    await details.getByText(/不要上传他人的个人信息/).waitFor();
    const unobstructed = await dialog.evaluate((card) => {
      const notice = card.querySelector(".upload-entry-details");
      const actions = card.querySelector(".intake-actions");
      for (const fraction of [0, 0.5, 1]) {
        card.scrollTop = fraction * (card.scrollHeight - card.clientHeight);
        if (
          notice.getBoundingClientRect().bottom >
          actions.getBoundingClientRect().top
        )
          return false;
      }
      return card.scrollWidth <= card.clientWidth;
    });
    assert.ok(unobstructed, "Disclosure and actions fit at " + width);
    await summary.focus();
    await page.keyboard.press("Tab");
    await page.waitForFunction(
      () => document.activeElement?.matches("[data-guide-upload-submit]"),
      null,
      { timeout: 1500 },
    );
    assert.ok(await submit.evaluate((el) => el === document.activeElement));
    await submit.click({ trial: true });
    await summary.click();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    console.log("Upload layout passed", width, height);
  }
} finally {
  await browser?.close();
  await fixture.close();
}
