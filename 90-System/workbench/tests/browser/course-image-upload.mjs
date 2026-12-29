// Real React modal and public routes with disposable D1; no paid AI or accounts.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
import { runtimeFixture, ALICE } from "../fixtures/stage2-runtime-fixture.mjs";
import { stage2Api } from "../fixtures/stage2-api.mjs";
import { stage3SchemaPlan } from "../../scripts/stage3-schema-plan.mjs";
import { screenshotPng, textPdf } from "../fixtures/stage2-dataset.mjs";
const app = path.resolve(import.meta.dirname, "../..");
const require = createRequire(app + "/package.json");
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const engines = require("playwright");
const engine = process.env.UPLOAD_BROWSER_ENGINE ?? "chromium";
assert.ok(["chromium", "webkit"].includes(engine));
test(`${engine}: mobile real React upload modal, MIME variants, rejection and lost response reach real D1`, async (t) => {
  const temp = fs.mkdtempSync("/tmp/ccrt-browser-");
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  let f,
    boot,
    loseResponse = false,
    denyNext = false;
  const trace = [],
    failures = [];
  const server = http.createServer(async (req, res) => {
    try {
      if (req.url === "/harness.js" || req.url === "/harness.css") {
        res.setHeader(
          "Content-Type",
          req.url.endsWith(".js") ? "text/javascript" : "text/css",
        );
        res.end(fs.readFileSync(temp + req.url));
        return;
      }
      if (req.url.startsWith("/api/")) {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const body = Buffer.concat(chunks);
        const headers = { ...req.headers };
        if (denyNext) {
          denyNext = false;
          headers.origin = "https://synthetic-denied.invalid";
        }
        const response = await f.api.cloudRequest(
          new Request(f.origin + req.url, {
            method: req.method,
            headers,
            ...(req.method === "POST" ? { body } : {}),
          }),
          f.env,
        );
        const fields = await new Response(body, {
          headers: req.headers,
        }).formData();
        trace.push({
          url: req.url,
          status: response.status,
          operationId: fields.get("operationId"),
          fields: [...fields.keys()],
        });
        if (loseResponse && response.ok) {
          loseResponse = false;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end("{");
          return;
        }
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(Buffer.from(await response.arrayBuffer()));
        return;
      }
      res.setHeader("Content-Type", "text/html");
      res.setHeader(
        "Set-Cookie",
        `workbench-local=${f.tokens.get(ALICE)}; HttpOnly; SameSite=Strict; Path=/`,
      );
      res.end(
        `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/harness.css"><div id="root"></div><script>window.boot=${JSON.stringify(boot)}</script><script src="/harness.js"></script>`,
      );
    } catch (e) {
      failures.push(e);
      res.writeHead(500);
      res.end("local harness failed");
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const api = await stage2Api(t);
  f = await runtimeFixture(t, {
    api,
    runtime: "D1",
    origin,
    runtimeOptions: { requestDrivenIntake: true },
    async beforeRuntime({ DB, run }) {
      for (const sql of stage3SchemaPlan("0010-owner-material-lifecycle.sql")
        .statements)
        await run(sql);
      api.bindAccountLifecycle(DB, []);
    },
    extendModules(ports, options, { DB }) {
      return api.createStage2Modules(DB, ports, {
        ...options,
        requestDrivenIntake: true,
      });
    },
  });
  const c = await f.call(ALICE, "/courses", {
    method: "POST",
    input: {
      contractVersion: "unnc-stage2-v1",
      operationId: crypto.randomUUID(),
      name: "CCRT",
      code: "CCRT",
      academicYear: "2026-2027",
      term: "other",
    },
  });
  assert.equal(c.status, 200);
  const { course } = await c.json();
  const me = await (await f.call(ALICE, "/me")).json();
  const { contractVersion, ...principal } = me;
  boot = {
    principal,
    exactCourses: [course],
    csrfToken: await api.tokenHash("csrf:" + f.tokens.get(ALICE)),
  };
  await build({
    stdin: {
      contents: `import {createRoot} from 'react-dom/client';import {IntakePanel} from '${app}/app/intake/IntakePanel.tsx';import {PracticeUploadCard} from '${app}/components/practice-upload-card.tsx';createRoot(document.getElementById('root')).render(<PracticeUploadCard floating canUpload open><IntakePanel {...window.boot} queueUploads onQueued={id=>document.body.dataset.queued=id}/></PracticeUploadCard>);`,
      resolveDir: app,
      loader: "tsx",
    },
    outfile: temp + "/harness.js",
    bundle: true,
    platform: "browser",
    format: "iife",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    nodePaths: [app + "/node_modules"],
  });
  const browser = await engines[engine].launch({
    ...(engine === "chromium"
      ? {
          executablePath:
            process.env.CHROMIUM_EXECUTABLE ?? "/usr/bin/chromium",
          args: ["--no-sandbox"],
        }
      : {}),
    headless: true,
  });
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));
  await page.goto(origin);
  assert.equal(
    await page.getByRole("dialog").evaluate((node) => node.matches(":modal")),
    true,
  );
  const policyReplies = [
    { status: 429, code: "USAGE_LIMIT", stage: "preflight" },
    { status: 503, code: "UNAVAILABLE", stage: "after_write_failure" },
    { status: 429, code: "USAGE_LIMIT", stage: "preflight" },
  ];
  const policyOperations = [];
  await page.route("**/api/local/v2/intake/upload", async (route) => {
    const reply = policyReplies.shift();
    if (!reply) return route.continue();
    const request = route.request();
    const fields = await new Response(request.postDataBuffer(), {
      headers: request.headers(),
    }).formData();
    policyOperations.push(fields.get("operationId"));
    await route.fulfill({
      status: reply.status,
      headers: {
        "Content-Type": "application/json",
        "X-Workbench-Upload-Reason": "ACTIVE_INTAKES",
        "X-Workbench-Upload-Stage": reply.stage,
      },
      body: JSON.stringify({
        contractVersion: "unnc-stage2-v1",
        error: {
          code: reply.code,
          retryable: reply.status === 503,
          requestId: crypto.randomUUID(),
        },
      }),
    });
  });
  await page.locator("input[type=file]").setInputFiles({
    name: "synthetic.png",
    mimeType: "image/png",
    buffer: Buffer.from(screenshotPng()),
  });
  await page.getByRole("button", { name: /^(直接保存到课程|上传并识别|上传并加入队列)$/ }).click();
  await page.getByRole("alert").filter({ hasText: "HTTP 429" }).waitFor();
  assert.equal(await page.locator("input[type=file]").isDisabled(), false);
  assert.match(
    await page.getByRole("alert").textContent(),
    /待处理资料数量.*核对计量/,
  );
  assert.doesNotMatch(
    await page.getByRole("alert").textContent(),
    /AI 额度|像素|清理/,
  );
  await page.getByRole("button", { name: /^(直接保存到课程|上传并识别|上传并加入队列)$/ }).click();
  await page.getByRole("alert").filter({ hasText: "HTTP 503" }).waitFor();
  assert.equal(await page.locator("input[type=file]").isDisabled(), true);
  assert.match(
    await page.getByRole("alert").textContent(),
    /结果尚未确认.*写入失败后观察到/,
  );
  await page.getByRole("button", { name: "重试同一次上传" }).click();
  await page.getByRole("alert").filter({ hasText: "HTTP 429" }).waitFor();
  assert.equal(await page.locator("input[type=file]").isDisabled(), true);
  assert.equal(
    await page
      .getByRole("button", { name: "更换课程", exact: true })
      .isDisabled(),
    true,
  );
  assert.equal(
    await page.getByRole("checkbox", { name: "识别扫描页文字与整理资料" }).isDisabled(),
    true,
  );
  assert.match(
    await page.getByRole("alert").textContent(),
    /上次上传结果仍未确认/,
  );
  assert.notEqual(policyOperations[0], policyOperations[1]);
  assert.equal(policyOperations[1], policyOperations[2]);
  assert.equal(trace.length, 0);
  await page.reload();
  denyNext = true;
  await page.locator("input[type=file]").setInputFiles({
    name: "IMG_5521.png",
    mimeType: "image/png",
    buffer: Buffer.from(screenshotPng()),
  });
  await page.getByRole("button", { name: /^(直接保存到课程|上传并识别|上传并加入队列)$/ }).click();
  await page.getByRole("alert").filter({ hasText: "HTTP 403" }).waitFor();
  assert.equal(await page.locator("input[type=file]").isDisabled(), false);
  assert.equal(
    await page
      .getByRole("button", { name: "更换课程", exact: true })
      .isDisabled(),
    false,
  );
  assert.equal(
    await page.getByRole("checkbox", { name: "识别扫描页文字与整理资料" }).isDisabled(),
    false,
  );
  assert.equal(
    (await f.DB.prepare("SELECT COUNT(*) n FROM material_intakes").first()).n,
    0,
  );
  await page.locator("input[type=file]").setInputFiles({
    name: "IMG_5521.png",
    mimeType: "image/png",
    buffer: Buffer.from(screenshotPng().subarray(0, 16)),
  });
  await page.getByRole("button", { name: /^(直接保存到课程|上传并识别|上传并加入队列)$/ }).click();
  await page.getByRole("alert").filter({ hasText: "HTTP 422" }).waitFor();
  const alert = await page.getByRole("alert").textContent();
  assert.match(alert, /错误编号/);
  assert.doesNotMatch(alert, /截止|分类/);
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
  );
  for (const mimeType of [
    "image/png",
    "image/x-png",
    "application/octet-stream",
    "",
  ]) {
    await page.reload();
    await page.locator("input[type=file]").setInputFiles({
      name: "IMG_5521.png",
      mimeType,
      buffer: Buffer.from(screenshotPng()),
    });
    await page.getByRole("checkbox", { name: "识别扫描页文字与整理资料" }).check();
    loseResponse = mimeType === "image/x-png";
    await page.getByRole("button", { name: /^(直接保存到课程|上传并识别|上传并加入队列)$/ }).click();
    if (mimeType === "image/x-png") {
      await page
        .getByRole("alert")
        .filter({ hasText: "INVALID_RESPONSE" })
        .waitFor();
      assert.equal(await page.locator("input[type=file]").isDisabled(), true);
      const first = trace.at(-1).operationId;
      denyNext = true;
      await page.getByRole("button", { name: "重试同一次上传" }).click();
      await page.getByRole("alert").filter({ hasText: "HTTP 403" }).waitFor();
      assert.equal(await page.locator("input[type=file]").isDisabled(), true);
      assert.equal(trace.at(-1).operationId, first);
      await page.getByRole("button", { name: "重试同一次上传" }).click();
      await page.waitForFunction(() => Boolean(document.body.dataset.queued));
      assert.equal(trace.at(-1).operationId, first);
    } else
      await page.waitForFunction(() => Boolean(document.body.dataset.queued));
  }
  await page.reload();
  const active = new TextEncoder().encode(
    new TextDecoder()
      .decode(textPdf())
      .replace("/Root 1 0 R >>", "/Root 1 0 R /OpenAction 7 0 R >>"),
  );
  await page.locator("input[type=file]").setInputFiles({
    name: "active.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(active),
  });
  const beforeUnsafe = trace.length;
  await page.getByRole("button", { name: /^(直接保存到课程|上传并识别|上传并加入队列)$/ }).click();
  await page.getByRole("alert").filter({ hasText: "UNSAFE_OUTPUT" }).waitFor();
  assert.match(
    await page.getByRole("alert").textContent(),
    /安全校验.*尚未上传/,
  );
  assert.doesNotMatch(await page.getByRole("alert").textContent(), /HTTP/);
  assert.equal(trace.length, beforeUnsafe);
  await page.locator("input[type=file]").setInputFiles({
    name: "lecture.pdf",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(
      textPdf(
        "The /Encrypt dictionary and /OpenAction entry are lecture text.",
      ),
    ),
  });
  await page.getByRole("button", { name: /^(直接保存到课程|上传并识别|上传并加入队列)$/ }).click();
  await page.waitForFunction(() => Boolean(document.body.dataset.queued));
  assert.equal(trace.length, 9);
  assert.equal(trace.filter((row) => row.status === 200).length, 6);
  assert.equal(
    (await f.DB.prepare("SELECT COUNT(*) n FROM material_intakes").first()).n,
    5,
  );
  assert.equal(
    (await f.DB.prepare("SELECT COUNT(*) n FROM material_model_calls").first())
      .n,
    0,
  );
  for (const row of trace)
    for (const field of ["classification", "tasks", "deadline"])
      assert.equal(row.fields.includes(field), false);
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
  );
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(failures, []);
  console.log(
    "UPLOAD_BROWSER_EVIDENCE",
    JSON.stringify({
      engine,
      uploads: 5,
      requests: 9,
      lostResponseReplayedSameOperation: true,
      width: 390,
      paidCalls: 0,
    }),
  );
});
