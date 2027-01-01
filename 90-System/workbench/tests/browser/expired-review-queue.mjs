import { pdfjsCmapsPlugin } from "../../build/pdfjs-cmaps-plugin.mjs";
// Real React ProcessingQueue with explicit synthetic queue/status responses.
// The matching SQLite/D1 test validates that real expired review records project
// to this failed/RECLAIMED row; this browser harness never sends mutations.
import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
const app = path.resolve(import.meta.dirname, "../..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "expired-review-ui-"));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");
const id = {
  account: "11111111-1111-4111-8111-111111111111",
  course: "22222222-2222-4222-8222-222222222222",
  expired: "33333333-3333-4333-8333-333333333333",
  fresh: "44444444-4444-4444-8444-444444444444",
  receipt: "55555555-5555-4555-8555-555555555555",
  original: "66666666-6666-4666-8666-666666666666",
};
const version = "unnc-stage2-v1";
const stamp = "2026-10-28T00:00:00Z";
const status = {
  contractVersion: version,
  intakeId: id.fresh,
  revision: "review-1",
  state: "awaiting_confirmation",
  attempt: 1,
  receipt: {
    receiptId: id.receipt,
    intakeId: id.fresh,
    accountId: id.account,
    serverSha256: "d".repeat(64),
    byteLength: 32,
    originalId: id.original,
    verifiedAt: stamp,
    materialVersionId: null,
    committedAt: null,
  },
  modelJob: {
    operationId: id.original,
    state: "complete",
    revision: "review-1",
    attempt: 1,
  },
  draft: {
    revision: "draft-1",
    value: {
      schemaVersion: version,
      classification: {
        courseId: id.course,
        academicYear: "2026-2027",
        term: "semester_1",
        officialWeek: 1,
        materialType: "lecture",
        title: "Synthetic valid review",
        confidence: "medium",
        evidence: [{ page: 1, excerpt: "SYNTHETIC ONLY" }],
      },
      tasks: [],
      warnings: [],
    },
  },
  failure: null,
  retentionUntil: "2099-01-01T00:00:00Z",
};
const rows = [
  [id.expired, "Expired review.pdf", "failed", "RECLAIMED"],
  [id.fresh, "Valid review.pdf", "needs_review", null],
].map(([intakeId, filename, state, errorCode]) => ({
  intakeId,
  filename,
  courseId: id.course,
  courseName: "Synthetic course",
  uploadedAt: stamp,
  updatedAt: stamp,
  generateExercises: false,
  state,
  errorCode,
  stage: null,
  materialVersionId: null,
  reviewRequired: true,
  reviewReasons: state === "needs_review" ? ["CONFIDENCE_MEDIUM"] : [],
}));
let browser, server, origin;
const requests = [];
before(async () => {
  await build({
    plugins: [
      {
        name: "pdfjs-cmaps",
        setup(build) {
          const plugin = pdfjsCmapsPlugin();
          build.onResolve({ filter: /pdfjs-cmaps$/ }, () => ({
            path: "pdfjs-cmaps",
            namespace: "cmaps",
          }));
          build.onLoad({ filter: /.*/, namespace: "cmaps" }, () => ({
            contents: plugin.load(plugin.resolveId("./pdfjs-cmaps")),
          }));
        },
      },
    ],
    stdin: {
      contents: `import{createRoot}from'react-dom/client';import{ProcessingQueue}from'./app/intake/ProcessingQueue';const id=${JSON.stringify(id)};const principal={kind:'account',accountId:id.account,dataOwner:id.account,username:'Synthetic',role:'user',capabilities:['own:uploads:write','own:intake:confirm'],grantRevision:'one'};createRoot(document.getElementById('root')).render(<ProcessingQueue principal={principal} csrfToken="synthetic" courses={[{courseId:id.course,name:'Synthetic course',academicYear:'2026-2027',term:'semester_1',code:'SYN',aliases:[]}]} onCourses={()=>{}} onPractice={()=>{}} onArchived={()=>{}} onProtectionChange={()=>{}} onBeforeWithdraw={async()=>true} onMaterialChange={()=>{}}/>);`,
      loader: "tsx",
      resolveDir: app,
    },
    outfile: path.join(temp, "harness.js"),
    bundle: true,
    platform: "browser",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://fixture");
    requests.push({ method: req.method, path: url.pathname });
    assert.equal(
      req.method,
      "GET",
      "expiry display and opening the valid review must stay read-only",
    );
    const json = (value) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (url.pathname.endsWith("/intake/queue"))
      return json({ contractVersion: version, items: rows, nextCursor: null });
    if (url.pathname.endsWith("/intake/pending"))
      return json({ contractVersion: version, items: [], nextCursor: null });
    if (url.pathname.endsWith("/intake/status")) {
      assert.equal(url.searchParams.get("intakeId"), id.fresh);
      return json(status);
    }
    if (url.pathname === "/harness.js" || url.pathname === "/harness.css") {
      res.writeHead(200, {
        "Content-Type": url.pathname.endsWith(".js")
          ? "application/javascript"
          : "text/css",
      });
      return res.end(fs.readFileSync(temp + url.pathname));
    }
    if (url.pathname.startsWith("/api/")) {
      res.writeHead(404);
      return res.end("{}");
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(
      '<link rel="stylesheet" href="/harness.css"><div id="root"></div><script src="/harness.js"></script>',
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = "http://127.0.0.1:" + server.address().port;
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH ?? "/usr/bin/chromium",
    headless: true,
    args: ["--no-sandbox"],
  });
});
after(async () => {
  await browser?.close();
  server?.closeAllConnections();
  if (server) await new Promise((resolve) => server.close(resolve));
  fs.rmSync(temp, { recursive: true, force: true });
});
async function fixture() {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin
      ? route.continue()
      : route.abort(),
  );
  await page.goto(origin);
  await page.locator(`[data-guide-intake="${id.expired}"]`).waitFor();
  return { context, page, errors };
}
test("expired review keeps history and a reupload explanation without an archive action or running animation", async () => {
  const v = await fixture();
  try {
    const row = v.page.locator(`[data-guide-intake="${id.expired}"]`);
    assert.equal(await row.getAttribute("data-state"), "failed");
    assert.equal(
      await row.getByRole("button", { name: "查看结果", exact: true }).count(),
      0,
    );
    assert.equal(
      await row
        .getByRole("button", { name: "查看处理状态", exact: true })
        .count(),
      0,
    );
    assert.equal(await row.locator(".spin").count(), 0);
    await row
      .getByText(
        "文件已过保留期，系统已停止处理，原件可能已删除。如需继续，请重新选择文件上传。",
        { exact: true },
      )
      .waitFor();
    await row.getByText("处理详情", { exact: true }).click();
    await row.getByText("查看技术详情", { exact: true }).click();
    await row.getByText("状态代码：RECLAIMED", { exact: true }).waitFor();
    const times = await row
      .locator("time")
      .evaluateAll((nodes) => nodes.map((node) => node.dateTime));
    assert.ok(times.length && times.every((value) => value === stamp));
    assert.deepEqual(v.errors, []);
    assert.ok(requests.every((r) => r.method === "GET"));
  } finally {
    await v.context.close();
  }
});
test("an unexpired review still opens its existing draft and enables explicit confirmation", async () => {
  const v = await fixture();
  try {
    const row = v.page.locator(`[data-guide-intake="${id.fresh}"]`);
    await row.getByRole("button", { name: "查看原件", exact: true }).click();
    const dialog = v.page.getByRole("dialog", {
      name: "核对资料",
      exact: true,
    });
    await dialog
      .getByRole("button", { name: "保存到课程", exact: true })
      .waitFor();
    await v.page.waitForFunction(() =>
      [...document.querySelectorAll("dialog button")].some(
        (button) => button.textContent === "保存到课程" && !button.disabled,
      ),
    );
    assert.equal(
      await dialog
        .getByRole("button", { name: "保存到课程", exact: true })
        .isEnabled(),
      true,
    );
    assert.equal(await row.locator(".spin").count(), 0);
    assert.deepEqual(v.errors, []);
    assert.ok(requests.every((r) => r.method === "GET"));
  } finally {
    await v.context.close();
  }
});
test("batch archive only checks the filtered rows and reports unconfirmed items", async () => {
  const v = await fixture();
  try {
    const checks = [];
    const pending = ["Math A", "Math B", "History"].map((filename) => ({
      ...rows[1],
      filename: filename + ".pdf",
      intakeId: crypto.randomUUID(),
    }));
    await v.page.route("**/intake/queue?*", (route) =>
      route.fulfill({
        json: { contractVersion: version, items: pending, nextCursor: null },
      }),
    );
    // Fail closed before any confirmation write. No synthetic success receipt.
    await v.page.route("**/intake/status?*", (route) => {
      checks.push(new URL(route.request().url()).searchParams.get("intakeId"));
      return route.fulfill({
        status: 409,
        json: { code: "REVISION_CONFLICT" },
      });
    });
    await v.page.reload();
    const search = v.page.getByLabel("搜索文件名或课程");
    await search.fill("Math");
    const batch = v.page.getByRole("button", {
      name: "保存到课程 (2)",
      exact: true,
    });
    await batch.click();
    const preview = v.page.getByRole("dialog", { name: "核对本批保存" });
    await preview.waitFor();
    assert.doesNotMatch(await preview.innerText(), /History.pdf/);
    await preview.getByRole("button", { name: "取消" }).click();
    assert.deepEqual(checks, []);
    await batch.click();
    await preview.getByRole("button", { name: "保存到课程 2 份" }).click();
    await v.page
      .getByText(/本批已保存到课程 0 \/ 2 份。另有 2 份未确认/)
      .waitFor();
    assert.deepEqual(
      checks.sort(),
      pending
        .slice(0, 2)
        .map((item) => item.intakeId)
        .sort(),
    );
    assert.deepEqual(v.errors, []);
  } finally {
    await v.context.close();
  }
});

test("mobile reading status separates upload from course save and refreshes without writing", async () => {
  const v = await fixture();
  try {
    await v.page.setViewportSize({ width: 390, height: 727 });
    await v.page.route("**/intake/status?*", (route) => {
      assert.equal(route.request().method(), "GET");
      return route.fulfill({
        json: { ...status, state: "parsing", draft: null, modelJob: undefined },
      });
    });
    const row = v.page.locator(`[data-guide-intake="${id.fresh}"]`);
    await row.getByRole("button", { name: "查看原件" }).click();
    const dialog = v.page.getByRole("dialog");
    await dialog.getByText("正在读取文件", { exact: true }).waitFor();
    await dialog.getByRole("heading", { name: "处理进度" }).waitFor();
    assert.match(await dialog.innerText(), /文件已上传，还没保存到课程/);
    assert.doesNotMatch(
      await dialog.innerText(),
      /已读取已有状态|支持 PDF|所选待办|核对待保存/,
    );
    assert.equal(
      await dialog.locator("time").getAttribute("datetime"),
      status.retentionUntil,
    );
    await dialog.getByRole("button", { name: "刷新进度" }).click();
    await dialog.getByRole("button", { name: "关闭核对" }).click();
    await dialog.waitFor({ state: "hidden" });
    assert.deepEqual(v.errors, []);
  } finally {
    await v.context.close();
  }
});
