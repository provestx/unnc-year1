// Actual React views and owned synthetic loopback GETs. The baseline is immutable.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
const root = path.resolve(import.meta.dirname, "../.."),
  req = createRequire(root + "/package.json"),
  { build } = createRequire(req.resolve("wrangler/package.json"))("esbuild"),
  { chromium } = req("playwright");
const base = "2b3bd7b1a632ff2daad945f25d2890945f0fa6cd",
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "refresh-perf-")),
  owner = "11111111-1111-4111-8111-111111111111",
  today = "2026-10-30";
const tasks = Array.from({ length: 100 }, (_, i) => ({
  id: "task-" + i,
  pageId: "task-" + i,
  title: "TASK_" + i,
  due:
    i === 0 ? "2026-10-31" : i % 2 ? "2026-10-30T18:00:00+08:00" : "2026-10-30",
  completed: false,
  archived: false,
  version: "v1",
  courses: [],
}));
const data = { tasks, courses: [], today, readAt: "2026-10-30T10:00:00Z" },
  calendar = {
    activity: {},
    reviews: [],
    coverage: "complete",
    reviewCoverage: "complete",
    provenance: {
      ownerId: owner,
      materials: [],
      activeSessionIds: [],
      taskSources: [],
    },
  };
const source = `import{useState}from'react';import{flushSync}from'react-dom';import{createRoot}from'react-dom/client';import{AccountToday}from'./app/account/AccountToday';import{TodayCalendar}from'./app/account/TodayCalendar';import{LearningCalendar}from'./app/account/LearningCalendar';const data=${JSON.stringify(data)},calendar=${JSON.stringify(calendar)};function App(){const[tick,setTick]=useState(0),[day,setDay]=useState(data.today);window.rerender=()=>flushSync(()=>setTick(n=>n+1));window.advanceToday=()=>flushSync(()=>setDay('2026-11-01'));return location.search.includes('calendar')?<LearningCalendar today={data.today} tasks={[]} accountId='${owner}' csrfToken='synthetic' onTask={()=>{}} onOpen={()=>{}} onTasksChanged={()=>{}}/>:<><output>{tick}</output><AccountToday data={day===data.today?data:{...data,today:day,readAt:'2026-11-01T10:00:00Z'}} calendar={<div/>} onTask={()=>{}} onTasks={()=>{}}/><AccountToday data={day===data.today?data:{...data,today:day,readAt:'2026-11-01T10:00:00Z'}} onTask={()=>{}} onTasks={()=>{}}/><TodayCalendar today={day} tasks={data.tasks} calendar={calendar} onTask={()=>{}} onReview={()=>{}}/></>};createRoot(document.querySelector('#root')).render(<App/>);`;
for (const variant of ["baseline", "candidate"])
  await build({
    stdin: { contents: source, loader: "tsx", resolveDir: root },
    bundle: true,
    outfile: dir + "/" + variant + ".js",
    platform: "browser",
    jsx: "automatic",
    alias: { "@": root },
    plugins: [
      {
        name: "measured-source",
        setup(b) {
          b.onLoad({ filter: /task-due-time\.mjs$/ }, (args) => ({
            contents: fs
              .readFileSync(args.path, "utf8")
              .replace(
                "export function taskDuePresentation(value) {",
                "export function taskDuePresentation(value) {globalThis.__dueCalls=(globalThis.__dueCalls??0)+1;",
              ),
            loader: "js",
          }));
          if (variant === "baseline")
            b.onLoad(
              {
                filter:
                  /app\/account\/(AccountToday|TodayCalendar|LearningCalendar)\.tsx$/,
              },
              (args) => ({
                contents: execFileSync(
                  "git",
                  [
                    "show",
                    base +
                      ":" +
                      path.relative(path.resolve(root, "../.."), args.path),
                  ],
                  { cwd: root, encoding: "utf8" },
                ),
                loader: "tsx",
                resolveDir: path.dirname(args.path),
              }),
            );
        },
      },
    ],
  });
const calls = [];
let hold = null;
const server = http.createServer(async (q, r) => {
  const u = new URL(q.url, "http://local");
  if (u.pathname.endsWith(".js")) {
    r.setHeader("Content-Type", "text/javascript");
    return r.end(fs.readFileSync(dir + u.pathname));
  }
  if (u.pathname.startsWith("/api/")) {
    const variant = q.headers["x-variant"];
    calls.push({ variant, path: u.pathname, from: u.searchParams.get("from") });
    if (hold?.variant === variant && hold.from === u.searchParams.get("from"))
      await new Promise((done) => {
        hold.waiters.push(done);
      });
    await new Promise((done) => setTimeout(done, 80));
    r.setHeader("Content-Type", "application/json");
    const from = u.searchParams.get("from"),
      to = u.searchParams.get("to");
    return r.end(
      JSON.stringify({
        contractVersion: "unnc-stage2-v1",
        ...(u.pathname.endsWith("/calendar")
          ? {
              calendar: {
                ...calendar,
                from,
                to,
                provenance: calendar.provenance,
              },
            }
          : u.pathname.endsWith("/review-plan")
            ? { reviewPlan: { from, to, coverage: "complete", reviews: [] } }
            : { taskDeadlines: { coverage: "complete", basis: {}, due: {} } }),
      }),
    );
  }
  r.end(
    '<div id="root"></div><script src="/' +
      (u.searchParams.get("variant") ?? "candidate") +
      '.js"></script>',
  );
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = "http://127.0.0.1:" + server.address().port,
  browser = await chromium.launch({
    executablePath: "/usr/bin/chromium",
    args: ["--no-sandbox"],
  });
const report = { base, views: {}, months: {} };
try {
  for (const variant of ["baseline", "candidate"]) {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 900 },
      extraHTTPHeaders: { "X-Variant": variant },
    });
    await page.goto(origin + "/?variant=" + variant);
    await page
      .getByRole("button", { name: "查看任务：TASK_0", exact: true })
      .waitFor();
    const result = await page.evaluate(() => {
      window.__dueCalls = 0;
      const start = performance.now();
      for (let i = 0; i < 10; i++) window.rerender();
      return {
        renders: 10,
        dueCalls: window.__dueCalls,
        ms: performance.now() - start,
      };
    });
    report.views[variant] = result;
    if (variant === "candidate") {
      assert.equal(result.dueCalls, 0);
      await page.evaluate(() => window.advanceToday());
      assert.match(
        await page
          .getByRole("button", { name: "查看任务：TASK_0", exact: true })
          .innerText(),
        /已逾期/,
      );
    }
    await page.goto(origin + "/?calendar&variant=" + variant);
    const region = page.getByRole("region", { name: "学习日历", exact: true });
    await region.getByText("当天没有待办截止任务。", { exact: true }).waitFor();
    const first = calls.find(
      (c) => c.variant === variant && c.path.endsWith("/calendar"),
    ).from;
    await page.waitForLoadState("networkidle");
    const monthToggle = region.getByRole("button", { name: "显示整月" });
    if (await monthToggle.isVisible()) await monthToggle.click();
    await region.getByRole("button", { name: "下个月", exact: true }).click();
    await region.getByText("当天没有待办截止任务。", { exact: true }).waitFor();
    await page.waitForLoadState("networkidle");
    hold = { variant, from: first, waiters: [] };
    const arrived = page.waitForRequest(
      (q) =>
        new URL(q.url()).pathname.endsWith("/calendar") &&
        new URL(q.url()).searchParams.get("from") === first,
    );
    const start = performance.now();
    await region.getByRole("button", { name: "上个月", exact: true }).click();
    await arrived;
    await page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(done)),
        ),
    );
    const warm = !/正在核对任务来源/.test(await region.innerText());
    report.months[variant] = {
      warmBeforeNetwork: warm,
      firstFrameMs: performance.now() - start,
    };
    if (variant === "candidate") assert.equal(warm, true);
    for (const done of hold.waiters) done();
    hold = null;
    await page.waitForLoadState("networkidle");
    report.months[variant].requests = calls.filter(
      (c) => c.variant === variant,
    ).length;
    report.months[variant].deadlineRequests = calls.filter(
      (c) => c.variant === variant && c.path.endsWith("/task-deadlines"),
    ).length;
    await page.close();
  }
  assert.ok(report.views.baseline.dueCalls > 0);
  assert.equal(report.months.baseline.warmBeforeNetwork, false);
  assert.equal(report.months.baseline.deadlineRequests, 3);
  assert.equal(report.months.candidate.deadlineRequests, 1);
  console.log("REFRESH_VIEW_PERFORMANCE", JSON.stringify(report));
} finally {
  if (hold) for (const done of hold.waiters) done();
  await browser.close();
  await new Promise((done) => server.close(done));
  fs.rmSync(dir, { recursive: true, force: true });
}
