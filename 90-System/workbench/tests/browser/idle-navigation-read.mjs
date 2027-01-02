// Synthetic browser-only test; no account data or external service.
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
import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ViewReadCacheProvider,useMemoryRead} from './hooks/use-retained-state';
const realNow=Date.now; window.offset=0; Date.now=()=>realNow()+window.offset;
function Read({name,owner}) { const read=useMemoryRead('tasks:'+name,async signal=>{ window.calls.push(owner+':'+name); await new Promise((resolve,reject)=>{ const id=setTimeout(resolve,name==='busy'?4000:window.delay); signal.addEventListener('abort',()=>{clearTimeout(id);window.aborts++;reject(new Error('aborted'))},{once:true}); }); return owner+':'+name+':'+window.calls.filter(x=>x===owner+':'+name).length; },{enabled:true,timeoutMs:6000}); return <span id={name}>{read.value||'loading'}</span> }
function App(){const [page,setPage]=useState('one'),[owner,setOwner]=useState('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'); window.move=setPage;window.owner=setOwner; return <ViewReadCacheProvider scope={owner} accountId={owner} sessionToken='synthetic' navigationKey={page}><input id='input'/>{page==='one'&&<Read name='one' owner={owner}/ >}{page==='two'&&<Read name='two' owner={owner}/ >}{page==='busy'&&<Read name='busy' owner={owner}/ >}</ViewReadCacheProvider>};
window.calls=[];window.aborts=0;window.delay=100;createRoot(document.getElementById('root')).render(<App/>);`;
const compiled = await build({
  stdin: { contents: entry, resolveDir: app, loader: "tsx" },
  bundle: true,
  write: false,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
});
const server = http.createServer((req, res) => {
  if (req.url === "/app.js") {
    res.setHeader("content-type", "text/javascript");
    return res.end(compiled.outputFiles[0].contents);
  }
  res.end(
    '<!doctype html><div id="root"></div><script src="/app.js"></script>',
  );
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch({
  executablePath: "/usr/bin/chromium",
  args: ["--no-sandbox"],
  headless: true,
});
test(
  "idle navigation warms one stale visited read and respects active work and identity",
  { timeout: 30000 },
  async (t) => {
    t.after(async () => {
      await browser.close();
      await new Promise((r) => server.close(r));
    });
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.waitForFunction(() =>
      document.querySelector("#one")?.textContent.endsWith(":1"),
    );
    await page.evaluate(() => {
      window.offset += 16000;
      window.move("away");
    });
    await page.waitForFunction(() => window.calls.length === 2);
    await page.waitForTimeout(250);
    await page.evaluate(() => window.move("one"));
    await page.waitForFunction(() =>
      document.querySelector("#one")?.textContent.endsWith(":2"),
    );
    assert.equal(await page.evaluate(() => window.calls.length), 2);
    await page.evaluate(() => {
      window.offset += 16000;
      window.delay = 4000;
      window.move("away");
    });
    await page.waitForFunction(
      () => window.calls.filter((x) => x.endsWith(":one")).length === 3,
    );
    await page.evaluate(() =>
      document.dispatchEvent(new Event("pointerdown", { bubbles: true })),
    );
    await page.waitForFunction(() => window.aborts > 0);
    await page.evaluate(() => {
      window.delay = 100;
      window.move("one");
    });
    await page.waitForFunction(() =>
      document.querySelector("#one")?.textContent.endsWith(":4"),
    );
    await page.evaluate(() => {
      window.offset += 16000;
      window.move("busy");
    });
    await page.waitForFunction(() =>
      window.calls.some((x) => x.endsWith(":busy")),
    );
    await page.waitForTimeout(1600);
    assert.equal(
      await page.evaluate(
        () => window.calls.filter((x) => x.endsWith(":one")).length,
      ),
      4,
    );
    await page.evaluate(() => window.move("away"));
    await page.locator("#input").focus();
    await page.evaluate(() => window.move("focus"));
    await page.waitForTimeout(1600);
    assert.equal(
      await page.evaluate(
        () => window.calls.filter((x) => x.endsWith(":one")).length,
      ),
      4,
    );
    await page.locator("#input").blur();
    await page.evaluate(() => {
      window.dispatchEvent(
        new CustomEvent("workbench-write-activity", {
          detail: {
            accountId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            active: true,
          },
        }),
      );
      window.move("writing");
    });
    await page.waitForTimeout(1600);
    assert.equal(
      await page.evaluate(
        () => window.calls.filter((x) => x.endsWith(":one")).length,
      ),
      4,
    );
    await page.evaluate(() =>
      window.owner("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"),
    );
    await page.evaluate(() => window.move("other"));
    await page.waitForTimeout(1400);
    assert.equal(
      await page.evaluate(
        () => window.calls.filter((x) => x.startsWith("bbbb")).length,
      ),
      0,
    );
    await page.evaluate(() => window.move("one"));
    await page.waitForFunction(() =>
      document.querySelector("#one")?.textContent.startsWith("bbbb"),
    );
    // Reconnect while editing must not issue a burst. After blur, the
    // visible result must actually update, even with one exhausted deadline.
    await page.locator("#input").focus();
    const before = await page.locator("#one").textContent();
    await page.evaluate(() => {
      window.offset += 16000;
      const idle = window.requestIdleCallback.bind(window);
      window.requestIdleCallback = (cb) => {
        window.requestIdleCallback = idle;
        return idle(() => cb({ timeRemaining: () => 0 }));
      };
      window.dispatchEvent(new Event("online"));
    });
    await page.waitForTimeout(500);
    assert.equal(await page.locator("#one").textContent(), before);
    await page.locator("#input").blur();
    await page.waitForFunction(
      (before) => document.querySelector("#one").textContent !== before,
      before,
    );
    assert.equal(
      await page.evaluate(
        () => window.calls.filter((x) => x.startsWith("bbbb")).length,
      ),
      2,
    );
  },
);
