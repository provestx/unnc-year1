// Real React/components/clients with loopback responses. No provider or live data.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import { randomUUID, createHash } from "node:crypto";
const app = path.resolve(import.meta.dirname, "../.."),
  require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  ),
  { chromium } = require("playwright");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "review-monitor-flow-"));
const owner = randomUUID(),
  material = randomUUID(),
  course = randomUUID(),
  session = randomUUID(),
  answerId = randomUUID(),
  setId = randomUUID(),
  oldAnswer = randomUUID();
const now = new Date().toISOString(),
  version = "unnc-stage2-v1";
const principal = {
  kind: "account",
  accountId: owner,
  dataOwner: owner,
  username: "Synthetic",
  role: "user",
  grantRevision: "test",
  capabilities: [
    "own:learning:read",
    "own:learning:write",
    "own:learning:grade",
    "own:tasks:write",
  ],
};
const answer = {
  answerId,
  questionId: "Q1",
  text: "Synthetic answer",
  savedAt: now,
  grade: {
    answerId,
    questionId: "Q1",
    verdict: "partial",
    errorKind: "minor",
    feedback: "遗漏内层导数。",
    nextPrompt: "内层函数的导数是什么？",
    sources: [{ page: 12, excerptHash: "a".repeat(64) }],
    report: {
      missingPoints: ["内层导数"],
      allPoints: ["内外层导数相乘"],
      review: {
        generatedAt: now,
        options: [
          {
            afterDays: 1,
            localTime: "19:00",
            durationMinutes: 8,
            reason: "你刚补上内层求导步骤，明天检查能否独立运用。",
          },
          {
            afterDays: 3,
            localTime: "10:00",
            durationMinutes: 10,
            reason: "间隔三天，检验复合函数求导步骤是否仍然完整。",
          },
        ],
      },
    },
  },
};
const point = {
  questionId: "Q1",
  prompt: "求复合函数的导数，并解释计算过程。",
  state: "review",
  pending: true,
  sessionId: session,
  answerId,
  reviewAnswerIds: [oldAnswer, answerId],
  lastAt: now,
  feedback: "遗漏内层导数。",
  sources: [{ page: 12 }],
};
const task = {
  id: "site_" + oldAnswer,
  pageId: "site_" + oldAnswer,
  title: "复测 · 微积分",
  completed: false,
  start: "2099-10-22 19:00",
  due: "2099-10-22 19:08",
  version: "saved-1",
  savedAt: now,
};
const monitor = {
  materials: [
    {
      materialVersionId: material,
      title: "Lecture 3.pdf",
      courseId: course,
      available: true,
      points: [
        point,
        {
          ...point,
          questionId: "Q2",
          prompt: "解释导数的定义。",
          state: "untested",
          pending: false,
          sessionId: null,
          answerId: null,
          reviewAnswerIds: [],
          lastAt: null,
          feedback: null,
        },
      ],
    },
  ],
  materialsLimited: false,
  historyLimited: false,
  updatedAt: now,
};
fs.writeFileSync(
  path.join(temp, "entry.tsx"),
  `import {createRoot} from 'react-dom/client';import {ReviewSchedule} from ${JSON.stringify(path.join(app, "app/learning/ReviewSchedule.tsx"))};import {CourseMonitor} from ${JSON.stringify(path.join(app, "app/learning/CourseMonitor.tsx"))};import {ReviewTaskStart} from ${JSON.stringify(path.join(app, "app/learning/ReviewTaskStart.tsx"))};import ${JSON.stringify(path.join(app, "app/learning/grading-report.css"))};const p=${JSON.stringify(principal)};const path=location.pathname;createRoot(document.getElementById('root')).render(path==='/monitor'?<CourseMonitor principal={p} csrfToken='synthetic' tasks={[${JSON.stringify(task)}]} onMaterials={()=>{}} onPractice={()=>{}} onReport={id=>window.__report=id} onHistory={()=>{}} onTasks={()=>window.__tasks=true}/>:path==='/task'?<ReviewTaskStart answerId=${JSON.stringify(answerId)} accountId=${JSON.stringify(owner)} csrfToken='synthetic' onOpen={id=>window.__opened=id}/>:<ReviewSchedule sessionId=${JSON.stringify(session)} answer={${JSON.stringify(answer)}} csrfToken='synthetic' onScheduled={()=>window.__scheduled=true}/>);`,
);
await build({
  entryPoints: [path.join(temp, "entry.tsx")],
  outfile: path.join(temp, "entry.js"),
  bundle: true,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  alias: { "@": app },
  nodePaths: [path.join(app, "node_modules")],
  define: { "process.env.NODE_ENV": '"production"' },
});
const css = (
  await require("postcss")([require("@tailwindcss/postcss")()]).process(
    fs.readFileSync(path.join(app, "app/globals.css"), "utf8"),
    { from: path.join(app, "app/globals.css") },
  )
).css;
const calls = [],
  saves = new Set();
let loseFirst = false;
const canonical = (value) =>
  Array.isArray(value)
    ? value.map(canonical)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((k) => [k, canonical(value[k])]),
        )
      : value;
const source = {
  materialVersionId: material,
  setId,
  setRevision: "test",
  questionIds: ["Q1"],
};
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://loopback");
  if (url.pathname.startsWith("/api/")) {
    let text = "";
    for await (const part of req) text += part;
    const body = text ? JSON.parse(text) : null;
    calls.push({ path: url.pathname, body, method: req.method });
    const json = (value, status = 200) => {
      res.writeHead(status, {
        "Content-Type": "application/json",
        "Cache-Control": "private, no-store",
      });
      res.end(JSON.stringify(value));
    };
    if (url.pathname.endsWith("/monitor"))
      return json({ contractVersion: version, monitor });
    if (url.pathname.endsWith("/courses"))
      return json({
        contractVersion: version,
        courses: [{ courseId: course, name: "微积分", code: "CALC" }],
      });
    if (url.pathname.endsWith("/review-task"))
      return json({ contractVersion: version, source });
    if (url.pathname.endsWith("/schedule-review")) {
      saves.add(body.answerId);
      if (loseFirst) {
        loseFirst = false;
        return json({ error: "lost" }, 503);
      }
      return json({
        saved: true,
        operationId: answerId,
        task: { ...task, id: "site_" + answerId, pageId: "site_" + answerId },
      });
    }
    if (url.pathname.endsWith("/open")) {
      const { contractVersion, ...input } = body;
      return json({
        contractVersion: version,
        receipt: {
          status: "saved",
          operationId: input.operationId,
          requestHash: createHash("sha256")
            .update(JSON.stringify(canonical(input)))
            .digest("hex"),
          sessionId: session,
          revision: randomUUID(),
        },
      });
    }
    return json({}, 404);
  }
  if (["/entry.js", "/entry.css"].includes(url.pathname)) {
    res.setHeader(
      "Content-Type",
      url.pathname.endsWith("css") ? "text/css" : "text/javascript",
    );
    return res.end(fs.readFileSync(path.join(temp, url.pathname.slice(1))));
  }
  res.end(
    `<html lang='zh-CN'><meta name='viewport' content='width=device-width,initial-scale=1'><style>${css} body{padding:20px}</style><link rel='stylesheet' href='/entry.css'><div id='root'></div><script src='/entry.js'></script></html>`,
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  headless: true,
  args: ["--no-sandbox"],
});
const errors = [];
try {
  for (const width of [320, 390, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(8000);
    const before = calls.length;
    await page.goto(origin + "/report");
    await page.getByRole("heading", { name: "选择复测时间" }).waitFor();
    assert.equal(
      calls.length,
      before,
      "displaying recommendations makes zero model/API calls",
    );
    await page.screenshot({
      path: `/tmp/review-choices-${width}.png`,
      fullPage: true,
    });
    loseFirst = true;
    await page.locator(".review-options button").first().click();
    await page.getByRole("alert").waitFor();
    await page.getByRole("button", { name: "重试保存所选时间" }).click();
    await page.getByRole("heading", { name: "复测已安排" }).waitFor();
    assert.equal(saves.size, 1);
    assert.equal(await page.evaluate(() => window.__scheduled), true);
    await page.goto(origin + "/monitor");
    await page.getByText("检测覆盖：1 / 2 个检测点", { exact: true }).waitFor();
    await page.getByText(/待复测 1 项/).waitFor();
    await page.getByRole("button", { name: "查看课程详情" }).click();
    await page.getByText("需要复习 · 新作答待批改", { exact: true }).waitFor();
    await page.getByText("未检测", { exact: true }).waitFor();
    await page.screenshot({
      path: `/tmp/course-monitor-${width}.png`,
      fullPage: true,
    });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
      false,
    );
    await page.getByRole("button", { name: "查看报告与补强" }).click();
    assert.equal(await page.evaluate(() => window.__report), session);
    await page.getByRole("button", { name: "待复测", exact: true }).click();
    assert.equal(await page.locator(".monitor-course").count(), 1);
    await page.goto(origin + "/task");
    await page.getByRole("button", { name: "开始复测", exact: true }).click();
    await page.waitForFunction(() => window.__opened);
    assert.equal(await page.evaluate(() => window.__opened), session);
    await page.close();
  }
  assert.deepEqual(errors, []);
  assert.equal(
    calls.some((c) => /grade|model/.test(c.path)),
    false,
  );
  console.log(
    JSON.stringify({
      status: "PASS",
      widths: [320, 390, 1280],
      checks:
        "personalized options render without fetch; lost response retry one task; old scheduled answer retained with pending new draft; coverage/filters/report links; independent retest starts; no overflow; no model dispatch",
      screenshots: "/tmp/course-monitor-*.png and /tmp/review-choices-*.png",
    }),
  );
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(temp, { recursive: true, force: true });
}
