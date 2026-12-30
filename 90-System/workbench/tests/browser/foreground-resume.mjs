// Synthetic pages only. No production accounts, uploads, models, or D1.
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
import React,{useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ViewReadCacheProvider,useMemoryRead,useRetainedState} from './hooks/use-retained-state';
import {useForegroundResume} from './hooks/use-foreground-resume';
import {subscribeForegroundResume} from './lib/foreground-resume';

function Today(){
  const read=useMemoryRead('tasks:today',async(signal)=>{
    window.reads.today++;
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>resolve({title:'今天任务'}),120);
      signal.addEventListener('abort',()=>{clearTimeout(timer);reject(Error('abort'))},{once:true});
    });
    return {title:'今天任务'};
  },{enabled:true,timeoutMs:4000,freshMs:1});
  window.today=read;
  return <section data-page='today'><h1>{read.value?.title||''}</h1><p>{read.loading?'loading':'ready'}</p></section>;
}

function Practice(){
  const [draft,setDraft]=useRetainedState('recall-draft:session-1',{text:''});
  useForegroundResume(()=>{window.resumes++;});
  return <section data-page='practice' style={{height:'2400px'}}>
    <textarea id='answer' value={draft.text} onChange={event=>setDraft({text:event.target.value})}/>
  </section>;
}

function App(){
  const [page,setPage]=useState('today');
  window.openToday=()=>setPage('today');
  window.openPractice=()=>setPage('practice');
  return <ViewReadCacheProvider scope='a' accountId={${JSON.stringify(account)}} sessionToken='token'>
    <nav>
      <button onClick={()=>setPage('today')}>today</button>
      <button onClick={()=>setPage('practice')}>practice</button>
    </nav>
    {page==='today'?<Today/>:<Practice/>}
  </ViewReadCacheProvider>;
}

document.documentElement.dataset.workbenchAccount=${JSON.stringify(account)};
createRoot(document.getElementById('root')).render(<App/>);
window.resumes=0;
window.reads={today:0};
window.hideTab=()=>{
  Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>'hidden'});
  document.dispatchEvent(new Event('visibilitychange'));
};
window.showTab=()=>{
  Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>'visible'});
  document.dispatchEvent(new Event('visibilitychange'));
  window.dispatchEvent(new Event('focus'));
};
window.bfcache=()=>{
  window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
};
subscribeForegroundResume((event)=>{window.lastResume=event;});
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

const html =
  '<!doctype html><html><head></head><body><div id="root"></div>' +
  "<script>window.navigations=[]</script>" +
  '<script src="/app.js"></script></body></html>';

const server = http.createServer((req, res) => {
  if (req.url === "/app.js") {
    res.setHeader("content-type", "text/javascript");
    return res.end(compiled.outputFiles[0].contents);
  }
  res.setHeader("content-type", "text/html");
  res.end(html);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

test(
  "hiding and showing, focusing, and bfcache pageshow keep content, input, and scroll without reload",
  { timeout: 20000 },
  async (t) => {
    t.after(async () => {
      await browser.close();
      await new Promise((resolve) => server.close(resolve));
    });
    const browser = await chromium.launch({
      executablePath:
        process.env.CHROMIUM_EXECUTABLE || chromium.executablePath(),
      args: ["--no-sandbox"],
      headless: true,
    });
    const page = await browser.newPage();
    const navigations = [];
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) navigations.push(frame.url());
    });
    await page.goto(origin);
    await page.waitForFunction(
      () =>
        document.querySelector("[data-page=today] h1")?.textContent ===
        "今天任务",
    );
    assert.equal(
      await page.locator("[data-page=today] p").textContent(),
      "ready",
    );
    const readsBefore = await page.evaluate(() => window.reads.today);
    await page.evaluate(() => window.hideTab());
    await page.evaluate(() => window.showTab());
    await page.waitForTimeout(200);
    assert.equal(
      await page.locator("[data-page=today] h1").textContent(),
      "今天任务",
    );
    assert.equal(
      await page.locator("[data-page=today] p").textContent(),
      "ready",
    );
    assert.ok((await page.evaluate(() => window.reads.today)) >= readsBefore);
    await page.getByRole("button", { name: "practice" }).click();
    await page.locator("#answer").fill("未提交作答仍在");
    await page.evaluate(() => window.scrollTo(0, 900));
    const scroll = await page.evaluate(() => window.scrollY);
    assert.ok(scroll > 400);
    await page.evaluate(() => window.hideTab());
    await page.evaluate(() => window.showTab());
    await page.evaluate(() => window.bfcache());
    assert.equal(await page.locator("#answer").inputValue(), "未提交作答仍在");
    assert.equal(await page.evaluate(() => window.scrollY), scroll);
    // Returning to the browser window (address bar, file picker) and network
    // recovery can happen while the document has been visible the whole time.
    // Neither should drag the learner back to the last hidden position.
    await page.evaluate(() => window.scrollTo(0, 1350));
    const reading = await page.evaluate(() => window.scrollY);
    assert.ok(reading > scroll);
    for (const event of ["focus", "online"]) {
      const count = await page.evaluate(() => window.resumes);
      await page.evaluate(
        (type) => window.dispatchEvent(new Event(type)),
        event,
      );
      await page.waitForFunction((n) => window.resumes > n, count);
      assert.equal(await page.evaluate(() => window.scrollY), reading, event);
    }
    await page.evaluate(() => window.hideTab());
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.evaluate(() => window.showTab());
    await page.waitForFunction((y) => window.scrollY === y, reading);
    assert.equal(await page.locator("#answer").inputValue(), "未提交作答仍在");
    assert.equal(
      await page.evaluate(() =>
        document.querySelector("[data-workbench-loading-screen]"),
      ),
      null,
    );
    assert.equal(navigations.filter((url) => url === origin + "/").length, 1);
    await page.reload();
    await page.getByRole("button", { name: "practice" }).click();
    assert.equal(await page.locator("#answer").inputValue(), "未提交作答仍在");
    await page.evaluate(() => window.showTab());
    await page.waitForFunction(() => window.scrollY > 400);
    const restored = await page.evaluate(() => window.scrollY);
    assert.ok(restored > 400);
  },
);
