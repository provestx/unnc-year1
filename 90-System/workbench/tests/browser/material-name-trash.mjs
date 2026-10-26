import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { createHash, randomUUID } from "node:crypto";
test("unknown rename in trash locks restore, selection, refresh and pagination until same-op recovery", async () => {
  const app = path.resolve(import.meta.dirname, "../.."),
    temp = fs.mkdtempSync("/tmp/trash-name-review-"),
    require = createRequire(app + "/package.json");
  const { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  );
  const { chromium } = require("playwright");
  const owner = "99999999-9999-4999-8999-999999999999",
    id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    receiptId = "77777777-7777-4777-8777-777777777777",
    revision = "11111111-1111-4111-8111-111111111111";
  let restoreRejected = false;
  let restored = false,
    failed = false,
    displayName = "Original.pdf",
    nameReceipt = null;
  const extraIds = Array.from({ length: 10 }, () => randomUUID());
  const calls = [];
  const sorted = (v) =>
    JSON.stringify(v, (_k, x) =>
      x && typeof x === "object" && !Array.isArray(x)
        ? Object.fromEntries(
            Object.keys(x)
              .sort()
              .map((k) => [k, x[k]]),
          )
        : x,
    );
  const view = () => ({
    materialVersionId: id,
    displayName,
    revision,
    state: restored ? "active" : "withdrawn",
    receiptIds: [receiptId],
    withdrawnAt: restored ? null : "2026-10-25T00:00:00.000Z",
    retentionUntil: restored ? null : "2026-11-24T00:00:00.000Z",
    canRestore: !restored,
    permanentCleanupRequiresConfirmation: true,
    affectedQuestionCount: 2,
  });
  fs.writeFileSync(
    temp + "/entry.tsx",
    `import {createRoot} from 'react-dom/client';import {MaterialLifecyclePanel} from '${app}/app/materials/MaterialLifecyclePanel.tsx';window.protections=[];const principal={kind:'account',accountId:'${owner}',dataOwner:'${owner}',username:'provest',role:'user',capabilities:['own:uploads:write','own:learning:read','own:learning:write'],grantRevision:'one'};createRoot(document.getElementById('root')).render(<MaterialLifecyclePanel principal={principal} csrfToken="synthetic" onChange={()=>{}} onProtectionChange={(active,contents)=>window.protections.push({active,contents})} onReconciled={()=>{}} onBeforeWithdraw={async()=>true}/>);`,
  );
  await build({
    entryPoints: [temp + "/entry.tsx"],
    outfile: temp + "/harness.js",
    bundle: true,
    platform: "browser",
    format: "iife",
    jsx: "automatic",
    nodePaths: [app + "/node_modules"],
    tsconfig: app + "/tsconfig.json",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, "http://local.invalid");
    const json = (v, s = 200) => {
      res.writeHead(s, { "Content-Type": "application/json" });
      res.end(JSON.stringify(v));
    };
    if (u.pathname === "/harness.js") {
      res.writeHead(200, { "Content-Type": "application/javascript" });
      return res.end(fs.readFileSync(temp + "/harness.js"));
    }
    if (!u.pathname.startsWith("/api/"))
      return res.end(
        '<!doctype html><meta charset="utf-8"><div id="root"></div><script src="/harness.js"></script>',
      );
    let raw = "";
    for await (const b of req) raw += b;
    const body = raw ? JSON.parse(raw) : null;
    calls.push({ path: u.pathname, method: req.method, body });
    const contractVersion = "unnc-stage2-v1";
    if (u.pathname.endsWith("/trash"))
      return json({
        contractVersion,
        materials: [
          ...(!restored ? [view()] : []),
          ...extraIds.map((materialVersionId, index) => ({
            ...view(),
            materialVersionId,
            displayName: "Extra " + index,
          })),
        ],
      });
    if (u.pathname.endsWith("/lifecycle"))
      return json({ contractVersion, lifecycle: view() });
    if (u.pathname.endsWith("/name")) {
      if (req.method === "GET")
        return json({
          materialVersionId: id,
          displayName,
          originalFilename: "Original.pdf",
          revision: nameReceipt?.material.revision ?? null,
        });
      const { contractVersion: _, ...input } = body;
      void _;
      if (!nameReceipt) {
        displayName = input.displayName;
        nameReceipt = {
          operationId: input.operationId,
          requestHash: createHash("sha256")
            .update(sorted({ ownerId: owner, input }))
            .digest("hex"),
          material: {
            materialVersionId: id,
            displayName,
            originalFilename: "Original.pdf",
            revision: randomUUID(),
          },
        };
      }
      if (!failed) {
        failed = true;
        return json({}, 502);
      }
      return json(nameReceipt);
    }
    if (u.pathname.endsWith("/restore")) {
      if (!restoreRejected) {
        restoreRejected = true;
        return json(
          {
            contractVersion,
            error: {
              code: "REVISION_CONFLICT",
              retryable: false,
              requestId: randomUUID(),
            },
          },
          409,
        );
      }
      restored = true;
      const { contractVersion: _, ...input } = body;
      void _;
      return json({
        contractVersion,
        operationId: input.operationId,
        action: "restore",
        requestHash: createHash("sha256")
          .update(sorted({ ownerId: owner, action: "restore", input }))
          .digest("hex"),
        material: view(),
      });
    }
    return json({}, 404);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const origin = "http://127.0.0.1:" + server.address().port;
  const browser = await chromium.launch({
    executablePath: "/usr/bin/chromium",
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  try {
    await page.goto(origin);
    const restore = page
      .getByRole("button", { name: "恢复到本人资料", exact: true })
      .first();
    await restore.waitFor();
    await page.getByRole("checkbox", { name: "选择Original.pdf" }).check();
    await page
      .getByRole("button", { name: "编辑资料名称", exact: true })
      .first()
      .click();
    await page
      .getByLabel("资料显示名称", { exact: true })
      .fill("Uncertain new name");
    await page.getByRole("button", { name: "保存名称", exact: true }).click();
    await page
      .getByRole("alert")
      .filter({ hasText: "保存结果尚未核对" })
      .waitFor();
    assert.equal(await restore.isDisabled(), true);
    assert.equal(
      await page
        .getByRole("button", { name: "下一页", exact: true })
        .isDisabled(),
      true,
    );
    assert.equal(
      await page
        .getByRole("button", { name: "刷新本人回收站", exact: true })
        .isDisabled(),
      true,
    );
    assert.equal(
      await page.getByRole("button", { name: /批量恢复/ }).isDisabled(),
      true,
    );
    await page
      .getByRole("button", { name: "核对并重试本次保存", exact: true })
      .click();
    await page.getByText("Uncertain new name ·", { exact: false }).waitFor();
    assert.equal(await restore.isEnabled(), true);
    const saves = calls.filter(
      (call) => call.path.endsWith("/name") && call.method === "POST",
    );
    assert.equal(saves.length, 2);
    assert.deepEqual(saves[0].body, saves[1].body);
    await restore.click();
    await page
      .getByRole("button", { name: "核对冲突材料最新状态", exact: true })
      .click();
    await page.getByText("Uncertain new name ·", { exact: false }).waitFor();
    assert.equal(
      await page.getByText("已撤回材料 1", { exact: false }).count(),
      0,
    );
    await restore.click();
    await page.waitForFunction(
      () => !document.body.textContent.includes("Uncertain new name ·"),
    );
    assert.equal(
      calls.filter((call) => call.path.endsWith("/restore")).length,
      2,
    );
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await new Promise((r) => server.close(r));
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
