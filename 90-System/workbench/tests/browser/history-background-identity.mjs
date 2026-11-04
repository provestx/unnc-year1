// Synthetic server and identities, exercising the actual history client.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const app = fileURLToPath(new URL("../..", import.meta.url));
const require = createRequire(app + "/package.json");
const { build } = require("esbuild");
const { chromium } = require("playwright");
const entry = `
import React,{useState,StrictMode} from 'react';import{createRoot}from'react-dom/client';
import {ViewReadCacheProvider,useRetainedState,useIdleMemoryWarm} from './hooks/use-retained-state';
import {HistoryWarmup} from './app/learning/HistoryWarmup';
import {invalidatePrivateReads,revalidateResultQueries} from './lib/device-result-cache';
const A='11111111-1111-4111-8111-111111111111',B='99999999-9999-4999-8999-999999999999';
const principal=id=>({kind:'account',accountId:id,dataOwner:id,grantRevision:'grant1',capabilities:['own:learning:read','own:learning:write']});
const monitorLoad=async signal=>{window.monitorCalls++;await new Promise((resolve,reject)=>{const id=setTimeout(resolve,100);signal.addEventListener('abort',()=>{clearTimeout(id);reject(Error('abort'))},{once:true})});return 'monitor'};
function Monitor({owner}){useIdleMemoryWarm('learning:monitor:'+owner,owner,monitorLoad,true,5000);return null}
function Writer(){const [,setHistory]=useRetainedState('learning:history',[]);window.newer=()=>setHistory([{summary:{materialTitle:'newer'}}]);return null}
function Read(){const [history]=useRetainedState('learning:history',[]);return <div id='result'>{history[0]?.summary?.materialTitle||'empty'}</div>}
function App(){const[owner,setOwner]=useState(A),[view,setView]=useState('home');window.invalidate=()=>invalidatePrivateReads(owner,['learning:']);window.rerun=()=>{invalidatePrivateReads(owner,['learning:']);revalidateResultQueries(owner,['learning:']);};window.unrelated=()=>invalidatePrivateReads(owner,['tasks:']);window.switchOwner=()=>setOwner(B);return <ViewReadCacheProvider scope={owner} accountId={owner} sessionToken='synthetic' navigationKey={view}><HistoryWarmup principal={principal(owner)} csrfToken='synthetic' enabled={view!=='history'}/><Writer/><Monitor owner={owner}/><button onClick={()=>setView('history')}>history</button>{view==='history'&&<Read/>}</ViewReadCacheProvider>};
window.monitorCalls=0;createRoot(document.getElementById('root')).render(<StrictMode><App/></StrictMode>);`;
const bundle = await build({
  stdin: { contents: entry, resolveDir: app, loader: "tsx" },
  bundle: true,
  write: false,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"development"' },
});
let reads = 0,
  delay = 100,
  title = "synthetic",
  scopeMode = "ok";
const requestHeaders = [];
const server = http.createServer((req, res) => {
  if (req.url === "/app.js") {
    res.setHeader("content-type", "text/javascript");
    return res.end(bundle.outputFiles[0].contents);
  }
  if (req.url === "/api/local/v2/learning/history") {
    reads++;
    requestHeaders.push([
      req.headers["x-workbench-read-scope"],
      req.headers["x-learning-history"],
    ]);
    const body = JSON.stringify({
      contractVersion: "unnc-stage2-v1",
      history: [
        {
          sessionId: "22222222-2222-4222-8222-222222222222",
          revision: "33333333-3333-4333-8333-333333333333",
          state: "active",
          createdAt: "2026-11-04T00:00:00.000Z",
          updatedAt: "2026-11-04T00:00:00.000Z",
          summary: {
            materialVersionId: "44444444-4444-4444-8444-444444444444",
            materialTitle: title,
            answeredQuestions: 0,
            totalQuestions: 1,
            hasFeedback: false,
            sourceAvailable: true,
            readOnly: false,
          },
        },
      ],
    });
    if (scopeMode === "401" || scopeMode === "403")
      res.statusCode = Number(scopeMode);
    res.setHeader("content-type", "application/json");
    if (scopeMode !== "missing") {
      res.setHeader(
        "X-Workbench-Read-Owner",
        scopeMode === "owner"
          ? "99999999-9999-4999-8999-999999999999"
          : "11111111-1111-4111-8111-111111111111",
      );
      res.setHeader(
        "X-Workbench-Read-Grant",
        scopeMode === "grant" ? "wrong" : "grant1",
      );
    }
    res.write(body.slice(0, 1));
    setTimeout(() => res.end(body.slice(1)), delay);
    return;
  }
  res.end('<div id="root"></div><script src="/app.js"></script>');
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || chromium.executablePath(),
  args: ["--no-sandbox"],
  headless: true,
});
test(
  "background identity errors discard only the matching history result",
  { timeout: 50000 },
  async (t) => {
    t.after(async () => {
      await browser.close();
      await new Promise((r) => server.close(r));
    });
    const page = await browser.newPage();
    async function untilReads(n) {
      const deadline = Date.now() + 6000;
      while (reads < n) {
        if (Date.now() > deadline)
          throw Error(`history request ${n} was not started (got ${reads})`);
        await new Promise((r) => setTimeout(r, 50));
      }
    }
    for (const mode of [
      "owner",
      "grant",
      "401",
      "403",
      "newer",
      "unrelated",
      "foreground",
      "timeout",
    ]) {
      reads = 0;
      scopeMode = "ok";
      delay = 100;
      await page.goto(origin);
      await untilReads(1);
      await page.waitForTimeout(250);
      scopeMode = ["401", "403", "grant"].includes(mode)
        ? mode
        : mode === "timeout"
          ? "ok"
          : "owner";
      delay = mode === "timeout" ? 2000 : 900;
      if (mode === "timeout")
        await page.evaluate(() => {
          const original = window.setTimeout;
          window.setTimeout = (callback, ms, ...args) =>
            original(callback, ms === 30000 ? 300 : ms, ...args);
        });
      await page.evaluate(() => window.rerun());
      await untilReads(2);
      if (mode === "newer") await page.evaluate(() => window.newer());
      if (mode === "unrelated") await page.evaluate(() => window.unrelated());
      if (mode === "foreground")
        await page.getByRole("button", { name: "history" }).click();
      await page.waitForTimeout(1100);
      if (mode !== "foreground")
        await page.getByRole("button", { name: "history" }).click();
      assert.equal(
        await page.locator("#result").textContent(),
        mode === "newer" ? "newer" : mode === "timeout" ? "synthetic" : "empty",
        mode,
      );
    }
  },
);
