// Synthetic browser fixture: no production requests or model calls.
import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright";

const account = "11111111-1111-4111-8111-111111111111";
const entry = `
import React,{useState} from 'react'; import {createRoot} from 'react-dom/client';
import {LearningCalendar} from './app/account/LearningCalendar';
import {privateWriteCoordinator} from './lib/private-write-coordinator';
import {invalidatePrivateReads} from './lib/device-result-cache';
const account=${JSON.stringify(account)}, scope=JSON.stringify([account,'synthetic']);
let writes=[];
window.begin=()=>{writes.push(privateWriteCoordinator.begin(scope,['tasks:'])); invalidatePrivateReads(account,['tasks:'],{deferRefresh:true});};
window.end=()=>{const settled=writes.shift()(); if(settled)invalidatePrivateReads(account,settled)};
window.otherWriteFinishes=()=>invalidatePrivateReads(account,['learning:']);
function App(){const[visible,setVisible]=useState(true);window.showCalendar=setVisible;return visible?<LearningCalendar today='2026-10-29' tasks={[]} accountId={account} csrfToken='synthetic' onTask={()=>{}} onOpen={()=>{}} onTasksChanged={()=>{}} />:<span>away</span>}
createRoot(document.getElementById('root')).render(<App/>);
`;
const compiled = await build({
  stdin: { contents: entry, resolveDir: process.cwd(), loader: "tsx" },
  bundle: true,
  write: false,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  loader: { ".css": "empty" },
  define: { "process.env.NODE_ENV": '"production"' },
});
const paths = [];
let delayReads = false;
const server = http.createServer((req, res) => {
  if (req.url === "/app.js") {
    res.writeHead(200, { "content-type": "text/javascript" });
    return res.end(compiled.outputFiles[0].contents);
  }
  if (req.url.startsWith("/api/")) {
    const url = new URL(req.url, "http://localhost");
    if (/\/(calendar|review-plan|task-deadlines)$/.test(url.pathname))
      paths.push(url.pathname);
    res.writeHead(200, { "content-type": "application/json" });
    const from = url.searchParams.get("from"),
      to = url.searchParams.get("to");
    const payload = JSON.stringify(
      url.pathname.endsWith("/calendar")
        ? {
            contractVersion: "unnc-stage2-v1",
            calendar: { from, to, coverage: "complete", activity: {} },
          }
        : url.pathname.endsWith("/review-plan")
          ? {
              contractVersion: "unnc-stage2-v1",
              reviewPlan: { from, to, coverage: "complete", reviews: [] },
            }
          : { taskDeadlines: { coverage: "complete", basis: {}, due: {} } },
    );
    if (
      delayReads &&
      /\/(calendar|review-plan|task-deadlines)$/.test(url.pathname)
    ) {
      setTimeout(() => {
        if (!res.destroyed) res.end(payload);
      }, 1800);
      return;
    }
    return res.end(payload);
  }
  res.writeHead(200, { "content-type": "text/html" });
  res.end('<div id="root"></div><script src="/app.js"></script>');
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
test(
  "calendar does not re-read on an overlapping write before linked task settles",
  { timeout: 30000 },
  async (t) => {
    t.after(async () => {
      await browser.close();
      await new Promise((r) => server.close(r));
    });
    const page = await browser.newPage();
    const failed = [];
    page.on("requestfailed", (request) => {
      if (/\/(calendar|review-plan|task-deadlines)\b/.test(request.url()))
        failed.push(request.url());
    });
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.waitForFunction(() =>
      document.querySelector(".calendar-summary"),
    );
    await page.waitForTimeout(750);
    assert.equal(paths.length, 3);
    const start = paths.length;
    await page.evaluate(() => {
      window.begin();
      window.otherWriteFinishes();
    });
    await page.waitForTimeout(750);
    assert.equal(
      paths.length,
      start,
      "no calendar GET while linked task write is active",
    );
    await page.evaluate(() => window.end());
    await page.waitForTimeout(750);
    assert.equal(
      paths.length,
      start + 3,
      "refresh each source after settlement",
    );
    // Two writes sharing the task scope settle only once, even if the first
    // completion and a learning completion arrive while the second is active.
    let before = paths.length;
    await page.evaluate(() => {
      window.begin();
      window.begin();
      window.end();
      window.otherWriteFinishes();
    });
    await page.waitForTimeout(750);
    assert.equal(
      paths.length,
      before,
      "overlapping task write still fences reads",
    );
    await page.evaluate(() => window.end());
    await page.waitForTimeout(750);
    assert.equal(paths.length, before + 3, "last task write refreshes once");
    // Mounting the page while the write is active also defers its first reads.
    await page.evaluate(() => window.showCalendar(false));
    await page.getByText("away").waitFor();
    before = paths.length;
    await page.evaluate(() => {
      window.begin();
      window.showCalendar(true);
    });
    await page.waitForTimeout(750);
    assert.equal(paths.length, before, "re-entry does not read during write");
    await page.evaluate(() => window.end());
    await page.waitForTimeout(750);
    assert.equal(paths.length, before + 3, "re-entry reads after settlement");
    // An already-started older read is cancelled rather than published after
    // the write; a fast completion still causes exactly one new read batch.
    before = paths.length;
    delayReads = true;
    await page.evaluate(() => window.otherWriteFinishes());
    await new Promise((resolve) => setTimeout(resolve, 750));
    assert.equal(paths.length, before + 3, "old reads started");
    await page.evaluate(() => {
      window.begin();
      window.end();
    });
    delayReads = false;
    await page.waitForTimeout(1000);
    assert.equal(
      paths.length,
      before + 6,
      "fast settlement reads once after aborting older batch",
    );
    assert.equal(
      failed.length,
      3,
      "all three old in-flight responses are aborted",
    );
  },
);
