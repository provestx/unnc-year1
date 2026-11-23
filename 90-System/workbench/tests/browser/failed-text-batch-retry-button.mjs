// Real React ProcessingQueue + FailedTextBatchRetryButton request lifecycle.
// Fixture queue/quote only; this never sends a model call or production write.
import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";

const app = path.resolve(import.meta.dirname, "../..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "failed-text-batch-ui-"));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");
const id = {
  account: "11111111-1111-4111-8111-111111111111",
  course: "22222222-2222-4222-8222-222222222222",
  intake: "1d9451f1-eaf2-47dc-a13b-165a0c2dabc7",
  queued: "44444444-4444-4444-8444-444444444444",
  parent: "55555555-5555-4555-8555-555555555555",
  failedOp: "66666666-6666-4666-8666-666666666666",
  attempt: "ae5ab8fd-842d-44ce-806a-8a80924fee54",
  revision: "77777777-7777-4777-8777-777777777777",
};
const version = "unnc-stage2-v1";
const stamp = "2026-10-28T01:56:00.000Z";
const row = (intakeId, filename, state, extra = {}) => ({
  intakeId,
  filename,
  courseId: id.course,
  courseName: "课程244",
  uploadedAt: stamp,
  updatedAt: stamp,
  generateExercises: true,
  state,
  errorCode: state === "failed" ? "UNSAFE_OUTPUT" : null,
  stage: state === "failed" ? "recognize" : "parse",
  materialVersionId: null,
  reviewRequired: true,
  ...extra,
});
const eligibleQuote = {
  contractVersion: version,
  intakeId: id.intake,
  revision: id.revision,
  eligible: true,
  captureRecoverable: false,
  resumeKind: "settled",
  batchIndex: 2,
  failedOperationId: id.failedOp,
  failedAttemptId: id.attempt,
  parentOperationId: id.parent,
  fingerprint: "a".repeat(64),
  failurePhase: "response_validation",
  validationStage: "inner_json",
  reason: "json_structure",
  finishReason: "stop",
  contentChars: 12,
  completionTokens: 8,
  refusal: null,
};
const ineligibleQuote = {
  ...eligibleQuote,
  eligible: false,
  captureRecoverable: false,
  resumeKind: null,
  batchIndex: null,
  failedOperationId: null,
  failedAttemptId: null,
  parentOperationId: null,
  fingerprint: null,
  failurePhase: null,
  validationStage: null,
  reason: null,
  finishReason: null,
  contentChars: null,
  completionTokens: null,
  refusal: "not_eligible",
};
let browser, server, origin;
const posts = [];
let quoteMode = "eligible";
before(async () => {
  await build({
    stdin: {
      contents: `import{createRoot}from'react-dom/client';import{ProcessingQueue}from'./app/intake/ProcessingQueue';const id=${JSON.stringify(id)};const principal={kind:'account',accountId:id.account,dataOwner:id.account,username:'Synthetic',role:'user',capabilities:['own:uploads:write','own:intake:confirm'],grantRevision:'one'};createRoot(document.getElementById('root')).render(<ProcessingQueue principal={principal} csrfToken="synthetic" courses={[{courseId:id.course,name:'课程244',academicYear:'2026-2027',term:'semester_1',code:'SYN',aliases:[]}]} onCourses={()=>{}} onPractice={()=>{}} onArchived={()=>{}} onProtectionChange={()=>{}} onBeforeWithdraw={async()=>true} onMaterialChange={()=>{}} targetIntakeId={id.intake}/>);`,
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
    const json = (value) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (url.pathname.endsWith("/intake/queue"))
      return json({
        contractVersion: version,
        items: [
          row(id.intake, "E2E测试-384-文字-450p.pdf", "failed"),
          row(id.queued, "queued.pdf", "queued"),
        ],
        nextCursor: null,
      });
    if (url.pathname.endsWith("/intake/failed-text-batch-retry")) {
      if (quoteMode === "error") {
        res.writeHead(500, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ error: { code: "UNAVAILABLE" } }));
      }
      return json(quoteMode === "ineligible" ? ineligibleQuote : eligibleQuote);
    }
    if (url.pathname.endsWith("/intake/retry-failed-text-batch")) {
      posts.push({ method: req.method, path: url.pathname });
      res.writeHead(409, { "Content-Type": "application/json" });
      return res.end(
        JSON.stringify({
          error: { code: "REVISION_CONFLICT", retryable: false },
        }),
      );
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
  await page.locator(`[data-guide-intake="${id.intake}"]`).waitFor();
  return { context, page, errors };
}

test("failed card keeps the dedicated retry title through quote GET and only POSTs after confirm", async () => {
  quoteMode = "eligible";
  posts.length = 0;
  const v = await fixture();
  try {
    const rowCard = v.page.locator(`[data-guide-intake="${id.intake}"]`);
    const retry = rowCard.getByRole("button", {
      name: "只重做失败的这一批",
      exact: true,
    });
    await retry.waitFor();
    assert.equal(await retry.count(), 1);
    assert.equal(await retry.isEnabled(), true);
    assert.equal(
      await rowCard
        .getByRole("button", { name: "重新处理", exact: true })
        .count(),
      1,
    );
    assert.equal(
      await v.page
        .locator(`[data-guide-intake="${id.queued}"]`)
        .getByRole("button", { name: "只重做失败的这一批", exact: true })
        .count(),
      0,
    );
    await retry.click();
    const confirm = v.page.getByRole("button", {
      name: "确认只重做这一批",
      exact: true,
    });
    await confirm.waitFor();
    assert.deepEqual(posts, []);
    await v.page.getByRole("button", { name: "取消", exact: true }).click();
    assert.deepEqual(posts, []);
    await retry.click();
    await confirm.click();
    await v.page
      .getByRole("status")
      .filter({ hasText: "未能确认这次重做" })
      .waitFor();
    assert.equal(posts.length, 1);
    assert.equal(posts[0].method, "POST");
    assert.deepEqual(v.errors, []);
  } finally {
    await v.context.close();
  }
});

test("GET error and ineligible quotes keep the dedicated title visible and do not POST", async () => {
  quoteMode = "error";
  posts.length = 0;
  const failed = await fixture();
  try {
    const retry = failed.page
      .locator(`[data-guide-intake="${id.intake}"]`)
      .getByRole("button", { name: "只重做失败的这一批", exact: true });
    await retry.waitFor();
    await failed.page
      .getByRole("status")
      .filter({ hasText: "无法确认这一批是否可重做" })
      .waitFor();
    assert.equal(await retry.isEnabled(), false);
    assert.deepEqual(posts, []);
    assert.deepEqual(failed.errors, []);
  } finally {
    await failed.context.close();
  }
  quoteMode = "ineligible";
  const blocked = await fixture();
  try {
    const retry = blocked.page
      .locator(`[data-guide-intake="${id.intake}"]`)
      .getByRole("button", { name: "只重做失败的这一批", exact: true });
    await retry.waitFor();
    await blocked.page
      .getByRole("status")
      .filter({ hasText: "当前记录不能只重做失败的这一批" })
      .waitFor();
    assert.equal(await retry.isEnabled(), false);
    assert.equal(
      await blocked.page
        .getByRole("button", { name: "确认只重做这一批", exact: true })
        .count(),
      0,
    );
    assert.deepEqual(posts, []);
    assert.deepEqual(blocked.errors, []);
  } finally {
    await blocked.context.close();
  }
});
