// Actual React + strict lifecycle client, loopback HTTP fixtures only.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import { createHash, randomUUID } from "node:crypto";
import { chromium } from "playwright";
import { stage4Fixture, ALICE } from "../fixtures/stage4-runtime-fixture.mjs";

const app = path.resolve(import.meta.dirname, "../..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "material-batch-"));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const owner = "11111111-1111-4111-8111-111111111111";
const version = "unnc-stage2-v1";
const scenarios = new Map();
let browser, server, origin;
const sorted = (value) =>
  JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, item[key]]),
        )
      : item,
  );
const active = (id) => ({
  materialVersionId: id,
  revision: null,
  state: "active",
  receiptIds: [randomUUID()],
  withdrawnAt: null,
  retentionUntil: null,
  canRestore: false,
  permanentCleanupRequiresConfirmation: true,
  affectedQuestionCount: 2,
});
const toTrash = (view) => ({
  ...view,
  revision: randomUUID(),
  state: "withdrawn",
  withdrawnAt: "2026-10-25T00:00:00.000Z",
  retentionUntil: "2026-11-24T00:00:00.000Z",
  canRestore: true,
});
function json(response, body, status = 200) {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(body));
}
before(async () => {
  fs.writeFileSync(
    path.join(temp, "entry.tsx"),
    `
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { MaterialBatchList } from ${JSON.stringify(path.join(app, "app/materials/MaterialBatchList.tsx"))};
import { MaterialLifecyclePanel } from ${JSON.stringify(path.join(app, "app/materials/MaterialLifecyclePanel.tsx"))};
const original = await (await fetch('/fixture')).json();
window.protections = []; window.completed = []; window.readbacks = [];
function Harness() {
 const [items, setItems] = useState(original.rows);
 const [page, setPage] = useState(1);
 const [filter, setFilter] = useState('all');
 const [locked, setLocked] = useState(false);
 const [listError, setListError] = useState(false);
 window.listError = (value = true) => setListError(value);
 const visible = items.filter(row => filter === 'all' || row.group === filter);
 const pageCount = Math.max(1, Math.ceil(visible.length / 10));
 const currentPage = Math.min(page, pageCount);
 const rows = visible.slice((currentPage - 1) * 10, currentPage * 10);
 window.setScope = (value) => setFilter(value);
 window.removeFirst = () => setItems(list => list.slice(1));
 if (original.single) return <main><MaterialLifecyclePanel
   compact principal={{kind:'account',accountId:"${owner}",dataOwner:"${owner}",grantRevision:'one',capabilities:['own:uploads:write']}}
   csrfToken="synthetic" materialVersionId={items[0].materialVersionId} materialName={items[0].name}
   onProtectionChange={()=>{}} onBeforeWithdraw={async()=>true} onChange={change=>window.completed.push(change)}
   onReconciled={view=>window.readbacks.push(view)} getWithdrawWarning={()=>"有未保存的练习。"}
 /></main>;
 return <main>
 <label>课程范围<select aria-label="课程范围" disabled={locked} value={filter} onChange={e => {setFilter(e.target.value);setPage(1)}}><option value="all">全部</option><option value="B">课程B</option></select></label>
 <p>共 {visible.length} 份</p>
 <MaterialBatchList accountId=${JSON.stringify(owner)} csrfToken="synthetic" action={original.action} rows={rows}
  selectionScope={filter} selectionRows={visible} disabled={listError} onLockChange={setLocked}
  onProtectionChange={(active, contents) => window.protections.push({active, contents})}
  onBeforeWithdraw={async () => { window.beforeCalls=(window.beforeCalls||0)+1; return !original.cancelBefore; }}
  getWithdrawWarning={() => '未保存作答仍留在本页。'}
  onReconciled={view => window.readbacks.push(view)}
  onResult={result => {window.completed.push(result);setItems(list => list.filter(row => row.materialVersionId !== result.lifecycle.materialVersionId))}}>
  {(row, busy) => <button disabled={busy} onClick={() => window.opened=row.name}>{row.name}</button>}
 </MaterialBatchList>
 <nav><button disabled={locked || currentPage<=1} onClick={() => setPage(page-1)}>上一页</button><span>第 {currentPage} 页</span><button disabled={locked || currentPage>=pageCount} onClick={() => setPage(page+1)}>下一页</button></nav>
 <textarea aria-label="未保存作答" defaultValue="PRIVATE_DRAFT" />
 </main>;
}
createRoot(document.getElementById('root')).render(<Harness/>);
`,
  );
  await build({
    entryPoints: [path.join(temp, "entry.tsx")],
    outfile: path.join(temp, "harness.js"),
    bundle: true,
    platform: "browser",
    format: "esm",
    jsx: "automatic",
    nodePaths: [path.join(app, "node_modules")],
    define: { "process.env.NODE_ENV": '"production"' },
  });
  server = http.createServer(async (request, response) => {
    const url = new URL(request.url, "http://local.invalid");
    if (url.pathname === "/harness.js" || url.pathname === "/harness.css") {
      response.writeHead(200, {
        "Content-Type": url.pathname.endsWith("css")
          ? "text/css"
          : "text/javascript",
      });
      response.end(fs.readFileSync(path.join(temp, url.pathname.slice(1))));
      return;
    }
    const key =
      new URL(
        request.headers.referer || request.url,
        "http://local.invalid",
      ).searchParams.get("case") || url.searchParams.get("case");
    const fixture = scenarios.get(key);
    if (!fixture) {
      response.writeHead(200, { "Content-Type": "text/html" });
      response.end("<p>Other page</p>");
      return;
    }
    if (url.pathname === "/fixture")
      return json(response, {
        rows: fixture.rows.filter(
          (row) =>
            fixture.views.get(row.materialVersionId).state ===
            (fixture.action === "withdraw" ? "active" : "withdrawn"),
        ),
        action: fixture.action,
        single: fixture.single,
        cancelBefore: fixture.cancelBefore,
      });
    if (url.pathname.startsWith("/api/")) {
      let body = "";
      for await (const chunk of request) body += chunk;
      const input = body ? JSON.parse(body) : null;
      fixture.calls.push({ path: url.pathname, input, query: url.search });
      if (fixture.runtime) {
        const remote = await fixture.runtime.call(
          ALICE,
          url.pathname.replace("/api/local/v2", "") + url.search,
          input ? { method: "POST", input } : undefined,
        );
        const value = await remote.json();
        if (value.lifecycle)
          fixture.views.set(value.lifecycle.materialVersionId, value.lifecycle);
        return json(response, value, remote.status);
      }

      if (url.pathname.endsWith("/lifecycle")) {
        const view = fixture.views.get(
          url.searchParams.get("materialVersionId"),
        );
        if (fixture.failRead === view.materialVersionId)
          return json(response, {}, 503);
        return json(response, { contractVersion: version, lifecycle: view });
      }
      assert.ok(
        url.pathname.endsWith("/withdraw") || url.pathname.endsWith("/restore"),
      );
      assert.equal(request.headers["x-workbench-csrf"], "synthetic");
      if (fixture.delay)
        await new Promise((resolve) => setTimeout(resolve, fixture.delay));
      if (fixture.conflict === input.materialVersionId)
        return json(
          response,
          {
            contractVersion: version,
            error: {
              code: "REVISION_CONFLICT",
              retryable: false,
              requestId: randomUUID(),
            },
          },
          409,
        );
      let receipt = fixture.receipts.get(input.operationId);
      if (!receipt) {
        const current = fixture.views.get(input.materialVersionId);
        assert.equal(input.expectedRevision, current.revision);
        const view =
          fixture.action === "withdraw"
            ? toTrash(current)
            : { ...active(input.materialVersionId), revision: randomUUID() };
        fixture.views.set(input.materialVersionId, view);
        const { contractVersion, ...payload } = input;
        void contractVersion;
        receipt = {
          contractVersion: version,
          operationId: input.operationId,
          requestHash: createHash("sha256")
            .update(
              sorted({
                ownerId: owner,
                action: fixture.action,
                input: payload,
              }),
            )
            .digest("hex"),
          action: fixture.action,
          material: view,
        };
        fixture.receipts.set(input.operationId, receipt);
      }
      if (fixture.loseReply === input.materialVersionId) {
        fixture.loseReply = null;
        // Return an invalid/truncated reply after commit; avoids Chromium
        // transparently retrying a closed keep-alive socket inside fetch.
        return json(response, { unverified: true }, 502);
      }
      return json(response, receipt);
    }
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end(
      '<html><head><link rel="stylesheet" href="/harness.css"></head><body><div id="root"></div><script type="module" src="/harness.js"></script></body></html>',
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
});
after(async () => {
  await browser?.close();
  await new Promise((resolve) => server?.close(resolve));
  fs.rmSync(temp, { recursive: true, force: true });
});
async function expandBatch(page) {
  const panel = page.locator("details.material-batch-management");
  await panel.waitFor();
  if (!(await panel.evaluate((element) => element.open))) {
    await panel.locator("summary").click();
  }
  await page.getByLabel(/全选已加载的/).waitFor();
}
async function open(t, options = {}) {
  const rows =
    options.rows ??
    Array.from({ length: options.count || 3 }, (_, i) => ({
      materialVersionId: randomUUID(),
      name: `资料${i + 1}`,
      group: i < 10 ? "A" : "B",
    }));
  const fixture = {
    rows,
    action: options.action || "withdraw",
    calls: [],
    receipts: new Map(),
    views: new Map(
      rows.map((row) => [row.materialVersionId, active(row.materialVersionId)]),
    ),
    ...options,
  };
  if (fixture.action === "restore")
    for (const [id, view] of fixture.views)
      fixture.views.set(id, toTrash(view));
  const key = randomUUID();
  scenarios.set(key, fixture);
  const context = await browser.newContext({
    viewport: { width: options.mobile ? 375 : 1200, height: 800 },
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await context.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin
      ? route.continue()
      : route.abort(),
  );
  page.on("dialog", (dialog) =>
    fixture.cancelConfirm ? dialog.dismiss() : dialog.accept(),
  );
  await page.goto(`${origin}/?case=${key}`);
  if (!fixture.single) {
    await expandBatch(page);
    await page.getByLabel("选择资料1", { exact: true }).waitFor();
  }
  t.after(async () => {
    assert.deepEqual(errors, []);
    await context.close();
    scenarios.delete(key);
  });
  return {
    page,
    fixture,
    posts: () => fixture.calls.filter((call) => call.input),
    selectAll: () => page.getByLabel(/全选已加载的/).check(),
    run: async (expectPreview = true) => {
      await page
        .getByRole("button", {
          name: fixture.action === "withdraw" ? "批量移入回收站" : "批量恢复",
          exact: true,
        })
        .click();
      if (fixture.action === "withdraw" && expectPreview) {
        const dialog = page.getByRole("alertdialog");
        await dialog.getByText("将被移入回收站").waitFor();
        await dialog.getByText("将保留").waitFor();
        assert.match(await dialog.innerText(), /历史练习.*只读/);
        assert.match(await dialog.innerText(), /未保存作答仍留在本页/);
        await dialog
          .getByRole("button", {
            name: fixture.cancelConfirm ? "取消" : "确认移入回收站",
            exact: true,
          })
          .click();
      }
    },
  };
}
async function until(page, fn) {
  await page.waitForFunction(fn);
}
test("single material shows the actual impact before submitting, Escape leaves it intact", async (t) => {
  const f = await open(t, { single: true, mobile: true, count: 1 });
  const remove = f.page.getByRole("button", {
    name: "移入回收站",
    exact: true,
  });
  await remove.click();
  const dialog = f.page.getByRole("alertdialog");
  await dialog.getByText("将保留").waitFor();
  const text = await dialog.innerText();
  for (const detail of [
    "资料1",
    "30 天",
    "2 道关联练习题",
    "任务和复测",
    "历史练习",
    "只读",
    "还关联其他资料的任务",
    "有未保存的练习",
  ])
    assert.ok(text.includes(detail), text);
  assert.equal(f.posts().length, 0);
  await f.page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  assert.equal(f.posts().length, 0);
  await remove.click();
  await dialog.getByRole("button", { name: "确认移入回收站" }).click();
  await until(f.page, () => window.completed.length === 1);
  assert.equal(f.posts().length, 1);
  assert.equal(
    f.posts()[0].input.materialVersionId,
    f.fixture.rows[0].materialVersionId,
  );
});
test("cross-page selection, indeterminate, filter/history/reload clear selection; mobile keyboard", async (t) => {
  const f = await open(t, { count: 12, mobile: true });
  await f.page.getByLabel("选择资料1", { exact: true }).focus();
  await f.page.keyboard.press("Space");
  assert.equal(
    await f.page.getByLabel(/全选已加载的/).evaluate((e) => e.indeterminate),
    true,
  );
  await f.selectAll();
  assert.equal(
    await f.page.getByRole("checkbox", { checked: true }).count(),
    11,
  );
  await f.page.getByRole("button", { name: "下一页", exact: true }).click();
  assert.equal(
    await f.page.getByRole("checkbox", { checked: true }).count(),
    3,
  );
  assert.match(await f.page.locator("main").innerText(), /已选 12 份/);
  await f.page.getByLabel("课程范围").selectOption("B");
  assert.equal(
    await f.page.getByRole("checkbox", { checked: true }).count(),
    0,
  );
  await f.selectAll();
  await f.page.reload();
  await expandBatch(f.page);
  assert.equal(
    await f.page.getByRole("checkbox", { checked: true }).count(),
    0,
  );
  await f.page.goto(`${origin}/?unrelated=1`);
  await f.page.goBack();
  await expandBatch(f.page);
  await f.page.getByLabel("选择资料1", { exact: true }).waitFor();
  assert.equal(
    await f.page.getByRole("checkbox", { checked: true }).count(),
    0,
  );
  assert.equal(
    await f.page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );
  assert.equal(f.posts().length, 0);
});
test("bulk withdrawal processes selected items across pages, preserves draft, counters and focus", async (t) => {
  const f = await open(t, { count: 12 });
  await f.selectAll();
  await f.page.getByLabel("选择资料1", { exact: true }).uncheck();
  await f.page.getByLabel("选择资料2", { exact: true }).uncheck();
  await f.run();
  await until(f.page, () => window.completed.length === 10);
  assert.equal(f.posts().length, 10);
  assert.equal(new Set(f.posts().map((p) => p.input.operationId)).size, 10);
  assert.equal(
    await f.page.getByLabel("未保存作答").inputValue(),
    "PRIVATE_DRAFT",
  );
  assert.match(await f.page.locator("main").innerText(), /共 2 份/);
  await until(
    f.page,
    () => document.activeElement?.getAttribute("aria-label") === "批量操作结果",
  );
  assert.equal(
    await f.page.getByRole("checkbox", { checked: true }).count(),
    0,
  );
  await f.page.reload();
  await expandBatch(f.page);
  await f.page.getByLabel("选择资料1", { exact: true }).waitFor();
  assert.equal(await f.page.getByRole("checkbox").count(), 3);
});
test("unknown impact and failed reads stay selected; successful siblings are removed", async (t) => {
  const f = await open(t);
  f.fixture.views.get(
    f.fixture.rows[0].materialVersionId,
  ).affectedQuestionCount = null;
  f.fixture.failRead = f.fixture.rows[1].materialVersionId;
  await f.selectAll();
  await f.run();
  await until(f.page, () => window.completed.length === 1);
  assert.equal(f.posts().length, 1);
  assert.equal(
    await f.page.getByRole("checkbox", { checked: true }).count(),
    3,
  );
  assert.match(
    await f.page.getByLabel("批量操作结果").innerText(),
    /题数尚未核对/,
  );
  assert.match(await f.page.getByLabel("批量操作结果").innerText(), /读取失败/);
});
test("definitive partial conflict retains only failures; explicit read never auto-mutates", async (t) => {
  const f = await open(t);
  f.fixture.conflict = f.fixture.rows[1].materialVersionId;
  await f.selectAll();
  await f.run();
  await until(f.page, () => window.completed.length === 2);
  assert.equal(f.posts().length, 3);
  assert.equal(
    await f.page.getByLabel("选择资料2", { exact: true }).isChecked(),
    true,
  );
  f.fixture.conflict = null;
  await f.run(false);
  await until(f.page, () => window.readbacks.length === 1);
  assert.equal(f.posts().length, 3);
  await f.run();
  await until(f.page, () => window.completed.length === 3);
  assert.equal(f.posts().length, 4);
});
test("lost committed reply stops remaining rows, exact operation replay and duplicate-click guard", async (t) => {
  const f = await open(t, { delay: 100 });
  f.fixture.loseReply = f.fixture.rows[1].materialVersionId;
  await f.selectAll();
  await f.page
    .getByRole("button", { name: "批量移入回收站", exact: true })
    .evaluate((button) => {
      button.click();
      button.click();
    });
  await f.page
    .getByRole("alertdialog")
    .getByRole("button", { name: "确认移入回收站" })
    .click();
  await f.page
    .getByRole("button", { name: "继续核对原批量操作", exact: true })
    .waitFor();
  assert.equal(f.posts().length, 2);
  await f.page.evaluate(() => window.listError());
  assert.equal(
    await f.page
      .getByRole("button", { name: "下一页", exact: true })
      .isDisabled(),
    true,
  );
  assert.equal(await f.page.getByLabel("课程范围").isDisabled(), true);
  assert.equal(
    await f.page.evaluate(() => window.protections.at(-1).active),
    true,
  );
  await f.page
    .getByRole("button", { name: "继续核对原批量操作", exact: true })
    .click();
  await until(f.page, () => window.completed.length === 2);
  assert.deepEqual(f.posts()[1].input, f.posts()[2].input);
  assert.equal(f.posts().length, 3);
  assert.equal(
    await f.page.getByLabel("选择资料3", { exact: true }).isChecked(),
    true,
  );
  await f.page.evaluate(() => window.listError(false));
  await f.run();
  await until(f.page, () => window.completed.length === 3);
  assert.equal(
    await f.page.evaluate(() => window.protections.at(-1).active),
    false,
  );
});
test("cancel and unsaved-content denial send no mutation; scope change during preflight sends none", async (t) => {
  const f = await open(t, { cancelConfirm: true });
  await f.selectAll();
  await f.run();
  await f.page
    .getByText("已取消，未发送请求。", { exact: false })
    .first()
    .waitFor();
  assert.equal(f.posts().length, 0);
  f.fixture.cancelConfirm = false;
  f.fixture.cancelBefore = true;
  // onBeforeWithdraw reads the immutable initial prop; open a separate denial fixture.
  const denial = await open(t, { cancelBefore: true });
  await denial.selectAll();
  await denial.run();
  await denial.page
    .getByText("未获当前内容离开确认", { exact: false })
    .first()
    .waitFor();
  assert.equal(denial.posts().length, 0);
  const scope = await open(t);
  await scope.page.route("**/materials/lifecycle?**", async (route) => {
    await scope.page.evaluate(() => window.setScope("B"));
    await route.continue();
  });
  await scope.selectAll();
  await scope.run(false);
  await until(scope.page, () => !window.protections.at(-1).active);
  assert.equal(scope.posts().length, 0);
});
test("trash uses same selection and batch restore; permanent delete unavailable; expired rows retained", async (t) => {
  const f = await open(t, { action: "restore", mobile: true });
  f.fixture.views.get(f.fixture.rows[1].materialVersionId).canRestore = false;
  await f.selectAll();
  assert.equal(
    await f.page.getByRole("button", { name: /永久删除/ }).count(),
    0,
  );
  await f.run();
  await until(f.page, () => window.completed.length === 2);
  assert.equal(f.posts().length, 2);
  assert.ok(f.posts().every((p) => p.path.endsWith("/restore")));
  assert.equal(
    await f.page.getByLabel("选择资料2", { exact: true }).isChecked(),
    true,
  );
  assert.match(
    await f.page.getByLabel("批量操作结果").innerText(),
    /当前不支持恢复/,
  );
});

test(
  "D1 browser: real per-item withdrawal/restore preserves original and saved evidence",
  { timeout: 120000 },
  async (t) => {
    const runtime = await stage4Fixture(t, { origin, emailLogin: true });
    const status = await runtime.upload(ALICE);
    const saved = await runtime.call(ALICE, "/intake/confirm", {
      method: "POST",
      input: runtime.confirmation(status),
    });
    assert.equal(saved.status, 200);
    const receipt = await saved.json();
    const row = {
      materialVersionId: receipt.materialVersionId,
      name: "资料1",
      group: "A",
    };
    const before = {};
    for (const table of [
      "material_originals",
      "private_learning_sessions",
      "private_learning_operations",
      "material_versions",
    ])
      before[table] = (
        await runtime.DB.prepare("SELECT COUNT(*) n FROM " + table).first()
      ).n;
    const f = await open(t, { runtime, rows: [row] });
    await f.selectAll();
    await f.run();
    await until(f.page, () => window.completed.length === 1);
    const withdrawn = await (
      await runtime.call(
        ALICE,
        "/materials/lifecycle?materialVersionId=" + row.materialVersionId,
      )
    ).json();
    assert.equal(withdrawn.lifecycle.state, "withdrawn");
    const restore = await open(t, { runtime, rows: [row], action: "restore" });
    await restore.selectAll();
    await restore.run();
    await until(restore.page, () => window.completed.length === 1);
    const restored = await (
      await runtime.call(
        ALICE,
        "/materials/lifecycle?materialVersionId=" + row.materialVersionId,
      )
    ).json();
    assert.equal(restored.lifecycle.state, "active");
    for (const [table, n] of Object.entries(before))
      assert.equal(
        (await runtime.DB.prepare("SELECT COUNT(*) n FROM " + table).first()).n,
        n,
        table,
      );
    assert.equal(
      (
        await runtime.DB.prepare(
          "SELECT COUNT(*) n FROM material_lifecycle_operations",
        ).first()
      ).n,
      2,
    );
  },
);
