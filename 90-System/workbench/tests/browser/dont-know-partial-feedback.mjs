// Actual recall editor/report + client and mutation queue. All data and faults synthetic.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { randomUUID, createHash } from "node:crypto";
import { createRequire } from "node:module";
const app = path.resolve(import.meta.dirname, "../.."),
  require = createRequire(app + "/package.json");
const { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  ),
  { chromium } = require("playwright");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "dont-know-ui-")),
  dir = process.env.DONT_KNOW_UI_DIR || "/tmp/unnc-dont-know-ui";
fs.mkdirSync(dir, { recursive: true });
const owner = randomUUID(),
  mid = randomUUID(),
  sid = randomUUID(),
  setId = randomUUID(),
  sources = [{ page: 1, excerptHash: "a".repeat(64) }];
const questions = [1, 2, 3, 4].map((n) => ({
  questionId: "Q" + n,
  prompt: "SYNTHETIC_QUESTION_" + n,
  sources,
}));
const principal = {
  kind: "account",
  accountId: owner,
  dataOwner: owner,
  username: "Synthetic",
  role: "user",
  grantRevision: "one",
  capabilities: [
    "own:learning:read",
    "own:learning:write",
    "own:learning:grade",
  ],
};
const makeSession = () => ({
  ownerId: owner,
  sessionId: sid,
  revision: randomUUID(),
  mode: "recall",
  source: {
    selection: {
      materialVersionId: mid,
      setId,
      setRevision: "one",
      questionIds: questions.map((q) => q.questionId),
    },
    questions,
    fingerprint: "b".repeat(64),
  },
  answers: [],
  job: null,
  state: "active",
  createdAt: "2026-10-28T10:00:00.000Z",
  updatedAt: "2026-10-28T10:00:00.000Z",
  archivedAt: null,
  retentionUntil: null,
});
const states = new Map(),
  canonical = (value) =>
    JSON.stringify(value, function (_key, item) {
      return item && typeof item === "object" && !Array.isArray(item)
        ? Object.fromEntries(
            Object.entries(item).sort(([a], [b]) => a.localeCompare(b, "en")),
          )
        : item;
    });
await build({
  stdin: {
    resolveDir: app,
    loader: "tsx",
    contents: `import{useState,useRef,useCallback}from'react';import{createRoot}from'react-dom/client';import{RecallAnswerPage}from'./app/learning/RecallAnswerPage';import{GradingReportPage}from'./app/learning/GradingReportPage';import{createLearningClient,LearningMutationQueue}from'./lib/learning/client';import{ViewReadCacheProvider}from'./hooks/use-retained-state';const principal=${JSON.stringify(principal)},queue=new LearningMutationQueue(createLearningClient({accountId:'${owner}',csrfToken:'synthetic',signal:new AbortController().signal}));window.gradeCalls=0;function App(){const[session,setSession]=useState(window.initial),[busy,setBusy]=useState(false),[pending,setPending]=useState(false),[view,setView]=useState('editor');const current=useRef(session);current.current=session;const onDraftChange=useCallback(value=>window.unsaved=value,[]);const save=async(questionId,text,answerKind)=>{setBusy(true);try{const result=await queue.perform('answer',{sessionId:current.current.sessionId,expectedRevision:current.current.revision,questionId,answer:text,answerKind,draft:true});setSession(result.session);return result.session;}catch{setPending(queue.hasPending);}finally{setBusy(false);}};const recover=async()=>{setBusy(true);try{const result=await queue.retry();setSession(result.session);setPending(false);}finally{setBusy(false);}};window.showSyntheticReport=()=>setView('report');window.refreshSyntheticSession=async()=>{const value=await(await fetch('/api/local/v2/learning/session?sessionId=${sid}')).json();setSession(value.session);};return <><div hidden={view!=='editor'}><RecallAnswerPage session={session} locked={busy||pending} pending={pending} conflict={false} grading={false} aiEnabled gradeable={session.source.questions.some(q=>{const a=session.answers.findLast(a=>a.questionId===q.questionId);return a&&a.kind!=='dont_know'&&a.text.trim()&&!a.grade;})} messages={pending?<button onClick={recover} disabled={busy}>恢复上次保存</button>:null} onSave={save} onGrade={()=>window.gradeCalls++} onRefresh={()=>{}} onBack={()=>{}} onViewReport={()=>setView('report')} onDraftChange={onDraftChange}/></div>{view==='report'&&<GradingReportPage principal={principal} csrfToken='synthetic' sessionId='${sid}' onBack={()=>setView('editor')} onResume={()=>setView('editor')}/>}</>;}createRoot(document.getElementById('root')).render(<ViewReadCacheProvider scope='synthetic' accountId='${owner}'><App/></ViewReadCacheProvider>);`,
  },
  outfile: temp + "/harness.js",
  bundle: true,
  platform: "browser",
  jsx: "automatic",
  alias: { "@": app },
  define: { "process.env.NODE_ENV": '"production"' },
});
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://local"),
    state = states.get(req.headers["x-test-scenario"]);
  if (["/harness.js", "/harness.css"].includes(url.pathname)) {
    res.setHeader(
      "Content-Type",
      url.pathname.endsWith("js") ? "text/javascript" : "text/css",
    );
    return res.end(fs.readFileSync(temp + url.pathname));
  }
  if (!url.pathname.startsWith("/api/")) {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res.end(
      '<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/harness.css"><style>body{margin:16px;font-family:system-ui}*{box-sizing:border-box}[hidden]{display:none!important}</style><div id="root"></div><script>window.initial=' +
        JSON.stringify(state.session) +
        '</script><script src="/harness.js"></script>',
    );
  }
  const json = (value, status = 200) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ contractVersion: "unnc-stage2-v1", ...value }));
  };
  if (url.pathname.endsWith("/session"))
    return json({ session: state.session });
  if (url.pathname.endsWith("/followups")) return json({ candidates: [] });
  if (req.method !== "POST") throw Error("Unexpected read " + url.pathname);
  const parts = [];
  for await (const part of req) parts.push(part);
  const body = JSON.parse(Buffer.concat(parts).toString());
  delete body.contractVersion;
  state.posts.push(body);
  if (state.gate) await state.gate;
  const prior = state.operations.get(body.operationId);
  if (prior) return json({ receipt: prior, session: state.session });
  assert.equal(body.expectedRevision, state.session.revision);
  assert.equal(body.sessionId, sid);
  const answer = {
    answerId: randomUUID(),
    questionId: body.questionId,
    text: body.answer,
    kind: body.answerKind,
    savedAt: "2026-10-28T10:00:00.000Z",
    grade: null,
  };
  const index = state.session.answers.findLastIndex(
    (a) => a.questionId === body.questionId,
  );
  if (
    index >= 0 &&
    !state.session.answers[index].grade &&
    !state.session.job?.answerIds.includes(
      state.session.answers[index].answerId,
    )
  )
    state.session.answers[index] = answer;
  else state.session.answers.push(answer);
  state.session.revision = randomUUID();
  const receipt = {
    status: "saved",
    operationId: body.operationId,
    requestHash: createHash("sha256").update(canonical(body)).digest("hex"),
    sessionId: sid,
    revision: state.session.revision,
  };
  state.operations.set(body.operationId, receipt);
  if (state.loseReply) {
    state.loseReply = false;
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
  }
  return json({ receipt, session: state.session });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = "http://127.0.0.1:" + server.address().port,
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
    args: ["--no-sandbox"],
  });
const results = [];
const latest = (state, q) =>
  state.session.answers.findLast((a) => a.questionId === q);
const waitServer = async (read) => {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (read()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw Error("Synthetic save did not settle");
};
try {
  for (const width of [375, 390, 1280]) {
    const scenario = "width-" + width,
      state = { session: makeSession(), posts: [], operations: new Map() };
    states.set(scenario, state);
    const context = await browser.newContext({
        viewport: { width, height: 844 },
        extraHTTPHeaders: { "x-test-scenario": scenario },
      }),
      page = await context.newPage(),
      errors = [];
    page.setDefaultTimeout(10000);
    page.on("pageerror", (error) => errors.push(error.message));
    await context.route("**/*", (route) => {
      assert.equal(new URL(route.request().url()).origin, origin);
      return route.continue();
    });
    const choose = (n) =>
        page.getByRole("button", { name: `第 ${n} 题选择不会`, exact: true }),
      write = (n) =>
        page.getByRole("button", { name: `第 ${n} 题改为作答`, exact: true }),
      field = (n) =>
        page.getByRole("textbox", { name: `第 ${n} 题作答`, exact: true });
    try {
      await page.goto(origin);
      await field(1).fill("ORIGINAL_LOCAL_INPUT");
      await choose(1).click();
      await waitServer(() => latest(state, "Q1")?.kind === "dont_know");
      assert.equal(latest(state, "Q1").text, "");
      assert.equal(await field(1).inputValue(), "");
      assert.equal(await field(1).isDisabled(), true);
      await write(1).click();
      assert.equal(await field(1).inputValue(), "ORIGINAL_LOCAL_INPUT");
      await waitServer(
        () =>
          latest(state, "Q1")?.kind === "text" &&
          latest(state, "Q1").text === "ORIGINAL_LOCAL_INPUT",
      );
      state.gate = new Promise((resolve) => (state.release = resolve));
      await field(2).fill("TEXT_BEFORE_DONT_KNOW");
      await choose(2).click();
      await page.waitForTimeout(40);
      state.gate = null;
      state.release();
      await waitServer(() => latest(state, "Q2")?.kind === "dont_know");
      await write(2).click();
      assert.equal(await field(2).inputValue(), "TEXT_BEFORE_DONT_KNOW");
      await waitServer(() => latest(state, "Q2")?.kind === "text");
      for (const n of [1, 2, 3, 4]) {
        await choose(n).click();
        await waitServer(() => latest(state, "Q" + n)?.kind === "dont_know");
      }
      state.loseReply = true;
      await write(1).click();
      await page
        .getByRole("button", { name: "结束本次练习", exact: true })
        .first()
        .click();
      const ended = page.getByRole("region", { name: "本轮练习概览" });
      await ended.waitFor();
      const recover = ended.getByRole("button", {
        name: "恢复上次保存",
        exact: true,
      });
      await recover.waitFor();
      const originalOperation = state.posts.at(-1).operationId;
      await recover.click();
      await ended.getByText("作答已自动保存并确认", { exact: true }).waitFor();
      assert.equal(state.posts.at(-1).operationId, originalOperation);
      await ended
        .getByRole("button", { name: "继续本轮作答", exact: true })
        .click();
      assert.equal(await field(1).inputValue(), "ORIGINAL_LOCAL_INPUT");
      await choose(1).click();
      await waitServer(() => latest(state, "Q1")?.kind === "dont_know");
      assert.equal(
        await page
          .getByRole("button", { name: "开始 AI 批改", exact: true })
          .count(),
        0,
      );
      await page
        .getByRole("link", { name: "查看本轮结果", exact: true })
        .click();
      await page
        .getByRole("region", { name: "批改报告", exact: true })
        .waitFor();
      await page
        .getByText("不会（已保存选择）", { exact: true })
        .first()
        .waitFor();
      assert.equal(
        await page.getByText("不会（已保存选择）", { exact: true }).count(),
        4,
      );
      assert.equal(await page.evaluate(() => window.gradeCalls), 0);
      await page.screenshot({
        path: path.join(dir, `all-dont-know-${width}.png`),
        fullPage: true,
      });
      await page.getByRole("button", { name: "返回", exact: true }).click();
      await write(1).click();
      await waitServer(() => latest(state, "Q1")?.kind === "text");
      await write(2).click();
      await waitServer(() => latest(state, "Q2")?.kind === "text");
      await write(4).click();
      await waitServer(() => latest(state, "Q4")?.kind === "text");
      const q1 = latest(state, "Q1"),
        q2 = latest(state, "Q2");
      assert.equal(
        await page
          .getByRole("button", { name: "开始 AI 批改", exact: true })
          .isEnabled(),
        true,
        "one don't-know and one empty question do not block the remaining written answers",
      );
      q1.grade = {
        answerId: q1.answerId,
        questionId: "Q1",
        verdict: "correct",
        errorKind: "none",
        feedback: "VALID_FEEDBACK_FOR_FIRST_ANSWER",
        nextPrompt: "What is the alternative?",
        sources,
      };
      state.session.job = {
        operationId: randomUUID(),
        attemptId: randomUUID(),
        requestHash: "c".repeat(64),
        state: "complete",
        delivery: "returned",
        answerIds: [q1.answerId, q2.answerId],
        validatedGrade: {
          schemaVersion: "unnc-private-grade-v1",
          items: [q1.grade],
          failures: [
            { answerId: q2.answerId, questionId: "Q2", reason: "invalid" },
          ],
        },
      };
      state.session.revision = randomUUID();
      await page.evaluate(() => window.showSyntheticReport());
      await page
        .getByText("VALID_FEEDBACK_FOR_FIRST_ANSWER", { exact: true })
        .waitFor();
      const row2 = page.locator("#report-question-1");
      await row2.getByText("TEXT_BEFORE_DONT_KNOW", { exact: true }).waitFor();
      await row2
        .getByText("该题批改未完成，原答案已保留。", { exact: true })
        .waitFor();
      assert.equal(await row2.getByText("未作答", { exact: true }).count(), 0);
      await page
        .locator("#report-question-2")
        .getByText("不会（已保存选择）", { exact: true })
        .waitFor();
      await page
        .locator("#report-question-3")
        .getByText("未作答", { exact: true })
        .waitFor();
      assert.match(
        await page.locator(".report-summary-count").innerText(),
        /已批改 1 \/ 4 题.*批改未完成 1 题.*不会 1 题.*未作答 1 题/,
      );
      assert.equal(await page.evaluate(() => window.gradeCalls), 0);
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        ),
        false,
      );
      await page.screenshot({
        path: path.join(dir, `partial-feedback-${width}.png`),
        fullPage: true,
      });
      state.session.answers.push({
        answerId: randomUUID(),
        questionId: "Q1",
        text: "",
        kind: "dont_know",
        savedAt: "2026-10-28T11:00:00.000Z",
        grade: null,
      });
      state.session.revision = randomUUID();
      await page
        .getByRole("button", { name: "重新读取批改状态", exact: true })
        .click();
      await page
        .locator("#report-question-0")
        .getByText(
          "当前最新选择为“不会”；以下保留此前提交的原答及其对应反馈。",
          { exact: true },
        )
        .waitFor();
      await page
        .locator("#report-question-0")
        .getByText("ORIGINAL_LOCAL_INPUT", { exact: true })
        .waitFor();
      await page
        .locator("#report-question-0")
        .getByText("VALID_FEEDBACK_FOR_FIRST_ANSWER", { exact: true })
        .waitFor();
      assert.deepEqual(errors, []);
      results.push({
        width,
        localInputRestored: true,
        allDontKnowNoGrade: true,
        oneInvalidKeepsOtherFeedback: true,
        originalAnswerRetained: true,
        countsConsistent: true,
        lostReplyEndsAndRecoversSameOperation: true,
        historicalOriginalRetainedAfterDontKnow: true,
      });
    } finally {
      state.release?.();
      await context.close();
    }
  }
  console.log("PASS dont-know partial UI", JSON.stringify(results));
  fs.writeFileSync(
    path.join(dir, "results.json"),
    JSON.stringify(results, null, 2),
  );
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(temp, { recursive: true, force: true });
}
