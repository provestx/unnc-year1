// Real React, route hook and authenticated read client; synthetic loopback data.
// No real accounts, production storage, external network or AI calls.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { textPdf } from "../fixtures/stage2-dataset.mjs";
const app = path.resolve(import.meta.dirname, "../.."),
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-report-browser-"));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  ),
  { chromium } = require("playwright");
const owner = randomUUID(),
  sessionId = randomUUID(),
  material = randomUUID(),
  setId = randomUUID(),
  date = "2026-10-19T10:00:00.000Z";
const sources = [{ page: 1, excerptHash: "a".repeat(64) }];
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
  ],
};
const questions = [1, 2, 3, 4].map((n) => ({
  questionId: "Q" + n,
  prompt: "ORIGINAL_QUESTION_" + n,
  sources,
}));
const answers = [1, 2, 3].map((n) => {
  const answerId = randomUUID();
  return {
    answerId,
    questionId: "Q" + n,
    text: "SUBMITTED_ANSWER_" + n + "\nPreserve this line.",
    savedAt: date,
    grade:
      n === 3
        ? null
        : {
            answerId,
            questionId: "Q" + n,
            verdict: n === 1 ? "partial" : "correct",
            errorKind: n === 1 ? "minor" : "none",
            feedback: "ANSWER_SPECIFIC_FEEDBACK_" + n,
            nextPrompt: "Which condition was missing?",
            sources,
            ...(n === 1
              ? {
                  report: {
                    missingPoints: ["MISSING_CONDITION"],
                    allPoints: [
                      "COMPLETE_POINT_ONE",
                      "COMPLETE_POINT_TWO",
                      '<img src=x onerror="window.reportXss=true">' +
                        "long".repeat(45),
                    ],
                  },
                }
              : { keyPoints: ["LEGACY_PARTIAL_POINT"] }),
          },
  };
});
answers.push({
  answerId: randomUUID(),
  questionId: "Q1",
  text: "NEWER_UNGRADED_DRAFT",
  savedAt: date,
  grade: null,
});
const session = {
  ownerId: owner,
  sessionId,
  revision: randomUUID(),
  source: {
    selection: {
      materialVersionId: material,
      setId,
      setRevision: "v1",
      questionIds: questions.map((q) => q.questionId),
    },
    questions,
    fingerprint: "b".repeat(64),
  },
  answers,
  job: null,
  state: "active",
  createdAt: date,
  updatedAt: date,
  archivedAt: null,
  retentionUntil: null,
};
fs.writeFileSync(
  path.join(temp, "harness.tsx"),
  `
import {createRoot} from 'react-dom/client';
import {useState} from 'react';
import {GradingReportPage} from ${JSON.stringify(path.join(app, "app/learning/GradingReportPage.tsx"))};
import {RecallAnswerPage} from ${JSON.stringify(path.join(app, "app/learning/RecallAnswerPage.tsx"))};
import {PrivateLearningPanel} from ${JSON.stringify(path.join(app, "app/learning/PrivateLearningPanel.tsx"))};
import {ViewReadCacheProvider} from ${JSON.stringify(path.join(app, "hooks/use-retained-state.tsx"))};
import {useWorkbenchLocation} from ${JSON.stringify(path.join(app, "hooks/use-workbench-location.ts"))};
const principal=${JSON.stringify(principal)}, session=${JSON.stringify(session)};
if(new URLSearchParams(location.search).has('pending')){session.answers.forEach(answer=>{answer.grade=null});session.job={operationId:crypto.randomUUID(),attemptId:crypto.randomUUID(),requestHash:'c'.repeat(64),state:'unknown',delivery:'possibly_sent',failureCode:'UNAVAILABLE',answerIds:session.answers.map(answer=>answer.answerId)}};
function App(){const [resumeEnabled,setResumeEnabled]=useState(false);window.enableReportResume=()=>setResumeEnabled(true);const {location:route,navigate,backFromReport}=useWorkbenchLocation(()=>false);const open=id=>navigate({view:'report',rroute:id});return <ViewReadCacheProvider scope='synthetic'>
<div hidden={route.view==='report'}><button onClick={()=>navigate({view:'history'})}>显示历史</button><RecallAnswerPage session={session} locked={false} pending={false} conflict={false} grading={false} gradeable={false} aiEnabled={false} messages={null} onSave={async()=>undefined} onGrade={()=>{}} onRefresh={()=>{}} onBack={()=>{}} onDraftChange={()=>{}} onViewReport={()=>open(session.sessionId)}/></div>
{route.view==='history'&&<PrivateLearningPanel principal={principal} csrfToken='synthetic' mode='disabled' presentation='history' onViewReport={open}/>}
{route.view==='report'&&<div hidden><PrivateLearningPanel principal={principal} csrfToken='synthetic' mode='disabled' presentation='practice' practiceSessionId={session.sessionId} suspended/></div>}
{route.view==='report'&&<GradingReportPage key={route.rroute} principal={principal} csrfToken='synthetic' sessionId={route.rroute} onBack={backFromReport} onResume={resumeEnabled?()=>window.resumedSession=route.rroute:undefined} onFollowup={basis=>window.selectedFollowup=basis} onMaterial={id=>window.selectedMaterial=id} onPractice={id=>window.selectedPractice=id}/>}</ViewReadCacheProvider>}
createRoot(document.getElementById('root')).render(<App/>);
`,
);
await build({
  entryPoints: [path.join(temp, "harness.tsx")],
  outfile: path.join(temp, "harness.js"),
  bundle: true,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  alias: { "@": app },
  nodePaths: [path.join(app, "node_modules")],
  define: { "process.env.NODE_ENV": '"production"' },
});
const calls = [],
  errors = [];
let behavior = "success",
  gate = null;
const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, "http://local");
  if (["/harness.js", "/harness.css"].includes(url.pathname)) {
    response.setHeader(
      "Content-Type",
      url.pathname.endsWith("js") ? "text/javascript" : "text/css",
    );
    response.end(fs.readFileSync(path.join(temp, url.pathname.slice(1))));
    return;
  }
  if (!url.pathname.startsWith("/api/")) {
    response.end(
      '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/harness.css"><style>body{margin:0;font-family:Arial,sans-serif;color:#20252a;background:#f7f8fa}*{box-sizing:border-box}[hidden]{display:none!important}</style><div id="root"></div><script src="/harness.js"></script>',
    );
    return;
  }
  calls.push({ method: request.method, path: url.pathname });
  const json = (value, status = 200) => {
    response.writeHead(status, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({ contractVersion: "unnc-stage2-v1", ...value }),
    );
  };
  if (request.method !== "GET")
    return json(
      {
        error: {
          code: "UNAVAILABLE",
          retryable: false,
          requestId: randomUUID(),
        },
      },
      500,
    );
  if (url.pathname.endsWith("/followups")) {
    if (behavior === "followup-failed")
      return json(
        {
          error: {
            code: "UNAVAILABLE",
            retryable: true,
            requestId: randomUUID(),
          },
        },
        503,
      );
    const answer = behavior === "followup-second" ? answers[1] : answers[0];
    return json({
      passedAnswerIds: [],
      candidates:
        behavior === "followup-empty"
          ? []
          : [
              {
                basis: { sessionId, answerId: answer.answerId },
                source: {
                  materialVersionId: material,
                  setId,
                  setRevision: "v1",
                  questionIds: [answer.questionId],
                },
                questionId: answer.questionId,
                prompt: "Which condition was missing?",
                feedback: "Synthetic eligibility",
              },
            ],
    });
  }
  if (url.pathname.endsWith("/history"))
    return json({
      history: [
        {
          sessionId,
          revision: session.revision,
          state: "active",
          createdAt: date,
          updatedAt: date,
          summary: {
            materialVersionId: material,
            materialTitle: "Synthetic report source",
            answeredQuestions: 4,
            totalQuestions: 4,
            hasFeedback: behavior !== "transport-failed",
            ...(behavior === "transport-failed" ? { status: "unknown" } : {}),
            sourceAvailable: true,
            readOnly: false,
          },
        },
      ],
    });
  if (url.pathname.endsWith("/session")) {
    const current = behavior;
    if (gate) await gate;
    if (current === "failed" || current === "forbidden")
      return json(
        {
          error: {
            code: current === "forbidden" ? "FORBIDDEN" : "UNAVAILABLE",
            retryable: true,
            requestId: randomUUID(),
          },
        },
        current === "forbidden" ? 403 : 503,
      );
    if (current === "foreign")
      return json({
        session: {
          ...session,
          ownerId: randomUUID(),
          answers: answers.map((a) => ({ ...a, text: "FOREIGN_ANSWER" })),
        },
      });
    const value = structuredClone(session);
    if (current === "empty") value.answers = [];
    if (current === "followup-second") {
      value.answers[1].grade.verdict = "partial";
      value.answers[1].grade.errorKind = "minor";
    }
    if (["running", "job-failed", "unknown"].includes(current))
      value.job = {
        operationId: randomUUID(),
        attemptId: randomUUID(),
        requestHash: "c".repeat(64),
        state: current === "job-failed" ? "failed" : current,
        answerIds: [answers[0].answerId],
      };
    if (current === "transport-failed") {
      value.answers.forEach((answer) => {
        answer.grade = null;
      });
      value.job = {
        operationId: randomUUID(),
        attemptId: randomUUID(),
        requestHash: "c".repeat(64),
        state: "unknown",
        answerIds: value.answers.map((answer) => answer.answerId),
        delivery: "possibly_sent",
        failureCode: "UNAVAILABLE",
      };
    }
    if (current.startsWith("complete-actions")) {
      value.answers = questions.map((question, index) => {
        const answer = structuredClone(answers[index] ?? answers[0]);
        if (index > 2) answer.answerId = randomUUID();
        answer.questionId = question.questionId;
        answer.grade = {
          ...structuredClone(answers[0].grade),
          answerId: answer.answerId,
          questionId: question.questionId,
          verdict: index === 0 ? "partial" : "correct",
          errorKind: index === 0 ? "minor" : "none",
        };
        return answer;
      });
      if (current === "complete-actions-readonly") value.readOnly = true;
      if (current === "complete-actions-archived") {
        value.state = "archived";
        value.archivedAt = date;
        value.retentionUntil = "2026-10-26T10:00:00.000Z";
      }
      if (current === "complete-actions-running")
        value.job = {
          operationId: randomUUID(),
          attemptId: randomUUID(),
          requestHash: "c".repeat(64),
          state: "running",
          answerIds: value.answers.map((answer) => answer.answerId),
        };
    }
    if (current === "explicit-empty")
      value.answers[1].grade.report = {
        missingPoints: [],
        allPoints: ["COMPLETE_LEGACY_UPGRADE"],
      };
    return json({ session: value });
  }
  json(
    {
      error: { code: "UNAVAILABLE", retryable: false, requestId: randomUUID() },
    },
    500,
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`,
  reportPath = `/practice/reports/${sessionId}`;
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
const reads = () => calls.filter((c) => c.path.endsWith("/session")).length;
try {
  for (const width of [320, 390, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.setDefaultTimeout(10000);
    page.setDefaultNavigationTimeout(45000);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(origin + "/practice/recall");
    await page
      .getByRole("link", { name: "查看批改报告", exact: true })
      .waitFor();
    let release;
    gate = new Promise((resolve) => (release = resolve));
    const before = reads();
    await page.getByRole("link", { name: "查看批改报告", exact: true }).click();
    await page.waitForURL(origin + reportPath);
    await page.getByText("正在读取已保存的报告…", { exact: true }).waitFor();
    assert.equal(await page.locator(".report-skeleton section").count(), 5);
    await page.waitForFunction(
      () =>
        document.querySelector(".grading-report-page h2") ===
        document.activeElement,
    );
    release();
    gate = null;
    await page
      .getByText("ANSWER_SPECIFIC_FEEDBACK_1", { exact: true })
      .waitFor();
    assert.equal(reads(), before + 1);
    const first = page.locator(".report-question").first();
    if (width === 390) {
      const originalId = randomUUID();
      await page.route("**/api/local/v2/materials/preview?**", (route) =>
        route.fulfill({
          json: {
            contractVersion: "unnc-stage2-v1",
            materialVersionId: material,
            personalOriginal: {
              materialVersionId: material,
              receiptId: randomUUID(),
              originalId,
            },
          },
        }),
      );
      await page.route("**/api/local/v2/materials/original?**", (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/pdf",
          body: Buffer.from(textPdf()),
        }),
      );
      await page.route("**/pdf.worker.min.mjs", (route) =>
        route.fulfill({
          status: 200,
          contentType: "text/javascript",
          body: fs.readFileSync(
            path.join(app, "node_modules/pdfjs-dist/build/pdf.worker.min.mjs"),
          ),
        }),
      );
      const source = first.getByRole("button", {
        name: "查看原资料第 1 页",
        exact: true,
      });
      await source.click();
      const dialog = page.getByRole("dialog", { name: "查看题目来源" });
      await dialog.getByRole("img", { name: "原资料 第 1 页" }).waitFor();
      await dialog.getByRole("button", { name: "关闭并返回题目" }).click();
      await page.waitForFunction(
        () => document.activeElement?.textContent === "查看原资料第 1 页",
      );
      assert.equal(
        await source.evaluate((button) => document.activeElement === button),
        true,
      );
    }
    for (const heading of [
      "原题",
      "本人的回答",
      "针对回答的点评",
      "遗漏要点",
      "这道题的完整要点",
    ])
      assert.equal(
        await first
          .getByRole("heading", { name: heading, exact: true })
          .count(),
        1,
      );
    const pages = page.getByRole("navigation", { name: "报告题目翻页" });
    assert.equal(await page.locator(".report-question").count(), 3);
    await first.getByText("SUBMITTED_ANSWER_1", { exact: false }).waitFor();
    assert.equal(
      await first.getByText("NEWER_UNGRADED_DRAFT", { exact: true }).count(),
      0,
    );
    await first.getByText("MISSING_CONDITION", { exact: true }).waitFor();
    await first.getByText("COMPLETE_POINT_TWO", { exact: true }).waitFor();
    const legacy = page.locator(".report-question").nth(1);
    await legacy
      .getByText("以下为旧反馈保存的部分要点，完整性未确认：", { exact: true })
      .waitFor();
    assert.equal(
      await legacy
        .getByText("本次批改明确记录：未发现遗漏要点。", { exact: true })
        .count(),
      0,
    );
    await page
      .locator(".report-question")
      .nth(2)
      .getByText("尚无有效批改反馈。", { exact: true })
      .waitFor();
    await pages.getByRole("button", { name: "下一页" }).click();
    const blank = page.locator("#report-question-3");
    await blank.waitFor();
    assert.equal(await page.locator(".report-question").count(), 1);
    for (const part of [".report-question-heading", ".report-answer"]) {
      await blank.locator(part).getByText("未作答", { exact: true }).waitFor();
    }
    await pages.getByRole("button", { name: "上一页" }).click();
    await page.locator("#report-question-0").waitFor();
    assert.equal(
      await page
        .locator(".grading-report-page aside, .grading-report-page img")
        .count(),
      0,
    );
    assert.equal(await page.evaluate(() => Boolean(window.reportXss)), false);
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    await page.screenshot({
      path: path.join(temp, `report-${width}.png`),
      fullPage: true,
    });
    await page
      .getByRole("button", { name: "返回练习记录", exact: true })
      .click();
    await page.waitForURL(origin + "/practice/recall");
    gate = new Promise((resolve) => (release = resolve));
    await page.getByRole("link", { name: "查看批改报告", exact: true }).click();
    await page
      .getByText("已显示缓存报告，正在核对最新版本…", { exact: true })
      .waitFor();
    assert.equal(await page.locator(".report-skeleton").count(), 0);
    await page
      .getByText("ANSWER_SPECIFIC_FEEDBACK_1", { exact: true })
      .waitFor();
    release();
    gate = null;
    await page.waitForFunction(
      () =>
        document
          .querySelector(".grading-report-page")
          .getAttribute("aria-busy") === "false",
    );
    await page.reload();
    await page
      .getByText("ANSWER_SPECIFIC_FEEDBACK_1", { exact: true })
      .waitFor();
    assert.equal(new URL(page.url()).pathname, reportPath);
    await page
      .getByRole("button", { name: "返回练习记录", exact: true })
      .click();
    await page.waitForURL(origin + "/practice/recall");
    await page.getByRole("button", { name: "显示历史", exact: true }).click();
    await page.waitForURL(origin + "/history");
    const start = reads();
    await page
      .getByRole("button", { name: "查看批改报告", exact: true })
      .click();
    await page.waitForURL(origin + reportPath);
    await page
      .getByText("ANSWER_SPECIFIC_FEEDBACK_1", { exact: true })
      .waitFor();
    await page.waitForFunction(
      () =>
        document
          .querySelector(".grading-report-page")
          .getAttribute("aria-busy") === "false",
    );
    assert.equal(
      reads(),
      start + 1,
      "history report entry fetches once, after routing",
    );
    assert.equal(await page.getByRole("dialog").count(), 0);
    console.log(`PASS report viewport ${width}`);
    await page.close();
  }
  const page = await browser.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  behavior = "failed";
  await page.goto(origin + reportPath);
  await page
    .getByText("报告读取失败，请重试。已缓存内容可能不是最新版本。", {
      exact: true,
    })
    .waitFor();
  behavior = "success";
  await page.getByRole("button", { name: "重试读取报告", exact: true }).click();
  await page.getByText("ANSWER_SPECIFIC_FEEDBACK_1", { exact: true }).waitFor();
  await page.getByRole("button", { name: "返回练习记录", exact: true }).click();
  await page.waitForURL(origin + "/history");
  behavior = "forbidden";
  const beforeDenial = reads();
  await page.getByRole("button", { name: "查看批改报告", exact: true }).click();
  await page
    .getByText("这份报告暂不可访问，请核对登录账号和练习状态。", {
      exact: true,
    })
    .waitFor();
  assert.equal(
    await page.getByText("SUBMITTED_ANSWER_1", { exact: false }).count(),
    0,
    "revoked access clears cached report body",
  );
  assert.equal(
    reads(),
    beforeDenial + 1,
    "a definitive 403 is not retried as a superseded read",
  );
  assert.equal(
    await page
      .locator(".report-question, .report-question-followup, .review-schedule")
      .count(),
    0,
    "revocation removes prompts, follow-up and scheduling actions",
  );
  assert.equal(
    await page
      .locator(".grading-report-page")
      .getByText("ORIGINAL_QUESTION_1", { exact: true })
      .count(),
    0,
  );

  behavior = "foreign";
  await page.reload();
  await page
    .getByRole("button", { name: "重试读取报告", exact: true })
    .waitFor();
  assert.equal(
    await page.getByText("FOREIGN_ANSWER", { exact: true }).count(),
    0,
  );
  behavior = "empty";
  await page.reload();
  await page.getByText("未作答", { exact: true }).first().waitFor();
  assert.equal(await page.getByText("正确", { exact: true }).count(), 0);
  for (const [next, message] of [
    ["running", "后台正在检查你的回答，完成后会直接显示在此页。"],
    ["job-failed", "本次批改未完成"],
    ["unknown", "暂未收到反馈"],
    ["explicit-empty", "本次批改明确记录：未发现遗漏要点。"],
  ]) {
    behavior = next;
    await page.reload();
    if (next === "explicit-empty")
      await page
        .locator(".report-question")
        .nth(1)
        .getByText("本次答对 · 展开作答与解析", { exact: true })
        .click();
    await page.getByText(message, { exact: true }).waitFor();
    assert.equal(
      (await page.locator(".report-summary-count").textContent())
        .replace(/\s+/g, " ")
        .trim(),
      "已批改 2 / 4 题 · 未作答 1 题 · 待批改 1 题",
      `${next} preserves known graded feedback and separates blank from pending answers`,
    );
    assert.equal(
      await page.locator(".report-status").getAttribute("data-report-phase"),
      {
        running: "running",
        "job-failed": "failed",
        unknown: "uncertain",
        "explicit-empty": "incomplete",
      }[next],
      `${next} keeps its actual job state instead of classifying every ungraded question as failed`,
    );
  }
  behavior = "success";
  await page.reload();
  const summary = page.locator(".report-summary-count");
  await summary.waitFor();
  const summaryText = (await summary.textContent()).replace(/\s+/g, " ").trim();
  assert.equal(summaryText, "已批改 2 / 4 题 · 未作答 1 题 · 待批改 1 题");
  assert.doesNotMatch(
    summaryText,
    /批改未完成|不会/,
    "blank and pending answers are not failed or marked don't-know",
  );
  console.log(
    "GRADING_COUNTS " +
      JSON.stringify({
        graded: 2,
        total: 4,
        unanswered: 1,
        pending: 1,
        failed: 0,
        dontKnow: 0,
        summaryText,
      }),
  );
  await page
    .getByText(
      "部分反馈未提供独立的遗漏或完整要点；这里只展示已保存内容，缺失不代表没有遗漏。",
      { exact: true },
    )
    .waitFor();
  assert.equal(await page.locator(".report-status").count(), 1);
  assert.equal(
    await page
      .locator(".report-question")
      .nth(1)
      .locator(".report-missing")
      .count(),
    0,
  );
  assert.equal(
    await page
      .locator(".report-question")
      .nth(2)
      .locator(".report-missing, .report-points")
      .count(),
    0,
  );
  const gapIndex = page.locator(".report-gaps");
  if (!(await gapIndex.evaluate((element) => element.open)))
    await gapIndex.locator("summary").click();
  await gapIndex
    .getByRole("link", { name: /第 1 题：MISSING_CONDITION/ })
    .click();
  await page
    .getByRole("button", { name: "练这道错题 · 第 1 题", exact: true })
    .click();
  assert.equal(
    (await page.evaluate(() => window.selectedFollowup)).answerId,
    answers[0].answerId,
  );
  behavior = "followup-second";
  await page.reload();
  await page
    .getByRole("button", { name: "练这道错题 · 第 2 题", exact: true })
    .click();
  assert.equal(
    (await page.evaluate(() => window.selectedFollowup)).answerId,
    answers[1].answerId,
  );
  behavior = "followup-empty";
  await page.reload();
  await page.waitForLoadState("networkidle");
  await page
    .locator(".report-summary-actions .report-action-primary")
    .filter({ hasText: "回看本轮资料" })
    .waitFor();
  assert.equal(
    await page.getByRole("button", { name: /练这道错题 · 第 .* 题/ }).count(),
    0,
  );
  await page.getByRole("button", { name: "回看本轮资料", exact: true }).click();
  assert.equal(await page.evaluate(() => window.selectedMaterial), material);
  behavior = "followup-failed";
  await page.reload();
  await page
    .getByRole("button", { name: "重新核对错题追问资格", exact: true })
    .waitFor();
  await page
    .locator(".report-summary-actions .report-action-primary")
    .filter({ hasText: "回看本轮资料" })
    .waitFor();
  assert.equal(
    await page.getByRole("button", { name: /练这道错题 · 第 .* 题/ }).count(),
    0,
  );
  behavior = "success";
  await page
    .getByRole("button", { name: "重新核对错题追问资格", exact: true })
    .click();
  await page
    .getByRole("button", { name: "练这道错题 · 第 1 题", exact: true })
    .waitFor();
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    behavior = "complete-actions";
    await page.reload();
    const actions = page.locator(".report-summary-actions");
    const targeted = actions.getByRole("button", {
      name: "练这道错题 · 第 1 题",
      exact: true,
    });
    const nextRound = actions.getByRole("button", {
      name: "开始新一轮练习",
      exact: true,
    });
    await targeted.waitFor();
    assert.equal(await nextRound.isVisible(), true);
    await targeted.click();
    assert.deepEqual(await page.evaluate(() => window.selectedFollowup), {
      sessionId,
      answerId: answers[0].answerId,
    });
    await nextRound.click();
    assert.equal(await page.evaluate(() => window.selectedPractice), material);
    await actions
      .getByRole("button", { name: "回看本轮资料", exact: true })
      .click();
    assert.equal(await page.evaluate(() => window.selectedMaterial), material);
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
  }
  for (const mode of ["readonly", "archived", "running"]) {
    behavior = "complete-actions-" + mode;
    await page.reload();
    await page.waitForLoadState("networkidle");
    await page
      .locator("#report-question-0")
      .getByText("ANSWER_SPECIFIC_FEEDBACK_1", { exact: true })
      .waitFor();
    assert.equal(
      await page
        .getByRole("button", { name: "开始新一轮练习", exact: true })
        .count(),
      0,
    );
    assert.equal(
      await page.getByRole("button", { name: /练这道错题 · 第 .* 题/ }).count(),
      0,
    );
  }
  behavior = "transport-failed";
  await page.goto(origin + "/history");
  const statusEntry = page.getByRole("button", {
    name: "查看批改状态",
    exact: true,
  });
  await statusEntry.waitFor();
  const before = reads(),
    start = performance.now();
  gate = new Promise((resolve) => {
    setTimeout(resolve, 600);
  });
  await statusEntry.click();
  await page.waitForURL(origin + reportPath);
  const navigationMs = Math.round(performance.now() - start);
  await page.getByText("本次批改未获得结果", { exact: true }).waitFor();
  assert.equal(
    (await page.locator(".report-summary-count").textContent())
      .replace(/\s+/g, " ")
      .trim(),
    "已批改 0 / 4 题 · 未作答 1 题 · 待批改 3 题",
    "unknown transport outcome retains three original written answers and one blank, without claiming successful or per-question failed grades",
  );
  assert.equal(
    await page.locator(".report-status").getAttribute("data-report-phase"),
    "uncertain",
  );
  gate = null;
  assert.equal(
    reads(),
    before + 1,
    "failed record opens the same report with one read and no intermediate dialog",
  );
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.match(
    await page.locator(".report-session-reference code").textContent(),
    new RegExp(sessionId),
  );
  for (const width of [375, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    assert.equal(
      await page
        .locator(".report-summary-actions .report-action-primary")
        .count(),
      1,
    );
    assert.equal(
      (
        await page
          .locator(".report-summary-actions .report-action-primary")
          .innerText()
      ).trim(),
      "返回原资料",
    );
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
      false,
    );
    await page.screenshot({
      path: path.join(temp, `report-failed-source-${width}.png`),
      fullPage: true,
    });
  }
  await page.evaluate(() => window.enableReportResume());
  for (const width of [375, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    assert.equal(
      await page
        .locator(".report-summary-actions .report-action-primary")
        .count(),
      1,
    );
    assert.equal(
      (
        await page
          .locator(".report-summary-actions .report-action-primary")
          .innerText()
      ).trim(),
      "返回本轮作答",
    );
    await page.screenshot({
      path: path.join(temp, `report-failed-resume-${width}.png`),
      fullPage: true,
    });
  }
  await page.getByRole("button", { name: "返回本轮作答", exact: true }).click();
  assert.equal(await page.evaluate(() => window.resumedSession), sessionId);
  await page.getByRole("button", { name: "返回原资料", exact: true }).click();
  assert.equal(await page.evaluate(() => window.selectedMaterial), material);
  await page.reload();
  await page.getByText("本次批改未获得结果", { exact: true }).waitFor();
  assert.equal(new URL(page.url()).pathname, reportPath);
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
  );
  console.log(
    "GRADING_NAVIGATION " +
      JSON.stringify({
        clicks: 1,
        navigationSessionReads: 1,
        reloadSessionReads: reads() - before - 1,
        navigationBeforeDelayedReadMs: navigationMs,
        injectedReadDelayMs: 600,
        failedReportPermalink: true,
        mutations: 0,
      }),
  );
  await page.goto(origin + "/practice/recall?pending=1");
  await page.getByRole("link", { name: "查看批改进度", exact: true }).click();
  await page.waitForURL(origin + reportPath);
  await page
    .getByRole("heading", { name: "本次批改未获得结果", exact: true })
    .waitFor();
  assert.equal(
    calls.some((c) => c.method !== "GET"),
    false,
  );
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      status: "PASS",
      widths: [320, 375, 390, 1280],
      reportReads: reads(),
      mutations: 0,
      screenshots: temp,
      checks:
        "available structured sections; compact summary and conditional unknown fields; snapshot binding; legacy/missing/empty; loading/failure; refresh/back; one read per navigation; cached reopen without skeleton; revoked/foreign isolation; escaped HTML; overview counts/gap links; eligible followup order; completed/stale candidates excluded; failed qualification and material fallback; simultaneous qualified followup/next-round/material callbacks at 390/1280; read-only/archive/running guards",
    }),
  );
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  // Retain only screenshots for review; executable harness files are disposable.
  for (const name of ["harness.tsx", "harness.js", "harness.css"])
    fs.rmSync(path.join(temp, name), { force: true });
}
