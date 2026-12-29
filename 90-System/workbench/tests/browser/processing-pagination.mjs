import { pdfjsCmapsPlugin } from "../../build/pdfjs-cmaps-plugin.mjs";
// Actual React/Chromium queue polling; loopback GET fixtures only, no AI/storage.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
const app = path.resolve(import.meta.dirname, "../.."),
  require = createRequire(app + "/package.json");
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");
test("loaded older active item survives polling, failed tail reads and final completion", async (t) => {
  const temp = fs.mkdtempSync("/tmp/queue-pagination-");
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const courseId = "22222222-2222-4222-8222-222222222222";
  const item = (n, state = "archived") => ({
    intakeId: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    filename: n === 21 ? "Older active.png" : `Archive ${n}.pdf`,
    courseId,
    courseName: "Synthetic",
    uploadedAt: "2026-10-18T01:00:00.000Z",
    updatedAt: "2026-10-18T01:00:00.000Z",
    generateExercises: false,
    state,
    stage: state === "archived" ? null : "parse",
    errorCode: null,
    materialVersionId:
      state === "archived" ? "33333333-3333-4333-8333-333333333333" : null,
    reviewRequired: false,
  });
  let tailState = "queued",
    firstActive = false,
    failTail = false,
    failAll = false,
    hold = false,
    release = () => {};
  const reads = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname === "/api/local/v2/intake/queue") {
      assert.equal(req.method, "GET");
      reads.push(url.searchParams.get("cursor"));
      if (hold)
        await new Promise((resolve) => {
          release = resolve;
        });
      res.setHeader("Content-Type", "application/json");
      if (failAll || (url.searchParams.has("cursor") && failTail)) {
        res.statusCode = 503;
        res.end(
          JSON.stringify({
            contractVersion: "unnc-stage2-v1",
            error: {
              code: "UNAVAILABLE",
              retryable: true,
              requestId: "synthetic-read",
            },
          }),
        );
        return;
      }
      res.end(
        JSON.stringify({
          contractVersion: "unnc-stage2-v1",
          items: url.searchParams.has("cursor")
            ? [item(21, tailState)]
            : Array.from({ length: 20 }, (_, n) =>
                item(n + 1, firstActive && n === 0 ? "processing" : "archived"),
              ),
          nextCursor: url.searchParams.has("cursor") ? null : "older",
        }),
      );
      return;
    }
    if (["/harness.js", "/harness.css"].includes(url.pathname)) {
      res.setHeader(
        "Content-Type",
        url.pathname.endsWith("js") ? "text/javascript" : "text/css",
      );
      res.end(fs.readFileSync(temp + url.pathname));
      return;
    }
    res.setHeader("Content-Type", "text/html");
    res.end(
      '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/harness.css"><div id="root"></div><script src="/harness.js"></script>',
    );
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  const principal = {
    kind: "account",
    accountId: "11111111-1111-4111-8111-111111111111",
    dataOwner: "11111111-1111-4111-8111-111111111111",
    username: "Synthetic",
    role: "user",
    capabilities: ["own:uploads:write", "own:intake:confirm"],
    grantRevision: "synthetic",
  };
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
      contents: `import {useState} from 'react';import {ViewReadCacheProvider} from '${app}/hooks/use-retained-state.tsx';import {createRoot} from 'react-dom/client';import {ProcessingQueue} from '${app}/app/intake/ProcessingQueue.tsx';const noop=()=>{};function App(){const[visible,setVisible]=useState(true),[scope,setScope]=useState('account-A');window.queueVisible=setVisible;window.queueScope=setScope;return <ViewReadCacheProvider scope={scope}>{visible&&<ProcessingQueue principal={${JSON.stringify(principal)}} csrfToken="synthetic" courses={[]} onCourses={noop} onPractice={noop} onArchived={noop} onProtectionChange={noop} onBeforeWithdraw={async()=>false} onMaterialChange={noop}/>}</ViewReadCacheProvider>}createRoot(document.getElementById('root')).render(<App/>);`,
      loader: "tsx",
      resolveDir: app,
    },
    outfile: temp + "/harness.js",
    bundle: true,
    jsx: "automatic",
    platform: "browser",
    format: "iife",
    nodePaths: [app + "/node_modules"],
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE ?? "/usr/bin/chromium",
    headless: true,
    args: ["--no-sandbox"],
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.clock.install();
  const tab = (name) =>
    page
      .getByRole("group", { name: "已读取的资料状态" })
      .getByRole("button", { name: new RegExp("^" + name + " ") });
  const expectWindow=async (count,shown)=>{
    assert.equal(await tab("全部").getAttribute("aria-label"),"全部 "+count);
    assert.equal(await page.locator(".processing-item").count(),shown);
  };
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.getByRole("button", { name: "读取更多资料" }).click();
  await page.getByRole("heading", { name: "Older active.png" }).waitFor();
  await expectWindow(21,6);
  failTail = true;
  await page.clock.fastForward(6100);
  await page.locator(".processing-error").waitFor();
  await expectWindow(21,6);
  failTail = false;
  tailState = "processing";
  await page.clock.fastForward(6100);
  await page.locator('.processing-item[data-state="processing"]').waitFor();
  await expectWindow(21,6);
  tailState = "archived";
  await page.clock.fastForward(6100);
  await page.waitForFunction(
    () =>
      document.querySelector('button[aria-label="已保存到课程 21"]')!==null,
  );
  const completedReads = reads.length;
  await page.clock.fastForward(10000);
  assert.equal(reads.length, completedReads);
  await tab("已保存到课程").click();
  await page.evaluate(() => window.queueVisible(false));
  hold = true;
  await page.evaluate(() => window.queueVisible(true));
  await page.waitForFunction(
    () => document.querySelector('button[aria-label="已保存到课程 21"]')!==null,
  );
  assert.equal(await tab("已保存到课程").getAttribute("aria-pressed"), "true");
  assert.doesNotMatch(
    await page.locator(".processing-summary").innerText(),
    /—/,
  );
  failAll = true;
  hold = false;
  release();
  await page.locator(".processing-error").waitFor();
  await expectWindow(21,5);
  // Fence superseded reads, retaining the confirmed window in the same identity.
  await page.evaluate(() =>
    window.dispatchEvent(new Event("workbench-private-write")),
  );
  await page.evaluate(() => window.queueVisible(false));
  await page.evaluate(() => window.queueVisible(true));
  await page.locator(".processing-error").waitFor();
  await expectWindow(21,5);
  assert.equal(await tab("已保存到课程").getAttribute("aria-pressed"), "true");
  assert.match(await page.locator(".processing-error").innerText(), /读取失败/);
  // Neither the account's data nor its view choices cross identity boundaries.
  await page.evaluate(() => window.queueScope("account-B"));
  await page.locator(".processing-error").waitFor();
  assert.equal(await tab("全部").count(),0);
  assert.equal(await page.locator(".processing-item").count(), 0);
  // Return to A after logout/remount also starts empty.
  await page.evaluate(() => window.queueScope("account-A"));
  await page.locator(".processing-error").waitFor();
  assert.equal(await page.locator(".processing-item").count(), 0);
  // An older read completing after a write cannot restore stale rows. A new
  // confirmed read in the same mount can warm the cache again.
  failAll = false;
  hold = true;
  const beforeSlowRead = reads.length;
  await page.getByRole("button", { name: "刷新进度", exact: true }).click();
  await page
    .locator('[data-first-practice="queue-refresh"]:disabled')
    .waitFor();
  while (reads.length === beforeSlowRead)
    await new Promise((resolve) => setTimeout(resolve, 5));
  await page.evaluate(() =>
    window.dispatchEvent(new Event("workbench-private-write")),
  );
  // The superseded result must be retried before the cache is warmed.
  hold = false;
  release();
  await page.locator('[data-first-practice="queue-refresh"]:enabled').waitFor();
  assert.ok(reads.length >= beforeSlowRead + 2);
  await page.waitForFunction(
    () => document.querySelector('button[aria-label="全部 20"]')!==null,
  );
  await page.evaluate(() => window.queueVisible(false));
  failAll = true;
  await page.evaluate(() => window.queueVisible(true));
  await page.locator(".processing-error").waitFor();
  await expectWindow(20,5);
  // Requesting an older result while an automatic poll owns the lock should
  // keep the filter and issue exactly one cursor read after that poll.
  failAll = false;
  firstActive = true;
  await page.getByRole("button", { name: "刷新进度", exact: true }).click();
  await page.locator('.processing-item[data-state="processing"]').waitFor();
  const search = page.getByLabel("搜索文件名或课程");
  const more = page.getByRole("button", { name: "读取更多资料", exact: true });
  await search.fill("Older");
  await page.getByText("已读取的 20 份资料中没有匹配项").waitFor();
  const start = reads.length;
  hold = true;
  const poll = page.waitForRequest((r) => r.url().includes("/intake/queue?"));
  try {
    await page.clock.fastForward(6100);
    await poll;
    await more.click();
    const loading = page.getByRole("button", { name: "正在读取更多资料…" });
    await loading.waitFor();
    assert.equal(await loading.isDisabled(), true);
  } finally {
    hold = false;
    release();
  }
  await page.getByRole("heading", { name: "Older active.png" }).waitFor();
  assert.deepEqual(reads.slice(start), [null, "older"]);
  assert.equal(await search.inputValue(), "Older");
  assert.equal(await page.locator(".processing-item").count(), 1);
  // Failed appends keep the current search and expose retry at the button.
  failTail = true;
  await page.reload();
  await more.waitFor();
  await search.fill("Older");
  await more.click();
  await page.locator(".processing-more [role=alert]").waitFor();
  failTail = false;
  await page.getByRole("button", { name: "重试读取更多资料" }).click();
  await page.getByRole("heading", { name: "Older active.png" }).waitFor();
  assert.equal(await search.inputValue(), "Older");
  assert.equal(await page.locator(".processing-more [role=alert]").count(), 0);
  assert.deepEqual(errors, []);
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
  );
});
