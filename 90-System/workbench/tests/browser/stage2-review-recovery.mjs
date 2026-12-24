// Independent-review P1/P2 paths through real React/public API/A+B/local D1.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { startStage2Preview } from "../../scripts/stage2-preview.mjs";
import { textPdf } from "../fixtures/stage2-dataset.mjs";
import { BOB } from "../fixtures/stage2-runtime-fixture.mjs";

const launch = () =>
  chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE ?? "/usr/bin/chromium",
    headless: true,
    args: ["--no-sandbox"],
  });
test("P1/P2 browser: lost upload response retains source; authenticated API resume and mounted UI readback preserve edits, replace UUIDs and confirm once", async (t) => {
  const preview = await startStage2Preview({
    requestDrivenIntake: true,
    expectedSourceRevision:
      process.env.STAGE7_EXPECTED_SOURCE_SHA ?? process.env.GITHUB_SHA,
  });
  t.after(() => preview.close());
  const batch = preview.fixture.DB.batch.bind(preview.fixture.DB);
  let lost = false;
  preview.fixture.DB.batch = async (statements) => {
    const result = await batch(statements);
    if (!lost) {
      lost = true;
      throw Error("Synthetic committed response loss");
    }
    return result;
  };
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const confirms = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/intake/confirm"))
      confirms.push(JSON.parse(request.postData()));
  });
  await page.goto(preview.origin);
  await page.locator("input[type=file]").setInputFiles({
    name: "review.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(textPdf()),
  });
  await page.getByRole("button", { name: "上传并读取", exact: true }).click();
  await page
    .getByRole("heading", { name: "核对整理草稿" })
    .waitFor({ timeout: 20000 });
  assert.equal(lost, true);
  assert.equal(preview.fixture.objects.size, 1);
  const before = JSON.parse(
    (
      await preview.fixture.DB.prepare(
        "SELECT payload FROM material_intakes",
      ).first()
    ).payload,
  );
  const oldTask = before.status.draft.value.tasks[0].draftTaskId;
  await page.getByRole("checkbox", { name: "保存待办 1" }).check();
  await page
    .getByLabel("待办标题", { exact: true })
    .fill("Old user edit retained separately");
  await page.getByRole("button", { name: "取消处理", exact: true }).click();
  await page
    .getByRole("button", { name: "交给云端继续处理", exact: true })
    .waitFor();
  const cancelled = JSON.parse(
    (
      await preview.fixture.DB.prepare(
        "SELECT payload FROM material_intakes",
      ).first()
    ).payload,
  ).status;
  assert.equal(cancelled.state, "cancelled");
  // The current UI offers queued processing after cancellation. Exercise the
  // retained own-account resume API, then read its result into the same editor.
  await page.evaluate(async (current) => {
    const send = async (route, operationId) => {
      const response = await fetch("/api/local/v2/intake/" + route, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Workbench-CSRF": window.__csrf,
        },
        body: JSON.stringify({
          contractVersion: current.contractVersion,
          operationId,
          intakeId: current.intakeId,
          expectedRevision: current.revision,
        }),
      });
      if (response.status !== 200)
        throw new Error(
          "Synthetic resume phase " + route + " rejected: " + response.status,
        );
      current = await response.json();
    };
    await send("resume", crypto.randomUUID());
    await send("draft", crypto.randomUUID());
    if (current.modelJob?.state !== "queued")
      throw new Error("Synthetic resume model was not queued");
    await send("draft", current.modelJob.operationId);
    if (
      current.state !== "awaiting_confirmation" ||
      current.modelJob?.state !== "complete"
    )
      throw new Error("Synthetic resume did not complete");
  }, cancelled);
  await page.getByRole("button", { name: "读取最新状态", exact: true }).click();
  await page
    .getByRole("heading", { name: "核对整理草稿" })
    .waitFor({ timeout: 20000 });
  const after = JSON.parse(
    (
      await preview.fixture.DB.prepare(
        "SELECT payload FROM material_intakes",
      ).first()
    ).payload,
  );
  const newTask = after.status.draft.value.tasks[0].draftTaskId;
  assert.notEqual(newTask, oldTask);
  assert.equal(
    await page.getByLabel("待办标题", { exact: true }).inputValue(),
    "Review the source",
  );
  await page.getByText("上一轮编辑副本（只读）", { exact: true }).click();
  assert.match(
    await page.locator("details pre").innerText(),
    /Old user edit retained separately/,
  );
  await page.getByRole("checkbox", { name: "保存待办 1" }).check();
  await page
    .getByLabel("待办标题", { exact: true })
    .fill("Freshly reviewed after resume");
  await page
    .getByRole("button", { name: "确认归档并添加 1 项待办", exact: true })
    .click();
  await page
    .getByRole("heading", { name: "入库已确认", exact: true })
    .waitFor();
  assert.equal(confirms.length, 1);
  assert.equal(confirms[0].tasks[0].draftTaskId, newTask);
  assert.equal(confirms[0].draftRevision, after.status.draft.revision);
  assert.equal(
    (
      await preview.fixture.DB.prepare(
        "SELECT count(*) n FROM account_task_content",
      ).first()
    ).n,
    1,
  );
  const original = page
    .locator(".stage2-receipt")
    .getByRole("link", { name: "我的私人原件", exact: true });
  await original.waitFor();
  const originalUrl = new URL(
    await original.getAttribute("href"),
    preview.origin,
  );
  assert.equal(originalUrl.origin, preview.origin);
  assert.equal(originalUrl.pathname, "/api/local/v2/materials/original");
  assert.equal(
    originalUrl.searchParams.get("originalId"),
    after.status.receipt.originalId,
  );
  assert.equal(await original.getAttribute("data-preferred"), "true");
  const downloaded = await page.request.get(originalUrl.href);
  assert.equal(downloaded.status(), 200);
  assert.equal(downloaded.headers()["cache-control"], "private, no-store");
  assert.deepEqual(await downloaded.body(), Buffer.from(textPdf()));
  assert.deepEqual(preview.failures, []);
});

test("owner browser resolves a trusted target and assigns only the synthetic account; ordinary account has no directory", async (t) => {
  const preview = await startStage2Preview({
    ownerPreview: true,
    expectedSourceRevision:
      process.env.STAGE7_EXPECTED_SOURCE_SHA ?? process.env.GITHUB_SHA,
  });
  t.after(() => preview.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(preview.origin);
  assert.equal(
    await page
      .getByRole("heading", { name: "管理员任免", exact: true })
      .count(),
    0,
  );
  await page.getByRole("link", { name: "合成平台 owner", exact: true }).click();
  await page
    .getByRole("heading", { name: "管理员任免", exact: true })
    .waitFor();
  await page.getByLabel("完整用户名", { exact: true }).fill("bOb_DeMo");
  await page.getByRole("button", { name: "查询账号", exact: true }).click();
  await page.getByText("已核对账号：Bob_Demo", { exact: false }).waitFor();
  await page.getByLabel("任免动作", { exact: true }).selectOption("appoint");
  await page.locator(".admin-assignment-view input[type=checkbox]").check();
  const assignment = page.waitForResponse((response) => {
    const request = response.request();
    if (
      new URL(response.url()).pathname !== "/api/local/v2/admins/assign" ||
      request.method() !== "POST"
    )
      return false;
    const input = request.postDataJSON();
    return input.targetAccountId === BOB && input.administrator === true;
  });
  await page.getByRole("button", { name: "确认任免", exact: true }).click();
  const response = await assignment;
  assert.equal(response.status(), 200);
  const input = response.request().postDataJSON();
  const receipt = await response.json();
  assert.equal(receipt.operationId, input.operationId);
  assert.equal(receipt.targetAccountId, BOB);
  assert.equal(receipt.administrator, true);
  assert.equal(
    receipt.requestHash,
    await preview.fixture.api.requestHash(input),
  );
  const refreshed = await page.request.get(
    new URL("/api/local/v2/admins/target?username=bob_demo", preview.origin)
      .href,
  );
  assert.equal(refreshed.status(), 200);
  const { target } = await refreshed.json();
  assert.equal(target.accountId, BOB);
  assert.equal(target.role, "administrator");
  assert.equal(
    (
      await preview.fixture.DB.prepare(
        "SELECT count(*) n FROM account_capability_grants WHERE revoked_at IS NULL",
      ).first()
    ).n,
    2,
  );
  await page.getByRole("link", { name: "合成账号 Alice", exact: true }).click();
  await page
    .getByRole("heading", { name: "隔离预览 · Alice_Demo", exact: true })
    .waitFor();
  assert.equal(
    await page
      .getByRole("heading", { name: "管理员任免", exact: true })
      .count(),
    0,
  );
});
