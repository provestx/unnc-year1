// Actual monitor and catalog loaders against a local synthetic server.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const app = fileURLToPath(new URL("../..", import.meta.url));
const require = createRequire(app + "/package.json");
const { build } = require("esbuild");
const { chromium } = require("playwright");
const owner = "11111111-1111-4111-8111-111111111111";
const entry = `
import React,{useState,StrictMode}from'react';import{createRoot}from'react-dom/client';
import{ViewReadCacheProvider,useIdleMemoryWarm}from'./hooks/use-retained-state';import{WarmCourseMonitor}from'./app/learning/WarmCourseMonitor';import{CourseMonitor}from'./app/learning/CourseMonitor';
const owner='${owner}';const principal={kind:'account',accountId:owner,dataOwner:owner,grantRevision:'grant1',capabilities:['own:learning:read','own:learning:write']};
const historyLoad=async signal=>{await fetch('/fake-history',{signal});return []};
function History(){useIdleMemoryWarm('learning:history:warm:'+owner,owner,historyLoad,true,5000);return null}
function App(){const[view,setView]=useState('home');window.invalidate=()=>window.dispatchEvent(new CustomEvent('workbench-private-write',{detail:{accountId:owner,prefixes:['courses:']}}));return <ViewReadCacheProvider scope='owner' accountId={owner} sessionToken='token' navigationKey={view}><History/><WarmCourseMonitor principal={principal} csrfToken='token'/><button onClick={()=>setView('monitor')}>open</button>{view==='monitor'&&<CourseMonitor principal={principal} csrfToken='token' onMaterials={()=>{}} onMaterial={()=>{}} onPractice={()=>{}} onReport={()=>{}} onHistory={()=>{}} onOpenReview={()=>{}}/>}</ViewReadCacheProvider>}
createRoot(document.getElementById('root')).render(<StrictMode><App/></StrictMode>);`;
const bundle = await build({
  stdin: { contents: entry, resolveDir: app, loader: "tsx" },
  bundle: true,
  write: false,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  alias: { "@": app },
  loader: { ".css": "empty" },
  define: { "process.env.NODE_ENV": '"development"' },
});
const calls = [];
const scopedHeaders = [];
let active = 0,
  maxActive = 0,
  badGrant = false,
  monitorScope = "ok",
  catalogDelay = 150;
const server = http.createServer((req, res) => {
  if (req.url === "/app.js") {
    res.setHeader("content-type", "text/javascript");
    return res.end(bundle.outputFiles[0].contents);
  }
  if (
    req.url === "/fake-history" ||
    req.url?.startsWith("/api/local/v2/learning/dashboard") ||
    req.url === "/api/local/v2/courses"
  ) {
    calls.push(req.url);
    if (req.url !== "/fake-history")
      scopedHeaders.push(req.headers["x-workbench-read-scope"]);
    active++;
    maxActive = Math.max(active, maxActive);
    const delay = req.url.endsWith("courses") ? catalogDelay : 150;
    setTimeout(() => {
      active--;
      res.setHeader("content-type", "application/json");
      if (req.url.endsWith("courses")) {
        res.setHeader("X-Workbench-Read-Owner", owner);
        res.setHeader("X-Workbench-Read-Grant", badGrant ? "wrong" : "grant1");
        res.end(
          JSON.stringify({
            contractVersion: "unnc-stage2-v1",
            courses: [
              {
                courseId: "22222222-2222-4222-8222-222222222222",
                academicYear: "2026",
                term: "semester_1",
                name: "Synthetic course",
                code: "SYN",
                aliases: [],
              },
            ],
          }),
        );
      } else if (req.url.includes("/learning/dashboard")) {
        if (monitorScope !== "missing") {
          res.setHeader(
            "X-Workbench-Read-Owner",
            monitorScope === "owner"
              ? "99999999-9999-4999-8999-999999999999"
              : owner,
          );
          res.setHeader(
            "X-Workbench-Read-Grant",
            monitorScope === "grant" ? "wrong" : "grant1",
          );
        }
        const idle = (key) => ({
          key,
          nextDate: null,
          overdue: false,
          attemptCount: 0,
          questionCount: key === "questions" ? 2 : 0,
          correct: 0,
          wrong: 0,
          unknown: 0,
          accuracy: null,
          lastAnsweredAt: null,
          status: key === "questions" ? "done" : "idle",
          sessionId: null,
        });
        res.end(
          JSON.stringify({
            contractVersion: "unnc-stage2-v1",
            dashboard: {
              overview: {
                overdueTaskCount: 0,
                overallAccuracy: null,
                notStartedMaterialCount: 1,
                materialCount: 1,
                dueTodayCount: 0,
              },
              materials: [
                {
                  materialVersionId: "33333333-3333-4333-8333-333333333333",
                  title: "Synthetic.pdf",
                  courseId: "22222222-2222-4222-8222-222222222222",
                  sourceReady: "questions",
                  cells: [
                    "understand",
                    "check",
                    "followup",
                    "review",
                    "recall",
                    "questions",
                  ].map(idle),
                },
              ],
              factsLimited: false,
              materialsLimited: false,
              updatedAt: "2026-11-04T00:00:00Z",
              today: "2026-11-04",
            },
          }),
        );
      } else res.end("[]");
    }, delay);
    return;
  }
  res.end('<div id="root"></div><script src="/app.js"></script>');
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch({
  executablePath:
    process.env.CHROMIUM_EXECUTABLE ||
    (fs.existsSync("/usr/bin/chromium")
      ? "/usr/bin/chromium"
      : "/usr/bin/google-chrome"),
  args: ["--no-sandbox"],
  headless: true,
});
const origin = `http://127.0.0.1:${server.address().port}`;
test(
  "three idle reads serialize, course cache serves the visible page, refresh forces another catalog read",
  { timeout: 55000 },
  async (t) => {
    t.after(async () => {
      await browser.close();
      await new Promise((r) => server.close(r));
    });
    const page = await browser.newPage();
    await page.goto(origin);
    await page.waitForFunction(() =>
      performance
        .getEntriesByType("resource")
        .some((e) => e.name.endsWith("/api/local/v2/courses")),
    );
    await page.waitForTimeout(400);
    assert.equal(maxActive, 1);
    assert.deepEqual(scopedHeaders, ["1", "1"]);
    assert.equal(calls.filter((x) => x === "/fake-history").length, 1);
    assert.equal(
      calls.filter((x) => x.includes("/learning/dashboard")).length,
      1,
    );
    assert.equal(calls.filter((x) => x.endsWith("/courses")).length, 1);
    await page.getByRole("button", { name: "open" }).click();
    await page.getByText("SYN · Synthetic course").waitFor();
    assert.equal(calls.filter((x) => x.endsWith("/courses")).length, 1);
    assert.equal(
      calls.filter((x) => x.includes("/learning/dashboard")).length,
      1,
    );
    await page.getByRole("button", { name: "刷新" }).click();
    await page.waitForFunction(
      () =>
        performance
          .getEntriesByType("resource")
          .filter((e) => e.name.endsWith("/api/local/v2/courses")).length === 2,
    );
    assert.equal(calls.filter((x) => x.endsWith("/courses")).length, 2);
    monitorScope = "owner";
    await page.getByRole("button", { name: "刷新" }).click();
    await page.getByRole("alert").waitFor();
    assert.equal(await page.getByText("SYN · Synthetic course").count(), 0);
    monitorScope = "ok";
    calls.length = 0;
    badGrant = true;
    await page.goto(origin);
    await page.waitForFunction(() =>
      performance
        .getEntriesByType("resource")
        .some((e) => e.name.endsWith("/api/local/v2/courses")),
    );
    await page.waitForTimeout(300);
    await page.getByRole("button", { name: "open" }).click();
    await page.getByRole("alert").waitFor();
    assert.equal(await page.getByText("SYN · Synthetic course").count(), 0);
    badGrant = false;
    catalogDelay = 1400;
    calls.length = 0;
    await page.goto(origin);
    while (!calls.some((x) => x.endsWith("/courses")))
      await new Promise((resolve) => setTimeout(resolve, 50));
    await page.getByRole("button", { name: "open" }).click();
    await page.getByText("SYN · Synthetic course").waitFor();
    assert.equal(calls.filter((x) => x.endsWith("/courses")).length, 1);
    calls.length = 0;
    await page.goto(origin);
    while (!calls.some((x) => x.endsWith("/courses")))
      await new Promise((resolve) => setTimeout(resolve, 50));
    await page.evaluate(() => window.invalidate());
    await page.getByRole("button", { name: "open" }).click();
    await page.getByText("SYN · Synthetic course").waitFor();
    assert.equal(calls.filter((x) => x.endsWith("/courses")).length, 2);
    catalogDelay = 150;
    for (const mode of ["missing", "owner", "grant"]) {
      monitorScope = mode;
      calls.length = 0;
      await page.goto(origin);
      while (!calls.some((x) => x.includes("/learning/dashboard")))
        await new Promise((resolve) => setTimeout(resolve, 50));
      await page.waitForTimeout(300);
      await page.getByRole("button", { name: "open" }).click();
      await page.getByRole("alert").waitFor();
      assert.equal(
        await page.getByText("SYN · Synthetic course").count(),
        0,
        mode,
      );
    }
  },
);
