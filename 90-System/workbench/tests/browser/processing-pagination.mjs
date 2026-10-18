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
    failTail = false;
  const reads = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname === "/api/local/v2/intake/queue") {
      assert.equal(req.method, "GET");
      reads.push(url.searchParams.get("cursor"));
      res.setHeader("Content-Type", "application/json");
      if (url.searchParams.has("cursor") && failTail) {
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
            : Array.from({ length: 20 }, (_, n) => item(n + 1)),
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
    stdin: {
      contents: `import {createRoot} from 'react-dom/client';import {ProcessingQueue} from '${app}/app/intake/ProcessingQueue.tsx';const noop=()=>{};createRoot(document.getElementById('root')).render(<ProcessingQueue principal={${JSON.stringify(principal)}} csrfToken="synthetic" courses={[]} onCourses={noop} onPractice={noop} onArchived={noop} onProtectionChange={noop} onBeforeWithdraw={async()=>false} onMaterialChange={noop}/>);`,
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
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.getByRole("button", { name: "读取更多资料" }).click();
  await page.getByRole("heading", { name: "Older active.png" }).waitFor();
  assert.equal(await page.locator(".processing-item").count(), 21);
  failTail = true;
  await page.clock.fastForward(5100);
  await page.getByRole("alert").waitFor();
  assert.equal(await page.locator(".processing-item").count(), 21);
  failTail = false;
  tailState = "processing";
  await page.clock.fastForward(5100);
  await page.locator('.processing-item[data-state="processing"]').waitFor();
  assert.equal(await page.locator(".processing-item").count(), 21);
  tailState = "archived";
  await page.clock.fastForward(5100);
  await page.waitForFunction(
    () =>
      document.querySelectorAll('.processing-item[data-state="archived"]')
        .length === 21,
  );
  const completedReads = reads.length;
  await page.clock.fastForward(10000);
  assert.equal(reads.length, completedReads);
  assert.deepEqual(errors, []);
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
  );
});
