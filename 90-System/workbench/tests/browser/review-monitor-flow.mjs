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
const localToday = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
}).format(new Date());
const nextDate = new Date(localToday + "T00:00:00Z");
nextDate.setUTCDate(nextDate.getUTCDate() + 1);
const recommendedDate = nextDate.toISOString().slice(0, 10);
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
      sourceExcluded: false,
      evidenceLimited: false,
      evidence: [
        {
          sessionId: session,
          answerId: oldAnswer,
          questionId: "Q1",
          savedAt: "2026-10-01T00:00:00.000Z",
          state: "graded",
          verdict: "partial",
          feedback: "遗漏内层导数。",
          missingPoints: ["内层导数"],
          omissionsLimited: false,
        },
        {
          sessionId: session,
          answerId,
          questionId: "Q1",
          savedAt: now,
          state: "awaiting_grade",
          verdict: null,
          feedback: null,
          missingPoints: null,
          omissionsLimited: false,
        },
      ],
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
  `import {createRoot} from 'react-dom/client';import {ReviewSchedule} from ${JSON.stringify(path.join(app, "app/learning/ReviewSchedule.tsx"))};import {CourseMonitor} from ${JSON.stringify(path.join(app, "app/learning/CourseMonitor.tsx"))};import {ReviewTaskStart} from ${JSON.stringify(path.join(app, "app/learning/ReviewTaskStart.tsx"))};import ${JSON.stringify(path.join(app, "app/learning/grading-report.css"))};const p=${JSON.stringify(principal)};const path=location.pathname;createRoot(document.getElementById('root')).render(path==='/monitor'?<CourseMonitor principal={p} csrfToken='synthetic' onMaterials={()=>{}} onMaterial={(id,course)=>window.__material={id,course}} onPractice={()=>{}} onReport={(sessionId,answerId)=>window.__report={sessionId,answerId}} onHistory={()=>{}} onOpenReview={id=>window.__opened=id}/>:path==='/task'?<ReviewTaskStart answerId=${JSON.stringify(answerId)} accountId=${JSON.stringify(owner)} csrfToken='synthetic' onOpen={id=>window.__opened=id}/>:<><ReviewSchedule sessionId=${JSON.stringify(session)} answer={${JSON.stringify({ ...answer, answerId: oldAnswer, grade: { ...answer.grade, answerId: oldAnswer } })}} csrfToken='synthetic' tasks={[${JSON.stringify(task)}]} onTask={value=>window.__taskId=value.id} onTasks={()=>window.__tasks=true}/><ReviewSchedule sessionId=${JSON.stringify(session)} answer={${JSON.stringify(answer)}} csrfToken='synthetic'/></>);`,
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
const calls = [];
let reportScheduled = false;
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
      const headers = {
        "Content-Type": "application/json",
        "Cache-Control": "private, no-store",
      };
      if (req.headers["x-workbench-read-scope"] === "1") {
        headers["X-Workbench-Read-Owner"] = owner;
        headers["X-Workbench-Read-Grant"] = encodeURIComponent(
          principal.grantRevision,
        );
      }
      res.writeHead(status, headers);
      res.end(JSON.stringify(value));
    };
    if (url.pathname.endsWith("/monitor"))
      return json({ contractVersion: version, monitor });
    if (url.pathname.endsWith("/courses"))
      return json({
        contractVersion: version,
        courses: [
          {
            courseId: course,
            academicYear: "2026-2027",
            term: "semester_1",
            name: "微积分",
            code: "CALC",
            aliases: [],
          },
        ],
      });
    if (url.pathname.endsWith("/review-task"))
      return json({ contractVersion: version, source, sessionId: session });
    if (url.pathname.endsWith("/review-results"))
      return json({
        contractVersion: version,
        results: [
          {
            state: "ready",
            answerId: oldAnswer,
            date: reportScheduled ? localToday : recommendedDate,
            reason: "上次有遗漏",
            scheduled: reportScheduled,
            ...(reportScheduled
              ? {
                  taskId: task.id,
                  scheduledDate: "2026-01-02",
                  deferReason: "overdue",
                }
              : {}),
          },
          { state: "pending", answerId },
        ],
      });
    if (url.pathname.endsWith("/review-plan"))
      return json({
        contractVersion: version,
        reviewPlan: {
          coverage: "partial",
          reviews: [
            {
              id: "synthetic-review",
              title: point.prompt,
              reason: "上次有遗漏",
              date: recommendedDate,
              materialVersionId: material,
              sessionId: session,
              answerId: oldAnswer,
              attemptOpen: true,
            },
          ],
        },
      });
    if (url.pathname.endsWith("/review-attempt"))
      return json({ sessionId: null });
    if (url.pathname.endsWith("/review-target"))
      return json({ contractVersion: version, source, sessionId: session });
    if (url.pathname.endsWith("/session"))
      return json({
        contractVersion: version,
        session: {
          ownerId: owner,
          sessionId: session,
          revision: randomUUID(),
          source: {
            selection: source,
            fingerprint: "a".repeat(64),
            questions: [
              {
                questionId: "Q1",
                prompt: point.prompt,
                sources: [{ page: 12, excerptHash: "a".repeat(64) }],
              },
            ],
          },
          mode: "recall",
          answers: [],
          job: null,
          state: "active",
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          retentionUntil: null,
        },
      });
    if (url.pathname.endsWith("/open")) {
      const input = { ...body };
      delete input.contractVersion;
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
    page.on("pageerror", (error) => {
      errors.push(error.message);
      console.error("PAGE_ERROR", error.message);
    });
    page.setDefaultTimeout(8000);
    const before = calls.length;
    await page.goto(origin + "/report");
    await page.getByRole("heading", { name: "复习建议" }).first().waitFor();
    await page
      .getByText(`下次建议复习：${recommendedDate} · 上次有遗漏`, {
        exact: true,
      })
      .waitFor();
    assert.ok(
      calls
        .slice(before)
        .some(
          (call) =>
            call.path.endsWith("/review-results") && call.method === "GET",
        ),
    );
    assert.equal(
      calls.slice(before).some((call) => call.method !== "GET"),
      false,
    );
    assert.equal(
      calls
        .slice(before)
        .filter((call) => call.path.endsWith("/review-results")).length,
      1,
      "answers in one report share one request",
    );
    await page
      .getByText("作答已保存，反馈完成后更新复习建议。", { exact: true })
      .waitFor();
    assert.equal(await page.getByText("AI 推荐", { exact: false }).count(), 0);
    await page.getByRole("button", { name: "查看任务中心" }).click();
    assert.equal(await page.evaluate(() => window.__tasks), true);
    await page.screenshot({
      path: `/tmp/review-choices-${width}.png`,
      fullPage: true,
    });
    reportScheduled = true;
    await page.reload();
    await page
      .getByText(
        `已安排复习：2026-01-02 · 已结转至 ${localToday} · 上次有遗漏`,
        { exact: true },
      )
      .waitFor();
    await page.getByRole("link", { name: "在任务中心查看或调整" }).click();
    assert.equal(await page.evaluate(() => window.__taskId), task.id);
    reportScheduled = false;
    const monitorBefore = calls.length;
    await page.goto(origin + "/monitor");
    const panel = page.getByRole("region", { name: "掌握情况", exact: true });
    await panel
      .getByRole("button", { name: "查看课程情况", exact: true })
      .click();
    await panel
      .getByRole("button", { name: "查看课件情况", exact: true })
      .click();
    await panel
      .getByRole("button", { name: "全部题目 (2)", exact: true })
      .click();
    await panel
      .getByText("已作答 1 / 2 题 · 尚未练习 1 题", { exact: true })
      .waitFor();
    await panel.getByText("待提交批改", { exact: true }).waitFor();
    assert.equal(await panel.locator(".monitor-evidence > li").count(), 2);
    assert.equal(
      await panel.getByText("本次有缺漏", { exact: true }).isVisible(),
      false,
    );
    await panel.locator(".monitor-history summary").click();
    await panel
      .getByRole("button", { name: "查看这次作答", exact: true })
      .click();
    assert.deepEqual(await page.evaluate(() => window.__report), {
      sessionId: session,
      answerId: oldAnswer,
    });
    await panel.getByText("解释导数的定义。", { exact: true }).waitFor();
    await panel
      .getByText("尚无当前来源的作答，练习后再判断。", { exact: true })
      .waitFor();
    await panel
      .getByRole("button", { name: "查看此资料", exact: true })
      .click();
    assert.deepEqual(await page.evaluate(() => window.__material), {
      id: material,
      course,
    });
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
    await panel
      .getByRole("button", { name: "回看原题、原答与报告", exact: true })
      .first()
      .click();
    assert.deepEqual(await page.evaluate(() => window.__report), {
      sessionId: session,
      answerId,
    });
    await panel
      .getByRole("button", { name: "需复习 (0)", exact: true })
      .click();
    assert.equal(await panel.locator(".monitor-evidence > li").count(), 0);
    await panel.getByText("当前没有需复习的题目", { exact: true }).waitFor();
    assert.equal(
      await panel.getByText("待提交批改", { exact: true }).count(),
      0,
    );
    await panel
      .getByRole("button", { name: "待反馈 (1)", exact: true })
      .click();
    assert.equal(await panel.locator(".monitor-evidence > li").count(), 1);
    await panel.getByText("待提交批改", { exact: true }).waitFor();
    await panel
      .getByRole("button", { name: "回看原题、原答与报告", exact: true })
      .click();
    assert.deepEqual(await page.evaluate(() => window.__report), {
      sessionId: session,
      answerId,
    });
    assert.ok(
      calls.slice(monitorBefore).every((call) => call.method === "GET"),
    );
    const sharedReview = panel.getByRole("region", { name: "建议复习" });
    await sharedReview.getByText(new RegExp(recommendedDate)).waitFor();
    await sharedReview
      .getByText("来源：Lecture 3.pdf", { exact: true })
      .waitFor();
    for (const control of await sharedReview
      .locator(".monitor-review-start")
      .all())
      assert.ok((await control.boundingBox()).height >= 44);
    assert.equal(
      await sharedReview.locator(".monitor-review-item h3").count(),
      1,
    );
    await sharedReview
      .getByText("记录覆盖不完整，仅显示可核实的复习建议。", { exact: true })
      .waitFor();
    await sharedReview
      .getByRole("button", { name: "继续：求复合函数的导数，并解释计算过程。" })
      .click();
    await page.waitForFunction(() => window.__opened);
    const scheduledOpen = calls
      .filter((call) => call.path.endsWith("/open"))
      .at(-1);
    assert.deepEqual(scheduledOpen.body.reviewBasis, {
      sessionId: session,
      answerId: oldAnswer,
    });
    assert.deepEqual(scheduledOpen.body.source, source);
    await page.goto(origin + "/task");
    await page.getByRole("button", { name: "开始复测", exact: true }).click();
    await page.waitForFunction(() => window.__opened);
    assert.equal(await page.evaluate(() => window.__opened), session);
    const opened = calls.filter((call) => call.path.endsWith("/open")).at(-1);
    assert.deepEqual(opened.body.source, source);
    assert.equal(opened.body.mode, "recall");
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
        "report and monitor read the same review-plan; legacy task centre retained; old graded evidence retained with pending new draft; current evidence/filters/exact original-answer report links; independent retest starts with basis; no overflow; no model dispatch",
      screenshots: "/tmp/course-monitor-*.png and /tmp/review-choices-*.png",
    }),
  );
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(temp, { recursive: true, force: true });
}
