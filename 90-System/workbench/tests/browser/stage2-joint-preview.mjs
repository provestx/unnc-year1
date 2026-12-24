// Actual React workspace + public handler + A/B + isolated Miniflare D1.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { chromium } from "playwright";
import { startStage2Preview } from "../../scripts/stage2-preview.mjs";
import { textPdf } from "../fixtures/stage2-dataset.mjs";
const executablePath =
  process.env.CHROMIUM_EXECUTABLE ??
  process.env.CHROMIUM_EXECUTABLE_PATH ??
  (fs.existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined);

test("browser uploads a real PDF, receives queued draft, edits and confirms exactly once, shows only personal material actions, then switches isolated owner", async (t) => {
  const preview = await startStage2Preview({ requestDrivenIntake: true });
  t.after(() => preview.close());
  const browser = await chromium.launch({
    headless: true,
    executablePath,
    args: ["--no-sandbox"],
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  // Hold the genuine descriptor response so the private preview reset occurs
  // between two badge observations; do not substitute a fixture descriptor.
  let releaseMetadata, metadataArrived, metadataFailed, metadataFinished;
  const metadataGate = new Promise((resolve) => {
    releaseMetadata = resolve;
  });
  const metadataReady = new Promise((resolve, reject) => {
    metadataArrived = resolve;
    metadataFailed = reject;
  });
  const metadataDone = new Promise((resolve) => {
    metadataFinished = resolve;
  });
  const metadataRequest = page.waitForRequest((request) =>
    request.url().includes("/api/local/v2/materials/preview?"),
  );
  // Observe rejections during earlier UI waits while still awaiting the
  // original promises below, so their failures are never converted to success.
  void metadataRequest.catch(() => {});
  void metadataReady.catch(() => {});
  let heldMetadata = false;
  await page.route("**/api/local/v2/materials/preview?*", async (route) => {
    if (heldMetadata) return route.continue();
    heldMetadata = true;
    try {
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      const value = await response.json();
      assert.equal(value.contractVersion, "unnc-stage2-v1");
      assert.ok(value.personalOriginal);
      metadataArrived();
      await metadataGate;
      await route.fulfill({ response });
    } catch (error) {
      metadataFailed(error);
      await route.abort();
    } finally {
      metadataFinished();
    }
  });
  t.after(() => releaseMetadata());
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(preview.origin);
  await page.getByRole("heading", { name: "隔离预览 · Alice_Demo" }).waitFor();
  await page.locator("input[type=file]").setInputFiles({
    name: "synthetic.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(textPdf()),
  });
  await page.getByRole("button", { name: "上传并读取", exact: true }).click();
  await page
    .getByRole("heading", { name: "核对整理草稿" })
    .waitFor({ timeout: 20000 });
  await page.getByRole("checkbox", { name: "保存待办 1" }).check();
  await page
    .getByLabel("待办标题", { exact: true })
    .fill("Browser edited synthetic task");
  await page
    .getByRole("button", { name: "确认归档并添加 1 项待办", exact: true })
    .click();
  await page
    .getByRole("heading", { name: "入库已确认", exact: true })
    .waitFor();
  await page
    .locator(".stage2-receipt")
    .getByText("Browser edited synthetic task", { exact: true })
    .waitFor();
  const badge = page.locator(".material-preview-toolbar .contributor-badge");
  assert.equal(await badge.count(), 0);
  await metadataRequest;
  await metadataReady;
  releaseMetadata();
  await metadataDone;
  await page.getByRole("link", { name: "我的私人原件", exact: true }).waitFor();
  assert.equal(await badge.count(), 0);
  assert.equal(
    await page
      .getByRole("button", { name: "净副本尚未验证", exact: true })
      .count(),
    0,
  );
  await page.screenshot({
    path: "/tmp/unnc-stage2-joint-preview.png",
    fullPage: true,
  });
  assert.equal(
    (
      await preview.fixture.DB.prepare(
        "SELECT count(*) n FROM account_task_content",
      ).first()
    ).n,
    1,
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(preview.failures, []);
  await page.getByRole("link", { name: "合成账号 Bob", exact: true }).click();
  await page.getByRole("heading", { name: "隔离预览 · Bob_Demo" }).waitFor();
  assert.equal(
    await page
      .getByText("Browser edited synthetic task", { exact: true })
      .count(),
    0,
  );
  const own = await page.evaluate(
    async () => await (await fetch("/api/local/data")).json(),
  );
  assert.equal(own.tasks.length, 0);
});

test("disabled preview explains model availability without presenting a synthetic model result", async (t) => {
  const preview = await startStage2Preview({
    runtime: "SQLite",
    mode: "disabled",
  });
  t.after(() => preview.close());
  const browser = await chromium.launch({
    headless: true,
    executablePath,
    args: ["--no-sandbox"],
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(preview.origin);
  await page.getByText("AI 草稿服务尚未启用。", { exact: false }).waitFor();
  await page.locator("input[type=file]").setInputFiles({
    name: "synthetic.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(textPdf()),
  });
  await page.getByRole("button", { name: "上传并读取", exact: true }).click();
  await page
    .getByRole("heading", { name: "人工确认资料分类" })
    .waitFor({ timeout: 20000 });
  assert.equal(
    await page.getByRole("heading", { name: "核对整理草稿" }).count(),
    0,
  );
  assert.deepEqual(preview.failures, []);
});
