// Actual React and learning client; disposable HTTP fixture, no real AI or accounts.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
const app = path.resolve(import.meta.dirname, "../..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "mastery-completion-"));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");
const owner = randomUUID(),
  material = randomUUID(),
  setId = randomUUID();
const sources = [{ page: 1, excerptHash: "a".repeat(64) }];
const questions = [1, 2].map((n) => ({
  questionId: `Q${n}`,
  prompt: `Explain concept ${n}.`,
  sources,
}));
const selection = {
  materialVersionId: material,
  setId,
  setRevision: "test-1",
  questionIds: ["Q1", "Q2"],
};
const principal = {
  contractVersion: "unnc-stage2-v1",
  kind: "account",
  accountId: owner,
  dataOwner: owner,
  username: "Synthetic",
  role: "user",
  grantRevision: "test-1",
  capabilities: [
    "own:learning:read",
    "own:learning:write",
    "own:learning:grade",
  ],
};
let session,
  gradeCalls = 0,
  loseNextSaveReply = false,
  initialFailure = true,
  historyFailure = true,
  failNextSessionRead = false,
  rejectNextAnswerRevision = false,
  conflictJobState = null,
  completeGrade = false,
  releaseInitial;
let initialGate = Promise.resolve();
const operations = new Map(),
  seenSaves = [],
  errors = [];
fs.writeFileSync(
  path.join(temp, "harness.tsx"),
  `

import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {GradingReportPage} from ${JSON.stringify(path.join(app, "app/learning/GradingReportPage.tsx"))};
import {ViewReadCacheProvider} from ${JSON.stringify(path.join(app, "hooks/use-retained-state.tsx"))};
import {PrivateLearningPanel} from ${JSON.stringify(path.join(app, "app/learning/PrivateLearningPanel.tsx"))};
import {useWorkbenchLocation} from ${JSON.stringify(path.join(app, "hooks/use-workbench-location.ts"))};
function Harness(){
 const [practiceRequestId,setPracticeRequestId]=useState(0);
 const {location:route,navigate,backFromReport}=useWorkbenchLocation(()=>false);
 return <ViewReadCacheProvider scope='synthetic'><button onClick={()=>navigate({view:'practice',mode:'drill'})}>切换精细追问</button><div hidden={route.view==='report'}><PrivateLearningPanel principal={${JSON.stringify(principal)}} csrfToken='${"c".repeat(64)}' mode='synthetic' presentation='practice' materialVersionId='${material}' practiceSessionId={route.psid||undefined}
 onSessionOpen={value=>navigate({view:'practice',mode:'recall',psid:value})}
 practiceRequestId={practiceRequestId} suspended={route.view==='report'} onViewReport={(id,op)=>navigate({view:'report',rroute:id,rop:op||''})} onSessionClose={()=>navigate({psid:''})}/></div>{route.view==='report'&&<GradingReportPage principal={${JSON.stringify(principal)}} csrfToken='synthetic' sessionId={route.rroute} operationId={route.rop||undefined} onBack={backFromReport} onResume={()=>{setPracticeRequestId(n=>n+1);navigate({view:'practice',mode:'recall',psid:route.rroute});}}/>}</ViewReadCacheProvider>;
}
createRoot(document.getElementById('root')).render(<Harness/>);`,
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
const canonical = (value) =>
  JSON.stringify(value, function (_key, v) {
    return v && !Array.isArray(v) && typeof v === "object"
      ? Object.fromEntries(
          Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        )
      : v;
  });
const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, "http://local");
  const json = (value) => {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({ contractVersion: "unnc-stage2-v1", ...value }),
    );
  };
  if (url.pathname === "/harness.js" || url.pathname === "/harness.css") {
    response.setHeader(
      "Content-Type",
      url.pathname.endsWith("css") ? "text/css" : "text/javascript",
    );
    return response.end(
      fs.readFileSync(path.join(temp, url.pathname.slice(1))),
    );
  }
  if (!url.pathname.startsWith("/api/"))
    return response.end(
      '<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/harness.css"><style>*{box-sizing:border-box}body{margin:20px;font-family:sans-serif}</style></head><body><div id="root"></div><script src="/harness.js"></script></body></html>',
    );
  if (url.pathname.endsWith("/initial-questions")) {
    if (initialFailure) {
      response.writeHead(503);
      return response.end("synthetic read failure");
    }
    await initialGate;
    response.setHeader("Content-Type", "application/json");
    return response.end(
      JSON.stringify({
        setId,
        materialVersionId: material,
        revision: "test-1",
        provenance: "existing_verified",
        questions,
      }),
    );
  }
  if (url.pathname.endsWith("/history")) {
    if (historyFailure) {
      response.writeHead(503);
      return response.end("synthetic history failure");
    }
    return json({
      history: session
        ? [
            {
              ...Object.fromEntries(
                [
                  "sessionId",
                  "revision",
                  "state",
                  "createdAt",
                  "updatedAt",
                  "mode",
                ].map((key) => [key, session[key]]),
              ),
            },
          ]
        : [],
    });
  }
  if (url.pathname.endsWith("/session")) {
    if (failNextSessionRead) {
      failNextSessionRead = false;
      response.writeHead(503);
      return response.end("synthetic readback failure");
    }
    if (completeGrade && session?.job?.state === "queued") {
      session.revision = randomUUID();
      session.updatedAt = new Date().toISOString();
      session.job.state = "complete";
      session.job.delivery = "returned";
      session.answers.forEach((answer) => {
        if (!session.job.answerIds.includes(answer.answerId)) return;
        answer.grade = {
          answerId: answer.answerId,
          questionId: answer.questionId,
          verdict: "correct",
          errorKind: "none",
          feedback: `Feedback for ${answer.questionId} in current session.`,
          report: {
            missingPoints: [],
            allPoints: ["Synthetic explanation", "Synthetic complete point"],
          },
          nextPrompt: "Explain again?",
          sources,
        };
      });
    }
    return json({ session });
  }
  assert.ok(
    !url.pathname.endsWith("/mastery"),
    "retired metric API must never be requested",
  );
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString());
  delete body.contractVersion;
  const route = url.pathname.split("/").at(-1);
  const prior = operations.get(body.operationId);
  if (route === "answer") seenSaves.push(body);
  if (prior) return json({ receipt: prior });
  const now = new Date().toISOString();
  if (route === "open")
    session = {
      ownerId: owner,
      sessionId: randomUUID(),
      revision: randomUUID(),
      source: { selection, questions, fingerprint: "b".repeat(64) },
      mode: "recall",
      answers: [],
      job: null,
      state: "active",
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      retentionUntil: null,
    };
  if (route === "answer" && rejectNextAnswerRevision) {
    rejectNextAnswerRevision = false;
    // Another tab saved a different question before this stale write arrived.
    session.answers.find((answer) => answer.questionId === "Q2").text =
      "Concurrent updated second answer";
    session.revision = randomUUID();
    if (conflictJobState) {
      session.job = {
        operationId: randomUUID(),
        attemptId: randomUUID(),
        requestHash: "d".repeat(64),
        state: conflictJobState,
        delivery: "possibly_sent",
        answerIds: session.answers.map((answer) => answer.answerId),
      };
      conflictJobState = null;
    }
    response.writeHead(409, { "Content-Type": "application/json" });
    return response.end(
      JSON.stringify({
        contractVersion: "unnc-stage2-v1",
        error: {
          code: "REVISION_CONFLICT",
          retryable: false,
          requestId: randomUUID(),
        },
      }),
    );
  }
  if (route === "answer") {
    assert.equal(body.expectedRevision, session.revision);
    const index = session.answers.findLastIndex(
      (answer) => answer.questionId === body.questionId,
    );
    const answer = {
      answerId: randomUUID(),
      questionId: body.questionId,
      text: body.answer,
      savedAt: now,
      grade: null,
    };
    if (
      body.draft &&
      index >= 0 &&
      !session.answers[index].grade &&
      !session.job?.answerIds.includes(session.answers[index].answerId)
    )
      session.answers[index] = answer;
    else session.answers.push(answer);
  }
  if (route === "grade") {
    gradeCalls++;
    assert.equal(request.headers["x-learning-execution"], "background");
    assert.ok(
      questions.every((question) =>
        session.answers
          .filter((answer) => answer.questionId === question.questionId)
          .at(-1)
          ?.text.trim(),
      ),
    );
    session.job = {
      operationId: body.operationId,
      attemptId: randomUUID(),
      requestHash: "d".repeat(64),
      state: "queued",
      delivery: "not_sent",
      answerIds: questions.map(
        (question) =>
          session.answers.findLast(
            (answer) => answer.questionId === question.questionId,
          ).answerId,
      ),
    };
  }
  session.revision = randomUUID();
  session.updatedAt = now;
  const receipt = {
    status: "saved",
    sessionId: session.sessionId,
    revision: session.revision,
    operationId: body.operationId,
    requestHash: createHash("sha256").update(canonical(body)).digest("hex"),
  };
  operations.set(body.operationId, receipt);
  if (route === "answer" && loseNextSaveReply) {
    loseNextSaveReply = false;
    response.writeHead(503, { "Content-Type": "text/plain" });
    return response.end("synthetic lost reply");
  }
  return json({ receipt });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.goto(origin);
  await page
    .getByText("回忆题读取失败，暂时无法判断是否有可用题目。", { exact: true })
    .waitFor();
  await page.getByText(/练习记录读取失败/).waitFor();
  assert.equal(
    await page.getByText("暂无练习记录。", { exact: true }).count(),
    0,
  );
  assert.equal(await page.getByText(/此课件还没有可用的回忆题/).count(), 0);
  initialFailure = false;
  initialGate = new Promise((resolve) => {
    releaseInitial = resolve;
  });
  await page
    .getByRole("button", { name: "重试读取回忆题", exact: true })
    .click();
  await page.getByText("正在读取此课件的回忆题…", { exact: true }).waitFor();
  releaseInitial();
  historyFailure = false;
  await page.getByRole("button", { name: "刷新练习列表", exact: true }).click();
  await page.getByText("暂无练习记录。", { exact: true }).waitFor();
  await page.getByRole("button", { name: "标准 5 题", exact: true }).click();
  await page.getByText(/本轮实际 2 题 · 此资料可用 2 题/).waitFor();
  assert.equal(
    await page.locator(".learning-question-picker input:checked").count(),
    2,
  );
  await page.getByRole("button", { name: "快速 3 题", exact: true }).click();
  assert.equal(
    await page.locator(".learning-question-picker input:checked").count(),
    2,
  );
  await page.getByRole("button", { name: /^开始作答 · \d+ 题$/, exact: true }).click();
  const focused = page.getByRole("region", {
    name: "回忆练习作答页",
    exact: true,
  });
  await focused.waitFor();
  assert.equal(await page.locator("textarea:visible").count(), 2);
  assert.equal(await page.getByText("掌握情况：", { exact: false }).count(), 0);
  const grade = page.getByRole("button", { name: "开始 AI 批改", exact: true });
  assert.ok(await grade.isDisabled());
  failNextSessionRead = true;
  await page
    .getByRole("textbox", { name: "第 1 题作答", exact: true })
    .fill("First answer");
  await page.getByText("有作答待保存", { exact: false }).waitFor();
  await page
    .getByRole("button", { name: "确认上次保存结果", exact: true })
    .waitFor();
  assert.ok(await grade.isDisabled());
  await page.getByText(/保存结果待确认，请确认上次保存结果/).waitFor();
  await page
    .getByRole("button", { name: "确认上次保存结果", exact: true })
    .click();
  await page
    .getByRole("button", { name: "返回回忆练习", exact: true })
    .waitFor();
  await page.waitForFunction(() =>
    document
      .querySelector('.recall-answer-page header p[role="status"]')
      ?.textContent.includes("作答已自动保存"),
  );
  assert.equal(gradeCalls, 0);
  assert.ok(await grade.isDisabled());
  await page.reload();
  await focused.waitFor();
  assert.equal(
    await page
      .getByRole("textbox", { name: "第 1 题作答", exact: true })
      .inputValue(),
    "First answer",
  );
  assert.equal(
    await page
      .getByRole("textbox", { name: "第 2 题作答", exact: true })
      .inputValue(),
    "",
  );
  await page
    .getByRole("textbox", { name: "第 2 题作答", exact: true })
    .fill(" \n ");
  assert.ok(await grade.isDisabled());
  await page.waitForFunction(() =>
    document
      .querySelector('.recall-answer-page header p[role="status"]')
      ?.textContent.includes("作答已自动保存"),
  );
  loseNextSaveReply = true;
  await page
    .getByRole("textbox", { name: "第 2 题作答", exact: true })
    .fill("Second answer");
  await page
    .getByRole("button", { name: "确认上次保存结果", exact: true })
    .click();
  await page.waitForFunction(
    () =>
      !document.querySelector(".recall-answer-page footer button")?.disabled,
  );
  assert.equal(gradeCalls, 0);
  assert.equal(seenSaves.at(-1).operationId, seenSaves.at(-2).operationId);
  assert.equal(session.answers.length, 2);
  await page
    .getByRole("textbox", { name: "第 1 题作答", exact: true })
    .fill("");
  assert.ok(await grade.isDisabled());
  await page.waitForFunction(() =>
    document
      .querySelector('.recall-answer-page header p[role="status"]')
      ?.textContent.includes("作答已自动保存"),
  );
  await page.reload();
  await focused.waitFor();
  assert.equal(
    await page
      .getByRole("textbox", { name: "第 1 题作答", exact: true })
      .inputValue(),
    "",
  );
  assert.ok(await grade.isDisabled());
  rejectNextAnswerRevision = true;
  await page
    .getByRole("textbox", { name: "第 1 题作答", exact: true })
    .fill("Final first answer");
  await page
    .getByText("保存失败，练习状态已变化，当前输入仍保留", { exact: false })
    .waitFor();
  assert.ok(await grade.isDisabled());
  const priorSaveCount = seenSaves.length;
  await page
    .getByRole("button", { name: "刷新当前练习并保留作答", exact: true })
    .click();
  await page
    .getByRole("button", { name: "重试自动保存", exact: true })
    .waitFor();
  assert.equal(seenSaves.length, priorSaveCount);
  assert.equal(
    await page
      .getByRole("textbox", { name: "第 1 题作答", exact: true })
      .inputValue(),
    "Final first answer",
  );
  assert.equal(
    await page
      .getByRole("textbox", { name: "第 2 题作答", exact: true })
      .inputValue(),
    "Concurrent updated second answer",
  );
  await page.getByRole("button", { name: "重试自动保存", exact: true }).click();
  await page.waitForFunction(
    () =>
      !document.querySelector(".recall-answer-page footer button")?.disabled,
  );
  assert.equal(seenSaves.length, priorSaveCount + 1);
  assert.equal(
    session.answers.find((answer) => answer.questionId === "Q2").text,
    "Concurrent updated second answer",
  );
  for (const state of ["unknown", "failed"]) {
    rejectNextAnswerRevision = true;
    conflictJobState = state;
    const retained = `Synthetic local draft while ${state}`;
    const editor = page.getByRole("textbox", {
      name: "第 1 题作答",
      exact: true,
    });
    await editor.fill(retained);
    await page
      .getByText("保存失败，练习状态已变化，当前输入仍保留", { exact: false })
      .waitFor();
    await page
      .getByRole("button", { name: "刷新当前练习并保留作答", exact: true })
      .click();
    await page.waitForFunction(
      () => document.querySelector("#recall-Q1").disabled,
    );
    const statusRefresh = page.getByRole("button", {
      name: "查看上次批改状态",
      exact: true,
    });
    assert.equal(await statusRefresh.isEnabled(), true);
    assert.equal(await editor.inputValue(), retained);
    assert.equal(
      await page
        .getByRole("button", { name: "返回回忆练习", exact: true })
        .isDisabled(),
      true,
      "leaving the current editor remains protected",
    );
    const savesWhileUncertain = seenSaves.length;
    session.job.state = "failed";
    session.job.delivery = "not_sent";
    session.revision = randomUUID();
    await statusRefresh.click();
    await page.waitForFunction(
      () => !document.querySelector("#recall-Q1").disabled,
    );
    assert.equal(await editor.inputValue(), retained);
    assert.equal(
      seenSaves.length,
      savesWhileUncertain,
      "status refresh is read-only",
    );
    await page
      .getByRole("button", { name: "重试自动保存", exact: true })
      .click();
    await page.waitForFunction(() =>
      document
        .querySelector('.recall-answer-page header p[role="status"]')
        ?.textContent.includes("作答已自动保存并确认"),
    );
    assert.equal(
      session.answers.findLast((answer) => answer.questionId === "Q1").text,
      retained,
    );
    assert.equal(gradeCalls, 0);
  }
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
  );
  await grade.click();
  await page.waitForURL(
    (url) => url.pathname === `/practice/reports/${session.sessionId}`,
  );
  await page
    .getByRole("heading", { name: "等待开始批改", exact: true })
    .waitFor();
  const reportUrl = page.url();
  assert.equal(
    new URL(reportUrl).searchParams.get("rop"),
    session.job.operationId,
  );
  assert.equal(completeGrade, false, "navigation precedes completion");
  assert.equal(gradeCalls, 1);
  assert.equal(await page.locator(".grading-report-page nav").count(), 0);
  await page.waitForFunction(
    () => document.activeElement?.textContent === "批改报告",
  );
  assert.equal(
    await page
      .locator(".report-status-motion")
      .evaluate((el) => getComputedStyle(el).animationName),
    "none",
    "queued progress uses the current static status marker",
  );
  assert.equal(
    await page.locator(".report-status-motion").getAttribute("aria-hidden"),
    "true",
  );
  assert.equal(
    await page.locator(".report-status").getAttribute("aria-live"),
    "polite",
  );
  assert.equal(
    await page.locator(".report-status").getAttribute("aria-atomic"),
    "true",
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(
    await page
      .locator(".report-status-motion")
      .evaluate((el) => getComputedStyle(el).animationName),
    "none",
  );
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const evidence = process.env.UNNC_SUBMIT_EVIDENCE_DIR;
  if (evidence) {
    fs.mkdirSync(evidence, { recursive: true });
    await page.locator(".grading-report-page").screenshot({
      path: path.join(evidence, "queued-390.png"),
    });
  }
  await page.reload();
  await page
    .getByRole("heading", { name: "等待开始批改", exact: true })
    .waitFor();
  assert.equal(gradeCalls, 1);
  await page.getByRole("button", { name: "返回", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/practice/recall");
  await page.getByRole("button", { name: "AI 批改中…", exact: true }).waitFor();
  assert.equal(gradeCalls, 1);
  await page.goForward();
  await page.waitForURL(reportUrl);
  await page
    .getByRole("heading", { name: "等待开始批改", exact: true })
    .waitFor();
  completeGrade = true;
  await page.locator('[data-report-phase="complete"]').waitFor();
  await page
    .getByText("Feedback for Q1 in current session.", { exact: true })
    .waitFor();
  await page
    .getByText("Synthetic complete point", { exact: true })
    .first()
    .waitFor();
  assert.equal(page.url(), reportUrl, "completion stays on the same report");
  assert.equal(gradeCalls, 1);
  if (evidence) {
    await page.locator(".grading-report-page").screenshot({
      path: path.join(evidence, "complete-390.png"),
    });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.locator(".grading-report-page").screenshot({
      path: path.join(evidence, "complete-1280.png"),
    });
  }
  session.job.state = "failed";
  session.job.delivery = "not_sent";
  session.job.failureCode = "USAGE_LIMIT";
  session.revision = randomUUID();
  session.answers.forEach((a) => (a.grade = null));
  await page.reload();
  await page.getByText("本次批改未完成", { exact: true }).waitFor();
  await page
    .getByText(
      "批改额度不足，本次未发送。 回答已保留，可返回练习核对后重试。",
      { exact: true },
    )
    .waitFor();
  await page
    .getByRole("button", { name: "重新读取批改状态", exact: true })
    .click();
  await page.getByText("本次批改未完成", { exact: true }).waitFor();
  assert.equal(gradeCalls, 1, "controlled retry is GET-only");
  if (evidence) {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator(".grading-report-page").screenshot({
      path: path.join(evidence, "failed-390.png"),
    });
  }
  await page
    .getByRole("button", { name: "返回作答页核对后重试", exact: true })
    .click();
  await page.waitForURL((url) => url.pathname === "/practice/recall");
  await page
    .getByRole("button", { name: "开始 AI 批改", exact: true })
    .waitFor();
  assert.equal(
    await page
      .getByRole("button", { name: "开始 AI 批改", exact: true })
      .isEnabled(),
    true,
  );
  assert.equal(gradeCalls, 1, "returning to edit does not start another grade");
  await page.goBack();
  await page
    .getByRole("heading", { name: "本次批改未完成", exact: true })
    .waitFor();
  session.job.state = "unknown";
  session.job.delivery = "possibly_sent";
  session.job.failureCode = "GRADE_UNCERTAIN";
  session.revision = randomUUID();
  await page.reload();
  await page
    .getByRole("heading", { name: "批改结果待确认", exact: true })
    .waitFor();
  assert.equal(
    await page
      .getByRole("button", { name: "返回作答页核对后重试", exact: true })
      .count(),
    0,
  );
  assert.equal(gradeCalls, 1);
  await page.getByRole("button", { name: "切换精细追问", exact: true }).click();
  await page.waitForURL("**/practice/drill");
  assert.equal(new URL(page.url()).searchParams.has("psid"), false);
  assert.deepEqual(errors, []);
  console.log(
    "PASS: focused all-question page; autosave; reload/resume; whitespace and clearing block grading; read failure is distinct from empty/loading; failed readback blocks grade; lost save reply reuses operation; accepted grade immediately navigates; GET-only polling, refresh/back and controlled failures; reduced motion; mobile layout; no real AI.",
  );
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(temp, { recursive: true, force: true });
}
