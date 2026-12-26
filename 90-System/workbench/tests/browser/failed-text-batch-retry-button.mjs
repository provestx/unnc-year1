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
const { chromium, webkit } = require("playwright");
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
let quoteMode = "eligible",
  delivery = "conflict";
before(async () => {
  await build({
    stdin: {
      contents: `import{createRoot}from'react-dom/client';import{ProcessingQueue}from'./app/intake/ProcessingQueue';const id=${JSON.stringify(id)};const principal={kind:'account',accountId:id.account,dataOwner:id.account,username:'Synthetic',role:'user',capabilities:['own:uploads:write','own:intake:confirm'],grantRevision:'one'};createRoot(document.getElementById('root')).render(<ProcessingQueue principal={principal} csrfToken="synthetic" courses={[{courseId:id.course,name:'课程244',academicYear:'2026-2027',term:'semester_1',code:'SYN',aliases:[]}]} onCourses={()=>{}} onPractice={()=>{}} onArchived={()=>{}} onProtectionChange={()=>{}} onBeforeWithdraw={async()=>true} onMaterialChange={()=>{}} targetIntakeId={id.intake}/>);`,
      loader: "tsx",
      resolveDir: app,
    },
    outfile: path.join(temp, "harness.js"),
    bundle: true,
    plugins: [
      {
        name: "stub-pdfjs-cmaps",
        setup(buildApi) {
          buildApi.onResolve({ filter: /(^|\/)pdfjs-cmaps(\.ts)?$/ }, () => ({
            path: "pdfjs-cmaps-stub",
            namespace: "pdfjs-cmaps-stub",
          }));
          buildApi.onLoad(
            { filter: /.*/, namespace: "pdfjs-cmaps-stub" },
            () => ({
              contents:
                'export const adobeCmapLicense="Adobe Systems Incorporated\\nRedistributions in binary form";export async function readPackedCMap(){throw new Error("parser_engine");}',
              loader: "js",
            }),
          );
        },
      },
    ],
    platform: "browser",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  server = http.createServer(async (req, res) => {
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
      if (quoteMode === "capture" || quoteMode === "not_sent")
        return json({
          ...eligibleQuote,
          resumeKind: quoteMode,
          captureRecoverable: quoteMode === "capture",
          failurePhase: quoteMode === "not_sent" ? null : "response_validation",
        });
      if (quoteMode === "invalid")
        return json({ ...eligibleQuote, resumeKind: "capture" });
      if (quoteMode === "unknown_billing" || quoteMode === "running")
        return json({ ...ineligibleQuote, refusal: quoteMode });
      return json(quoteMode === "ineligible" ? ineligibleQuote : eligibleQuote);
    }
    if (url.pathname.endsWith("/intake/retry-failed-text-batch")) {
      const data = [];
      for await (const part of req) data.push(part);
      posts.push({
        method: req.method,
        path: url.pathname,
        body: JSON.parse(Buffer.concat(data).toString()),
      });
      if (delivery === "lost") {
        // Drop just the response body after receipt. Closing an idle keep-alive
        // socket before headers can make the HTTP stack retry transparently.
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Content-Length": "500",
        });
        res.write('{"contractVersion":', () => res.destroy());
        return;
      }
      if (delivery === "accepted")
        return json({
          contractVersion: version,
          intakeId: id.intake,
          revision: id.queued,
          attempt: 1,
          state: "awaiting_confirmation",
          receipt: null,
          draft: null,
          modelJob: {
            operationId: id.parent,
            state: "queued",
            revision: id.queued,
            attempt: 1,
          },
          failure: null,
          retentionUntil: "2027-04-13T04:30:00.000Z",
        });
      res.writeHead(409, { "Content-Type": "application/json" });
      return res.end(
        JSON.stringify({
          contractVersion: version,
          error: {
            code: "REVISION_CONFLICT",
            retryable: false,
            requestId: "synthetic",
          },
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
  browser =
    process.env.TEST_BROWSER === "webkit"
      ? await webkit.launch()
      : await chromium.launch({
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
  const context = await browser.newContext({
    viewport: { width: 320, height: 568 },
    hasTouch: true,
  });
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
  const card = page.locator(`[data-guide-intake="${id.intake}"]`);
  return {
    context,
    page,
    errors,
    card,
    action: (name) => card.getByRole("button", { name, exact: true }),
    status: (text) =>
      card.getByRole("status").filter({ hasText: text }).first(),
  };
}

test("settled failure requires confirmation, supports cancellation and prevents a second dispatch after a conflict", async (t) => {
  quoteMode = "eligible";
  delivery = "conflict";
  posts.length = 0;
  const v = await fixture();
  t.after(() => v.context.close());
  const retry = v.action("继续处理");
  await retry.waitFor();
  assert.equal(await retry.count(), 1);
  assert.equal(await retry.isEnabled(), true);
  assert.equal(await v.action("重新处理").count(), 0);
  assert.equal(
    await v.page
      .locator(
        `[data-guide-intake="${id.queued}"] [data-failed-text-batch-retry]`,
      )
      .count(),
    0,
  );
  const dialog = v.page.getByRole("alertdialog");
  const confirm = dialog.getByRole("button", {
    name: "确认继续处理",
    exact: true,
  });
  await retry.tap();
  await confirm.waitFor();
  assert.match(await dialog.innerText(), /新的费用/);
  assert.doesNotMatch(
    await dialog.innerText(),
    /这一批|json_structure|未转义|发送身份/,
  );
  assert.deepEqual(posts, []);
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  assert.deepEqual(posts, []);
  await retry.click();
  await v.page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(posts, []);
  await retry.click();
  await confirm.click();
  await v.status("暂时无法确认处理结果").waitFor();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].method, "POST");
  assert.equal(posts[0].body.failedOperationId, id.failedOp);
  assert.equal(posts[0].body.batchIndex, 2);
  assert.equal(await retry.count(), 0);
  assert.deepEqual(v.errors, []);
});
for (const mode of ["capture", "not_sent"]) {
  test(
    mode + " recovery uses one click and keeps the server selection",
    async (t) => {
      quoteMode = mode;
      delivery = "accepted";
      posts.length = 0;
      const v = await fixture();
      t.after(() => v.context.close());
      const retry = v.action(
        mode === "capture" ? "恢复已保存的结果" : "继续处理",
      );
      await retry.waitFor();
      assert.equal(await v.action("重新处理").count(), 0);
      assert.deepEqual(posts, []);
      await retry.evaluate((button) => {
        button.click();
        button.click();
      });
      await v.status("已继续处理").waitFor();
      assert.equal(await v.page.getByRole("alertdialog").count(), 0);
      assert.equal(posts.length, 1);
      assert.equal(posts[0].body.failedOperationId, id.failedOp);
      assert.equal(posts[0].body.expectedRevision, id.revision);
      assert.equal(posts[0].body.fingerprint, eligibleQuote.fingerprint);
      assert.equal(posts[0].body.batchIndex, 2);
      assert.deepEqual(v.errors, []);
    },
  );
}
test("unknown delivery, failed or inconsistent checks and running requests only read progress", async (t) => {
  quoteMode = "error";
  delivery = "conflict";
  posts.length = 0;
  const v = await fixture();
  t.after(() => v.context.close());
  await v.status("暂时无法确认处理进度").waitFor();
  for (const [mode, text] of [
    ["unknown_billing", "结果尚未确认"],
    ["running", "仍在处理"],
    ["invalid", "结果尚未确认"],
  ]) {
    quoteMode = mode;
    await v.action("核对进度").click();
    await v.status(text).waitFor();
    assert.equal(await v.action("重新处理").count(), 0);
    assert.equal(
      await v.card.locator("[data-failed-text-batch-retry]").count(),
      0,
    );
  }
  quoteMode = "ineligible";
  await v.action("核对进度").click();
  await v.action("重新处理").waitFor();
  assert.equal(
    await v.card.locator("[data-failed-text-batch-retry]").count(),
    0,
  );
  assert.equal(await v.page.getByRole("alertdialog").count(), 0);
  assert.deepEqual(posts, []);
  assert.deepEqual(v.errors, []);
});
test("lost reply and reload never auto-post and preserve the same explicit operation", async (t) => {
  quoteMode = "eligible";
  delivery = "lost";
  posts.length = 0;
  const v = await fixture();
  t.after(() => v.context.close());
  const confirm = v.page.getByRole("button", {
    name: "确认继续处理",
    exact: true,
  });
  await v.action("继续处理").click();
  await confirm.click();
  await v.status("暂时无法确认处理结果").waitFor();
  assert.equal(posts.length, 1);
  await v.page.reload();
  await v.action("继续处理").waitFor();
  assert.equal(posts.length, 1);
  delivery = "accepted";
  await v.action("继续处理").click();
  assert.equal(posts.length, 1);
  await confirm.click();
  await v.status("已继续处理").waitFor();
  assert.deepEqual(posts, [posts[0], posts[0]]);
  assert.deepEqual(v.errors, []);
});
