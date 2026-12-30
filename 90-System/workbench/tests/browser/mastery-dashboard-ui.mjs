import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";

const app = path.resolve(import.meta.dirname, "../..");
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");
const owner = "11111111-1111-4111-8111-111111111111";
const courseId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const materialA = "33333333-3333-4333-8333-333333333333";
const materialB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const reviewSession = "55555555-5555-4555-8555-555555555555";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "mastery-dashboard-ui-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));

const cell = (key, overrides = {}) => ({
  key,
  nextDate: null,
  overdue: false,
  attemptCount: 0,
  questionCount: 2,
  correct: 0,
  wrong: 0,
  unknown: 0,
  accuracy: null,
  lastAnsweredAt: null,
  status: "idle",
  sessionId: null,
  ...overrides,
});
const dashboard = {
  overview: {
    overdueTaskCount: 2,
    overallAccuracy: 50,
    notStartedMaterialCount: 1,
    materialCount: 2,
    dueTodayCount: 1,
  },
  materials: [
    {
      materialVersionId: materialA,
      title: "Synthetic calculus.pdf",
      courseId,
      sourceReady: "questions",
      cells: [
        cell("understand", {
          attemptCount: 1,
          correct: 1,
          accuracy: 100,
          status: "done",
        }),
        cell("check", {
          attemptCount: 2,
          questionCount: 2,
          accuracy: null,
          status: "done",
        }),
        cell("followup"),
        cell("review", {
          nextDate: "2026-10-11",
          overdue: true,
          attemptCount: 1,
          wrong: 1,
          accuracy: 0,
          status: "overdue",
          sessionId: reviewSession,
        }),
        cell("recall", {
          attemptCount: 2,
          correct: 1,
          wrong: 1,
          accuracy: 50,
          status: "done",
        }),
        cell("questions", { status: "done", questionCount: 2 }),
      ],
    },
    {
      materialVersionId: materialB,
      title: "Unstarted reading.pdf",
      courseId,
      sourceReady: "page_text",
      cells: [
        cell("understand"),
        cell("check", { questionCount: null }),
        cell("followup"),
        cell("review", { questionCount: null }),
        cell("recall", { questionCount: null }),
        cell("questions", { questionCount: null, status: "idle" }),
      ],
    },
  ],
  factsLimited: false,
  materialsLimited: false,
  updatedAt: "2026-10-13T00:00:00.000Z",
  today: "2026-10-13",
};

const entry = `
import React,{StrictMode}from'react';import{createRoot}from'react-dom/client';
import{ViewReadCacheProvider}from'./hooks/use-retained-state';
import{CourseMonitor}from'./app/learning/CourseMonitor';
const owner=${JSON.stringify(owner)};
const principal={kind:'account',accountId:owner,dataOwner:owner,grantRevision:'grant1',capabilities:['own:learning:read','own:learning:write']};
window.__opened=[];
const target=new URLSearchParams(location.search).get('mid')||'';
function App(){return <ViewReadCacheProvider scope='owner' accountId={owner} sessionToken='token' navigationKey='monitor'><CourseMonitor principal={principal} csrfToken='token' materialVersionId={target} onMaterials={(course)=>window.__opened.push(['materials',course])} onMaterial={(id,course)=>window.__opened.push(['material',id,course])} onPractice={(id)=>window.__opened.push(['practice',id])} onDrill={(id)=>window.__opened.push(['drill',id])} onReport={()=>{}} onHistory={()=>window.__opened.push(['history'])} onOpenReview={(id)=>window.__opened.push(['review',id])}/></ViewReadCacheProvider>}
createRoot(document.getElementById('root')).render(<StrictMode><App/></StrictMode>);`;

const bundle = await build({
  stdin: { contents: entry, resolveDir: app, loader: "tsx" },
  outfile: path.join(temp, "app.js"),
  bundle: true,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  alias: { "@": app },
  loader: { ".css": "css" },
  define: { "process.env.NODE_ENV": '"production"' },
});
void bundle;
const compiledCss = (
  await require("postcss")([require("@tailwindcss/postcss")()]).process(
    fs.readFileSync(path.join(app, "app/globals.css"), "utf8"),
    { from: path.join(app, "app/globals.css") },
  )
).css;
const server = http.createServer((req, res) => {
  if (req.url === "/app.js") {
    res.setHeader("content-type", "text/javascript");
    return res.end(fs.readFileSync(path.join(temp, "app.js")));
  }
  if (req.url === "/app.css") {
    res.setHeader("content-type", "text/css");
    return res.end(
      compiledCss + "\n" + fs.readFileSync(path.join(temp, "app.css"), "utf8"),
    );
  }
  if (req.url?.startsWith("/api/local/v2/learning/dashboard")) {
    res.setHeader("content-type", "application/json");
    res.setHeader("X-Workbench-Read-Owner", owner);
    res.setHeader("X-Workbench-Read-Grant", "grant1");
    return res.end(
      JSON.stringify({
        contractVersion: "unnc-stage2-v1",
        dashboard,
      }),
    );
  }
  if (req.url?.startsWith("/api/local/v2/courses")) {
    res.setHeader("content-type", "application/json");
    res.setHeader("X-Workbench-Read-Owner", owner);
    res.setHeader("X-Workbench-Read-Grant", "grant1");
    return res.end(
      JSON.stringify({
        contractVersion: "unnc-stage2-v1",
        courses: [
          {
            courseId,
            academicYear: "2026",
            term: "semester_1",
            name: "Synthetic course",
            code: "SYN",
            aliases: [],
          },
        ],
      }),
    );
  }
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.end(
    `<!doctype html><html lang="zh-CN"><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script src="/app.js"></script></body></html>`,
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  executablePath:
    process.env.CHROMIUM_EXECUTABLE ||
    (fs.existsSync("/usr/bin/chromium")
      ? "/usr/bin/chromium"
      : "/usr/bin/google-chrome"),
  args: ["--no-sandbox"],
  headless: true,
});
const artifacts =
  process.env.TEST_ARTIFACTS ||
  (fs.existsSync("/opt/cursor")
    ? "/opt/cursor/artifacts"
    : path.join(temp, "artifacts"));
fs.mkdirSync(artifacts, { recursive: true });

test(
  "synthetic dashboard renders desktop and phone layouts",
  { timeout: 60000 },
  async (t) => {
    t.after(async () => {
      await browser.close();
      await new Promise((resolve) => server.close(resolve));
    });
    const desktop = await browser.newPage({
      viewport: { width: 1280, height: 800 },
    });
    await desktop.goto(origin);
    await desktop.getByRole("table").waitFor();
    for (const [label, count] of [
      ["已逾期", 2],
      ["今天到期", 1],
    ]) {
      const stat = desktop
        .locator(".mastery-stat-item")
        .filter({ hasText: label });
      assert.equal(await stat.locator("strong").innerText(), String(count));
    }
    assert.equal(
      (await desktop.getByText("Synthetic calculus.pdf").count()) > 0,
      true,
    );
    assert.equal(
      (await desktop.getByText("Unstarted reading.pdf").count()) > 0,
      true,
    );
    assert.equal((await desktop.getByText("2/2题").count()) > 0, true);
    assert.equal((await desktop.getByText("2次 · 作答50%").count()) > 0, true);
    assert.equal((await desktop.getByText("作答正确率").count()) > 0, true);
    await desktop
      .getByRole("button", { name: /检测 · 已完成 · 2\/2题/ })
      .click();
    await desktop
      .getByRole("button", { name: /回忆练习 · 已完成 · 2次/ })
      .click();
    await desktop.getByRole("button", { name: /复习\/复测 · 已到期/ }).click();
    await desktop
      .getByRole("button", { name: /错题追问 · 未开始/ })
      .first()
      .click();
    await desktop
      .getByRole("button", { name: "Synthetic calculus.pdf", exact: true })
      .click();
    assert.deepEqual(await desktop.evaluate(() => window.__opened), [
      ["practice", materialA],
      ["practice", materialA],
      ["review", reviewSession],
      ["drill", materialA],
      ["material", materialA, courseId],
    ]);
    await desktop.screenshot({
      path: path.join(artifacts, "mastery_dashboard_desktop.png"),
      fullPage: true,
    });
    const phone = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    await phone.goto(origin);
    await phone.getByRole("table").waitFor();
    assert.equal(
      await phone.evaluate(
        () => document.documentElement.scrollWidth > innerWidth + 1,
      ),
      false,
    );
    await phone.screenshot({
      path: path.join(artifacts, "mastery_dashboard_phone.png"),
      fullPage: true,
    });
    assert.equal(await phone.locator('tr[data-expanded="true"]').count(), 0);
    const delayed = Promise.withResolvers();
    await phone.route(
      "**/learning/dashboard*",
      (route) => delayed.resolve(route),
      {
        times: 1,
      },
    );
    await phone.goto(origin + "/?mid=" + materialB);
    const read = await delayed.promise;
    await phone.keyboard.press("Tab");
    await read.continue();
    const current = phone.locator('tr[data-current="true"]');
    await current.waitFor();
    await phone.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    assert.equal(await current.getAttribute("data-expanded"), "true");
    assert.equal(await current.locator(".mastery-cell:visible").count(), 6);
    assert.equal(await current.locator(":focus").count(), 0);
    assert.equal(await phone.evaluate(() => scrollY), 0);
    await phone.goto(origin + "/?mid=" + crypto.randomUUID());
    await phone.getByText(/当前列表中找不到指定的资料/).waitFor();
    assert.equal(await phone.locator('tr[data-current="true"]').count(), 0);
    assert.deepEqual(await phone.evaluate(() => window.__opened), []);
  },
);
