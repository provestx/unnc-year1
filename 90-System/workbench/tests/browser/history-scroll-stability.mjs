// Synthetic HistoryView and the real navigation hook; no production data or AI.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const app = fileURLToPath(new URL("../..", import.meta.url));
const require = createRequire(app + "/package.json");
const { build } = require("esbuild");
const { chromium } = require("playwright");
const entry = `
import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ViewReadCacheProvider} from './hooks/use-retained-state';
import {useWorkbenchLocation} from './hooks/use-workbench-location';
import {HistoryView} from './app/history-view';
function App(){const {location,navigate}=useWorkbenchLocation(()=>false);const [tall,setTall]=useState(true),[cache,setCache]=useState(0),[show,setShow]=useState(true),[header,setHeader]=useState(0);window.setTall=setTall;window.setShowHistory=setShow;window.setHeaderHeight=setHeader;window.clearCache=()=>setCache(x=>x+1);window.goAway=()=>navigate({view:'tasks'});window.changeRoute=(patch)=>navigate(patch);return <ViewReadCacheProvider key={cache} scope='fixture' accountId='11111111-1111-4111-8111-111111111111' sessionToken='synthetic'><div style={{height:tall?3000:header}}/>{location.view==='history'&&show&&<HistoryView data={{userRole:'legacy',storageMode:'local',courses:[{id:'SYN',name:'合成课程'}],readAt:'synthetic'}} location={location} navigate={navigate} onPractice={()=>{}}/>}</ViewReadCacheProvider>}
createRoot(document.getElementById('root')).render(<App/>);`;
const compiled = await build({
  stdin: { contents: entry, resolveDir: app, loader: "tsx" },
  bundle: true,
  write: false,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  loader: { ".css": "empty" },
  define: { "process.env.NODE_ENV": '"production"' },
});
const server = http.createServer((req, res) => {
  if (req.url === "/app.js") {
    res.writeHead(200, { "content-type": "text/javascript" });
    res.end(compiled.outputFiles[0].contents);
  } else {
    res.writeHead(200, { "content-type": "text/html" });
    res.end(
      '<!doctype html><meta name="viewport" content="width=device-width"><style>' +
        readFileSync(app + "/app/history.css", "utf8") +
        '</style><div id="root"></div><script src="/app.js"></script>',
    );
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
after(async () => {
  await browser.close();
  await new Promise((r) => server.close(r));
});
const origin = `http://127.0.0.1:${server.address().port}`;
const list = {
  pageNumber: 1,
  records: [],
  questions: [],
  total: 0,
  nextCursor: null,
};
async function setup(context, gate) {
  await context.route("**/api/local/history?*", async (route) => {
    await gate;
    await route.fulfill({ json: list });
  });
  await context.route("**/api/local/history/meta?*", (route) =>
    route.fulfill({ json: { courses: [], weeks: [], unreadable: 0 } }),
  );
}
test("a delayed history read does not pull the reader back after a real wheel", async (t) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  t.after(() => context.close());
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  await setup(context, gate);
  const page = await context.newPage();
  const request = page.waitForRequest("**/api/local/history?*");
  await page.goto(origin + "/history");
  await request;
  await page.mouse.wheel(0, 700);
  await page.waitForFunction(() => scrollY === 700);
  await page.evaluate(() => {
    window.samples = [];
    const start = performance.now();
    function sample() {
      window.samples.push(scrollY);
      if (performance.now() - start < 500) requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  });
  release();
  await page.waitForResponse("**/api/local/history?*");
  await page.waitForTimeout(520);
  const samples = await page.evaluate(() => window.samples);
  assert.ok(samples.length >= 10);
  assert.ok(
    samples.every((y) => y === 700),
    JSON.stringify(samples),
  );
});
test("normal back navigation restores the history reading position", async (t) => {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
  });
  t.after(() => context.close());
  await setup(context, Promise.resolve());
  const page = await context.newPage();
  await page.goto(origin + "/history");
  await page.waitForResponse("**/api/local/history?*");
  await page.evaluate(() => window.scrollTo(0, 700));
  await page.evaluate(() => window.goAway());
  await page.waitForURL("**/tasks");
  await page.goBack();
  await page.waitForURL("**/history");
  await page.waitForFunction(() => scrollY === 700);
  await page.waitForTimeout(250);
  assert.equal(await page.evaluate(() => scrollY), 700);
});
test("interaction cancellation belongs to one navigation entry", async (t) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 600 },
  });
  t.after(() => context.close());
  await setup(context, Promise.resolve());
  const page = await context.newPage();
  await page.goto(origin + "/history");
  await page.waitForResponse("**/api/local/history?*");
  await page.mouse.wheel(0, 300);
  await page.waitForFunction(
    () => history.state.workbenchScrollRestoreCancelled === true,
  );
  await page.evaluate(() => {
    window.goAway();
    window.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
  });
  await page.waitForURL("**/tasks");
  assert.equal(
    await page.evaluate(() => history.state.workbenchScrollRestoreCancelled),
    false,
  );
  await page.waitForTimeout(50);
  await page.mouse.wheel(0, 100);
  await page.waitForFunction(
    () => history.state.workbenchScrollRestoreCancelled === true,
  );
  await page.goBack();
  await page.waitForURL("**/history");
  assert.equal(
    await page.evaluate(() => history.state.workbenchScrollRestoreCancelled),
    false,
  );
  await page.goForward();
  await page.waitForURL("**/tasks");
  assert.equal(
    await page.evaluate(() => history.state.workbenchScrollRestoreCancelled),
    false,
  );
});
test("back navigation waits for delayed page height before restoring", async (t) => {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
  });
  t.after(() => context.close());
  await setup(context, Promise.resolve());
  const page = await context.newPage();
  await page.goto(origin + "/history");
  await page.waitForResponse("**/api/local/history?*");
  await page.evaluate(() => window.scrollTo(0, 700));
  await page.evaluate(() => window.goAway());
  await page.waitForURL("**/tasks");
  await page.evaluate(() => window.setTall(false));
  await page.goBack();
  await page.waitForURL("**/history");
  assert.ok(await page.evaluate(() => scrollY < 700));
  await page.evaluate(() => window.setTall(true));
  await page.waitForFunction(() => scrollY === 700);
});
test("back to long records after a cold read over five seconds restores the same record", async (t) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 600 },
  });
  t.after(() => context.close());
  let release,
    count = 0;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const records = Array.from({ length: 12 }, (_, i) => ({
    id: "record-" + i,
    createdAt: "2026-10-29T10:00:00Z",
    updatedAt: "2026-10-29T10:00:00Z",
    label: "合成记录 " + i,
    mode: "recall",
    status: "draft",
    items: [{ course: "SYN", week: "Week01" }],
    courses: ["SYN"],
    itemCount: 1,
    totalItemCount: 1,
    questionCount: 1,
    totalQuestionCount: 1,
  }));
  await context.route("**/api/local/history?*", async (route) => {
    count++;
    if (count > 1) await gate;
    await route.fulfill({ json: { ...list, records, total: records.length } });
  });
  await context.route("**/api/local/history/meta?*", (route) =>
    route.fulfill({
      json: {
        courses: [{ course: "SYN", count: 12 }],
        weeks: [],
        unreadable: 0,
      },
    }),
  );
  const page = await context.newPage();
  await page.goto(origin + "/history");
  await page.waitForFunction(() => Boolean(window.setTall));
  await page.evaluate(() => window.setTall(false));
  await page.waitForFunction(
    () => document.querySelectorAll(".history-record").length === 12,
  );
  const target = page.locator(".history-record").nth(8);
  await target.scrollIntoViewIfNeeded();
  const before = await target.boundingBox();
  const beforeY = await page.evaluate(() => scrollY);
  assert.ok(beforeY > 100);
  await page.evaluate(() => window.goAway());
  await page.waitForURL("**/tasks");
  await page.evaluate(() => window.clearCache());
  const request = page.waitForRequest("**/api/local/history?*");
  await page.goBack();
  await request;
  await page.waitForTimeout(5300);
  release();
  await page.waitForFunction(
    () => document.querySelectorAll(".history-record").length === 12,
  );
  await page.waitForFunction(
    (expected) => Math.abs(scrollY - expected) < 2,
    beforeY,
    { timeout: 1500 },
  );
  const after = await target.boundingBox();
  assert.ok(
    Math.abs(after.y - before.y) < 2,
    JSON.stringify({ before, after, beforeY }),
  );
});
test("an interaction during a cold return over five seconds cancels delayed restoration", async (t) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 400 },
  });
  t.after(() => context.close());
  let release,
    count = 0;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const records = Array.from({ length: 12 }, (_, i) => ({
    id: "record-" + i,
    createdAt: "2026-10-29T10:00:00Z",
    updatedAt: "2026-10-29T10:00:00Z",
    label: "合成记录 " + i,
    mode: "recall",
    status: "draft",
    items: [{ course: "SYN", week: "Week01" }],
    courses: ["SYN"],
    itemCount: 1,
    totalItemCount: 1,
    questionCount: 1,
    totalQuestionCount: 1,
  }));
  await context.route("**/api/local/history?*", async (route) => {
    count++;
    if (count > 1) await gate;
    await route.fulfill({ json: { ...list, records, total: 12 } });
  });
  await context.route("**/api/local/history/meta?*", (route) =>
    route.fulfill({
      json: {
        courses: [{ course: "SYN", count: 12 }],
        weeks: [],
        unreadable: 0,
      },
    }),
  );
  const page = await context.newPage();
  await page.goto(origin + "/history");
  await page.waitForFunction(() => Boolean(window.setTall));
  await page.evaluate(() => window.setTall(false));
  await page.waitForFunction(
    () => document.querySelectorAll(".history-record").length === 12,
  );
  await page.locator(".history-record").nth(8).scrollIntoViewIfNeeded();
  const original = await page.evaluate(() => scrollY);
  await page.evaluate(() => window.goAway());
  await page.waitForURL("**/tasks");
  await page.evaluate(() => window.clearCache());
  const request = page.waitForRequest("**/api/local/history?*");
  await page.goBack();
  await request;
  await page.waitForTimeout(5300);
  const initial = await page.evaluate(() => scrollY);
  await page.mouse.wheel(0, initial > 0 ? -100 : 100);
  await page.waitForFunction((y) => scrollY !== y, initial);
  const afterInteraction = await page.evaluate(() => scrollY);
  assert.notEqual(afterInteraction, original);
  await page.evaluate(() => {
    window.samples = [];
    const start = performance.now();
    function sample() {
      window.samples.push(scrollY);
      if (performance.now() - start < 500) requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  });
  release();
  await page.waitForFunction(
    () => document.querySelectorAll(".history-record").length === 12,
  );
  await page.waitForTimeout(520);
  const samples = await page.evaluate(() => window.samples);
  assert.ok(samples.length >= 10);
  assert.ok(
    samples.every((y) => y === afterInteraction),
    JSON.stringify({ afterInteraction, samples }),
  );
});
test("scroll before delayed history mount cancels that entry restoration", async (t) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 400 },
  });
  t.after(() => context.close());
  let release,
    count = 0;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const records = Array.from({ length: 12 }, (_, i) => ({
    id: "record-" + i,
    createdAt: "2026-10-29T10:00:00Z",
    updatedAt: "2026-10-29T10:00:00Z",
    label: `合成记录 ${i}`,
    mode: "recall",
    status: "draft",
    items: [{ course: "SYN", week: "Week01" }],
    courses: ["SYN"],
    itemCount: 1,
    totalItemCount: 1,
    questionCount: 1,
    totalQuestionCount: 1,
  }));
  await context.route("**/api/local/history?*", async (route) => {
    count++;
    if (count > 1) await gate;
    await route.fulfill({ json: { ...list, records, total: 12 } });
  });
  await context.route("**/api/local/history/meta?*", (route) =>
    route.fulfill({
      json: {
        courses: [{ course: "SYN", count: 12 }],
        weeks: [],
        unreadable: 0,
      },
    }),
  );
  const page = await context.newPage();
  await page.goto(origin + "/history");
  await page.waitForFunction(() => Boolean(window.setTall));
  await page.evaluate(() => window.setTall(false));
  await page.waitForFunction(
    () => document.querySelectorAll(".history-record").length === 12,
  );
  await page.locator(".history-record").nth(8).scrollIntoViewIfNeeded();
  const original = await page.evaluate(() => scrollY);
  await page.evaluate(() => window.goAway());
  await page.waitForURL("**/tasks");
  await page.evaluate(() => {
    window.clearCache();
    window.setShowHistory(false);
    window.setHeaderHeight(550);
  });
  await page.goBack();
  await page.waitForURL("**/history");
  await page.waitForTimeout(100);
  const initial = await page.evaluate(() => scrollY);
  await page.mouse.wheel(0, initial > 0 ? -80 : 80);
  await page.waitForFunction((y) => scrollY !== y, initial);
  const afterInteraction = await page.evaluate(() => scrollY);
  assert.notEqual(afterInteraction, original);
  const request = page.waitForRequest("**/api/local/history?*");
  await page.evaluate(() => window.setShowHistory(true));
  await request;
  await page.waitForTimeout(5300);
  await page.evaluate(() => {
    window.samples = [];
    const start = performance.now();
    function sample() {
      window.samples.push(scrollY);
      if (performance.now() - start < 500) requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  });
  release();
  await page.waitForFunction(
    () => document.querySelectorAll(".history-record").length === 12,
  );
  await page.waitForTimeout(520);
  const samples = await page.evaluate(() => window.samples);
  assert.ok(samples.length >= 10);
  assert.ok(
    samples.every((y) => y === afterInteraction),
    JSON.stringify({ original, afterInteraction, samples }),
  );
});
test("pagination retains its entry position and a new course starts at its own position", async (t) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 600 },
  });
  t.after(() => context.close());
  let releasePage;
  const pageGate = new Promise((resolve) => {
    releasePage = resolve;
  });
  await context.route("**/api/local/history?*", async (route) => {
    const params = new URL(route.request().url()).searchParams;
    const pageNumber = Number(params.get("pageNumber") || 1);
    const course = params.get("course") || "";
    if (pageNumber === 2) await pageGate;
    const records = Array.from({ length: 12 }, (_, i) => ({
      id: `${course || "all"}-${pageNumber}-${i}`,
      createdAt: "2026-10-29T10:00:00Z",
      updatedAt: "2026-10-29T10:00:00Z",
      label: `合成记录 ${i}`,
      mode: "recall",
      status: "draft",
      items: [{ course: "SYN", week: "Week01" }],
      courses: ["SYN"],
      itemCount: 1,
      totalItemCount: 1,
      questionCount: 1,
      totalQuestionCount: 1,
    }));
    await route.fulfill({
      json: {
        ...list,
        pageNumber,
        records,
        total: 24,
        nextCursor: pageNumber === 1 ? "next" : null,
      },
    });
  });
  await context.route("**/api/local/history/meta?*", (route) =>
    route.fulfill({
      json: {
        courses: [{ course: "SYN", count: 24 }],
        weeks: [],
        unreadable: 0,
      },
    }),
  );
  const page = await context.newPage();
  await page.goto(origin + "/history");
  await page.waitForFunction(() => Boolean(window.setTall));
  await page.evaluate(() => window.setTall(false));
  await page.waitForFunction(
    () => document.querySelectorAll(".history-record").length === 12,
  );
  await page.evaluate(() => window.scrollTo(0, 700));
  await page.waitForFunction(() => scrollY === 700);
  const request = page.waitForRequest(
    (r) => new URL(r.url()).searchParams.get("pageNumber") === "2",
  );
  await page.evaluate(() => window.changeRoute({ hpage: 2 }));
  await request;
  releasePage();
  await page.waitForFunction(() =>
    document
      .querySelector(".history-pagination")
      ?.textContent?.includes("第 2 页"),
  );
  await page.waitForFunction(() => scrollY === 700);
  await page.evaluate(() =>
    window.changeRoute({ hroute: "SYN", hcourse: "SYN", hpage: 1 }),
  );
  await page.waitForURL("**/history/course/SYN");
  await page.waitForFunction(() => scrollY === 0);
  await page.waitForFunction(
    () => document.querySelectorAll(".history-record").length === 12,
  );
  await page.waitForTimeout(150);
  assert.equal(await page.evaluate(() => scrollY), 0);
});
test("scrolling the real loading layout is not undone when long records arrive", async (t) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 400 },
  });
  t.after(() => context.close());
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const records = Array.from({ length: 12 }, (_, i) => ({
    id: "r-" + i,
    createdAt: "2026-10-29T10:00:00Z",
    updatedAt: "2026-10-29T10:00:00Z",
    label: `合成记录 ${i}`,
    mode: "recall",
    status: "draft",
    items: [{ course: "SYN", week: "Week01" }],
    courses: ["SYN"],
    itemCount: 1,
    totalItemCount: 1,
    questionCount: 1,
    totalQuestionCount: 1,
  }));
  await context.route("**/api/local/history?*", async (route) => {
    await gate;
    await route.fulfill({ json: { ...list, records, total: 12 } });
  });
  await context.route("**/api/local/history/meta?*", (route) =>
    route.fulfill({
      json: {
        courses: [{ course: "SYN", count: 12 }],
        weeks: [],
        unreadable: 0,
      },
    }),
  );
  const page = await context.newPage(),
    request = page.waitForRequest("**/api/local/history?*");
  await page.goto(origin + "/history");
  await request;
  await page.evaluate(() => window.setTall(false));
  await page.waitForFunction(() =>
    document.querySelector('.history-list[aria-busy="true"]'),
  );
  await page.mouse.wheel(0, 150);
  await page.waitForFunction(() => scrollY > 0);
  const before = await page.evaluate(() => scrollY);
  await page.evaluate(() => {
    window.samples = [];
    let start = performance.now();
    function sample() {
      window.samples.push(scrollY);
      if (performance.now() - start < 500) requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  });
  release();
  await page.waitForFunction(
    () => document.querySelectorAll(".history-record").length === 12,
  );
  await page.waitForTimeout(520);
  const samples = await page.evaluate(() => window.samples);
  assert.ok(samples.length >= 10);
  assert.ok(
    samples.every((y) => y === before),
    JSON.stringify({ before, samples }),
  );
});
