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
  };
}
before(async () => {
  await build({
    stdin: {
      contents: `import {createRoot} from 'react-dom/client';
import {ProcessingQueue} from './app/intake/ProcessingQueue';
const principal={kind:'account',accountId:'${account}',dataOwner:'${account}',username:'Synthetic',role:'user',capabilities:['own:uploads:write','own:intake:confirm'],grantRevision:'one'};
createRoot(document.getElementById('root')).render(<ProcessingQueue principal={principal} csrfToken="synthetic" courses={[]} onCourses={()=>{}} onPractice={()=>{}} onArchived={()=>{}} onBeforeWithdraw={async()=>true} onMaterialChange={()=>{}} onProtectionChange={()=>{}}/>);`,
      loader: "tsx",
      resolveDir: app,
    },
    outfile: path.join(temp, "harness.js"),
    bundle: true,
    platform: "browser",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    plugins:
      process.env.QUEUE_CANCEL_BASELINE === "1"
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
                        "d17f6ef:90-System/workbench/app/intake/ProcessingQueue.tsx",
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
        : [],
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
    s.requests.push({ method: req.method, path: u.pathname });
    if (u.pathname.endsWith("/queue"))
      return json({
        contractVersion: version,
        nextCursor: null,
        items: ids.map((id, index) => ({
          intakeId: id,
          filename: `Synthetic ${index + 1}.pdf`,
          courseId: course,
          courseName: "Synthetic course",
          uploadedAt: "2026-10-28T00:00:00Z",
          updatedAt: "2026-10-28T00:00:01Z",
          generateExercises: false,
          state: s.cancelled.has(id)
            ? "cancelled"
            : s.processing
              ? "processing"
              : "failed",
          stage: s.processing ? "parse" : null,
          errorCode: null,
          materialVersionId: null,
          reviewRequired: false,
        })),
      });
    if (u.pathname.endsWith("/pending"))
      return json({ contractVersion: version, nextCursor: null, items: [] });
    if (u.pathname.endsWith("/status")) {
      s.statusReads = (s.statusReads ?? 0) + 1;
      if (s.failVerification && s.statusReads === 2)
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
    assert.equal(otherLocked, true);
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
test("a lost cancellation response already applied on the server is reconciled by GET without another POST", async () => {
  const v = await fixture({ dropFirst: true, acceptFirst: true });
  try {
    await v
      .row(0)
      .getByRole("button", { name: "移除上传记录", exact: true })
      .click();
    await v.page.getByRole("alert").first().waitFor();
    await v.page
      .getByRole("button", { name: /^(核对或重试移除|更新移除结果)$/ })
      .first()
      .click();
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
test("declining cancellation sends no write and leaves other records usable", async () => {
  const v = await fixture({ processing: true, decline: true });
  try {
    await v
      .row(0)
      .getByRole("button", { name: "取消处理", exact: true })
      .click();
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
test("a retry conflict clears the pending lock and needs fresh user confirmation before a new operation", async () => {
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
    await v.page.waitForFunction(
      () =>
        ![...document.querySelectorAll("button")].some((b) =>
          /^(核对或重试移除|更新移除结果)$/.test(b.textContent),
        ),
    );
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
  const v = await fixture({ dropFirst: true, acceptFirst: true });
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
      () =>
        ![...document.querySelectorAll("button")].some((b) =>
          /^(核对或重试移除|更新移除结果)$/.test(b.textContent),
        ),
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
    await v.page
      .getByRole("alert")
      .filter({ hasText: "原移除操作已确认" })
      .waitFor();
    await settled(v.page);
    v.state.cancelled.delete(ids[0]);
    v.state.processing = true;
    v.state.revision = "revision-2";
    await v.page
      .getByRole("button", { name: /^(核对或重试移除|更新移除结果)$/ })
      .first()
      .click();
    await v.page.waitForFunction(
      () =>
        ![...document.querySelectorAll("button")].some((b) =>
          /^(核对或重试移除|更新移除结果)$/.test(b.textContent),
        ),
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
