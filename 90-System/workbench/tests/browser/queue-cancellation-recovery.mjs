// Actual ProcessingQueue with synthetic HTTP failures; no live account or AI calls.
// QUEUE_CANCEL_BASELINE=1 runs against the d17f6ef component to reproduce regressions.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
const app = path.resolve(import.meta.dirname, "../..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "queue-cancel-"));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");
const version = "unnc-stage2-v1";
const account = "11111111-1111-4111-8111-111111111111";
const course = "22222222-2222-4222-8222-222222222222";
const ids = [
  "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
];
const scenarios = new Map();
let server, browser, origin;
function status(id, s) {
  return {
    contractVersion: version,
    intakeId: id,
    revision: s.revision,
    state: s.cancelled.has(id)
      ? "cancelled"
      : s.processing
        ? s.modelRunning
          ? "awaiting_confirmation"
          : "parsing"
        : "failed",
    ...(s.modelRunning && !s.cancelled.has(id)
      ? {
          modelJob: {
            operationId: ids[1],
            state: "running",
            revision: s.revision,
            attempt: 1,
          },
        }
      : {}),
    attempt: 1,
    receipt: null,
    draft: null,
    failure:
      s.processing || s.cancelled.has(id)
        ? null
        : { code: "UNAVAILABLE", retryable: true },
    retentionUntil: "2099-10-28T00:00:00Z",
    ...(s.review && !s.cancelled.has(id)
      ? {
          state: "awaiting_confirmation",
          failure: null,
          modelJob: {
            operationId: ids[1],
            state: "complete",
            revision: s.revision,
            attempt: 1,
          },
          draft: {
            revision: "draft-1",
            value: {
              schemaVersion: version,
              classification: {
                courseId: course,
                academicYear: "2026-2027",
                term: "semester_1",
                officialWeek: 3,
                materialType: "lecture",
                title: "Synthetic review",
                confidence: "medium",
                evidence: [{ page: 1, excerpt: "Synthetic" }],
              },
              tasks: [],
              warnings: ["Synthetic"],
            },
          },
        }
      : {}),
    ...(s.statusOverride ?? {}),
  };
}
before(async () => {
  await build({
    stdin: {
      contents: `import {createRoot} from 'react-dom/client';
import {ProcessingQueue} from './app/intake/ProcessingQueue';
let principal={kind:'account',accountId:'${account}',dataOwner:'${account}',username:'Synthetic',role:'user',capabilities:['own:uploads:write','own:intake:confirm'],grantRevision:'one'};
const root=createRoot(document.getElementById('root'));
window.hideQueue=()=>root.render(null);
window.showQueue=()=>root.render(<ProcessingQueue principal={principal} csrfToken="synthetic" courses={[]} onCourses={()=>{}} onPractice={()=>{}} onArchived={()=>{}} onBeforeWithdraw={async()=>true} onMaterialChange={()=>{}} onProtectionChange={()=>{}}/>);
window.setAccount=(id)=>{principal={...principal,accountId:id,dataOwner:id};window.showQueue();};
window.showQueue();`,
      loader: "tsx",
      resolveDir: app,
    },
    outfile: path.join(temp, "harness.js"),
    bundle: true,
    platform: "browser",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [
      {
        name: "stub-pdfjs-cmaps",
        setup(b) {
          b.onResolve({ filter: /(^|\/)pdfjs-cmaps(\.ts)?$/ }, () => ({
            path: "pdfjs-cmaps-stub",
            namespace: "pdfjs-cmaps-stub",
          }));
          b.onLoad({ filter: /.*/, namespace: "pdfjs-cmaps-stub" }, () => ({
            contents:
              'export const adobeCmapLicense="Adobe Systems Incorporated\\nRedistributions in binary form";export async function readPackedCMap(){throw new Error("parser_engine");}',
            loader: "js",
          }));
        },
      },
      ...(process.env.QUEUE_CANCEL_BASELINE === "1"
        ? [
            {
              name: "baseline-queue",
              setup(b) {
                b.onLoad(
                  { filter: /\/ProcessingQueue\.tsx$/ },
                  ({ path: filename }) => ({
                    contents: execFileSync(
                      "git",
                      [
                        "show",
                        "71d1ac3206df6e3672a9ed01f3b7b21dc791e5d5:90-System/workbench/app/intake/ProcessingQueue.tsx",
                      ],
                      { cwd: app, encoding: "utf8" },
                    ),
                    loader: "tsx",
                    resolveDir: path.dirname(filename),
                  }),
                );
              },
            },
          ]
        : []),
    ],
  });
  server = http.createServer(async (req, res) => {
    const u = new URL(req.url, "http://fixture");
    if (u.pathname === "/harness.js" || u.pathname === "/harness.css") {
      res.writeHead(200, {
        "Content-Type": u.pathname.endsWith("js")
          ? "application/javascript"
          : "text/css",
      });
      return res.end(fs.readFileSync(path.join(temp, u.pathname.slice(1))));
    }
    if (!u.pathname.startsWith("/api/")) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end(
        '<link rel="stylesheet" href="/harness.css"><div id="root"></div><script src="/harness.js"></script>',
      );
    }
    const s = scenarios.get(req.headers.cookie?.match(/scenario=([^;]+)/)?.[1]);
    assert.ok(s);
    const json = (value, code = 200) => {
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    s.requests.push({
      method: req.method,
      path: u.pathname,
      headers: req.headers,
    });
    if (u.pathname.endsWith("/queue"))
      return json({
        contractVersion: version,
        nextCursor: null,
        items: (
          s.items ??
          ids.map((id, index) => ({
            intakeId: id,
            filename: `Synthetic ${index + 1}.pdf`,
            ...(s.fast &&
            req.headers["x-workbench-queue-cancel-revision"] === "1"
              ? { cancelRevision: s.revision }
              : {}),
            courseId: course,
            courseName: "Synthetic course",
            uploadedAt: "2026-10-28T00:00:00Z",
            updatedAt: "2026-10-28T00:00:01Z",
            generateExercises: false,
            state: s.processing ? "processing" : "failed",
            stage: s.processing ? "parse" : null,
            errorCode: null,
            materialVersionId: null,
            reviewRequired: false,
            ...(s.review
              ? {
                  state: "needs_review",
                  generateExercises: true,
                  reviewRequired: true,
                  reviewReasons: ["CONFIDENCE_MEDIUM", "MODEL_NOTES"],
                  reviewWarningCount: 1,
                }
              : {}),
          }))
        ).map((item) =>
          s.cancelled.has(item.intakeId)
            ? {
                ...item,
                state: "cancelled",
                stage: null,
                errorCode: "CANCELLED",
              }
            : item,
        ),
      });
    if (u.pathname.endsWith("/pending"))
      return json({ contractVersion: version, nextCursor: null, items: [] });
    if (u.pathname.endsWith("/status")) {
      s.statusReads = (s.statusReads ?? 0) + 1;
      if (s.holdStatusAt === s.statusReads) {
        s.statusStarted();
        await new Promise((resolve) => {
          s.releaseStatus = resolve;
        });
      }
      if (s.rejectStatusOnce) {
        s.rejectStatusOnce = false;
        return json(
          {
            contractVersion: version,
            error: {
              code: "REVISION_CONFLICT",
              retryable: false,
              requestId: "synthetic-status-error",
            },
          },
          409,
        );
      }
      if (s.failVerification && s.statusReads === 3)
        return json(
          {
            contractVersion: version,
            error: {
              code: "UNAVAILABLE",
              retryable: true,
              requestId: "synthetic-verification",
            },
          },
          503,
        );
      return json(status(u.searchParams.get("intakeId"), s));
    }
    if (u.pathname.endsWith("/cancel")) {
      let body = "";
      for await (const chunk of req) body += chunk;
      const input = JSON.parse(body);
      s.posts.push(input);
      if (s.rejectRetryOnce) {
        s.rejectRetryOnce = false;
        return json(
          {
            contractVersion: version,
            error: {
              code: "FORBIDDEN",
              retryable: false,
              requestId: "synthetic-forbidden",
            },
          },
          403,
        );
      }
      if (s.slowId === input.intakeId && !s.slowReleased) {
        s.slowStarted();
        await new Promise((resolve) => {
          s.releaseSlow = () => {
            s.slowReleased = true;
            resolve();
          };
        });
      }
      if (s.receipts.has(input.operationId))
        return json(s.receipts.get(input.operationId));
      if (input.expectedRevision !== s.revision)
        return json(
          {
            contractVersion: version,
            error: {
              code: "REVISION_CONFLICT",
              retryable: false,
              requestId: "synthetic-conflict",
            },
          },
          409,
        );
      s.cancelled.add(input.intakeId);
      const receipt = status(input.intakeId, s);
      s.receipts.set(input.operationId, receipt);
      return json(receipt);
    }
    json({}, 404);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  const executablePath = [
    process.env.CHROMIUM_PATH,
    "/usr/local/bin/google-chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ].find((candidate) => candidate && fs.existsSync(candidate));
  browser = await chromium.launch({
    executablePath,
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
async function fixture(options = {}) {
  const key = String(scenarios.size),
    state = {
      revision: "revision-1",
      cancelled: new Set(),
      posts: [],
      requests: [],
      receipts: new Map(),
      ...options,
    };
  state.slowStartedPromise = new Promise((resolve) => {
    state.slowStarted = resolve;
  });
  state.statusStartedPromise = new Promise((resolve) => {
    state.statusStarted = resolve;
  });
  scenarios.set(key, state);
  const context = await browser.newContext();
  await context.addCookies([{ name: "scenario", value: key, url: origin }]);
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const errors = [],
    prompts = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", async (dialog) => {
    prompts.push(dialog.message());
    if (options.bumpRevisionOnConfirm)
      state.revision = "revision-after-confirm";
    if (options.decline) await dialog.dismiss();
    else await dialog.accept();
  });
  await page.route("**/*", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.endsWith("/cancel") && state.dropFirst && !state.dropped) {
      state.dropped = true;
      const input = request.postDataJSON();
      state.posts.push(input);
      state.requests.push({ method: request.method(), path: url.pathname });
      if (state.acceptFirst) {
        state.cancelled.add(input.intakeId);
        state.receipts.set(input.operationId, status(input.intakeId, state));
      }
      return route.abort("failed");
    }
    return route.continue();
  });
  await page.goto(origin);
  const row = (index) => page.locator(`[data-guide-intake="${ids[index]}"]`);
  await row(0).waitFor();
  return { page, state, context, errors, prompts, row };
}
async function settled(page) {
  await page.getByRole("button", { name: "刷新进度", exact: true }).waitFor();
}
async function finish(v) {
  assert.deepEqual(v.errors, []);
  assert.ok(
    v.state.requests
      .filter((r) => r.method === "POST")
      .every((r) => r.path.endsWith("/cancel")),
  );
}

test("status facts with saved page images still remove an unconfirmed failed upload", async () => {
  const v = await fixture({
    statusOverride: {
      visualProgress: { preparedPages: 18, totalPages: 104 },
      parseProgress: { parsedPages: 104, totalPages: 104, ready: true },
      failureDiagnostic: "parser_engine",
      modelJob: {
        operationId: ids[1],
        state: "unknown",
        revision: "revision-1",
        attempt: 1,
      },
    },
    items: [
      {
        intakeId: ids[0],
        filename: "山池SAANCI.pdf",
        courseId: course,
        courseName: "Synthetic course",
        uploadedAt: "2026-10-28T00:00:00Z",
        updatedAt: "2026-10-28T00:00:01Z",
        generateExercises: true,
        state: "unknown",
        stage: "parse",
        errorCode: "UNAVAILABLE",
        materialVersionId: null,
        reviewRequired: true,
        parseProgress: { parsedPages: 104, totalPages: 104 },
        visualProgress: { preparedPages: 18, totalPages: 104 },
      },
    ],
  });
  try {
    await v
      .row(0)
      .getByRole("button", { name: "移除上传记录", exact: true })
      .click();
    await v.page.waitForFunction(
      (id) =>
        document.querySelector(`[data-guide-intake="${id}"]`)?.dataset.state ===
        "cancelled",
      ids[0],
    );
    assert.equal(v.state.posts.length, 1);
    await finish(v);
  } finally {
    await v.context.close();
  }
});

test("status facts with collecting images still cancel in-progress parsing", async () => {
  const v = await fixture({
    processing: true,
    statusOverride: {
      visualProgress: { preparedPages: 99, totalPages: 108 },
      parseProgress: { parsedPages: 108, totalPages: 108, ready: false },
    },
  });
  try {
    await v
      .row(0)
      .getByRole("button", { name: "取消处理", exact: true })
      .click();
    await v.page.waitForFunction(
      (id) =>
        document.querySelector(`[data-guide-intake="${id}"]`)?.dataset.state ===
        "cancelled",
      ids[0],
    );
    assert.equal(v.state.posts.length, 1);
    await finish(v);
  } finally {
    await v.context.close();
  }
});

for (const modelRunning of [false, true])
  test(`a ${modelRunning ? "recognizing" : "parsing"} upload can be explicitly cancelled without waiting for processing to finish`, async () => {
    const v = await fixture({ processing: true, modelRunning });
    try {
      await v
        .row(0)
        .getByRole("button", { name: "取消处理", exact: true })
        .click();
      await v.page.waitForFunction(
        (id) =>
          document.querySelector(`[data-guide-intake="${id}"]`)?.dataset
            .state === "cancelled",
        ids[0],
      );
      assert.equal(v.state.posts.length, 1);
      assert.equal(v.prompts.length, 1);
      await finish(v);
    } finally {
      await v.context.close();
    }
  });
test("lost unsent cancellation can be retried with the same operation and unlocks other records", async () => {
  const v = await fixture({ dropFirst: true });
  try {
    await v
      .row(0)
      .getByRole("button", { name: "移除上传记录", exact: true })
      .click();
    await v.page.getByRole("alert").first().waitFor();
    await settled(v.page);
    const otherLocked = await v
      .row(1)
      .getByRole("button", { name: "移除上传记录", exact: true })
      .isDisabled();
    await v.page.getByRole("button", { name: "刷新进度", exact: true }).click();
    await settled(v.page);
    assert.equal(
      v.state.posts.length,
      1,
      "read-only refresh must not retry a write",
    );
    await v.page
      .getByRole("button", { name: /^(核对或重试移除|更新移除结果)$/ })
      .first()
      .evaluate((button) => {
        button.click();
        button.click();
      });
    await v.page.waitForFunction(
      (id) =>
        document.querySelector(`[data-guide-intake="${id}"]`)?.dataset.state ===
        "cancelled",
      ids[0],
    );
    assert.equal(v.state.posts.length, 2);
    assert.equal(otherLocked, false);
    assert.deepEqual(v.state.posts[1], v.state.posts[0]);
    assert.equal(v.prompts.length, 1);
    assert.equal(
      await v
        .row(1)
        .getByRole("button", { name: "移除上传记录", exact: true })
        .isEnabled(),
      true,
    );
    await finish(v);
  } finally {
    await v.context.close();
  }
});

test("slow removal shows local progress, rejects double click and does not block another record", async () => {
  const v = await fixture({ slowId: ids[0] });
  try {
    await v.page.setViewportSize({ width: 360, height: 800 });
    const start = Date.now();
    await v
      .row(0)
      .getByRole("button", { name: "移除上传记录", exact: true })
      .evaluate((button) => {
        button.click();
        button.click();
      });
    await v.state.slowStartedPromise;
    const progress = await v
      .row(0)
      .getByText("正在移除这条记录，可以继续处理其他资料。", { exact: true })
      .count();
    const otherEnabled = await v
      .row(1)
      .getByRole("button", { name: "移除上传记录", exact: true })
      .isEnabled();
    console.log(
      "INTAKE_REMOVE_SLOW " +
        JSON.stringify({
          progress,
          otherEnabled,
          clicks: 2,
          firstPosts: v.state.posts.filter((p) => p.intakeId === ids[0]).length,
          elapsedMs: Date.now() - start,
          width: 360,
        }),
    );
    assert.equal(progress, 1);
    assert.equal(otherEnabled, true);
    assert.equal(v.state.posts.filter((p) => p.intakeId === ids[0]).length, 1);
    await v
      .row(1)
      .getByRole("button", { name: "移除上传记录", exact: true })
      .click();
    await v.page.waitForFunction(
      (id) =>
        document.querySelector(`[data-guide-intake="${id}"]`)?.dataset.state ===
        "cancelled",
      ids[1],
    );
    assert.equal(v.state.cancelled.has(ids[0]), false);
    v.state.releaseSlow();
    await v.page.waitForFunction(
      (id) =>
        document.querySelector(`[data-guide-intake="${id}"]`)?.dataset.state ===
        "cancelled",
      ids[0],
    );
    assert.equal(
      await v.page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    await finish(v);
  } finally {
    v.state.releaseSlow?.();
    await v.context.close();
  }
});

test("unknown removal survives page refresh; automatic recovery only reads and explicit retry reuses the operation", async () => {
  const v = await fixture({ dropFirst: true });
  try {
    await v
      .row(0)
      .getByRole("button", { name: "移除上传记录", exact: true })
      .click();
    await v.row(0).getByRole("alert").waitFor();
    assert.equal(v.state.posts.length, 1);
    const original = v.state.posts[0];
    await v.page.reload();
    await v.row(0).getByRole("alert").waitFor();
    assert.equal(
      v.state.posts.length,
      1,
      "reload reconciliation must not send a mutation",
    );
    await v
      .row(0)
      .getByRole("button", { name: "核对或重试移除", exact: true })
      .click();
    await v.page.waitForFunction(
      (id) =>
        document.querySelector(`[data-guide-intake="${id}"]`)?.dataset.state ===
        "cancelled",
      ids[0],
    );
    assert.equal(v.state.posts.length, 2);
    assert.deepEqual(v.state.posts[1], original);
    assert.equal(v.prompts.length, 1);
    await finish(v);
  } finally {
    await v.context.close();
  }
});
test("leaving and returning while removal is in flight reconciles without a second POST", async () => {
  const v = await fixture({ slowId: ids[0] });
  try {
    await v
      .row(0)
      .getByRole("button", { name: "移除上传记录", exact: true })
      .click();
    await v.state.slowStartedPromise;
    await v.page.evaluate(() => window.hideQueue());
    await v.row(0).waitFor({ state: "detached" });
    await v.page.evaluate(() => window.showQueue());
    await v.row(0).waitFor();
    v.state.releaseSlow();
    await v.page.waitForFunction(
      (id) =>
        document.querySelector(`[data-guide-intake="${id}"]`)?.dataset.state ===
        "cancelled",
      ids[0],
    );
    assert.equal(v.state.posts.length, 1);
    assert.equal(v.prompts.length, 1);
    await finish(v);
  } finally {
    v.state.releaseSlow?.();
    await v.context.close();
  }
});
test("repeated navigation during recovery resumes read-only verification", async () => {
  const v = await fixture({ dropFirst: true, holdStatusAt: 4 });
  try {
    await v
      .row(0)
      .getByRole("button", { name: "移除上传记录", exact: true })
      .click();
    await v.row(0).getByRole("alert").waitFor();
    await v.page.reload();
    await v.state.statusStartedPromise;
    for (let i = 0; i < 2; i++) {
      await v.page.evaluate(() => window.hideQueue());
      await v.row(0).waitFor({ state: "detached" });
      await v.page.evaluate(() => window.showQueue());
      await v.row(0).waitFor();
    }
    v.state.releaseStatus();
    await v.row(0).getByRole("alert").waitFor();
    assert.equal(v.state.posts.length, 1);
    await v
      .row(0)
      .getByRole("button", { name: "核对或重试移除", exact: true })
      .click();
    await v.page.waitForFunction(
      (id) =>
        document.querySelector(`[data-guide-intake="${id}"]`)?.dataset.state ===
        "cancelled",
      ids[0],
    );
    assert.deepEqual(v.state.posts[1], v.state.posts[0]);
    await finish(v);
  } finally {
    v.state.releaseStatus?.();
    await v.context.close();
  }
});
test("a nonretryable status read preserves an uncertain operation identity", async () => {
  const v = await fixture({ dropFirst: true });
  try {
    await v
      .row(0)
      .getByRole("button", { name: "移除上传记录", exact: true })
      .click();
    await v.row(0).getByRole("alert").waitFor();
    v.state.rejectStatusOnce = true;
    await v.page.reload();
    await v.row(0).getByRole("alert").waitFor();
    assert.equal(v.state.posts.length, 1);
    await v
      .row(0)
      .getByRole("button", { name: "核对或重试移除", exact: true })
      .click();
    await v.page.waitForFunction(
      (id) =>
        document.querySelector(`[data-guide-intake="${id}"]`)?.dataset.state ===
        "cancelled",
      ids[0],
    );
    assert.deepEqual(v.state.posts[1], v.state.posts[0]);
    await finish(v);
  } finally {
    await v.context.close();
  }
});
test("switching accounts keeps each recovery identity in its own account", async () => {
  const v = await fixture({ dropFirst: true });
  try {
    await v
      .row(0)
      .getByRole("button", { name: "移除上传记录", exact: true })
      .click();
    await v.row(0).getByRole("alert").waitFor();
    const first = v.state.posts[0];
    await v.page.evaluate(
      (id) => window.setAccount(id),
      "33333333-3333-4333-8333-333333333333",
    );
    await v
      .row(0)
      .getByRole("button", { name: "移除上传记录", exact: true })
      .waitFor();
    assert.equal(v.state.posts.length, 1);
    await v.page.evaluate((id) => window.setAccount(id), account);
    await v.row(0).getByRole("alert").waitFor();
    await v
      .row(0)
      .getByRole("button", { name: "核对或重试移除", exact: true })
      .click();
    await v.page.waitForFunction(
      (id) =>
        document.querySelector(`[data-guide-intake="${id}"]`)?.dataset.state ===
        "cancelled",
      ids[0],
    );
    assert.deepEqual(v.state.posts[1], first);
    assert.equal(v.prompts.length, 1);
    await finish(v);
  } finally {
    await v.context.close();
  }
});
test("a lost cancellation response already applied on the server is reconciled by GET without another POST", async () => {
  const v = await fixture({ dropFirst: true, acceptFirst: true });
  try {
    await v
      .row(0)
      .getByRole("button", { name: "移除上传记录", exact: true })
      .click();
    await v.page.waitForFunction(
      (id) =>
        document.querySelector(`[data-guide-intake="${id}"]`)?.dataset.state ===
        "cancelled",
      ids[0],
    );
    await v.page.waitForFunction(
      () =>
        ![...document.querySelectorAll("button")].some((b) =>
          /^(核对或重试移除|更新移除结果)$/.test(b.textContent),
        ),
    );
    assert.equal(v.state.posts.length, 1);
    assert.equal(
      await v
        .row(1)
        .getByRole("button", { name: "移除上传记录", exact: true })
        .isEnabled(),
      true,
    );
    await finish(v);
  } finally {
    await v.context.close();
  }
});
test("remove after confirm uses the refreshed revision when the record changed during the dialog", async () => {
  const v = await fixture({ bumpRevisionOnConfirm: true });
  try {
    await v
      .row(0)
      .getByRole("button", { name: "移除上传记录", exact: true })
      .click();
    await v.page.waitForFunction(
      (id) =>
        document.querySelector(`[data-guide-intake="${id}"]`)?.dataset.state ===
        "cancelled",
      ids[0],
    );
    assert.equal(v.state.posts.length, 1);
    assert.equal(v.state.posts[0].expectedRevision, "revision-after-confirm");
    assert.equal(v.prompts.length, 1);
    await finish(v);
  } finally {
    await v.context.close();
  }
});

test("declining cancellation sends no write and leaves other records usable", async () => {
  const v = await fixture({ processing: true, decline: true });
  try {
    await v
      .row(0)
      .getByRole("button", { name: "取消处理", exact: true })
      .click();
    await v.page.waitForFunction(
      () =>
        !document.querySelector(
          '[data-guide-intake="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"] [role="status"]',
        ),
    );
    await settled(v.page);
    assert.equal(v.state.posts.length, 0);
    assert.equal(v.prompts.length, 1);
    assert.equal(
      await v
        .row(1)
        .getByRole("button", { name: "取消处理", exact: true })
        .isEnabled(),
      true,
    );
    await finish(v);
  } finally {
    await v.context.close();
  }
});
test("a rejected retry retains the original identity across refresh", async () => {
  const v = await fixture({ dropFirst: true });
  try {
    await v
      .row(0)
      .getByRole("button", { name: "移除上传记录", exact: true })
      .click();
    await v.row(0).getByRole("alert").waitFor();
    v.state.rejectRetryOnce = true;
    await v
      .row(0)
      .getByRole("button", { name: "核对或重试移除", exact: true })
      .click();
    await v
      .row(0)
      .getByRole("alert")
      .filter({ hasText: "本次重试被拒" })
      .waitFor();
    await v.page.reload();
    await v.row(0).getByRole("alert").waitFor();
    assert.equal(v.state.posts.length, 2);
    await v
      .row(0)
      .getByRole("button", { name: "核对或重试移除", exact: true })
      .click();
    await v.page.waitForFunction(
      (id) =>
        document.querySelector(`[data-guide-intake="${id}"]`)?.dataset.state ===
        "cancelled",
      ids[0],
    );
    assert.deepEqual(v.state.posts[1], v.state.posts[0]);
    assert.deepEqual(v.state.posts[2], v.state.posts[0]);
    assert.equal(v.prompts.length, 1);
    await finish(v);
  } finally {
    await v.context.close();
  }
});
test("a storage write failure cannot erase an uncertain operation", async () => {
  const v = await fixture({ dropFirst: true });
  try {
    await v
      .row(0)
      .getByRole("button", { name: "移除上传记录", exact: true })
      .click();
    await v.row(0).getByRole("alert").waitFor();
    await v.page.evaluate(() => {
      window.originalStorageSet = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key.startsWith("intake-cancel:"))
          throw new Error("synthetic storage failure");
        return window.originalStorageSet.call(this, key, value);
      };
    });
    await v
      .row(0)
      .getByRole("button", { name: "核对或重试移除", exact: true })
      .click();
    await v.row(0).getByRole("alert").filter({ hasText: "无法保存" }).waitFor();
    assert.equal(v.state.posts.length, 1);
    await v.page.evaluate(() => {
      Storage.prototype.setItem = window.originalStorageSet;
    });
    await v.page.reload();
    await v.row(0).getByRole("alert").waitFor();
    await v
      .row(0)
      .getByRole("button", { name: "核对或重试移除", exact: true })
      .click();
    await v.page.waitForFunction(
      (id) =>
        document.querySelector(`[data-guide-intake="${id}"]`)?.dataset.state ===
        "cancelled",
      ids[0],
    );
    assert.deepEqual(v.state.posts[1], v.state.posts[0]);
    await finish(v);
  } finally {
    await v.context.close();
  }
});
test("a terminal revision conflict permits a freshly confirmed operation", async () => {
  const v = await fixture({ dropFirst: true });
  try {
    await v
      .row(0)
      .getByRole("button", { name: "移除上传记录", exact: true })
      .click();
    await v.page.getByRole("alert").first().waitFor();
    await settled(v.page);
    v.state.revision = "revision-2";
    await v.page
      .getByRole("button", { name: /^(核对或重试移除|更新移除结果)$/ })
      .first()
      .click();
    await v
      .row(0)
      .getByRole("alert")
      .filter({ hasText: "记录已变化" })
      .waitFor();
    assert.equal(v.state.posts.length, 2);
    assert.deepEqual(v.state.posts[1], v.state.posts[0]);
    assert.equal(v.prompts.length, 1);
    await v
      .row(0)
      .getByRole("button", { name: "移除上传记录", exact: true })
      .click();
    await v.page.waitForFunction(
      (id) =>
        document.querySelector(`[data-guide-intake="${id}"]`)?.dataset.state ===
        "cancelled",
      ids[0],
    );
    assert.equal(v.state.posts.length, 3);
    assert.notEqual(v.state.posts[2].operationId, v.state.posts[0].operationId);
    assert.equal(v.state.posts[2].expectedRevision, "revision-2");
    assert.equal(v.prompts.length, 2);
    await finish(v);
  } finally {
    await v.context.close();
  }
});

test("a confirmed cancellation replay unlocks after another tab resumed the record, without cancelling the newer attempt", async () => {
  const v = await fixture({
    dropFirst: true,
    acceptFirst: true,
    failVerification: true,
  });
  try {
    await v
      .row(0)
      .getByRole("button", { name: "移除上传记录", exact: true })
      .click();
    await v.page.getByRole("alert").first().waitFor();
    await settled(v.page);
    v.state.cancelled.delete(ids[0]);
    v.state.processing = true;
    v.state.revision = "revision-2";
    await v.page
      .getByRole("button", { name: /^(核对或重试移除|更新移除结果)$/ })
      .first()
      .click();
    await v.page.waitForFunction(
      (id) =>
        document.querySelector(`[data-guide-intake="${id}"]`)?.dataset.state ===
        "processing",
      ids[0],
    );
    assert.equal(v.state.posts.length, 2);
    assert.deepEqual(v.state.posts[1], v.state.posts[0]);
    assert.equal(
      v.state.cancelled.has(ids[0]),
      false,
      "replayed receipt must not cancel the later resumed attempt",
    );
    assert.equal(await v.row(0).getAttribute("data-state"), "processing");
    assert.equal(
      await v
        .row(1)
        .getByRole("button", { name: "取消处理", exact: true })
        .isEnabled(),
      true,
    );
    assert.equal(v.prompts.length, 1);
    await finish(v);
  } finally {
    await v.context.close();
  }
});

test("a verified cancellation followed by a failed fresh read only retries GET, even if the record later resumes", async () => {
  const v = await fixture({ failVerification: true });
  try {
    await v
      .row(0)
      .getByRole("button", { name: "移除上传记录", exact: true })
      .click();
    await v.page.getByRole("alert").filter({ hasText: "移除已确认" }).waitFor();
    await settled(v.page);
    v.state.cancelled.delete(ids[0]);
    v.state.processing = true;
    v.state.revision = "revision-2";
    await v.page
      .getByRole("button", { name: /^(核对或重试移除|更新移除结果)$/ })
      .first()
      .click();
    await v.page.waitForFunction(
      (id) =>
        document.querySelector(`[data-guide-intake="${id}"]`)?.dataset.state ===
        "processing",
      ids[0],
    );
    assert.equal(
      v.state.posts.length,
      1,
      "known original cancellation needs only current-state reads",
    );
    assert.equal(v.state.cancelled.has(ids[0]), false);
    assert.equal(await v.row(0).getAttribute("data-state"), "processing");
    await finish(v);
  } finally {
    await v.context.close();
  }
});

for (const width of [375, 390, 1280])
  test(`queue shows negotiated coverage and failure facts at ${width}px`, async () => {
    const base = (id, name, state) => ({
      intakeId: id,
      filename: name,
      courseId: course,
      courseName: "Synthetic course",
      uploadedAt: "2026-10-28T00:00:00Z",
      updatedAt: "2026-10-28T00:00:01Z",
      generateExercises: false,
      state,
      stage: null,
      errorCode: state === "failed" ? "INVALID_INPUT" : null,
      materialVersionId:
        state === "archived" ? "cccccccc-cccc-4ccc-8ccc-cccccccccccc" : null,
      reviewRequired: false,
    });
    const oldId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const emptyTextId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const expiredId = "ffffffff-ffff-4fff-8fff-ffffffffffff";
    const v = await fixture({
      items: [
        {
          ...base(ids[0], "Synthetic archived.pdf", "archived"),
          generateExercises: true,
          coverage: {
            totalPages: 9,
            textLayerEmptyPages: 3,
            visualPagesProvided: 8,
          },
        },
        {
          ...base(ids[1], "Synthetic too large.docx", "failed"),
          failureDiagnostic: "source_characters",
        },
        base(oldId, "Synthetic old.pdf", "failed"),
        {
          ...base(emptyTextId, "Synthetic mixed.pdf", "archived"),
          generateExercises: true,
          coverage: {
            totalPages: 9,
            textLayerEmptyPages: 2,
            visualPagesProvided: null,
          },
        },
        {
          ...base(expiredId, "Synthetic expired.pdf", "failed"),
          errorCode: "RECLAIMED",
          failureDiagnostic: "source_characters",
          coverage: {
            totalPages: 9,
            textLayerEmptyPages: null,
            visualPagesProvided: 8,
          },
        },
      ],
    });
    try {
      await v.page.setViewportSize({ width, height: 900 });
      await v
        .row(0)
        .getByText(
          "只提供了前 8 页截图供识别；其余页面未提供截图，请在原件可用时查看。",
          { exact: true },
        )
        .waitFor();
      await v
        .row(1)
        .getByText(
          "提取的文字超过自动整理上限。请查看处理状态，或拆分文件后重新上传。",
          { exact: true },
        )
        .waitFor();
      await v.page
        .locator(`[data-guide-intake="${oldId}"]`)
        .getByText("没能完成处理。请点击“查看处理状态”，检查已保留的内容。", {
          exact: true,
        })
        .waitFor();
      await v.page
        .locator(`[data-guide-intake="${emptyTextId}"]`)
        .getByText(
          "2 页没有提取到文字，可能是空白页或图片页，请在原件可用时查看。",
          {
            exact: true,
          },
        )
        .waitFor();
      const expired = v.page.locator(`[data-guide-intake="${expiredId}"]`);
      await expired
        .getByText(
          "文件已过保留期，系统已停止处理，原件可能已删除。如需继续，请重新选择文件上传。",
          { exact: true },
        )
        .waitFor();
      assert.equal(
        await expired.getByText("原件已保留", { exact: false }).count(),
        0,
      );
      assert.equal(
        await expired.getByText("截图供识别", { exact: false }).count(),
        0,
      );
      assert.equal(
        await v.page.getByText("只识别了前8页", { exact: false }).count(),
        0,
      );
      assert.equal(
        await v.page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth + 1,
        ),
        false,
      );
      assert.ok(
        v.state.requests.some(
          (r) =>
            r.path.endsWith("/queue") &&
            r.headers["x-workbench-queue-summary"] === "facts-v2",
        ),
      );
      assert.deepEqual(v.errors, []);
      await v.page.screenshot({
        path: `/tmp/unnc-intake-facts-queue-${width}.png`,
        fullPage: true,
      });
    } finally {
      await v.context.close();
    }
  });

test("failed queue item opens manual recovery when its old course is unavailable", async () => {
  const receipt = {
    receiptId: "11111111-1111-4111-8111-111111111112",
    intakeId: ids[0],
    accountId: account,
    serverSha256: "a".repeat(64),
    byteLength: 32,
    originalId: "11111111-1111-4111-8111-111111111113",
    verifiedAt: "2026-10-28T00:00:00Z",
    materialVersionId: null,
    committedAt: null,
  };
  const v = await fixture({
    items: [
      {
        intakeId: ids[0],
        filename: "Synthetic source.pdf",
        courseId: course,
        courseName: "Removed course",
        uploadedAt: "2026-10-28T00:00:00Z",
        updatedAt: "2026-10-28T00:00:01Z",
        generateExercises: false,
        state: "failed",
        stage: null,
        errorCode: "INVALID_INPUT",
        materialVersionId: null,
        reviewRequired: false,
        failureDiagnostic: "source_characters",
      },
    ],
    statusOverride: {
      state: "awaiting_confirmation",
      receipt,
      draft: null,
      failure: { code: "INVALID_INPUT", retryable: false },
      failureDiagnostic: "source_characters",
      modelJob: {
        operationId: ids[1],
        state: "failed",
        revision: "model-1",
        attempt: 1,
      },
    },
  });
  try {
    await v
      .row(0)
      .getByRole("button", { name: "查看处理状态", exact: true })
      .click();
    const dialog = v.page.getByRole("dialog", { name: "核对资料" });
    await dialog.getByLabel("课程", { exact: true }).waitFor();
    await dialog.getByLabel("课程", { exact: true }).selectOption("__new__");
    await dialog.getByLabel("课程名称", { exact: true }).waitFor();
    assert.equal(v.state.posts.length, 0);
    assert.deepEqual(v.errors, []);
  } finally {
    await v.context.close();
  }
});

test("a retention-ended reclaimed card can be removed from the attention queue", async () => {
  const expiredId = ids[0];
  const v = await fixture({
    items: [
      {
        intakeId: expiredId,
        filename: "3. Hilmers et al_副本.pdf",
        courseId: course,
        courseName: "CCRT",
        uploadedAt: "2026-11-04T13:39:00.000Z",
        updatedAt: "2026-11-11T13:39:00.000Z",
        generateExercises: true,
        state: "failed",
        stage: null,
        errorCode: "RECLAIMED",
        materialVersionId: null,
        reviewRequired: true,
      },
    ],
    statusOverride: {
      state: "reclaimed",
      failure: null,
      retentionUntil: "2026-11-11T13:39:00.000Z",
    },
  });
  try {
    const row = v.row(0);
    await row
      .getByText(
        "文件已过保留期，系统已停止处理，原件可能已删除。如需继续，请重新选择文件上传。",
        { exact: true },
      )
      .waitFor();
    await row
      .getByRole("button", { name: "移除上传记录", exact: true })
      .click();
    await v.page.waitForFunction(
      (id) =>
        document.querySelector(`[data-guide-intake="${id}"]`)?.dataset.state ===
        "cancelled",
      expiredId,
    );
    assert.equal(
      await row.getByText("当前状态不支持移除", { exact: false }).count(),
      0,
    );
    assert.match(v.prompts[0], /不会重新识别或扣额/);
    assert.equal(/原件按原暂存期限保留/.test(v.prompts[0]), false);
    assert.equal(v.state.posts.length, 1);
    assert.equal(v.state.posts[0].expectedRevision, "revision-1");
    await v.page
      .getByText("已从待处理列表移出。不会重新识别或扣额。", { exact: true })
      .waitFor();
    assert.equal(
      await v.page
        .getByRole("button", { name: "移除上传记录", exact: true })
        .count(),
      0,
    );
    await finish(v);
  } finally {
    await v.context.close();
  }
});

test("a fresh queue revision allows a single confirmed removal without status round trips", async () => {
  const v = await fixture({ fast: true, slowId: ids[0] });
  try {
    const row = v.row(0);
    await row
      .getByRole("button", { name: "移除上传记录", exact: true })
      .click();
    await v.state.slowStartedPromise;
    assert.equal(v.prompts.length, 0);
    assert.equal(v.state.posts.length, 1);
    assert.equal(v.state.posts[0].expectedRevision, v.state.revision);
    assert.equal(v.state.statusReads ?? 0, 0);
    assert.notEqual(await row.getAttribute("data-state"), "cancelled");
    v.state.releaseSlow();
    await v.page.waitForFunction(
      (id) =>
        document.querySelector('[data-guide-intake="' + id + '"]')?.dataset
          .state === "cancelled",
      ids[0],
    );
    assert.equal(v.state.statusReads ?? 0, 0);
    await finish(v);
  } finally {
    v.state.releaseSlow?.();
    await v.context.close();
  }
});

test("fast cancellation takes over a manual refresh without locking the queue", async () => {
  const v = await fixture({ fast: true });
  let release;
  const hold = new Promise((resolve) => (release = resolve));
  try {
    let first = true;
    await v.page.route("**/intake/queue?**", async (r) => {
      if (first) {
        first = false;
        await hold;
      }
      await r.continue();
    });
    const started = v.page.waitForRequest((r) =>
      r.url().includes("/intake/queue?"),
    );
    await v.page.getByRole("button", { name: "刷新进度", exact: true }).click();
    await started;
    await v
      .row(0)
      .getByRole("button", { name: "移除上传记录", exact: true })
      .click();
    await v.page.waitForFunction(
      (id) =>
        document.querySelector('[data-guide-intake="' + id + '"]')?.dataset
          .state === "cancelled",
      ids[0],
    );
    await settled(v.page);
    assert.ok(
      await v.page
        .getByRole("button", { name: "刷新进度", exact: true })
        .isEnabled(),
    );
    assert.equal(v.state.posts.length, 1);
    await finish(v);
  } finally {
    release();
    await v.context.close();
  }
});

for (const applied of [false, true])
  test(
    "direct removal resumes a lost reply without another prompt, applied=" +
      applied,
    async () => {
      const v = await fixture({
        fast: true,
        dropFirst: true,
        acceptFirst: applied,
      });
      try {
        await v
          .row(0)
          .getByRole("button", { name: "移除上传记录", exact: true })
          .click();
        await v.page.waitForFunction(
          (id) =>
            document.querySelector('[data-guide-intake="' + id + '"]')?.dataset
              .state === "cancelled",
          ids[0],
        );
        assert.equal(v.prompts.length, 0);
        assert.equal(v.state.posts.length, applied ? 1 : 2);
        if (!applied) assert.deepEqual(v.state.posts[0], v.state.posts[1]);
        await finish(v);
      } finally {
        await v.context.close();
      }
    },
  );

const failedImageRows = () =>
  Array.from({ length: 9 }, (_, index) => ({
    intakeId: index === 3 ? ids[0] : crypto.randomUUID(),
    filename: "课程截图-" + index + ".png",
    courseId: course,
    courseName: "Synthetic course",
    uploadedAt: "2026-10-28T00:00:00Z",
    updatedAt: "2026-10-28T00:00:01Z",
    generateExercises: true,
    state: "failed",
    stage: "recognize",
    parseProgress: { parsedPages: 1, totalPages: 1 },
    errorCode: "UNSAFE_OUTPUT",
    materialVersionId: null,
    reviewRequired: true,
  }));

test("phone image failure distinguishes upload from AI and removal stays in the current list", async () => {
  const items = failedImageRows();
  const v = await fixture({ items });
  try {
    await v.page.setViewportSize({ width: 390, height: 720 });
    const card = v.row(0);
    await card.getByText("图片已上传，AI 整理失败", { exact: true }).waitFor();
    assert.doesNotMatch(await card.innerText(), /可能未识别到文字|继续读取/);
    await card.getByRole("button", { name: "重新识别图片" }).waitFor();
    const remove = card.getByRole("button", { name: "移除上传记录" });
    await remove.evaluate((node) => node.scrollIntoView({ block: "center" }));
    const top = await v.page.evaluate(() => scrollY);
    assert.ok(top > 500);
    await remove.click();
    await remove.waitFor({ state: "hidden" });
    await v.page.waitForFunction(
      () => !document.querySelector('[data-state="failed"] button:disabled'),
    );
    await v.page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() => resolve(true)),
          ),
        ),
    );
    assert.ok(Math.abs((await v.page.evaluate(() => scrollY)) - top) < 120);
    assert.equal(v.state.posts.length, 1);
    assert.equal(
      v.state.requests.some((req) =>
        req.path.endsWith("/failed-text-batch-retry"),
      ),
      false,
    );
    assert.deepEqual(v.errors, []);
  } finally {
    await v.context.close();
  }
});

test("image recognition retries once on request and requires review before saving", async () => {
  const v = await fixture({ items: failedImageRows() });
  try {
    const requests = [];
    await v.page.route("**/intake/enqueue", (route) => {
      requests.push(route.request().postDataJSON());
      return route.fulfill({
        json: status(ids[0], { ...v.state, processing: true }),
      });
    });
    assert.equal(requests.length, 0);
    await v.row(0).getByRole("button", { name: "重新识别图片" }).click();
    await v.page.getByText(/图片已加入识别队列/).waitFor();
    assert.equal(requests.length, 1);
    assert.equal(requests[0].intakeId, ids[0]);
    assert.deepEqual(requests[0].autoProcess, {
      courseId: course,
      generateExercises: true,
      reviewBeforeArchive: true,
    });
  } finally {
    await v.context.close();
  }
});

for (const changed of [false, true]) {
  test(`completed draft deletion checks the confirmed revision (changed=${changed})`, async () => {
    const v = await fixture({ review: true, bumpRevisionOnConfirm: changed });
    try {
      const row = v.row(0);
      const remove = row.getByRole("button", { name: "删除草稿", exact: true });
      await remove.click();
      if (changed) {
        await row.getByText(/草稿已更新，本次未删除/).waitFor();
        assert.equal(v.state.posts.length, 0);
        await remove.click();
      }
      await v.page.waitForFunction(
        (id) =>
          document.querySelector(`[data-guide-intake="${id}"]`)?.dataset
            .state === "cancelled",
        ids[0],
      );
      assert.equal(v.prompts.length, changed ? 2 : 1);
      assert.match(v.prompts[0], /原文件/);
      assert.equal(v.state.posts.length, 1);
      assert.equal(v.state.posts[0].expectedRevision, v.state.revision);
      await finish(v);
    } finally {
      await v.context.close();
    }
  });
}

test("deleting a completed review clears its D1 draft and preserves original bytes and usage", async (t) => {
  const { recoveryFixture } =
    await import("../fixtures/legacy-recovery-fixture.mjs");
  const f = await recoveryFixture(t, { origin });
  const id = f.automaticDraft.intakeId;
  const record = await f.read(id);
  record.autoProcess.state = "needs_review";
  record.autoProcess.errorCode = null;
  await f.save(record);
  const originals = structuredClone(f.objects);
  const fees = await f.fees();
  const counts = { ...f.counters };
  const v = await fixture();
  try {
    const writes = [];
    await v.page.route("**/api/local/v2/intake/**", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const options = { method: request.method() };
      if (options.method !== "GET") {
        writes.push(url.pathname);
        if (!url.pathname.endsWith("/cancel")) return route.abort();
        options.input = request.postDataJSON();
      }
      const local = await f.request(
        account,
        url.pathname + url.search,
        options,
      );
      for (const [key, value] of Object.entries(request.headers()))
        if (key.startsWith("x-workbench-") && key !== "x-workbench-csrf")
          local.headers.set(key, value);
      const response = await f.api.cloudRequest(local, f.env);
      await route.fulfill({
        status: response.status,
        json: await response.json(),
      });
    });
    await v.page.setViewportSize({ width: 390, height: 740 });
    await v.page.reload();
    const row = v.page.locator(`[data-guide-intake="${id}"]`);
    await row.getByRole("button", { name: "删除草稿", exact: true }).click();
    await row.getByText("已取消处理", { exact: true }).waitFor();
    const removed = await f.status(id);
    assert.equal(removed.state, "cancelled");
    assert.equal(removed.draft, null);
    assert.equal((await f.read(id)).draft, null);
    assert.deepEqual(writes, ["/api/local/v2/intake/cancel"]);
    assert.deepEqual(f.objects, originals);
    assert.deepEqual(await f.fees(), fees);
    assert.equal(f.counters.models, counts.models);
    assert.equal(f.counters.parsers, counts.parsers);
    await finish(v);
  } finally {
    await v.context.close();
  }
});
