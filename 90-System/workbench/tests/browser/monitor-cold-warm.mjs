// Synthetic idle-read tests; no live service or user data.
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
import React,{useState,StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import {ViewReadCacheProvider,useIdleMemoryWarm,useMemoryRead} from './hooks/use-retained-state';
import {invalidatePrivateReads} from './lib/device-result-cache';
const load=signal=>new Promise((resolve,reject)=>{window.calls++;const owner=window.owner;const n=window.calls;const timer=setTimeout(()=>resolve(owner+':'+n),1400);signal.addEventListener('abort',()=>{window.aborts++;clearTimeout(timer);reject(Error('abort'))},{once:true})});
function Warm({owner}){useIdleMemoryWarm('learning:monitor:'+owner,owner,load,true,5000);return null}
function Read({owner}){const x=useMemoryRead('learning:monitor:'+owner,load,{enabled:true,timeoutMs:5000});return <div id='result'>{x.value||'pending'}</div>}
function App(){const[owner,setOwner]=useState('A'),[screen,setScreen]=useState('home');window.owner=owner;window.invalidate=()=>invalidatePrivateReads(owner,['learning:']);window.switchOwner=()=>setOwner('B');return <ViewReadCacheProvider scope={owner} accountId={owner} sessionToken='session' navigationKey={screen}><Warm owner={owner}/><button onClick={()=>setScreen('monitor')}>monitor</button>{screen==='monitor'&&<Read owner={owner}/>}</ViewReadCacheProvider>}
createRoot(document.getElementById('root')).render(<StrictMode><App/></StrictMode>);`;
const compiled = await build({
  stdin: { contents: entry, resolveDir: app, loader: "tsx" },
  bundle: true,
  write: false,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"development"' },
});
const server = http.createServer((req, res) => {
  if (req.url === "/app.js") {
    res.setHeader("content-type", "text/javascript");
    return res.end(compiled.outputFiles[0].contents);
  }
  res.end(
    '<div id="root"></div><script>window.calls=0;window.aborts=0</script><script src="/app.js"></script>',
  );
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || chromium.executablePath(),
  args: ["--no-sandbox"],
  headless: true,
});
const origin = `http://127.0.0.1:${server.address().port}`;
test(
  "first idle read is adopted on click and stale account or invalidated results do not commit",
  { timeout: 30000 },
  async (t) => {
    t.after(async () => {
      await browser.close();
      await new Promise((r) => server.close(r));
    });
    const page = await browser.newPage();
    await page.goto(origin);
    await page.waitForFunction(() => window.calls === 1);
    await page.getByRole("button", { name: "monitor" }).click();
    await page.waitForFunction(
      () => document.querySelector("#result")?.textContent === "A:1",
    );
    assert.equal(await page.evaluate(() => window.calls), 1);
    await page.goto(origin);
    await page.waitForFunction(() => window.calls === 1);
    await page.evaluate(() => window.invalidate());
    await page.getByRole("button", { name: "monitor" }).click();
    await page.waitForFunction(
      () => document.querySelector("#result")?.textContent === "A:2",
    );
    assert.ok((await page.evaluate(() => window.aborts)) >= 1);
    await page.goto(origin);
    await page.waitForFunction(() => window.calls === 1);
    await page.evaluate(() => window.switchOwner());
    await page.getByRole("button", { name: "monitor" }).click();
    await page.waitForFunction(
      () => document.querySelector("#result")?.textContent === "B:2",
    );
    assert.ok((await page.evaluate(() => window.aborts)) >= 1);
    for (const condition of [
      "hidden",
      "maintenance",
      "saveData",
      "input",
      "write",
    ]) {
      const guarded = await browser.newPage();
      await guarded.addInitScript((condition) => {
        if (condition === "hidden")
          Object.defineProperty(document, "visibilityState", {
            configurable: true,
            value: "hidden",
          });
        if (condition === "saveData")
          Object.defineProperty(navigator, "connection", {
            configurable: true,
            value: { saveData: true },
          });
        if (condition === "maintenance")
          window.addEventListener("DOMContentLoaded", () =>
            document.documentElement.setAttribute(
              "data-workbench-maintenance",
              "",
            ),
          );
        if (condition === "input")
          window.addEventListener("DOMContentLoaded", () => {
            const input = document.createElement("input");
            document.body.append(input);
            input.focus();
          });
      }, condition);
      await guarded.goto(origin);
      if (condition === "write")
        await guarded.evaluate(() =>
          window.dispatchEvent(
            new CustomEvent("workbench-write-activity", {
              detail: { accountId: "A", active: true },
            }),
          ),
        );
      await guarded.waitForTimeout(1500);
      assert.equal(await guarded.evaluate(() => window.calls), 0, condition);
      if (condition === "input") {
        await guarded.evaluate(() => {
          document.activeElement.blur();
          document.dispatchEvent(new Event("scroll"));
        });
        await guarded.waitForTimeout(600);
        assert.equal(await guarded.evaluate(() => window.calls), 0);
        await guarded.waitForFunction(() => window.calls === 1);
      }
      await guarded.close();
    }
  },
);
