// Actual ProcessingQueue/React, loopback HTTP and disposable D1. Read-only UI.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { legacyFixture } from "../fixtures/legacy-intake-fixture.mjs";
import { ALICE, BOB } from "../fixtures/stage2-runtime-fixture.mjs";
const app = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
const require = createRequire(app + "/package.json");
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");

test("mobile pending/review lists remove historical browsing while retaining pagination, retry and privacy fencing with GET only", async (t) => {
  const temp = fs.mkdtempSync("/tmp/legacy-intake-browser-");
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  let f,
    aliceBoot,
    bobBoot,
    failLegacy = false,
    failDetail = false,
    holdDetail = false,
    onHeld,
    release;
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
        calls.push({ method: req.method, url: req.url });
        assert.equal(req.method, "GET");
        let response;
        if (
          (failLegacy && req.url.includes("/intake/review")) ||
          (failDetail && req.url.includes("/intake/metadata"))
        ) {
          failLegacy = false;
          failDetail = false;
          response = Response.json(
            {
              contractVersion: "unnc-stage2-v1",
              error: {
                code: "UNAVAILABLE",
                retryable: true,
                requestId: crypto.randomUUID(),
              },
            },
            { status: 503 },
          );
        } else
          response = await f.api.cloudRequest(
            new Request(f.origin + req.url, {
              method: req.method,
              headers: req.headers,
            }),
            f.env,
          );
        if (holdDetail && req.url.includes("/intake/metadata")) {
          holdDetail = false;
          const gate = new Promise((resolve) => {
            release = resolve;
          });
          onHeld();
          await gate;
        }
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(Buffer.from(await response.arrayBuffer()));
        return;
      }
      if (req.url !== "/" && req.url !== "/bob") {
        res.writeHead(204);
        res.end();
        return;
      }
      const bob = req.url === "/bob";
      res.setHeader(
        "Set-Cookie",
        `workbench-local=${f.tokens.get(bob ? BOB : ALICE)}; HttpOnly; SameSite=Strict; Path=/`,
      );
      res.setHeader("Content-Type", "text/html");
      res.end(
        `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/harness.css"><div id="root"></div><script>window.boot=${JSON.stringify(bob ? bobBoot : aliceBoot)}</script><script src="/harness.js"></script>`,
      );
    } catch (error) {
      errors.push(error);
      res.writeHead(500);
      res.end("synthetic harness failed");
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  f = await legacyFixture(t, { origin, count: 27 });
  async function boot(owner) {
    const { contractVersion, ...principal } = await (
      await f.call(owner, "/me")
    ).json();
    void contractVersion;
    return {
      principal,
      csrfToken: await f.api.tokenHash("csrf:" + f.tokens.get(owner)),
      courses: owner === ALICE ? [f.course] : [],
    };
  }
  aliceBoot = await boot(ALICE);
  bobBoot = await boot(BOB);
  // Old manual staged work consumes capacity but never enters /queue. A newer
  // automatic row must not be the only immediately visible pending upload.
  for (const source of f.records.slice(2, 4)) {
    const record = structuredClone(source);
    record.status.state = "staged";
    record.status.failure = null;
    if (record.filename === "old-02.png") {
      record.status.state = "awaiting_confirmation";
      record.status.modelJob = {
        operationId: crypto.randomUUID(),
        state: "running",
        revision: record.status.revision,
        attempt: record.status.attempt,
      };
      record.workDeadline = new Date(Date.now() + 600000).toISOString();
    }
    await f.DB.prepare(
      "UPDATE material_intakes SET state=?,payload=? WHERE intake_id=?",
    )
      .bind(record.status.state, JSON.stringify(record), record.status.intakeId)
      .run();
  }
  // Retained failed work remains actionable; terminal history is not browsed.
  for (const source of f.records.slice(4)) {
    source.status.state = "failed";
    await f.DB.prepare(
      "UPDATE material_intakes SET state=?,payload=? WHERE intake_id=?",
    )
      .bind("failed", JSON.stringify(source), source.status.intakeId)
      .run();
  }
  const before = await f.snapshot();
  await build({
    stdin: {
      contents: `import {createRoot} from 'react-dom/client';import {ProcessingQueue} from '${app}/app/intake/ProcessingQueue.tsx';import '${app}/app/intake/processing-queue.css';createRoot(document.getElementById('root')).render(<ProcessingQueue {...window.boot} onCourses={()=>{}} onPractice={()=>{}} onArchived={()=>{}} onProtectionChange={()=>{}} onBeforeWithdraw={async()=>true} onMaterialChange={()=>{}}/>);`,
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
  await page.goto(origin);
  const pending = page.getByRole("region", {
    name: "占用上传名额的资料",
    exact: true,
  });
  await pending.getByText("old-02.png", { exact: true }).waitFor();
  await pending.getByText("old-03.png", { exact: true }).waitFor();
  await pending.getByText("automatic.png", { exact: true }).waitFor();
  assert.equal(await pending.locator("li").count(), 4);
  const executing = pending.locator("li").filter({ hasText: "old-02.png" });
  await executing.getByText("上传名额：占用", { exact: true }).waitFor();
  await executing.getByText("执行名额：占用", { exact: true }).waitFor();
  assert.match(await executing.textContent(), /服务器仍保留本次执行占位/);
  const queued = pending.locator("li").filter({ hasText: "old-03.png" });
  await queued.getByText("上传名额：占用", { exact: true }).waitFor();
  await queued.getByText("执行名额：不占用", { exact: true }).waitFor();
  assert.ok(calls.some((call) => call.url.includes("/intake/pending")));
  assert.doesNotMatch(await pending.textContent(), /FOREIGN_FILENAME_SENTINEL/);
  const history = page.getByRole("region", {
    name: "待核对资料",
    exact: true,
  });
  assert.equal(
    await page.getByRole("button", { name: "查看历史上传记录" }).count(),
    0,
  );
  await history.locator("li").nth(19).waitFor();
  assert.equal(await history.locator("li").count(), 20);
  assert.equal(
    calls.some((call) => call.url.includes("/legacy")),
    false,
  );
  failLegacy = true;
  await history.getByRole("button", { name: "读取更多待处理资料" }).click();
  await history.getByRole("alert").waitFor();
  assert.equal(await history.locator("li").count(), 20);
  const failedCursor = calls
    .filter((call) => call.url.includes("/review"))
    .at(-1).url;
  await history.getByRole("button", { name: "读取更多待处理资料" }).click();
  await history.locator("li").nth(22).waitFor();
  assert.equal(await history.locator("li").count(), 23);
  assert.equal(
    calls.filter((call) => call.url.includes("/review")).at(-1).url,
    failedCursor,
  );
  assert.equal(
    await history.getByText("old-01.png", { exact: true }).count(),
    0,
  );
  const retained = history.locator("li").filter({ hasText: "old-04.png" });
  failDetail = true;
  await retained.getByRole("button", { name: "查看状态" }).click();
  await retained.getByRole("alert").waitFor();
  await retained.getByRole("button", { name: "刷新这条状态" }).click();
  await retained.getByRole("button", { name: "刷新这条状态" }).waitFor();
  // Visible is not settled: the previous metadata request may still be busy.
  // Finish it before arming the next held response, or the fixture can hold
  // that previous request and deadlock on clicking its disabled refresh button.
  await retained
    .getByRole("button", { name: "刷新这条状态" })
    .click({ trial: true });
  assert.doesNotMatch(
    await page.locator("body").textContent(),
    /PRIVATE_DRAFT_BODY_SENTINEL|serverSha256|privateStorageKey|receiptId/,
  );
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
  }
  const held = new Promise((resolve) => {
    onHeld = resolve;
  });
  holdDetail = true;
  await retained.getByRole("button", { name: "刷新这条状态" }).click();
  await held;
  await page.evaluate(() =>
    document.documentElement.setAttribute(
      "data-workbench-revalidating",
      "true",
    ),
  );
  await page.waitForFunction(
    () => document.querySelectorAll(".legacy-intake-list li").length === 0,
  );
  await page.evaluate(() =>
    document.documentElement.removeAttribute("data-workbench-revalidating"),
  );
  const delivered = page.waitForResponse((response) =>
    response.url().includes("/intake/metadata"),
  );
  release();
  await delivered;
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  await history.locator("li").nth(19).waitFor();
  await page.goto(origin + "/bob");
  const bobPending = page.getByRole("region", {
    name: "占用上传名额的资料",
    exact: true,
  });
  await bobPending
    .getByText("FOREIGN_FILENAME_SENTINEL.png", { exact: true })
    .waitFor();
  assert.equal(await bobPending.locator("li").count(), 1);
  assert.doesNotMatch(
    await page.locator("body").textContent(),
    /old-00|old-04/,
  );
  assert.ok(calls.every((call) => call.method === "GET"));
  assert.deepEqual(await f.snapshot(), before);
  assert.deepEqual(errors, []);
  assert.deepEqual(pageErrors, []);
});
