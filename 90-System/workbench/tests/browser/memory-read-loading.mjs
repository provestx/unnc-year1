// Synthetic hook states only. No production accounts, uploads or models.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const app = fileURLToPath(new URL("../..", import.meta.url));
const require = createRequire(app + "/package.json");
const { build } = require("esbuild");
const { chromium } = require("playwright");
const account = "11111111-1111-4111-8111-111111111111";
const entry = `
import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ViewReadCacheProvider,useMemoryRead} from './hooks/use-retained-state';
import {privateWriteCoordinator} from './lib/private-write-coordinator';
import {invalidatePrivateReads} from './lib/device-result-cache';
window.invalidatePrivateReads=invalidatePrivateReads;
window.privateWriteCoordinator=privateWriteCoordinator;
function Read(){
  const read=useMemoryRead('learning:monitor:'+${JSON.stringify(account)}+':',async(signal)=>{
    window.calls++;
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>resolve({ok:window.calls}),80);
      signal.addEventListener('abort',()=>{clearTimeout(timer);reject(Error('abort'))},{once:true});
    });
    return {ok:window.calls};
  },{enabled:true,timeoutMs:4000});
  window.readState=read;
  return <div>
    <span id='value'>{read.value?String(read.value.ok):''}</span>
    <span id='loading'>{String(read.loading)}</span>
    <span id='error'>{read.error instanceof Error?read.error.message:''}</span>
  </div>;
}
function App(){
  const[show,setShow]=useState(true);
  window.hide=()=>setShow(false);
  window.show=()=>setShow(true);
  return <ViewReadCacheProvider scope='a' accountId={${JSON.stringify(account)}} sessionToken='token'>
    {show&&<Read/>}
  </ViewReadCacheProvider>;
}
createRoot(document.getElementById('root')).render(<App/>);
`;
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
    '<div id="root"></div><script>window.calls=0</script><script src="/app.js"></script>',
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || chromium.executablePath(),
  args: ["--no-sandbox"],
  headless: true,
});
const origin = `http://127.0.0.1:${server.address().port}`;
test(
  "memory reads start on mount, finish loading, and recover from deferred writes",
  { timeout: 20000 },
  async (t) => {
    t.after(async () => {
      await browser.close();
      await new Promise((resolve) => server.close(resolve));
    });
    const page = await browser.newPage();
    await page.goto(origin);
    await page.waitForFunction(
      () => document.querySelector("#value")?.textContent === "1",
    );
    assert.equal(await page.locator("#loading").textContent(), "false");
    assert.equal(await page.evaluate(() => window.calls), 1);
    await page.evaluate((account) => {
      window.invalidatePrivateReads(account, ["learning:"], {
        deferRefresh: true,
      });
    }, account);
    await page.waitForFunction(
      () => document.querySelector("#loading")?.textContent === "true",
    );
    await page.evaluate((account) => {
      window.invalidatePrivateReads(account, ["followup:"]);
    }, account);
    await page.waitForFunction(
      () => document.querySelector("#loading")?.textContent === "false",
    );
    assert.equal(await page.locator("#value").textContent(), "1");
    await page.evaluate(() => window.hide());
    await page.waitForFunction(() => !document.querySelector("#loading"));
    await page.evaluate((account) => {
      window.calls = 0;
      window.finish = window.privateWriteCoordinator.begin(
        JSON.stringify([account, "token"]),
        ["learning:"],
      );
      window.invalidatePrivateReads(account, ["learning:"], {
        deferRefresh: true,
      });
    }, account);
    await page.evaluate(() => window.show());
    await page.waitForFunction(
      () => document.querySelector("#loading")?.textContent === "true",
    );
    await page.waitForTimeout(250);
    assert.equal(await page.evaluate(() => window.calls), 0);
    await page.evaluate((account) => {
      const settled = window.finish?.();
      if (settled) window.invalidatePrivateReads(account, settled);
    }, account);
    await page.waitForFunction(
      () =>
        document.querySelector("#value")?.textContent === "1" &&
        document.querySelector("#loading")?.textContent === "false",
    );
    assert.ok((await page.evaluate(() => window.calls)) >= 1);
  },
);
