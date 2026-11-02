// Synthetic local HTTP only. No real account or model calls.
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
const root = path.resolve(import.meta.dirname, "../..");
const req = createRequire(path.join(root, "package.json"));
const { build } = createRequire(req.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = req("playwright");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "arrange-recovery-"));
const account = randomUUID(),
  other = randomUUID(),
  sessionA = randomUUID(),
  answerA = randomUUID(),
  sessionB = randomUUID(),
  answerB = randomUUID(),
  material = randomUUID();
await build({
  stdin: {
    contents: `import React,{useState} from 'react';import{createRoot}from'react-dom/client';import{useArrangeReview}from './app/learning/useArrangeReview';
function App(){const [cycle,setCycle]=useState('A'),[visible,setVisible]=useState(true),[out,setOut]=useState('');const account=location.search.includes('other')?'${other}':'${account}';const opts={accountId:account,csrfToken:'fixture',onSaved:()=>setOut('changed')};const a=useArrangeReview(opts),b=useArrangeReview(opts);const item={id:'same-question',materialVersionId:'${material}',sessionId:cycle==='A'?'${sessionA}':'${sessionB}',answerId:cycle==='A'?'${answerA}':'${answerB}'};window.go=async(date,second=false)=>{const value=await(second?b:a).arrange(item,date);setOut(value);return value};window.retry=async()=>{const value=await a.retry();setOut(value);return value};window.retry2=async()=>b.retry();window.cycle=()=>setCycle('B');window.hide=()=>setVisible(false);return <><p id="out">{out}</p><p id="pending">{a.pending?JSON.stringify(a.pending):'none'}</p><p id="pending2">{b.pending?JSON.stringify(b.pending):'none'}</p><p id="visible">{String(visible)}</p><p id="error">{a.error}</p></>};createRoot(document.getElementById('root')).render(<App/>);`,
    resolveDir: root,
    sourcefile: "recovery.tsx",
    loader: "tsx",
  },
  outfile: path.join(dir, "app.js"),
  bundle: true,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
});
let identity = account,
  mode = "unknown";
let holdIdentity = false,
  releaseIdentity;
const calls = [];
const receipts = new Map();
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://localhost");
  if (u.pathname === "/app.js") {
    res.setHeader("Content-Type", "text/javascript");
    return res.end(fs.readFileSync(path.join(dir, "app.js")));
  }
  if (u.pathname === "/api/local/v2/me") {
    if (holdIdentity)
      await new Promise((resolve) => {
        releaseIdentity = resolve;
      });
    res.setHeader("Content-Type", "application/json");
    if (identity === null) {
      res.writeHead(401);
      return res.end("{}");
    }
    return res.end(
      JSON.stringify({
        contractVersion: "unnc-stage2-v1",
        kind: "account",
        accountId: identity,
        dataOwner: identity,
      }),
    );
  }
  if (u.pathname.endsWith("/review-arrangement-receipt")) {
    res.setHeader("Content-Type", "application/json");
    const body = receipts.get(u.searchParams.get("operationId"));
    if (!body || mode === "unknown")
      return res.end(JSON.stringify({ saved: false }));
    const original = {
      id: "site_" + body.operationId,
      pageId: "site_" + body.operationId,
      title: "Synthetic",
      completed: false,
      archived: false,
      due: body.date,
      version: "v1",
      savedAt: new Date().toISOString(),
      reviewLink: {
        sessionId: body.sessionId,
        answerId: body.answerId,
        materialVersionId: mode === "forged" ? randomUUID() : material,
      },
    };
    return res.end(
      JSON.stringify({
        saved: true,
        operationId: body.operationId,
        committedTask: original,
        task: {
          ...original,
          completed: true,
          archived: true,
          due: "2026-12-31",
          version: "v2",
        },
      }),
    );
  }
  if (u.pathname.endsWith("/arrange-review")) {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks));
    calls.push(body);
    res.setHeader("Content-Type", "application/json");
    if (mode === "unknown") {
      receipts.set(body.operationId, structuredClone(body));
      return res.destroy();
    }
    if (mode === "reject") {
      res.writeHead(400);
      return res.end(
        JSON.stringify({
          contractVersion: "unnc-stage2-v1",
          error: {
            code: "INVALID_INPUT",
            retryable: false,
            requestId: randomUUID(),
          },
        }),
      );
    }
    if (receipts.has(body.operationId))
      assert.deepEqual(body, receipts.get(body.operationId));
    const original = {
      id: "site_" + body.operationId,
      pageId: "site_" + body.operationId,
      title: "Synthetic",
      completed: false,
      archived: false,
      due: body.date,
      version: "v1",
      savedAt: new Date().toISOString(),
      reviewLink: {
        sessionId: body.sessionId,
        answerId: body.answerId,
        materialVersionId: material,
      },
    };
    if (mode === "forged") original.reviewLink.materialVersionId = randomUUID();
    return res.end(
      JSON.stringify({
        saved: true,
        operationId: body.operationId,
        committedTask: original,
        task: {
          ...original,
          completed: true,
          archived: true,
          due: "2026-12-31",
          version: "v2",
        },
      }),
    );
  }
  res.setHeader("Content-Type", "text/html");
  res.end('<div id="root"></div><script src="/app.js"></script>');
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch({
  executablePath: "/usr/bin/chromium",
  headless: true,
  args: ["--no-sandbox"],
});
try {
  const page = await browser.newPage();
  const url = `http://127.0.0.1:${server.address().port}`;
  await page.goto(url);
  assert.equal(await page.evaluate(() => window.go("")), "not-sent");
  assert.equal(calls.length, 0);
  assert.equal(await page.locator("#pending").textContent(), "none");
  identity = other;
  assert.equal(await page.evaluate(() => window.go("2026-11-01")), "not-sent");
  assert.equal(calls.length, 0);
  assert.equal(await page.locator("#pending").textContent(), "none");
  identity = account;
  mode = "reject";
  assert.equal(await page.evaluate(() => window.go("2026-11-01")), "rejected");
  assert.equal(calls.length, 1);
  assert.equal(await page.locator("#pending").textContent(), "none");
  mode = "unknown";
  assert.equal(await page.evaluate(() => window.go("2026-11-01")), "unknown");
  const original = calls.at(-1);
  const unknownCount = calls.length;
  for (const call of calls.slice(1)) assert.deepEqual(call, original);
  await page.waitForFunction(
    () => document.querySelector("#pending2").textContent !== "none",
  );
  await page.evaluate(() => {
    window.cycle();
    window.hide();
  });
  assert.equal(
    await page.evaluate(() => window.go("2026-11-03", true)),
    "not-sent",
  );
  assert.equal(calls.length, unknownCount);
  await page.reload();
  await page.waitForFunction(
    () => document.querySelector("#pending").textContent !== "none",
  );
  identity = other;
  assert.equal(await page.evaluate(() => window.retry()), "unknown");
  assert.equal(calls.length, unknownCount);
  identity = null;
  assert.equal(await page.evaluate(() => window.retry()), "unknown");
  assert.equal(calls.length, unknownCount);
  identity = account;
  mode = "forged";
  assert.equal(await page.evaluate(() => window.retry()), "unknown");
  assert.notEqual(await page.locator("#pending").textContent(), "none");
  mode = "ok";
  assert.equal(await page.evaluate(() => window.retry()), "saved");
  assert.deepEqual(calls.at(-1), original);
  await page.waitForFunction(
    () => document.querySelector("#pending2").textContent === "none",
  );
  // Pending belongs to this account and survives a switch away and back.
  mode = "unknown";
  assert.equal(await page.evaluate(() => window.go("2026-11-02")), "unknown");
  const second = calls.at(-1);
  await page.goto(url + "/?other");
  await page.waitForFunction(
    () => document.querySelector("#pending").textContent === "none",
  );
  await page.goto(url);
  await page.waitForFunction(
    () => document.querySelector("#pending").textContent !== "none",
  );
  identity = account;
  mode = "ok";
  assert.equal(await page.evaluate(() => window.retry()), "saved");
  assert.deepEqual(calls.at(-1), second);
  // A second mounted entry cannot replay while the first preflight is still in flight.
  holdIdentity = true;
  await page.evaluate(() => {
    window.waitFirst = window.go("2026-11-07");
  });
  await page.waitForFunction(
    () => document.querySelector("#pending").textContent !== "none",
  );
  while (!releaseIdentity)
    await new Promise((resolve) => setTimeout(resolve, 5));
  const countBeforeConcurrentRetry = calls.length;
  assert.equal(await page.evaluate(() => window.retry2()), "not-sent");
  assert.equal(calls.length, countBeforeConcurrentRetry);
  holdIdentity = false;
  releaseIdentity();
  assert.equal(await page.evaluate(() => window.waitFirst), "saved");
  console.log(
    "PASS invalid/no request, definite rejection, unknown, cycle change, hidden suggestion, reload, identity mismatch/401/relogin, exact replay, latest archived task, account isolation, multiple mounted entry points",
  );
} finally {
  await browser.close();
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
