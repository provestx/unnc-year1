// Actual React workspace + public handler + A/B + isolated Miniflare D1.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { chromium } from "/tmp/unnc-badge-review-62add53/90-System/workbench/node_modules/playwright/index.mjs";
import { startStage2Preview } from "/tmp/unnc-badge-review-62add53/90-System/workbench/scripts/stage2-preview.mjs";
import { textPdf } from "/tmp/unnc-badge-review-62add53/90-System/workbench/tests/fixtures/stage2-dataset.mjs";
const executablePath =
  process.env.CHROMIUM_EXECUTABLE ??
  process.env.CHROMIUM_EXECUTABLE_PATH ??
  (fs.existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined);

test("browser uploads a real PDF, receives queued draft, edits and confirms exactly once, sees gold contributor, then switches isolated owner", async (t) => {
  const preview = await startStage2Preview();
  t.after(() => preview.close());
  const browser = await chromium.launch({
    headless: true,
    executablePath,
    args: ["--no-sandbox"],
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];

  // Temporary diagnostic only: genuine metadata is delayed, not changed.
  let releaseMetadata, metadataArrived, metadataFinished;
  const metadataGate=new Promise(resolve=>{releaseMetadata=resolve;});
  const metadataReady=new Promise(resolve=>{metadataArrived=resolve;});
  const metadataDone=new Promise(resolve=>{metadataFinished=resolve;});
  let heldMetadata=false;
  await page.route("**/api/local/v2/materials/preview?*",async route=>{
    if(heldMetadata)return route.continue();heldMetadata=true;
    try{const response=await route.fetch();assert.equal(response.status(),200);
      const value=await response.json();assert.equal(value.contractVersion,"unnc-stage2-v1");assert.ok(value.personalOriginal);
      console.log("BADGE_METADATA_HELD "+JSON.stringify({at:new Date().toISOString(),status:response.status(),descriptorPresent:true}));
      metadataArrived();await metadataGate;await route.fulfill({response});
    }finally{metadataFinished();}
  });
  t.after(()=>{releaseMetadata();});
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
  await page
    .getByLabel("待办标题", { exact: true })
    .fill("Browser edited synthetic task");
  await page
    .getByRole("button", { name: "确认保存资料与所选待办", exact: true })
    .click();
  await page
    .getByRole("heading", { name: "入库已确认", exact: true })
    .waitFor();
  await page
    .locator(".stage2-receipt")
    .getByText("Browser edited synthetic task", { exact: true })
    .waitFor();
  const badge = page.locator(".material-preview-toolbar .contributor-badge");
  await badge.waitFor();
  assert.match(await badge.innerText(), /Alice_Demo/);

  await metadataReady;
  const oldBadge=await badge.elementHandle();assert.ok(oldBadge);
  console.log("BADGE_BEFORE_RELEASE "+JSON.stringify(await oldBadge.evaluate(el=>({connected:el.isConnected,backgroundColor:getComputedStyle(el).backgroundColor,rects:el.getClientRects().length}))));
  releaseMetadata();await metadataDone;
  await page.waitForFunction(el=>!el.isConnected,oldBadge);
  const oldState=await oldBadge.evaluate(el=>({connected:el.isConnected,backgroundColor:getComputedStyle(el).backgroundColor,rects:el.getClientRects().length}));
  const currentState=await badge.evaluate(el=>({connected:el.isConnected,backgroundColor:getComputedStyle(el).backgroundColor,rects:el.getClientRects().length}));
  console.log("BADGE_AFTER_REMOUNT "+JSON.stringify({at:new Date().toISOString(),oldState,currentState}));
  assert.equal(oldState.connected,false,"Metadata-key replacement detaches the old badge");
  assert.equal(oldState.backgroundColor,"","Detached old badge reproduces the exact empty CI style value");
  assert.equal(currentState.connected,true);
  assert.equal(currentState.backgroundColor,"rgb(255, 243, 206)");
  assert.equal(
    await badge.evaluate((el) => getComputedStyle(el).backgroundColor),
    "rgb(255, 243, 206)",
  );
  assert.equal(
    await page
      .getByRole("button", { name: "净副本尚未验证", exact: true })
      .isDisabled(),
    true,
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
