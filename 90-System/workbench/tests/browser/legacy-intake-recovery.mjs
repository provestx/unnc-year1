// Existing review/confirm/cancel routes, actual React and D1; synthetic seeding.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { recoveryFixture } from "../fixtures/legacy-recovery-fixture.mjs";
import { ALICE } from "../fixtures/stage2-runtime-fixture.mjs";
const app = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
const require = createRequire(app + "/package.json");
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");

test("mobile legacy/failed draft review and UNKNOWN result recovery never resend a model and preserve paid uncertainty", async (t) => {
  const temp = fs.mkdtempSync("/tmp/legacy-recovery-browser-");
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  let f,
    boot,
    loseConfirm = true,
    loseCancel = true;
  const calls = [],
    errors = [];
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
        for await (const chunk of req) chunks.push(chunk);
        const body = Buffer.concat(chunks);
        calls.push({
          url: req.url,
          method: req.method,
          input: body.length ? JSON.parse(body.toString()) : null,
        });
        assert.ok(
          req.method === "GET" || /\/intake\/(confirm|cancel)$/.test(req.url),
        );
        const response = await f.api.cloudRequest(
          new Request(f.origin + req.url, {
            method: req.method,
            headers: req.headers,
            ...(req.method === "POST" ? { body } : {}),
          }),
          f.env,
        );
        if (
          response.ok &&
          ((loseConfirm && req.url.endsWith("/confirm")) ||
            (loseCancel && req.url.endsWith("/cancel")))
        ) {
          if (req.url.endsWith("/confirm")) loseConfirm = false;
          else loseCancel = false;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end("{");
          return;
        }
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(Buffer.from(await response.arrayBuffer()));
        return;
      }
      if (req.url !== "/") {
        res.writeHead(204);
        res.end();
        return;
      }
      res.setHeader(
        "Set-Cookie",
        `workbench-local=${f.tokens.get(ALICE)}; HttpOnly; SameSite=Strict; Path=/`,
      );
      res.setHeader("Content-Type", "text/html");
      res.end(
        `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/harness.css"><div id="root"></div><script>window.boot=${JSON.stringify(boot)}</script><script src="/harness.js"></script>`,
      );
    } catch (error) {
      errors.push(error);
      res.writeHead(500);
      res.end("synthetic harness error");
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  f = await recoveryFixture(t, { origin });
  const { contractVersion, ...principal } = await (
    await f.call(ALICE, "/me")
  ).json();
  void contractVersion;
  boot = {
    principal,
    courses: [f.course],
    csrfToken: await f.api.tokenHash("csrf:" + f.tokens.get(ALICE)),
  };
  const counts = { ...f.counters },
    fees = await f.fees(),
    originals = [...f.objects.entries()].map(([key, value]) => [
      key,
      Uint8Array.from(value),
    ]);
  await build({
    stdin: {
      contents: `import {createRoot} from 'react-dom/client';import {ProcessingQueue} from '${app}/app/intake/ProcessingQueue.tsx';import '${app}/app/intake/processing-queue.css';createRoot(document.getElementById('root')).render(<ProcessingQueue {...window.boot} onCourses={()=>{document.body.dataset.courses='yes'}} onPractice={()=>{}} onArchived={()=>{}} onProtectionChange={value=>window.protected=value} onBeforeWithdraw={async()=>true} onMaterialChange={()=>{}}/>);`,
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
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE ?? "/usr/bin/chromium",
    args: ["--no-sandbox"],
    headless: true,
  });
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("dialog", (dialog) => dialog.accept());
  await page.goto(origin);
  const history = page.getByRole("region", {
    name: "历史上传记录",
    exact: true,
  });
  await history.getByRole("button", { name: "查看历史上传记录" }).click();
  const draftRow = history
    .locator("li")
    .filter({ hasText: "legacy-ready.pdf" });
  await draftRow.getByRole("button", { name: "继续核对并归档" }).click();
  let dialog = page.getByRole("dialog");
  await dialog
    .getByRole("button", { name: "确认保存资料与所选待办" })
    .waitFor();
  assert.equal(
    await dialog.getByRole("button", { name: "结束等待，保留原件" }).count(),
    0,
  );
  assert.equal(
    await dialog.getByRole("button", { name: "尝试自动整理" }).count(),
    0,
  );
  await dialog
    .getByRole("combobox", { name: "课程", exact: true })
    .selectOption(f.course.courseId);
  await dialog.getByRole("button", { name: "确认保存资料与所选待办" }).click();
  await dialog.getByRole("button", { name: "确认上次保存结果" }).waitFor();
  await dialog.getByRole("button", { name: "确认上次保存结果" }).click();
  await draftRow
    .locator(".legacy-intake-heading > span")
    .filter({ hasText: "已归档" })
    .waitFor();
  const confirmCalls = calls.filter((call) => call.url.endsWith("/confirm"));
  assert.equal(confirmCalls.length, 2);
  assert.deepEqual(confirmCalls[0].input, confirmCalls[1].input);
  const automatic = page
    .locator(".processing-item")
    .filter({ hasText: "automatic-archive-failed.pdf" });
  await automatic.getByRole("button", { name: "查看并核对结果" }).click();
  dialog = page.getByRole("dialog");
  await dialog
    .getByRole("button", { name: "确认保存资料与所选待办" })
    .waitFor();
  assert.equal(
    await dialog.getByRole("button", { name: "结束等待，保留原件" }).count(),
    0,
  );
  await dialog
    .getByRole("combobox", { name: "课程", exact: true })
    .selectOption(f.course.courseId);
  await dialog.getByRole("button", { name: "确认保存资料与所选待办" }).click();
  await automatic.getByRole("button", { name: "查看归档资料" }).waitFor();
  const unknownRow = history
    .locator("li")
    .filter({ hasText: "legacy-unknown.pdf" });
  await unknownRow.getByRole("button", { name: "核对上次识别结果" }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "核对上次识别结果" }).waitFor();
  assert.equal(
    await dialog.getByRole("button", { name: "尝试自动整理" }).count(),
    0,
  );
  assert.equal(
    await dialog.getByRole("button", { name: "重新验证并恢复" }).count(),
    0,
  );
  assert.equal(
    await dialog
      .getByRole("button", { name: "确认保存资料与所选待办" })
      .isDisabled(),
    true,
  );
  await dialog.getByRole("button", { name: "核对上次识别结果" }).click();
  await dialog.getByRole("button", { name: "结束等待，保留原件" }).click();
  await dialog.getByRole("button", { name: "核对上次取消结果" }).waitFor();
  await dialog.getByRole("button", { name: "核对上次取消结果" }).click();
  await dialog.getByText(/此记录已结束等待，原件仍保留/).waitFor();
  const cancelled = calls.filter((call) => call.url.endsWith("/cancel"));
  assert.equal(cancelled.length, 2);
  assert.deepEqual(cancelled[0].input, cancelled[1].input);
  assert.equal(
    await dialog.getByRole("button", { name: "结束等待，保留原件" }).count(),
    0,
  );
  assert.equal(
    await dialog.getByRole("button", { name: "重新验证并恢复" }).count(),
    0,
  );
  await page.waitForFunction(() => window.protected === false);
  await dialog.getByRole("button", { name: "关闭核对" }).click();
  await unknownRow
    .locator(".legacy-intake-heading > span")
    .filter({ hasText: "已取消" })
    .waitFor();
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
  }
  assert.equal(f.counters.models, counts.models);
  assert.equal(f.counters.parsers, counts.parsers);
  assert.deepEqual(await f.fees(), fees);
  for (const [key, bytes] of originals)
    assert.deepEqual(f.objects.get(key), bytes);
  assert.equal(
    calls.some((call) => /\/intake\/(draft|resume|upload)$/.test(call.url)),
    false,
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(pageErrors, []);
});
