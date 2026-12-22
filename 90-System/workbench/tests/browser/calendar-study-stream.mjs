// Actual calendar component; synthetic same-origin data, no accounts or writes.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
const root = path.resolve(import.meta.dirname, "../.."),
  req = createRequire(root + "/package.json");
const { build } = createRequire(req.resolve("wrangler/package.json"))(
    "esbuild",
  ),
  { chromium } = req("playwright");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "study-stream-"));
const today = "2026-10-30";
const task = (id, due) => ({
  id,
  pageId: id,
  title: "Synthetic " + id,
  due,
  completed: false,
  archived: false,
  version: "v1",
});
const tasks = [
  task("today-1", today + "T15:00:00+08:00"),
  task("today-2", today),
  task("today-3", today),
  task("overdue", "2026-10-20"),
  task("undated", null),
];
const review = {
  id: "review-1",
  title: "Synthetic review",
  reason: "巩固薄弱点",
  date: today,
  originalDate: today,
  deferred: false,
  deferReason: null,
  materialVersionId: "m1",
  sessionId: "s1",
  answerId: "a1",
};
const data = {
  provenance: {
    ownerId: "11111111-1111-4111-8111-111111111111",
    materials: [
      { materialVersionId: "m1", title: "Synthetic source", courseId: null },
    ],
    activeSessionIds: ["s1"],
    taskSources: [],
  },
  coverage: "partial",
  reviewCoverage: "complete",
  reviews: [review],
  activity: {
    [today]: {
      answered: 4,
      dontKnow: 1,
      pending: 1,
      guidedAnswered: 2,
      guidedPending: 0,
      sources: [
        {
          materialVersionId: "m1",
          sessionId: "s1",
          answered: 4,
          dontKnow: 1,
          pending: 1,
          guidedAnswered: 2,
          guidedPending: 0,
        },
      ],
    },
  },
};
await build({
  stdin: {
    resolveDir: root,
    loader: "tsx",
    contents: `import{createRoot}from'react-dom/client';import{useState}from'react';import{TodayCalendar}from'./app/account/TodayCalendar';import './app/design-tokens.css';window.schedules=[];window.opens=[];window.changes=[];function App(){const[state,setState]=useState('ready');window.setCoverage=setState;return <TodayCalendar today='${today}' tasks={${JSON.stringify(tasks)}} calendar={state==='loading'?null:state==='failed'?{...${JSON.stringify(data)},coverage:'unavailable',reviewCoverage:'unavailable',reviews:[],activity:{}}:${JSON.stringify(data)}} onTask={t=>window.opens.push(t.id)} onReview={r=>window.opens.push(r.id)} onViewChange={v=>window.changes.push(v)} onSchedule={async(r,d)=>(window.schedules.push({id:r.id,date:d}),true)}/>};createRoot(document.querySelector('#root')).render(<App/>);`,
  },
  bundle: true,
  platform: "browser",
  jsx: "automatic",
  alias: { "@": root },
  outfile: dir + "/app.js",
});
const requests = [];
const server = http.createServer((request, response) => {
  requests.push(request.url);
  if (["/app.js", "/app.css"].includes(request.url)) {
    response.setHeader(
      "Content-Type",
      request.url.endsWith("js") ? "text/javascript" : "text/css",
    );
    return response.end(fs.readFileSync(dir + request.url));
  }
  response.setHeader("Content-Type", "text/html");
  response.end(
    '<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"><style>*{box-sizing:border-box}body{margin:12px;color:#17233d;font-family:system-ui}.today-calendar{max-width:1200px;margin:auto}</style><div id="root"></div><script src="/app.js"></script>',
  );
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = "http://127.0.0.1:" + server.address().port;
const browser = await chromium.launch({
  executablePath: "/usr/bin/chromium",
  headless: true,
  args: ["--no-sandbox"],
});
try {
  for (const width of [320, 390, 1280])
    for (const reducedMotion of ["reduce", "no-preference"]) {
      const page = await browser.newPage({
        viewport: { width, height: 900 },
        reducedMotion,
      });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.route("**/*", (route) => {
        assert.equal(new URL(route.request().url()).origin, origin);
        return route.continue();
      });
      await page.goto(origin);
      const calendar = page.getByRole("region", {
        name: "学习日历",
        exact: true,
      });
      await calendar.waitFor();
      const switcher = calendar.getByRole("group", {
        name: "日历模块",
        exact: true,
      });
      const show = async (label) =>
        switcher.getByRole("button", { name: label, exact: true }).click();
      for (const label of ["任务", "复习", "练习记录"]) {
        await show(label);
        for (const name of ["任务详情", "复习详情", "练习详情"])
          assert.equal(
            await calendar
              .getByRole("region", { name, exact: true })
              .isVisible(),
            name === (label === "练习记录" ? "练习详情" : label + "详情"),
          );
      }
      await show("任务");
      assert.equal(
        await calendar.locator(".calendar-module-switch").count(),
        1,
      );
      assert.ok(
        await calendar
          .getByRole("button", { name: /Synthetic today-1/ })
          .isVisible(),
      );
      assert.equal(
        await calendar
          .getByRole("button", { name: /Synthetic overdue/ })
          .count(),
        0,
      );
      assert.equal(
        await calendar
          .getByRole("button", { name: /Synthetic undated/ })
          .count(),
        0,
      );
      const visibleGrid = ".calendar-week";
      await calendar.getByRole("button", { name: "下一周" }).click();
      assert.equal(
        await calendar.locator(".calendar-week .calendar-day.is-today").count(),
        0,
      );
      await calendar.getByRole("button", { name: "上一周" }).click();
      await calendar.getByRole("button", { name: "显示整月" }).click();
      assert.ok(await calendar.locator(".calendar-month").isVisible());
      await calendar.getByRole("button", { name: "按周查看" }).click();
      const day = calendar
        .locator(visibleGrid)
        .getByRole("button", { name: new RegExp("^" + today) });
      assert.equal(await day.locator(".calendar-pill").count(), 2);
      assert.equal(await day.locator(".calendar-more").innerText(), "+1 项");
      await show("复习");
      await calendar
        .getByRole("button", { name: "按建议安排 · " + today, exact: true })
        .click();
      assert.deepEqual(await page.evaluate(() => window.schedules), [
        { id: review.id, date: today },
      ]);
      await calendar.getByText("调整日期", { exact: true }).click();
      await calendar
        .getByLabel("安排日期", { exact: false })
        .fill("2026-11-02");
      await calendar
        .getByRole("button", { name: "保存安排", exact: true })
        .click();
      assert.equal(
        (await page.evaluate(() => window.schedules)).at(-1).date,
        "2026-11-02",
      );
      await show("任务");
      await calendar
        .getByText("历史逾期需关注 · 1 项", { exact: true })
        .click();
      await calendar.getByRole("button", { name: /Synthetic overdue/ }).click();
      assert.deepEqual(await page.evaluate(() => window.opens), ["overdue"]);
      const trace = await page.evaluate(async () => {
        const result = [];
        for (let i = 0; i <= 10; i++) {
          scrollTo(
            0,
            ((document.documentElement.scrollHeight - innerHeight) * i) / 10,
          );
          await new Promise((r) => requestAnimationFrame(r));
          result.push(document.documentElement.scrollWidth <= innerWidth);
        }
        return result;
      });
      assert.ok(trace.every(Boolean));
      await page.evaluate(() => window.setCoverage("loading"));
      await show("练习记录");
      await calendar.getByText("正在读取练习记录…", { exact: true }).waitFor();
      await show("复习");
      await calendar.getByText("正在读取复习建议…", { exact: true }).waitFor();
      await page.evaluate(() => window.setCoverage("failed"));
      await show("练习记录");
      await calendar.getByText("练习记录暂不可用。", { exact: true }).waitFor();
      await show("任务");
      assert.ok(
        await calendar
          .getByRole("button", { name: /Synthetic today-1/ })
          .isVisible(),
      );
      assert.deepEqual(errors, []);
      await page.close();
    }
  assert.equal(
    requests.some((p) => p.startsWith("/api")),
    false,
  );
  console.log(
    "PASS switchable DDL/review/practice panels with retained date context, two semantic pills +N, collapsed overdue/undated, actual suggested/custom schedule, failures and scroll at 320/390/1280, reduced motion both modes; synthetic only.",
  );
} finally {
  await browser.close();
  await new Promise((r) => server.close(r));
  fs.rmSync(dir, { recursive: true, force: true });
}
