// Actual LearningCalendar with synthetic same-origin responses.
import { test } from "node:test";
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
test("saving a suggested review keeps the calendar and refreshes its data in the background", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "calendar-arrange-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const account = randomUUID(),
    session = randomUUID(),
    answer = randomUUID(),
    material = randomUUID(),
    day = "2026-11-04",
    today = "2026-11-03";
  await build({
    stdin: {
      resolveDir: root,
      loader: "tsx",
      contents: `import React,{useState}from'react';import{createRoot}from'react-dom/client';import{LearningCalendar}from'./app/account/LearningCalendar';import{ViewReadCacheProvider}from'./hooks/use-retained-state';const account='${account}';const original=window.fetch;window.fetch=async(input,init)=>{const path=new URL(String(input),location.href).pathname;if(path.endsWith('/arrange-review')){const detail={accountId:account,prefixes:['tasks:','learning:'],writePath:path};window.dispatchEvent(new CustomEvent('workbench-private-write-start',{detail}));try{const r=await original(input,init);window.savedTask=(await r.clone().json()).task;return r}finally{window.dispatchEvent(new CustomEvent('workbench-private-write',{detail}));}}return original(input,init)};function App(){const[tasks,setTasks]=useState([]);return <ViewReadCacheProvider scope="fixture" accountId={account} sessionToken="s"><div style={{height:800}}>before</div><LearningCalendar today="${today}" tasks={tasks} accountId={account} csrfToken="s" initialView={{selected:'${day}',module:'review'}} onTask={()=>{}} onOpen={()=>{}} onTasksChanged={()=>{if(window.savedTask)setTasks([window.savedTask]);window.dispatchEvent(new CustomEvent('workbench-private-write',{detail:{accountId:account,prefixes:['tasks:']}}));}}/><div style={{height:1600}}>after</div></ViewReadCacheProvider>};createRoot(document.getElementById('root')).render(<App/>);`,
    },
    outfile: path.join(dir, "app.js"),
    bundle: true,
    platform: "browser",
    jsx: "automatic",
    alias: { "@": root },
  });
  let saved = false,
    releasePost,
    releasePlan,
    holdPlan = false,
    arrived = false,
    readCount = 0;
  const review = {
    id: "review-1",
    title: "Synthetic review",
    reason: "需要复习",
    date: day,
    originalDate: day,
    deferred: false,
    deferReason: null,
    materialVersionId: material,
    sessionId: session,
    answerId: answer,
  };
  const provenance = {
    ownerId: account,
    materials: [
      {
        materialVersionId: material,
        title: "Synthetic source",
        courseId: null,
      },
    ],
    activeSessionIds: [session],
    taskSources: [],
  };
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, "http://localhost");
    if (u.pathname === "/app.js" || u.pathname === "/app.css") {
      res.setHeader(
        "Content-Type",
        u.pathname.endsWith(".js") ? "text/javascript" : "text/css",
      );
      return res.end(fs.readFileSync(path.join(dir, u.pathname)));
    }
    res.setHeader("Content-Type", "application/json");
    if (u.pathname === "/api/local/v2/me")
      return res.end(
        JSON.stringify({
          contractVersion: "unnc-stage2-v1",
          kind: "account",
          accountId: account,
          dataOwner: account,
        }),
      );
    if (u.pathname.endsWith("/arrange-review")) {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks));
      arrived = true;
      await new Promise((r) => (releasePost = r));
      saved = true;
      const task = {
        id: "site_" + body.operationId,
        pageId: "site_" + body.operationId,
        title: "Scheduled review",
        completed: false,
        archived: false,
        due: body.date,
        version: "v1",
        savedAt: new Date().toISOString(),
        reviewLink: {
          version: 1,
          materialVersionId: material,
          sessionId: session,
          answerId: answer,
          setId: randomUUID(),
          setRevision: randomUUID(),
          questionId: "Q1",
        },
      };
      return res.end(
        JSON.stringify({
          saved: true,
          operationId: body.operationId,
          task,
          committedTask: task,
        }),
      );
    }
    if (u.pathname.endsWith("/calendar"))
      return res.end(
        JSON.stringify({
          contractVersion: "unnc-stage2-v1",
          calendar: {
            from: u.searchParams.get("from"),
            to: u.searchParams.get("to"),
            coverage: "complete",
            activity: {},
            provenance,
          },
        }),
      );
    if (u.pathname.endsWith("/review-plan")) {
      readCount++;
      if (saved && holdPlan) await new Promise((r) => (releasePlan = r));
      return res.end(
        JSON.stringify({
          contractVersion: "unnc-stage2-v1",
          reviewPlan: {
            from: u.searchParams.get("from"),
            to: u.searchParams.get("to"),
            coverage: "complete",
            reviews: [
              {
                ...review,
                ...(saved
                  ? { scheduled: true, scheduledDate: day }
                  : { scheduled: false }),
              },
            ],
          },
        }),
      );
    }
    if (u.pathname.endsWith("/task-deadlines"))
      return res.end(
        JSON.stringify({
          taskDeadlines: { coverage: "complete", basis: {}, due: {} },
        }),
      );
    if (u.pathname.endsWith("/review-preferences"))
      return res.end(
        JSON.stringify({
          preferences: { revision: null, maxItems: 10, maxMinutes: 25 },
        }),
      );
    res.setHeader("Content-Type", "text/html");
    return res.end(
      '<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"><div id="root"></div><script src="/app.js"></script>',
    );
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  const browser = await chromium.launch({
    executablePath:
      process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox"],
  });
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1280, height: 700 },
  });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  const calendar = page.getByRole("region", { name: "学习日历", exact: true });
  await calendar.getByRole("button", { name: /Synthetic review/ }).waitFor();
  const toggle = calendar.getByRole("button", { name: "显示整月" });
  await toggle.click();
  assert.equal(
    await calendar
      .getByRole("button", { name: "按周查看" })
      .getAttribute("aria-pressed"),
    "true",
  );
  const button = calendar.getByRole("button", { name: /按建议安排/ });
  await button.scrollIntoViewIfNeeded();
  await page.evaluate(() => {
    window.keepCalendar = document.querySelector(".today-calendar");
  });
  const scrollBefore = await page.evaluate(() => scrollY);
  await button.click({ noWaitAfter: true });
  while (!arrived) await new Promise((r) => setTimeout(r, 5));
  assert.equal(
    await page.evaluate(
      () => document.querySelector(".today-calendar") === window.keepCalendar,
    ),
    true,
  );
  assert.equal(
    await calendar.getByRole("button", { name: /Synthetic review/ }).count(),
    1,
  );
  assert.equal(await page.evaluate(() => scrollY), scrollBefore);
  holdPlan = true;
  releasePost();
  while (!releasePlan) await new Promise((r) => setTimeout(r, 5));
  assert.equal(
    await page.evaluate(
      () => document.querySelector(".today-calendar") === window.keepCalendar,
    ),
    true,
  );
  assert.equal(await page.evaluate(() => scrollY), scrollBefore);
  assert.equal(
    await calendar
      .getByRole("button", { name: "按周查看" })
      .getAttribute("aria-pressed"),
    "true",
  );
  assert.equal(
    await calendar
      .getByRole("group", { name: "日历模块" })
      .getByRole("button", { name: "复习" })
      .getAttribute("aria-pressed"),
    "true",
  );
  holdPlan = false;
  releasePlan();
  await calendar.getByText("已加入任务中心").waitFor();
  assert(readCount >= 2);
  assert.equal(await page.evaluate(() => scrollY), scrollBefore);
});
