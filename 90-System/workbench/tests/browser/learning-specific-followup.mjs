// Actual React + authenticated-client boundary with synthetic loopback HTTP.
// No production data, provider, grants or model calls.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
const app = path.resolve(import.meta.dirname, "../..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "specific-followup-"));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");
const owner = randomUUID(),
  material = randomUUID(),
  otherMaterial = randomUUID(),
  otherParent = randomUUID(),
  setId = randomUUID(),
  parentId = randomUUID(),
  drillId = randomUUID();
const answers = [randomUUID(), randomUUID()];
const basis = { sessionId: parentId, answerId: answers[1] };
const sources = [{ page: 1, excerptHash: "a".repeat(64) }];
const questions = [1, 2].map((n) => ({
  questionId: "Q" + n,
  prompt: `ORIGINAL_QUESTION_${n}`,
  sources,
}));
const pickerQuestions = Array.from({ length: 8 }, (_, index) => ({
  questionId: "Q" + (index + 1),
  prompt: "Synthetic question " + (index + 1),
  sources,
}));
const selection = {
  materialVersionId: material,
  setId,
  setRevision: "one",
  questionIds: ["Q1", "Q2"],
};
const date = "2026-10-18T10:00:00.000Z";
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
const parent = {
  ownerId: owner,
  sessionId: parentId,
  revision: randomUUID(),
  mode: "recall",
  source: { selection, questions, fingerprint: "b".repeat(64) },
  answers: answers.map((answerId, index) => ({
    answerId,
    questionId: "Q" + (index + 1),
    text: `ORIGINAL_ANSWER_${index + 1}`,
    savedAt: date,
    grade: {
      answerId,
      questionId: "Q" + (index + 1),
      verdict: index ? "incorrect" : "correct",
      errorKind: index ? "core" : "none",
      feedback: `ORIGINAL_FEEDBACK_${index + 1}`,
      nextPrompt: `Which condition for question ${index + 1} was missing?`,
      sources,
    },
  })),
  job: null,
  state: "active",
  createdAt: date,
  updatedAt: date,
  archivedAt: null,
  retentionUntil: null,
};
const candidate = {
  source: { ...selection, questionIds: ["Q1"] },
  basis: { sessionId: parentId, answerId: answers[0] },
  questionId: "Q1",
  prompt: "Which unrelated condition was missing?",
  feedback: "UNRELATED_LIST_FEEDBACK",
};
const secondDrillId = randomUUID();
const twoErrors = structuredClone(parent);
Object.assign(twoErrors.answers[0].grade, {
  verdict: "incorrect",
  errorKind: "core",
});
function displayContext(session, target) {
  const answer = session.answers.find(
    (item) => item.answerId === target.answerId,
  );
  const question = session.source.questions.find(
    (item) => item.questionId === answer?.questionId,
  );
  if (
    session.sessionId !== target.sessionId ||
    session.mode === "drill" ||
    !answer?.grade ||
    !question
  )
    return null;
  const latest = session.answers
    .filter((item) => item.questionId === answer.questionId && item.grade)
    .at(-1);
  const usable =
    !session.readOnly &&
    answer.grade.verdict !== "correct" &&
    latest?.answerId === answer.answerId;
  return {
    basis: target,
    question: question.prompt,
    answer: answer.text,
    feedback: answer.grade.feedback,
    prompt: answer.grade.nextPrompt,
    candidate: usable
      ? {
          basis: target,
          source: {
            ...session.source.selection,
            questionIds: [question.questionId],
          },
          questionId: question.questionId,
          prompt: answer.grade.nextPrompt,
          feedback: answer.grade.feedback,
        }
      : null,
  };
}
const fresh = (target = basis) => ({
  ownerId: owner,
  sessionId: drillId,
  revision: randomUUID(),
  mode: "drill",
  source: {
    selection: { ...selection, questionIds: ["Q2"] },
    questions: [questions[1]],
    fingerprint: "c".repeat(64),
  },
  guided: {
    basis: target,
    questionId: "Q2",
    prompt: parent.answers[1].grade.nextPrompt,
    state: "answering",
  },
  answers: [],
  job: null,
  state: "active",
  createdAt: date,
  updatedAt: date,
  archivedAt: null,
  retentionUntil: null,
});
// Match the app shell's box sizing and icon alignment in the isolated UI.
// The remaining global stylesheet includes Next-specific build directives.
const globalCss = fs.readFileSync(path.join(app, "app/globals.css"), "utf8");
const controlsCss = globalCss.slice(
  globalCss.indexOf(".control-icon {"),
  globalCss.indexOf("::view-transition {"),
);
fs.writeFileSync(path.join(temp, "controls.css"), controlsCss);
fs.writeFileSync(
  path.join(temp, "harness.tsx"),
  `
import { useState } from 'react'; import { createRoot } from 'react-dom/client';
import ${JSON.stringify(require.resolve("tailwindcss/preflight.css"))};
import "./controls.css";
import { GradingReportPage } from ${JSON.stringify(path.join(app, "app/learning/GradingReportPage.tsx"))};
import { RecallAnswerPage } from ${JSON.stringify(path.join(app, "app/learning/RecallAnswerPage.tsx"))};
import { PrivateLearningPanel } from ${JSON.stringify(path.join(app, "app/learning/PrivateLearningPanel.tsx"))};
import { NativeFollowupPanel } from ${JSON.stringify(path.join(app, "app/learning/NativeFollowupPanel.tsx"))};
import { RecallPreparationState } from ${JSON.stringify(path.join(app, "app/learning/RecallPreparationState.tsx"))};
import { ContinueLearning } from ${JSON.stringify(path.join(app, "app/account/ContinueLearning.tsx"))};
import { readLocation, locationHref } from ${JSON.stringify(path.join(app, "lib/workbench-state.mjs"))};
import { readDeviceResult, writeDeviceResult, clearResultQueries, revalidateResultQueries } from ${JSON.stringify(path.join(app, "lib/device-result-cache.ts"))};
window.__readCache=(id=${JSON.stringify(owner)})=>readDeviceResult(id, ${JSON.stringify("followup:")}+${JSON.stringify(drillId)});
window.__writeCache=(value)=>writeDeviceResult(${JSON.stringify(owner)}, ${JSON.stringify("followup:")}+${JSON.stringify(drillId)}, value);
window.__clearCache=()=>clearResultQueries();
window.__revalidateCache=()=>revalidateResultQueries(${JSON.stringify(owner)}, ["followup:"]);
window.__refreshReport=()=>revalidateResultQueries(${JSON.stringify(owner)}, ["learning:reports:session:"]);
const principal=${JSON.stringify(principal)}, parent=${JSON.stringify(parent)};
const readPicker = async () => ({
  materialVersionId:parent.source.selection.materialVersionId,
  setId:parent.source.selection.setId,revision:"one",
  questions:${JSON.stringify(pickerQuestions)}
});
function CrossPageState(){
  const [view,setView]=useState('editor');
  const [target,setTarget]=useState(parent.sessionId);window.__selectCrossSession=setTarget;
  return <>
    <nav aria-label='合成跨页导航'>{['editor','report','home','records'].map(value=><button key={value} onClick={()=>setView(value)}>{value}</button>)}</nav>
    <div hidden={view!=='editor'}><PrivateLearningPanel principal={principal} csrfToken='synthetic' mode='synthetic' presentation='practice' practiceSessionId={target} suspended={view!=='editor'} onViewReport={()=>setView('report')}/></div>
    {view==='report'&&<GradingReportPage principal={principal} csrfToken='synthetic' sessionId={target} onBack={()=>setView('editor')} onResume={(mode)=>{window.__reportResume={id:target,mode};setView('editor')}}/>}
    {view==='home'&&<ContinueLearning principal={principal} csrfToken='synthetic' onResume={(id,mode)=>{window.__continued={id,mode};setView('editor')}} onReport={()=>setView('report')} onHistory={()=>{}} onCourses={()=>{}}/>}
    {view==='records'&&<PrivateLearningPanel principal={principal} csrfToken='synthetic' mode='synthetic' presentation='history' onViewReport={()=>setView('report')}/>}
  </>;
}
function App(){
  if(location.pathname==='/cross-state')return <CrossPageState/>;
  if(location.pathname==='/picker')return <PrivateLearningPanel principal={principal} csrfToken='synthetic' mode='synthetic' presentation='practice' initialQuestionReader={readPicker} materialVersionId={parent.source.selection.materialVersionId} onSessionOpen={id=>window.__opened=id}/>;
  const [preparation,setPreparation]=useState({state:'loading',materialCount:0});
  window.__setPreparation=setPreparation;
  const [route,setRoute]=useState(()=>{const next=readLocation(location.search, location.pathname);if(next.view==='practice')history.replaceState(null,'',locationHref(next));return next;});
  const [view,setView]=useState(location.pathname==='/history'?'history':location.pathname==='/feedback'?'recall':location.pathname.startsWith('/practice/reports/')?'report':'drill');
  const update=(next)=>{history.replaceState(null,'',locationHref(next));setRoute(next);};
  const [fromReport,setFromReport]=useState(false);
  const [requestId,setRequestId]=useState(0);
  const target=(basis)=>{setRequestId(i=>i+1);setFromReport(view==='report');update({...route,view:'practice',mode:'drill',psid:'',pbsid:basis.sessionId,pbaid:basis.answerId,pbinvalid:false});setView('drill');};
  const report=(id)=>{update({...route,view:'report',rroute:id});setView('report');};
  window.__target=target;
  window.__selectReportAnswer=(answerId)=>update({...route,raid:answerId});
  window.__hideFollowup=()=>setView('other');window.__showFollowup=()=>setView('drill');
  if(location.pathname==='/preparation')return <RecallPreparationState {...preparation} onCourses={()=>{history.pushState(null,'','/courses');window.__coursesOpened=true;}}/>;
  return <>
    <button onClick={()=>setView('other')}>查看其他学习任务</button>
    <div hidden={view!=='recall'}><RecallAnswerPage session={parent} initialShowFeedback locked={false} pending={false} conflict={false} gradeable={false} grading={false} aiEnabled messages={null} onSave={async()=>parent} onGrade={()=>{}} onRefresh={()=>{}} onBack={()=>{}} onDraftChange={()=>{}} onFollowup={target} onViewReport={()=>report(parent.sessionId)}/></div>
    {view==='history'&&<PrivateLearningPanel principal={principal} csrfToken='synthetic' mode='synthetic' presentation='history' drillHistory={route.hmode==='drill'} onContinue={(id)=>{update({...route,view:'practice',mode:'drill',psid:id});setView('drill')}} onFollowup={target} onViewReport={report}/>}
    {view==='report'&&<GradingReportPage principal={principal} csrfToken='synthetic' sessionId={route.rroute} answerId={route.raid||undefined} onBack={()=>setView('history')} onFollowup={target}/>}
    <NativeFollowupPanel practiceRequestId={requestId} startFromReport={fromReport} principal={principal} csrfToken='synthetic' mode='synthetic' active={view==='drill'} practiceSessionId={route.psid||undefined} materialVersionId={route.mid||undefined} onBack={()=>report(parent.sessionId)} backLabel='返回批改报告'
      materialName={id=>id===${JSON.stringify(otherMaterial)}?'经济学 · Seminar 2':undefined}
      onOriginal={basis=>{const next={...route,view:'report',rroute:basis.sessionId,raid:basis.answerId};history.pushState(null,'',locationHref(next));setRoute(next);setView('report');}}
      followupBasis={route.pbsid&&route.pbaid?{sessionId:route.pbsid,answerId:route.pbaid}:undefined} invalidFollowupTarget={route.pbinvalid}
      onSessionOpen={id=>{window.__opened=id;update({...route,view:'practice',mode:'drill',psid:id,pbsid:'',pbaid:'',pbinvalid:false});}}
      onSessionClose={()=>update({...route,psid:'',pbsid:'',pbaid:'',pbinvalid:false})} onProtectionChange={(value)=>window.__protected=value}/>
  </>;
}createRoot(document.getElementById('root')).render(<App/>);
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
const states = new Map(),
  requests = [];
const canonical = (value) =>
  JSON.stringify(value, function (_key, item) {
    return item && !Array.isArray(item) && typeof item === "object"
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => a.localeCompare(b, "en")),
        )
      : item;
  });
const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, "http://local");
  const scenario = request.headers["x-test-scenario"] ?? "default";
  const switching = scenario.startsWith("automatic-switch-");
  const json = (value, code = 200) => {
    response.writeHead(code, {
      "Content-Type": "application/json",
      "Cache-Control": "private, no-store",
      ...(request.headers["x-workbench-read-scope"] === "1"
        ? {
            "X-Workbench-Read-Owner": owner,
            "X-Workbench-Read-Grant": principal.grantRevision,
          }
        : {}),
    });
    response.end(
      JSON.stringify({ contractVersion: "unnc-stage2-v1", ...value }),
    );
  };
  const failure = (code = "UNAVAILABLE", status = 503, extra = {}) =>
    json(
      {
        error: {
          code,
          retryable: status === 503,
          requestId: randomUUID(),
          ...extra,
        },
      },
      status,
    );
  if (["/harness.js", "/harness.css"].includes(url.pathname)) {
    response.writeHead(200, {
      "Content-Type": url.pathname.endsWith("js")
        ? "application/javascript"
        : "text/css",
    });
    return response.end(
      fs.readFileSync(path.join(temp, url.pathname.slice(1))),
    );
  }
  if (!url.pathname.startsWith("/api/")) {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return response.end(
      '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/harness.css"><style>body{margin:0;padding:12px}[hidden]{display:none!important}</style><div id="root"></div><script src="/harness.js"></script>',
    );
  }
  let state = states.get(scenario);
  if (!state) {
    state = { session: null, posts: [], sessionReads: 0 };
    states.set(scenario, state);
  }
  requests.push({
    scenario,
    method: request.method,
    path: url.pathname,
    material: url.searchParams.get("materialVersionId"),
    id: url.searchParams.get("sessionId"),
    operationId: url.searchParams.get("operationId"),
    answerId: url.searchParams.get("answerId"),
    execution: request.headers["x-learning-execution"],
  });
  if (url.pathname.endsWith("/review-results")) return json({ results: [] });
  if (
    (scenario.startsWith("entry-availability") ||
      scenario.startsWith("picker-")) &&
    url.pathname.endsWith("/history") &&
    !url.searchParams.has("followupPage")
  ) {
    const row = (title, overrides = {}, id = randomUUID()) => ({
      sessionId: id,
      revision: parent.revision,
      state: "active",
      createdAt: date,
      updatedAt: date,
      summary: {
        materialVersionId: material,
        materialTitle: title,
        answeredQuestions: 1,
        totalQuestions: 1,
        gradedQuestions: 1,
        hasFeedback: true,
        status: "graded",
        sourceAvailable: true,
        readOnly: false,
        ...overrides,
      },
    });
    if (scenario.startsWith("picker-"))
      return json({
        history: [
          row(
            "可继续的练习",
            {
              gradedQuestions: 0,
              hasFeedback: false,
              totalQuestions: 2,
              status: "awaiting_answers",
              continuation: {
                action: "resume",
                status: "awaiting_answers",
                label: "待继续作答",
                detail: "已确认保存 1/2 题",
                position: "第 2/2 题",
                actionLabel: "继续作答",
              },
            },
            parentId,
          ),
        ],
      });
    if (request.headers["x-learning-followups"] !== "1")
      return json({ history: [] });
    return json({
      history: [
        row("只标记不会", {
          answeredQuestions: 0,
          gradedQuestions: 0,
          hasFeedback: false,
          status: "not_known",
          dontKnowQuestions: 1,
          availableFollowups: 0,
        }),
        row("部分正确", { availableFollowups: 1 }, parentId),
        row("回答错误", {
          availableFollowups: 2,
          incorrectQuestions: 2,
          totalQuestions: 2,
          answeredQuestions: 2,
          gradedQuestions: 2,
        }),
        row("已通过追问", { availableFollowups: 0, incorrectQuestions: 1 }),
        row("旧记录", { incorrectQuestions: 1 }, otherParent),
        row("只读记录", { readOnly: true, incorrectQuestions: 1 }),
      ],
    });
  }
  if (url.pathname.endsWith("/followup-check")) {
    const item = state.session.answers.find(
      (a) => a.answerId === url.searchParams.get("answerId"),
    );
    if (
      !item ||
      !state.session.job?.answerIds.includes(item.answerId) ||
      url.searchParams.get("operationId") !== state.session.job.operationId
    )
      return json({ check: null });
    return json({
      check: {
        sessionId: drillId,
        answerId: item.answerId,
        operationId: state.session.job.operationId,
        questionId: item.questionId,
        text: item.text,
        submittedAt: date,
        usage:
          scenario === "unsent-preparation" ||
          (scenario === "automatic-unsent-supplement" &&
            state.session.job.state === "failed")
            ? { delivery: "not_sent", accounting: "none", questions: 0 }
            : { delivery: "unknown", accounting: "unknown", questions: null },
      },
    });
  }
  if (scenario === "paged-followup" && url.pathname.endsWith("/followups")) {
    const later = url.searchParams.has("cursor");
    return json({
      candidates: later ? [candidate] : [],
      nextCursor: later
        ? null
        : {
            ownerId: owner,
            materialVersionId: material,
            updatedAt: date,
            sessionId: parentId,
            answerId: answers[0],
          },
    });
  }
  if (
    scenario === "paged-followup" &&
    url.pathname.endsWith("/history") &&
    url.searchParams.has("followupPage")
  ) {
    const later = url.searchParams.has("cursor");
    return json({
      history: [
        {
          sessionId: later ? parentId : drillId,
          revision: randomUUID(),
          state: "active",
          mode: "drill",
          createdAt: date,
          updatedAt: date,
          summary: {
            materialVersionId: material,
            materialTitle: "Synthetic source",
            answeredQuestions: 0,
            totalQuestions: 1,
            hasFeedback: false,
            sourceAvailable: true,
            readOnly: false,
          },
        },
      ],
      nextCursor: later
        ? null
        : {
            ownerId: owner,
            materialVersionId: material,
            updatedAt: date,
            sessionId: drillId,
          },
    });
  }
  if (
    scenario.startsWith("today-guided-") &&
    url.pathname.endsWith("/history")
  ) {
    const value = fresh();
    const correct = scenario === "today-guided-correct";
    const answer = {
      answerId: randomUUID(),
      questionId: "Q2",
      text: "SYNTHETIC_SAVED",
      savedAt: date,
      grade: {
        questionId: "Q2",
        verdict: correct ? "correct" : "partial",
        errorKind: correct ? "none" : "minor",
        feedback: "Synthetic feedback",
        keyPoints: ["Synthetic current point"],
        nextPrompt: "Which condition was missing?",
        sources,
      },
    };
    answer.grade.answerId = answer.answerId;
    value.answers = [answer];
    value.guided.state = correct ? "passed" : "needs_correction";
    value.job = {
      operationId: randomUUID(),
      attemptId: randomUUID(),
      requestHash: "e".repeat(64),
      answerIds: [answer.answerId],
      state: "complete",
      delivery: "returned",
    };
    state.session = value;
    return json({
      ...(url.searchParams.has("followupPage") ? { nextCursor: null } : {}),
      history: [
        {
          sessionId: drillId,
          revision: value.revision,
          state: "active",
          mode: "drill",
          createdAt: date,
          updatedAt: date,
          summary: {
            materialVersionId: material,
            materialTitle: "Synthetic source",
            answeredQuestions: 1,
            totalQuestions: 1,
            hasFeedback: true,
            status: correct ? "graded" : "needs_correction",
            sourceAvailable: true,
            readOnly: false,
          },
        },
      ],
    });
  }
  if (
    url.pathname.endsWith("/history") &&
    url.searchParams.has("followupPage")
  ) {
    if (scenario === "in-progress-lists" || scenario === "reopen-history")
      return json({
        history: [
          {
            sessionId: drillId,
            revision: randomUUID(),
            state: "active",
            mode: "drill",
            createdAt: date,
            updatedAt: date,
            summary: {
              materialVersionId: material,
              materialTitle: "Synthetic source",
              answeredQuestions: 0,
              totalQuestions: 1,
              hasFeedback: false,
              sourceAvailable: true,
              readOnly: false,
              followupPrompt: parent.answers[1].grade.nextPrompt,
              basis,
            },
          },
        ],
        nextCursor: null,
      });
    return json({ history: [], nextCursor: null });
  }
  if (
    scenario === "ended-history" &&
    url.pathname.endsWith("/history") &&
    state.session
  ) {
    const {
      sessionId,
      revision,
      createdAt,
      updatedAt,
      mode,
      state: current,
      followupState,
      guided,
    } = state.session;
    return json({
      history: [
        {
          sessionId,
          revision,
          createdAt,
          updatedAt,
          mode,
          state: current,
          summary: {
            materialVersionId: material,
            materialTitle: "Synthetic lecture",
            answeredQuestions: 0,
            dontKnowQuestions: 1,
            gradedQuestions: 0,
            totalQuestions: 1,
            hasFeedback: false,
            sourceAvailable: true,
            readOnly: false,
            status: "not_known",
            followupPrompt: guided.prompt,
            followupState,
          },
        },
      ],
    });
  }
  if (url.pathname.endsWith("/history"))
    return json({
      history: [
        {
          sessionId: parentId,
          revision: parent.revision,
          state: "active",
          mode: "recall",
          createdAt: date,
          updatedAt: date,
          summary: {
            materialVersionId: material,
            materialTitle: "Synthetic source",
            answeredQuestions: 2,
            totalQuestions: 2,
            hasFeedback: scenario.startsWith("cross-state")
              ? state.phase === "complete"
              : true,
            ...(scenario.startsWith("cross-state")
              ? { status: state.phase === "complete" ? "graded" : "unknown" }
              : {}),
            sourceAvailable: true,
            readOnly: false,
          },
        },
      ],
    });
  if (url.pathname.endsWith("/operation-receipt"))
    return json({ receipt: null });
  if (url.pathname.endsWith("/followup-context")) {
    const sessionId = url.searchParams.get("sessionId");
    const answerId = url.searchParams.get("answerId");
    if (switching)
      return json({
        context: displayContext(twoErrors, { sessionId, answerId }),
      });
    if (scenario === "automatic-round" && sessionId === otherParent) {
      const other = structuredClone(parent);
      other.sessionId = otherParent;
      other.source.selection.materialVersionId = otherMaterial;
      other.source.questions[0].prompt = "Explain opportunity cost.";
      Object.assign(other.answers[0].grade, {
        feedback: "Other material",
        nextPrompt: "What is the opportunity cost?",
        verdict: "incorrect",
        errorKind: "core",
      });
      return json({ context: displayContext(other, { sessionId, answerId }) });
    }
    if (scenario === "context-stalled") {
      state.contextAttempts = (state.contextAttempts ?? 0) + 1;
      if (state.contextAttempts === 1) {
        await new Promise((resolve) => request.on("close", resolve));
        return;
      }
    }
    if (scenario === "foreign") return failure("FORBIDDEN", 403);
    const sample =
      sessionId === parentId
        ? structuredClone(
            scenario === "readonly" ? { ...parent, readOnly: true } : parent,
          )
        : sessionId === drillId && state.session
          ? structuredClone(state.session)
          : null;
    if (!sample) return failure("NOT_FOUND", 404);
    if (scenario === "typography" || scenario.startsWith("presentation-")) {
      sample.source.questions[1].prompt =
        "解释机会成本的含义，并说明它与货币支出的区别。Explain opportunity cost using a simple example.";
      sample.answers[1].text =
        "我认为机会成本就是做一件事情花掉的钱。\n例如，用一小时去图书馆学习，就花掉了这一小时。";
      sample.answers[1].grade.feedback =
        "你注意到了时间也涉及取舍，但机会成本还需要说明所放弃的最佳替代选择。请区分支出与选择的代价。";
      sample.answers[1].grade.nextPrompt =
        "当你选择用一小时学习时，如何判断这次选择的机会成本？";
    }
    return json({
      context: displayContext(sample, { sessionId, answerId }),
    });
  }
  if (url.pathname.endsWith("/followups")) {
    if (
      scenario.startsWith("entry-availability") &&
      url.searchParams.get("sourceSessionId") === otherParent
    )
      return json({ candidates: [], passedAnswerIds: [] });
    if (switching) {
      const passedAnswerIds =
        state.session?.guided.state === "passed" ? [basis.answerId] : [];
      return json({
        ...(url.searchParams.has("round")
          ? { passedAnswerIds }
          : { nextCursor: null }),
        candidates: answers
          .filter((id) => !passedAnswerIds.includes(id))
          .map(
            (answerId) =>
              displayContext(twoErrors, { sessionId: parentId, answerId })
                .candidate,
          ),
      });
    }
    if (scenario === "round-with-more" && url.searchParams.has("round")) {
      assert.equal(url.searchParams.get("sourceSessionId"), parentId);
      assert.equal(url.searchParams.get("materialVersionId"), material);
      return json({
        candidates: [
          { ...candidate, prompt: "Another question in this report?" },
        ],
        completedAnswerIds: [basis.answerId],
        passedAnswerIds: [basis.answerId],
      });
    }
    if (scenario === "automatic-round" && !url.searchParams.has("round"))
      return json({
        candidates: [
          {
            ...candidate,
            basis: { ...candidate.basis, sessionId: otherParent },
            source: { ...candidate.source, materialVersionId: otherMaterial },
            prompt: "What is the opportunity cost?",
          },
        ],
        nextCursor: null,
      });
    if (scenario === "report-followup-stalled" && !state.followupReleased)
      await new Promise((resolve) => {
        state.releaseFollowups = resolve;
      });
    if (
      url.searchParams.get("round") === "1" &&
      state.session?.guided.state === "passed"
    )
      return json({
        candidates: [],
        passedAnswerIds: [state.session.guided.basis.answerId],
      });
    return json({
      ...(url.searchParams.has("page") ? { nextCursor: null } : {}),
      ...(url.searchParams.has("round") ? { passedAnswerIds: [] } : {}),
      candidates: [
        scenario === "ordinary" ||
        scenario === "automatic-round" ||
        scenario === "in-progress-lists" ||
        scenario.startsWith("entry-") ||
        scenario.startsWith("report-")
          ? {
              source: { ...selection, questionIds: ["Q2"] },
              basis,
              questionId: "Q2",
              prompt: parent.answers[1].grade.nextPrompt,
              feedback: parent.answers[1].grade.feedback,
            }
          : candidate,
      ],
    });
  }
  if (url.pathname.endsWith("/session")) {
    const id = url.searchParams.get("sessionId");
    if (scenario === "picker-resume" && id === parentId)
      return json({
        session: {
          ...parent,
          answers: [{ ...parent.answers[0], grade: null }],
        },
      });
    if (switching && id === parentId) return json({ session: twoErrors });
    if (scenario === "reopen-history" && id === drillId && !state.session)
      state.session = fresh();
    if (scenario === "round-with-more" && id === drillId && !state.session) {
      const first = fresh();
      const answerId = randomUUID();
      first.guided.state = "passed";
      first.answers = [
        {
          answerId,
          questionId: "Q2",
          savedAt: date,
          text: "done",
          condition: "hinted",
          guidedSubmission: { mode: "full" },
          grade: {
            answerId,
            questionId: "Q2",
            verdict: "correct",
            errorKind: "none",
            feedback: "Done",
            nextPrompt: "What next?",
            keyPoints: ["A"],
            sources,
          },
        },
      ];
      state.session = first;
    }
    if (
      id === parentId ||
      (scenario.startsWith("cross-state") && id === drillId)
    ) {
      if (scenario.startsWith("cross-state")) {
        state.parentReads = (state.parentReads ?? 0) + 1;
        if (state.failRead) return failure();
        const sample = structuredClone(state.snapshot ?? parent);
        const phase =
          state.phase ?? (scenario.endsWith("save") ? "answering" : "unknown");
        sample.revision = phase === "complete" ? drillId : sample.revision;
        sample.job = {
          operationId: setId,
          attemptId: material,
          requestHash: "d".repeat(64),
          answerIds: answers,
          state: phase,
          delivery: phase === "complete" ? "returned" : "possibly_sent",
        };
        if (phase === "answering") sample.job = null;
        if (phase !== "complete")
          sample.answers.forEach((answer) => (answer.grade = null));
        if (id === drillId) {
          sample.sessionId = drillId;
          sample.answers.forEach(
            (answer) => (answer.text = "OTHER_ROUND_CONFIRMED_ANSWER"),
          );
        }
        if (state.holdRead && id === parentId)
          await new Promise((resolve) => (state.releaseRead = resolve));
        return json({ session: sample });
      }
      if (scenario === "report-scroll") {
        state.parentReads = (state.parentReads ?? 0) + 1;
        const sample = structuredClone(parent);
        sample.answers[0].grade.feedback = `REPORT_REFRESH_${state.parentReads}`;
        return json({ session: sample });
      }
      if (scenario === "foreign") return failure("FORBIDDEN", 403);
      if (scenario === "typography" || scenario.startsWith("presentation-")) {
        const sample = structuredClone(parent);
        sample.source.questions[1].prompt =
          "解释机会成本的含义，并说明它与货币支出的区别。Explain opportunity cost using a simple example.";
        sample.answers[1].text =
          "我认为机会成本就是做一件事情花掉的钱。\n例如，用一小时去图书馆学习，就花掉了这一小时。";
        sample.answers[1].grade.feedback =
          "你注意到了时间也涉及取舍，但机会成本还需要说明所放弃的最佳替代选择。请区分支出与选择的代价。";
        sample.answers[1].grade.nextPrompt =
          "当你选择用一小时学习时，如何判断这次选择的机会成本？";
        return json({ session: sample });
      }
      return json({
        session:
          scenario === "readonly" ? { ...parent, readOnly: true } : parent,
      });
    }
    if (!state.session || id !== state.session.sessionId)
      return failure("NOT_FOUND", 404);
    state.sessionReads++;
    const readSnapshot = state.captureReads
      ? structuredClone(state.session)
      : null;
    state.readStarted?.();
    state.readStarted = null;
    if (state.holdRead)
      await new Promise((resolve) => {
        state.releaseRead = resolve;
      });
    if (state.delayReads)
      await new Promise((resolve) => setTimeout(resolve, state.delayReads));
    if (state.failReads) return failure();
    const holdFeedback = state.deferCompletionReads > 0;
    if (holdFeedback) state.deferCompletionReads--;
    if (
      (scenario === "polish" || scenario.startsWith("automatic-")) &&
      state.session.job?.state === "queued" &&
      !holdFeedback
    ) {
      const answer = state.session.answers.at(-1);
      answer.grade = {
        answerId: answer.answerId,
        questionId: "Q2",
        verdict: state.session.answers.length === 1 ? "partial" : "correct",
        errorKind: state.session.answers.length === 1 ? "minor" : "none",
        feedback:
          state.session.answers.length === 1
            ? "SYNTHETIC_FEEDBACK_CORRECT_ONCE_MORE"
            : "SYNTHETIC_FEEDBACK_CONFIRMED",
        nextPrompt: "Which condition was missing?",
        ...(scenario === "automatic-round" && state.session.answers.length === 1
          ? {
              guidedPoints: {
                passed: ["发生部位正确"],
                missing: ["还需要说明用途"],
              },
            }
          : {}),
        sources,
      };
      state.session.job.state = "complete";
      state.session.guided.state =
        state.session.answers.length === 1 ? "needs_correction" : "passed";
    }
    if (scenario === "readback-lost" && state.sessionReads === 1)
      return failure();
    if (state.hideJob) {
      const hidden = structuredClone(state.session);
      hidden.job = null;
      return json({ session: hidden });
    }
    return json({ session: readSnapshot ?? state.session });
  }
  if (request.method !== "POST") return failure();
  const bytes = [];
  for await (const chunk of request) bytes.push(chunk);
  const body = JSON.parse(Buffer.concat(bytes).toString());
  delete body.contractVersion;
  const route = url.pathname.split("/").at(-1);
  state.posts.push({ route, body });
  if (scenario === "recover-returned" && route === "recover-grade") {
    assert.equal(body.sessionId, drillId);
    assert.equal(body.operationId, state.session.job.operationId);
    const answer = state.session.answers.at(-1);
    answer.grade = {
      answerId: answer.answerId,
      questionId: "Q2",
      verdict: "partial",
      errorKind: "minor",
      feedback: "SYNTHETIC_RECOVERED_FEEDBACK",
      nextPrompt: "Which condition was missing?",
      sources,
    };
    state.session.job.state = "complete";
    state.session.job.delivery = "returned";
    state.session.guided.state = "needs_correction";
    return json({ session: state.session });
  }
  if (scenario.startsWith("cross-state") && route === "answer") {
    const sample = structuredClone(state.snapshot ?? parent);
    sample.answers.forEach((answer) => (answer.grade = null));
    sample.answers.push({
      answerId: randomUUID(),
      questionId: body.questionId,
      text: body.answer,
      savedAt: date,
      grade: null,
    });
    sample.job = null;
    sample.revision = randomUUID();
    state.snapshot = sample;
    return json({
      session: sample,
      receipt: {
        status: "saved",
        operationId: body.operationId,
        requestHash: createHash("sha256").update(canonical(body)).digest("hex"),
        sessionId: parentId,
        revision: sample.revision,
      },
    });
  }
  if (
    route === "open" &&
    scenario === "automatic-round" &&
    body.basis.sessionId === otherParent
  ) {
    assert.equal(body.source.materialVersionId, otherMaterial);
    return failure("REVISION_CONFLICT", 409);
  }
  if (route === "open" && scenario === "picker-start") {
    state.session = {
      ...parent,
      sessionId: randomUUID(),
      answers: [],
      source: {
        ...parent.source,
        selection: body.source,
        questions: pickerQuestions.filter((q) =>
          body.source.questionIds.includes(q.questionId),
        ),
      },
    };
  } else if (
    route === "open" &&
    switching &&
    body.basis.answerId === answers[0]
  ) {
    state.previousSession = state.session;
    state.session = fresh(body.basis);
    state.session.sessionId = secondDrillId;
    state.session.source.selection.questionIds = ["Q1"];
    state.session.source.questions = [questions[0]];
    state.session.guided.questionId = "Q1";
    state.session.guided.prompt = twoErrors.answers[0].grade.nextPrompt;
  } else if (route === "open") {
    if (scenario === "round-with-more") {
      assert.deepEqual(body.source, candidate.source);
      assert.deepEqual(body.basis, candidate.basis);
      return failure("SOURCE_UNAVAILABLE", 403);
    }
    if (scenario === "open-conflict") {
      if (!state.session) {
        const answerId = randomUUID();
        state.session = fresh(body.basis);
        state.session.answers = [
          {
            answerId,
            questionId: "Q2",
            text: "SYNTHETIC_PENDING_FOLLOWUP",
            savedAt: date,
            grade: null,
          },
        ];
        state.session.job = {
          operationId: randomUUID(),
          attemptId: randomUUID(),
          requestHash: "d".repeat(64),
          answerIds: [answerId],
          state: "unknown",
          delivery: "possibly_sent",
        };
      }
      return failure("REVISION_CONFLICT", 409, {
        reason: "active-followup",
        conflictSessionId: drillId,
      });
    }
    if (scenario === "stale") return failure("SOURCE_UNAVAILABLE", 403);
    // The intentional list candidate is a different question. Direct selection
    // must use the authenticated parent snapshot and exact immutable answer.
    assert.deepEqual(body.basis, basis);
    assert.deepEqual(body.source, { ...selection, questionIds: ["Q2"] });
    if (!state.session) state.session = fresh(body.basis);
    if (scenario.startsWith("presentation-"))
      state.session.guided.prompt =
        "当你选择用一小时学习时，如何判断这次选择的机会成本？";
    if (scenario === "open-lost" && state.posts.length === 1) return failure();
  } else if (route === "answer") {
    if (scenario === "presentation-failure") return failure();
    if (scenario === "polish")
      await new Promise((resolve) => setTimeout(resolve, 250));
    if (body.draft) {
      state.session.guidedDraft = {
        text: body.answer,
        target: body.guidedSubmission,
        updatedAt: date,
      };
    } else {
      if (state.session.guidedDraft) state.session.guidedDraft.paused = true;
      state.session.answers.push({
        answerId: randomUUID(),
        questionId: "Q2",
        text: body.answer,
        ...(body.answerKind === "dont_know"
          ? { kind: "text", condition: "unknown" }
          : {}),
        savedAt: date,
        grade: null,
      });
    }
    state.session.revision = randomUUID();
  } else if (["pause", "end", "resume"].includes(route)) {
    if (route === "resume") delete state.session.followupState;
    else state.session.followupState = route === "pause" ? "paused" : "ended";
    state.session.revision = randomUUID();
  } else if (route === "archive") {
    state.session.state = "archived";
    state.session.archivedAt = date;
    state.session.retentionUntil = "2026-11-16T04:00:00.000Z";
    state.session.revision = randomUUID();
  } else if (route === "grade") {
    if (scenario === "model-disabled") return failure("MODEL_DISABLED", 503);
    if (scenario === "unknown-then-disabled")
      return posts(scenario, "grade").length === 1
        ? failure()
        : failure("MODEL_DISABLED", 503);
    if (state.session.guidedDraft) {
      const { text, target } = state.session.guidedDraft;
      if (target.mode === "supplement")
        assert.equal(body.confirmedBaseAnswerId, target.baseAnswerId);
      state.session.answers.push({
        answerId: randomUUID(),
        questionId: "Q2",
        text,
        condition: "hinted",
        guidedSubmission: target,
        savedAt: date,
        grade: null,
      });
      delete state.session.guidedDraft;
    }
    state.session.job = {
      operationId: body.operationId,
      attemptId: randomUUID(),
      requestHash: "d".repeat(64),
      answerIds: [state.session.answers.at(-1).answerId],
      state: scenario === "unsent-preparation" ? "failed" : "unknown",
      delivery:
        scenario === "unsent-preparation" ? "not_sent" : "possibly_sent",
    };
    state.session.revision = randomUUID();
    if (
      scenario === "presentation-success" ||
      (scenario === "delivery-versions" &&
        posts(scenario, "grade").length === 2)
    ) {
      const answer = state.session.answers.at(-1);
      answer.grade = {
        answerId: answer.answerId,
        questionId: "Q2",
        verdict: "partial",
        errorKind: "minor",
        feedback:
          "已经说明需要考虑放弃的选择。还需要进一步明确：机会成本对应其中价值最高的替代选择。",
        keyPoints: ["先列出可行的替代选择，再说明其中被放弃的最佳选择。"],
        nextPrompt: "如何找出其中被放弃的最佳替代选择？",
        sources,
      };
      state.session.job.state = "complete";
      state.session.job.delivery = "returned";
      state.session.guided.state = "needs_correction";
    } else if (scenario === "delivery-versions") {
      state.session.job.failureCode = "GRADE_UNCERTAIN";
    } else if (scenario === "recover-returned") {
      state.session.job.state = "failed";
      state.session.job.delivery = "returned";
    } else if (scenario === "polish" || scenario.startsWith("automatic-")) {
      state.session.job.state = "queued";
      state.session.job.delivery = "not_sent";
      if (
        scenario === "automatic-unsent-supplement" &&
        state.session.answers.length === 2
      )
        state.session.job.state = "failed";
      if (scenario === "automatic-lost-receipt") return failure();
      if (
        scenario === "automatic-lost-reload" ||
        (scenario === "automatic-lost-supplement" &&
          state.session.answers.length === 2)
      ) {
        state.hideJob = true;
        return failure();
      }
    } else
      return scenario === "unsent-preparation"
        ? failure("INVALID_INPUT", 400)
        : failure("GRADE_UNCERTAIN", 409);
  } else return failure();
  const receipt = {
    status: "saved",
    operationId: body.operationId,
    requestHash: createHash("sha256").update(canonical(body)).digest("hex"),
    sessionId: state.session.sessionId,
    revision: state.session.revision,
  };
  return json({
    receipt,
    ...(scenario === "readback-lost" && route === "open"
      ? {}
      : { session: state.session }),
  });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE ?? "/usr/bin/chromium",
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
after(async () => {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(temp, { recursive: true, force: true });
});
const direct = (answerId = basis.answerId) =>
  `/practice/drill?pbsid=${parentId}&pbaid=${answerId}`;
async function open(scenario, pathname = direct()) {
  const context = await browser.newContext({
    viewport: { width: 360, height: 800 },
    extraHTTPHeaders: { "x-test-scenario": scenario },
  });
  const external = [],
    errors = [];
  await context.route("**/*", (route) => {
    if (new URL(route.request().url()).origin !== origin) {
      external.push(route.request().url());
      return route.abort();
    }
    return route.continue();
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.goto(origin + pathname);
  return { context, page, external, errors };
}
test("followup preparation requests candidates scoped to the selected material", async () => {
  const scenario = "material-request";
  const f = await open(scenario, `/practice/drill?mid=${material}`);
  try {
    await f.page
      .getByText("本次读取到 1 个可练习的小问题。", { exact: true })
      .waitFor();
    const reads = requests.filter(
      (entry) =>
        entry.scenario === scenario && entry.path.endsWith("/followups"),
    );
    assert.ok(reads.some((entry) => entry.material === material));
    assert.equal(posts(scenario, "grade").length, 0);
    assert.deepEqual(f.external, []);
  } finally {
    await f.context.close();
  }
});
test("followup preparation can advance past an empty candidate page and page its own saved history", async () => {
  const scenario = "paged-followup";
  const f = await open(scenario, `/practice/drill?mid=${material}`);
  try {
    await f.page
      .getByRole("button", { name: "读取更多追问", exact: true })
      .click();
    await f.page
      .getByText("本次读取到 1 个可练习的小问题。", { exact: true })
      .waitFor();
    const questions = f.page.getByText("选择已读取的小问题", { exact: true });
    if (!(await questions.evaluate((node) => node.closest("details").open)))
      await questions.click();
    await f.page
      .getByRole("button", { name: candidate.prompt, exact: true })
      .waitFor();
    const history = f.page.getByText("最近保存的追问", { exact: true });
    if (!(await history.evaluate((node) => node.closest("details").open)))
      await history.click();
    await f.page
      .getByRole("button", { name: "读取更多追问记录", exact: true })
      .click();
    await f.page.getByRole("button", { name: /追问 2 ·/ }).waitFor();
    assert.equal(
      await f.page.getByRole("button", { name: /追问 [12] ·/ }).count(),
      2,
    );
    assert.equal(posts(scenario, "grade").length, 0);
    assert.deepEqual(f.external, []);
  } finally {
    await f.context.close();
  }
});
test("an in-progress followup cannot switch questions from its lists and keeps its session", async () => {
  const scenario = "in-progress-lists";
  const f = await open(scenario, `/practice/drill?mid=${material}`);
  const { page } = f;
  try {
    await page
      .getByText("本次读取到 1 个可练习的小问题。", { exact: true })
      .waitFor();
    const listCandidate = page.getByRole("button", {
      name: parent.answers[1].grade.nextPrompt,
      exact: true,
    });
    const savedEntry = page.getByRole("button", { name: /追问 1 ·/ });
    await listCandidate.waitFor();
    await savedEntry.waitFor();
    assert.equal(await listCandidate.isEnabled(), true);
    assert.equal(await savedEntry.isEnabled(), true);
    await listCandidate.click();
    await page
      .getByRole("heading", { name: "当前小问题", exact: true })
      .waitFor();
    await page
      .getByRole("textbox", { name: "我的作答", exact: true })
      .fill("SYNTHETIC_IN_PROGRESS_ANSWER");
    await page.getByRole("button", { name: "提交并检查", exact: true }).click();
    await page
      .getByRole("button", { name: "查看上次批改状态", exact: true })
      .waitFor();
    await page
      .getByRole("button", { name: "返回追问准备", exact: true })
      .click();
    await page
      .getByRole("button", { name: "继续查看本轮追问", exact: true })
      .waitFor();
    // The round is still open, so both lists stay on the preparation page,
    // disabled, and carry the reason. Hiding them would not satisfy this.
    const choiceReason = "当前追问进行中，选择稍后继续或结束后可换题";
    assert.equal(await listCandidate.count(), 1);
    assert.equal(await savedEntry.count(), 1);
    assert.equal(await listCandidate.isVisible(), true);
    assert.equal(await savedEntry.isVisible(), true);
    assert.equal(await listCandidate.isDisabled(), true);
    assert.equal(await savedEntry.isDisabled(), true);
    assert.equal(await listCandidate.getAttribute("title"), choiceReason);
    assert.equal(await savedEntry.getAttribute("title"), choiceReason);
    assert.equal(
      await page.getByText(choiceReason, { exact: true }).first().isVisible(),
      true,
    );
    await deepShot(page, "followup-in-progress-lists-disabled");
    assert.equal(
      await page
        .getByRole("heading", { name: "当前小问题", exact: true })
        .count(),
      1,
    );
    // The submitted answer now lives in the round history as read-only text;
    // the prep-page box is for the next round, labelled 我的作答 and empty.
    await page
      .locator(".followup-round")
      .getByText("SYNTHETIC_IN_PROGRESS_ANSWER", { exact: true })
      .waitFor();
    assert.equal(
      await page
        .getByRole("textbox", { name: "我的作答", exact: true })
        .inputValue(),
      "",
    );
    assert.equal(posts(scenario, "open").length, 1);
    await page
      .getByRole("button", { name: "继续查看本轮追问", exact: true })
      .click();
    await page.locator('[data-followup-step="2"]').waitFor();
    assert.equal(posts(scenario, "open").length, 1);
    assert.equal(posts(scenario, "grade").length, 1);
    assert.deepEqual(f.errors, []);
    assert.deepEqual(f.external, []);
  } finally {
    await f.context.close();
  }
});
test("history stays reachable when the recent mixed history has no drill entry", async () => {
  const f = await open("history-entry-empty");
  try {
    const link = f.page.getByRole("link", {
      name: "查看全部追问记录",
      exact: true,
    });
    await link.waitFor();
    assert.equal(await link.getAttribute("href"), "/history?hmode=drill");
    assert.equal(posts("history-entry-empty", "grade").length, 0);
    assert.deepEqual(f.external, []);
  } finally {
    await f.context.close();
  }
});
test("an unreadable grade marker blocks a new check without deleting the original marker", async () => {
  const scenario = "corrupt-grade-marker",
    f = await open(scenario),
    { page } = f;
  try {
    const key = `learning:followup-grade:${owner}:${drillId}`;
    await page.evaluate((key) => sessionStorage.setItem(key, "{broken"), key);
    await start(page).click();
    await page
      .getByText(
        "本轮检查状态记录无法读取，作答仍保留。请先核对原操作，暂勿重新提交检查。",
        { exact: true },
      )
      .waitFor();
    await page
      .getByRole("textbox", { name: "我的作答", exact: true })
      .fill("SYNTHETIC_DRAFT");
    assert.equal(
      await page
        .getByRole("button", { name: "提交并检查", exact: true })
        .isDisabled(),
      true,
    );
    assert.equal(
      await page.evaluate((key) => sessionStorage.getItem(key), key),
      "{broken",
    );
    assert.equal(posts(scenario, "grade").length, 0);
  } finally {
    await f.context.close();
  }
});
test("a retained draft remains focusable and cannot be edited when the session becomes read-only", async () => {
  const scenario = "readonly-draft-copy",
    f = await open(scenario),
    { page } = f;
  try {
    await start(page).click();
    const input = page.getByRole("textbox", { name: "我的作答", exact: true });
    await input.fill("SYNTHETIC_COPYABLE_DRAFT");
    states.get(scenario).session.readOnly = true;
    await page.reload();
    await input.waitFor();
    assert.equal(await input.inputValue(), "SYNTHETIC_COPYABLE_DRAFT");
    assert.equal(await input.evaluate((element) => element.readOnly), true);
    await input.focus();
    assert.equal(
      await input.evaluate((element) => document.activeElement === element),
      true,
    );
    await page.keyboard.type("EXTRA");
    assert.equal(await input.inputValue(), "SYNTHETIC_COPYABLE_DRAFT");
    assert.equal(posts(scenario, "grade").length, 0);
  } finally {
    await f.context.close();
  }
});
test("a matching saved answer does not discard a local draft during recovery", async () => {
  const scenario = "same-text-local-draft",
    f = await open(scenario),
    { page } = f;
  try {
    await start(page).click();
    await page
      .getByRole("textbox", { name: "我的作答", exact: true })
      .fill("SYNTHETIC_MATCHING_DRAFT");
    states.get(scenario).session.answers.push({
      answerId: randomUUID(),
      questionId: "Q2",
      text: "SYNTHETIC_MATCHING_DRAFT",
      savedAt: date,
      grade: null,
    });
    await page.reload();
    const restored = page.getByRole("textbox", {
      name: "我的作答",
      exact: true,
    });
    await restored.waitFor();
    assert.equal(await restored.inputValue(), "SYNTHETIC_MATCHING_DRAFT");
    assert.equal(posts(scenario, "answer").length, 0);
    assert.equal(posts(scenario, "grade").length, 0);
  } finally {
    await f.context.close();
  }
});
test("today resumes a guided correction instead of treating the answered question as complete", async () => {
  const f = await open("today-guided-correction", "/cross-state");
  try {
    await f.page.getByRole("button", { name: "home", exact: true }).click();
    await f.page.getByRole("button", { name: /继续补答/ }).waitFor();
    const bookmark = f.page.locator(".today-continuation");
    await bookmark.getByText("错题追问", { exact: true }).waitFor();
    await bookmark.getByText("已批改 · 待补答", { exact: true }).waitFor();
    await f.page.getByRole("button", { name: /继续补答/ }).click();
    assert.deepEqual(await f.page.evaluate(() => window.__continued), {
      id: drillId,
      mode: "drill",
    });
    assert.equal(posts("today-guided-correction", "grade").length, 0);
    assert.deepEqual(f.external, []);
  } finally {
    await f.context.close();
  }
});
test("a passed guided report labels current points and excludes them from the needs-review filter", async () => {
  const f = await open("today-guided-correct", "/cross-state");
  try {
    await f.page.getByRole("button", { name: "home", exact: true }).click();
    await f.page.getByText("已批改完成", { exact: false }).first().waitFor();
    await f.page.evaluate((id) => window.__selectCrossSession(id), drillId);
    await f.page.getByRole("button", { name: "report", exact: true }).click();
    const report = f.page.getByRole("region", { name: "批改报告" });
    await report
      .getByRole("heading", { name: "当前小问题", exact: true })
      .waitFor();
    await report
      .getByText("Synthetic current point", { exact: true })
      .waitFor();
    assert.equal(
      await report.getByText(/以下为旧反馈保存的部分要点/).count(),
      0,
    );
    await report
      .getByRole("button", { name: "需复习或未完成", exact: true })
      .click();
    assert.equal(await report.locator("article.report-question").count(), 0);
    assert.equal(posts("today-guided-correct", "grade").length, 0);
  } finally {
    await f.context.close();
  }
});
test("a guided correction report resumes its own session without a new grade", async () => {
  const f = await open("today-guided-correction", "/cross-state");
  try {
    await f.page.getByRole("button", { name: "home", exact: true }).click();
    await f.page.getByRole("button", { name: /继续补答/ }).waitFor();
    await f.page.evaluate((id) => window.__selectCrossSession(id), drillId);
    await f.page.getByRole("button", { name: "report", exact: true }).click();
    await f.page
      .getByRole("button", { name: "继续补答当前追问", exact: true })
      .click();
    assert.deepEqual(await f.page.evaluate(() => window.__reportResume), {
      id: drillId,
      mode: "drill",
    });
    assert.equal(posts("today-guided-correction", "grade").length, 0);
  } finally {
    await f.context.close();
  }
});
const start = (page) =>
  page.getByRole("button", { name: "开始这题追问", exact: true });
test("an active followup conflict opens the pending record with GET-only status", async () => {
  const scenario = "open-conflict";
  const f = await open(scenario);
  const { page } = f;
  try {
    await start(page).click();
    await page
      .getByRole("heading", { name: "当前小问题", exact: true })
      .waitFor();
    await page.getByText("批改结果待确认", { exact: true }).waitFor();
    assert.equal(posts(scenario, "open").length, 1);
    assert.equal(posts(scenario, "grade").length, 0);
    assert.ok(
      requests.some(
        (entry) =>
          entry.scenario === scenario &&
          entry.method === "GET" &&
          entry.path.endsWith("/session") &&
          entry.id === drillId,
      ),
    );
    assert.deepEqual(f.errors, []);
  } finally {
    await f.context.close();
  }
});
for (const width of [375, 390, 1280])
  test(`cross-page state ${width}: a completed report and home agree with the retained editor without another submission`, async () => {
    const scenario = `cross-state-${width}`;
    const f = await open(scenario, "/cross-state");
    const { page } = f;
    try {
      await page.setViewportSize({ width, height: 844 });
      const editor = page.getByRole("region", { name: "回忆练习作答页" });
      await editor.locator('[data-learning-phase="uncertain"]').waitFor();
      await deepShot(page, `cross-state-before-${width}`);
      states.get(scenario).phase = "complete";
      const nav = page.getByRole("navigation", { name: "合成跨页导航" });
      await nav.getByRole("button", { name: "report", exact: true }).click();
      await page.locator('[data-report-phase="complete"]').waitFor();
      await nav.getByRole("button", { name: "records", exact: true }).click();
      await page
        .locator('.learning-history-status[data-status="graded"]')
        .waitFor();
      await nav.getByRole("button", { name: "home", exact: true }).click();
      await page.getByText("已批改完成", { exact: true }).waitFor();
      await nav.getByRole("button", { name: "editor", exact: true }).click();
      await editor.locator('[data-learning-phase="complete"]').waitFor();
      assert.equal(
        await editor.getByRole("textbox").first().inputValue(),
        parent.answers[0].text,
      );
      assert.equal(
        await editor
          .getByRole("link", { name: "查看批改报告", exact: true })
          .count(),
        1,
      );
      assert.equal(posts(scenario).length, 0);
      assert.deepEqual(f.errors, []);
      assert.deepEqual(f.external, []);
      await deepShot(page, `cross-state-after-${width}`);
      await page.reload();
      await editor.locator('[data-learning-phase="complete"]').waitFor();
      assert.equal(posts(scenario).length, 0);
    } finally {
      await f.context.close();
    }
  });
test("cross-page state: a late read of the previous round cannot replace an explicitly selected round", async () => {
  const scenario = "cross-state-switch",
    f = await open(scenario, "/cross-state"),
    { page } = f;
  try {
    const editor = page.getByRole("region", { name: "回忆练习作答页" }),
      nav = page.getByRole("navigation", { name: "合成跨页导航" });
    await editor.waitFor();
    await nav.getByRole("button", { name: "home", exact: true }).click();
    await page.locator('[data-learning-state="ready"]').waitFor();
    states.get(scenario).holdRead = true;
    await nav.getByRole("button", { name: "editor", exact: true }).click();
    await editor.getByText("正在更新本轮状态…", { exact: true }).waitFor();
    await page.evaluate((id) => window.__selectCrossSession(id), drillId);
    const input = editor.getByRole("textbox").first();
    await page.waitForFunction(
      () =>
        document.querySelector(".recall-answer-page textarea")?.value ===
        "OTHER_ROUND_CONFIRMED_ANSWER",
    );
    states.get(scenario).releaseRead();
    await page.waitForTimeout(100);
    assert.equal(await input.inputValue(), "OTHER_ROUND_CONFIRMED_ANSWER");
    assert.equal(
      await editor.getByText("正在更新本轮状态…", { exact: true }).count(),
      0,
    );
    assert.equal(posts(scenario).length, 0);
    assert.deepEqual(f.errors, []);
  } finally {
    states.get(scenario)?.releaseRead?.();
    await f.context.close();
  }
});
test("cross-page state: a failed return read preserves the original state and retries only GET", async () => {
  const scenario = "cross-state-retry",
    f = await open(scenario, "/cross-state"),
    { page } = f;
  try {
    const editor = page.getByRole("region", { name: "回忆练习作答页" }),
      nav = page.getByRole("navigation", { name: "合成跨页导航" });
    await editor.locator('[data-learning-phase="uncertain"]').waitFor();
    await nav.getByRole("button", { name: "home", exact: true }).click();
    await page
      .locator(".today-learning-status")
      .filter({ hasText: /^批改结果待确认$/u })
      .waitFor();
    states.get(scenario).failRead = true;
    await nav.getByRole("button", { name: "editor", exact: true }).click();
    await editor
      .getByRole("button", { name: "保存与恢复", exact: true })
      .click();
    const retry = page.getByRole("button", {
      name: "重新读取本轮状态",
      exact: true,
    });
    await retry.waitFor();
    assert.equal(
      await editor.locator('[data-learning-phase="uncertain"]').count(),
      1,
    );
    assert.equal(
      await editor.getByText("正在更新本轮状态…", { exact: true }).count(),
      0,
    );
    states.get(scenario).phase = "complete";
    states.get(scenario).failRead = false;
    await retry.click();
    await editor.locator('[data-learning-phase="complete"]').waitFor();
    assert.equal(posts(scenario).length, 0);
    assert.deepEqual(f.errors, []);
  } finally {
    await f.context.close();
  }
});
test("cross-page state: a late return read cannot replace a newer autosave or leave a pending indicator", async () => {
  const scenario = "cross-state-save",
    f = await open(scenario, "/cross-state"),
    { page } = f;
  try {
    const editor = page.getByRole("region", { name: "回忆练习作答页" }),
      nav = page.getByRole("navigation", { name: "合成跨页导航" });
    await editor.waitFor();
    await nav.getByRole("button", { name: "home", exact: true }).click();
    await page.locator('[data-learning-state="ready"]').waitFor();
    states.get(scenario).holdRead = true;
    await nav.getByRole("button", { name: "editor", exact: true }).click();
    await editor.getByText("正在更新本轮状态…", { exact: true }).waitFor();
    const input = editor.getByRole("textbox").first();
    await input.fill("NEWER_SYNTHETIC_SAVED_ANSWER");
    await input.blur();
    await editor
      .locator(".practice-save-feedback-message")
      .filter({ hasText: "作答已自动保存并确认" })
      .waitFor();
    assert.equal(
      await editor.getByText("正在更新本轮状态…", { exact: true }).count(),
      0,
    );
    states.get(scenario).releaseRead();
    await page.waitForTimeout(100);
    assert.equal(await input.inputValue(), "NEWER_SYNTHETIC_SAVED_ANSWER");
    assert.equal(posts(scenario, "answer").length, 1);
    assert.equal(posts(scenario, "grade").length, 0);
    assert.deepEqual(f.errors, []);
  } finally {
    states.get(scenario)?.releaseRead?.();
    await f.context.close();
  }
});
test("cross-page state: a stalled return read releases its waiting state after 15 seconds and allows a read-only retry", async () => {
  const scenario = "cross-state-timeout",
    f = await open(scenario, "/cross-state"),
    { page } = f;
  try {
    const editor = page.getByRole("region", { name: "回忆练习作答页" }),
      nav = page.getByRole("navigation", { name: "合成跨页导航" });
    await editor.locator('[data-learning-phase="uncertain"]').waitFor();
    await nav.getByRole("button", { name: "home", exact: true }).click();
    await page.locator('[data-learning-state="ready"]').waitFor();
    await page.clock.install();
    states.get(scenario).holdRead = true;
    await nav.getByRole("button", { name: "editor", exact: true }).click();
    await editor.getByText("正在更新本轮状态…", { exact: true }).waitFor();
    await page.clock.fastForward(15001);
    await editor
      .getByRole("button", { name: "保存与恢复", exact: true })
      .click();
    const retry = page.getByRole("button", {
      name: "重新读取本轮状态",
      exact: true,
    });
    await retry.waitFor();
    assert.equal(
      await editor.getByText("正在更新本轮状态…", { exact: true }).count(),
      0,
    );
    assert.equal(
      await editor.locator('[data-learning-phase="uncertain"]').count(),
      1,
    );
    states.get(scenario).holdRead = false;
    states.get(scenario).phase = "complete";
    states.get(scenario).releaseRead();
    await retry.click();
    await editor.locator('[data-learning-phase="complete"]').waitFor();
    assert.equal(posts(scenario).length, 0);
    assert.deepEqual(f.errors, []);
  } finally {
    states.get(scenario)?.releaseRead?.();
    await f.context.close();
  }
});
const posts = (scenario, route) =>
  states
    .get(scenario)
    ?.posts.filter((post) => !route || post.route === route) ?? [];
const contextPanel = (page) =>
  page.getByRole("region", { name: "追问来源与原反馈", exact: true });
async function deepShot(page, name) {
  if (!process.env.DEEP_FLOW_EVIDENCE_DIR) return;
  fs.mkdirSync(process.env.DEEP_FLOW_EVIDENCE_DIR, { recursive: true });
  await page.screenshot({
    path: path.join(process.env.DEEP_FLOW_EVIDENCE_DIR, name + ".png"),
    fullPage: true,
  });
}
test("empty recall entry gives a course action only after confirmed reads and stops its waiting animation", async () => {
  const f = await open("preparation", "/preparation");
  const { page } = f;
  try {
    await page.getByText("正在读取可练习的资料…", { exact: true }).waitFor();
    const indicator = page.locator(".recall-preparation-waiting");
    assert.equal(
      await indicator.evaluate(
        (element) => getComputedStyle(element).animationName,
      ),
      "recall-preparation-pulse",
    );
    await page.emulateMedia({ reducedMotion: "reduce" });
    assert.equal(
      await indicator.evaluate(
        (element) => getComputedStyle(element).animationName,
      ),
      "none",
    );
    const courses = page.getByRole("button", {
      name: "前往课程资料",
      exact: true,
    });
    assert.equal(await courses.count(), 0);
    await page.evaluate(() =>
      window.__setPreparation({ state: "failed", materialCount: 0 }),
    );
    await page
      .getByRole("region", { name: "回忆练习准备", exact: true })
      .waitFor({ state: "hidden" });
    assert.equal(
      await courses.count(),
      0,
      "a failed read must use the workspace retry, never claim an empty library",
    );
    await page.evaluate(() =>
      window.__setPreparation({ state: "ready", materialCount: 0 }),
    );
    await courses.waitFor();
    if (process.env.FOLLOWUP_EVIDENCE_DIR) {
      fs.mkdirSync(process.env.FOLLOWUP_EVIDENCE_DIR, { recursive: true });
      for (const width of [360, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        await page.screenshot({
          path: path.join(
            process.env.FOLLOWUP_EVIDENCE_DIR,
            `recall-empty-${width}.png`,
          ),
          fullPage: true,
        });
      }
    }
    await courses.click();
    assert.equal(new URL(page.url()).pathname, "/courses");
    assert.equal(await page.evaluate(() => window.__coursesOpened), true);
    assert.equal(await indicator.count(), 0);
    await page.evaluate(() =>
      window.__setPreparation({ state: "ready", materialCount: 1 }),
    );
    await page
      .getByRole("region", { name: "回忆练习准备", exact: true })
      .waitFor({ state: "hidden" });
    assert.equal(posts("preparation").length, 0);
    assert.deepEqual(f.errors, []);
    assert.deepEqual(f.external, []);
  } finally {
    await f.context.close();
  }
});
async function assertContext(page) {
  const panel = contextPanel(page);
  await panel.locator("details > summary").waitFor();
  const disclosure = panel.locator("details");
  if (
    (await disclosure.count()) &&
    (await disclosure.getAttribute("open")) === null
  )
    await disclosure.locator("summary").click();
  await panel.getByText("ORIGINAL_QUESTION_2", { exact: true }).waitFor();
  assert.equal(
    await panel.getByText("ORIGINAL_ANSWER_2", { exact: true }).isVisible(),
    true,
  );
  assert.equal(
    await panel.getByText("ORIGINAL_FEEDBACK_2", { exact: true }).isVisible(),
    true,
  );
  assert.equal(
    await panel.getByText("ORIGINAL_QUESTION_1", { exact: true }).count(),
    0,
  );
}
test("source labels and original content have readable typography at mobile and desktop widths", async () => {
  const f = await open("typography");
  try {
    const { page } = f;
    // Reuse the app's actual base font rule in this isolated React harness.
    const globals = fs.readFileSync(path.join(app, "app/globals.css"), "utf8");
    await page.addStyleTag({
      content:
        globals.match(/^:root \{[^}]+\}/m)[0] +
        globals.match(/^body \{[^}]+\}/m)[0],
    });
    const panel = contextPanel(page);
    // F1 keeps the source disclosure collapsed. Open it before measuring type.
    const sourceDetails = panel.locator("details");
    if ((await sourceDetails.getAttribute("open")) === null)
      await sourceDetails.locator("summary").click();
    await panel.locator("h5").first().waitFor();
    const originalAnswer = await panel.locator("h5 + p").nth(1).textContent();
    const evidence = process.env.FOLLOWUP_TYPOGRAPHY_EVIDENCE_DIR;
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      const fields = await panel.locator("h5").evaluateAll((labels) =>
        labels.map((label) => {
          const content = label.nextElementSibling;
          const labelStyle = getComputedStyle(label);
          const contentStyle = getComputedStyle(content);
          return {
            labelSize: parseFloat(labelStyle.fontSize),
            contentSize: parseFloat(contentStyle.fontSize),
            labelWeight: Number(labelStyle.fontWeight),
            contentWeight: Number(contentStyle.fontWeight),
            labelColor: labelStyle.color,
            contentColor: contentStyle.color,
            lineHeight: parseFloat(contentStyle.lineHeight),
            gap: parseFloat(labelStyle.marginBottom),
            sectionGap: parseFloat(labelStyle.marginTop),
            wraps: content.scrollWidth <= content.clientWidth,
          };
        }),
      );
      assert.equal(fields.length, 4);
      for (const field of fields) {
        assert.ok(field.contentSize >= 16);
        assert.ok(field.contentSize - field.labelSize >= 3);
        assert.ok(field.labelWeight >= 500 && field.labelWeight <= 600);
        assert.ok(field.contentWeight < field.labelWeight);
        assert.notEqual(field.labelColor, field.contentColor);
        assert.ok(field.lineHeight >= field.contentSize * 1.7);
        assert.ok(field.sectionGap > field.gap && field.gap > 0);
        assert.equal(field.wraps, true);
      }
      assert.equal(
        await panel.locator("h5 + p").nth(1).textContent(),
        originalAnswer,
      );
      assert.equal(
        await panel
          .locator("h5 + p")
          .nth(1)
          .evaluate((node) => getComputedStyle(node).whiteSpace),
        "pre-wrap",
      );
      assert.equal(await start(page).isEnabled(), true);
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      if (evidence) {
        fs.mkdirSync(evidence, { recursive: true });
        await page.screenshot({
          path: path.join(evidence, `followup-typography-${width}.png`),
          fullPage: true,
        });
      }
    }
    await panel.locator("summary").click();
    assert.equal(await panel.locator("h5").first().isVisible(), false);
    await panel.locator("summary").click();
    assert.equal(await panel.locator("h5").first().isVisible(), true);
    assert.equal(posts("typography").length, 0);
    assert.deepEqual(f.errors, []);
    assert.deepEqual(f.external, []);
  } finally {
    await f.context.close();
  }
});
test("focused practice isolates the workspace, preserves exit/reload drafts, and shows one saved status or a recoverable failure", async () => {
  const evidence = process.env.FOLLOWUP_TYPOGRAPHY_EVIDENCE_DIR;
  for (const failure of [false, true]) {
    const scenario = failure ? "presentation-failure" : "presentation-success";
    const f = await open(scenario);
    const { page } = f;
    const capture = async (state) => {
      if (!evidence) return;
      fs.mkdirSync(evidence, { recursive: true });
      for (const width of [390, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        await page.screenshot({
          path: path.join(evidence, `followup-${state}-${width}.png`),
          fullPage: true,
        });
        assert.ok(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        );
      }
    };
    try {
      const globals = fs.readFileSync(
        path.join(app, "app/globals.css"),
        "utf8",
      );
      await page.addStyleTag({
        content:
          globals.match(/^:root \{[^}]+\}/m)[0] +
          globals.match(/^body \{[^}]+\}/m)[0],
      });
      await start(page).waitFor();
      if (!failure) await capture("initial");
      await start(page).click();
      const input = page.getByRole("textbox", {
        name: "我的作答",
        exact: true,
      });
      await input.waitFor();
      assert.equal(
        await page.locator("body > .followup-focus-page").count(),
        1,
      );
      assert.equal(await page.locator("#root").isVisible(), false);
      assert.equal(
        await contextPanel(page).locator("details").getAttribute("open"),
        null,
      );
      assert.ok((await contextPanel(page).boundingBox()).height <= 80);
      await input.fill(
        "我会比较这一小时可以做的其他事情，说明学习时放弃了什么。\n这是合成测试作答。 ",
      );
      const answer = await input.inputValue();
      for (let tab = 0; tab < 4; tab++) {
        await page.keyboard.press("Tab");
        assert.ok(
          await page.evaluate(() =>
            document
              .querySelector(".followup-focus-page")
              .contains(document.activeElement),
          ),
        );
      }
      if (!failure) {
        const savedUrl = page.url();
        await page
          .getByRole("button", { name: "返回追问准备", exact: true })
          .click();
        assert.equal(await page.locator(".followup-focus-page").count(), 0);
        assert.equal(await page.locator("#root").isVisible(), true);
        assert.equal(posts(scenario, "answer").length, 0);
        await page.goto(savedUrl);
        await page.addStyleTag({
          content:
            globals.match(/^:root \{[^}]+\}/m)[0] +
            globals.match(/^body \{[^}]+\}/m)[0],
        });
        await input.waitFor();
        assert.equal(await input.inputValue(), answer);
        assert.equal(posts(scenario, "open").length, 1);
        assert.equal(posts(scenario, "grade").length, 0);
        await capture("answering");
      }
      await page
        .getByRole("button", { name: "提交并检查", exact: true })
        .click();
      if (failure) {
        await page
          .getByRole("button", { name: "确认上次保存结果", exact: true })
          .waitFor();
        assert.equal(await input.inputValue(), answer);
        assert.equal(
          await page
            .getByText("作答与反馈已保存，可从练习记录回看。", { exact: true })
            .count(),
          0,
        );
        assert.equal(
          await page
            .getByRole("button", { name: "返回追问准备", exact: true })
            .isEnabled(),
          true,
        );
        await page
          .getByRole("button", { name: "返回追问准备", exact: true })
          .click();
        assert.equal(
          await input.inputValue(),
          answer,
          "pausing an uncertain save retains the pending draft",
        );
        await page
          .getByRole("button", { name: "继续查看本轮追问", exact: true })
          .click();
        assert.equal(await input.inputValue(), answer);
        assert.equal(posts(scenario, "grade").length, 0);
        await capture("failure");
      } else {
        await page
          .getByText(
            "已经说明需要考虑放弃的选择。还需要进一步明确：机会成本对应其中价值最高的替代选择。",
            { exact: true },
          )
          .waitFor();
        assert.equal(await page.getByText(answer, { exact: true }).count(), 1);
        assert.equal(await page.locator(".followup-save-status").count(), 1);
        assert.equal(
          await page
            .getByText("作答与反馈已保存，可从练习记录回看。", { exact: true })
            .count(),
          1,
        );
        assert.equal(
          await page
            .getByText("服务端已确认保存本轮反馈。", { exact: true })
            .count(),
          0,
        );
        await capture("feedback");
        await page.reload();
        await page
          .getByRole("textbox", { name: "我的补充", exact: true })
          .waitFor();
        assert.equal(posts(scenario, "grade").length, 1);
      }
      assert.deepEqual(f.errors, []);
      assert.deepEqual(f.external, []);
    } finally {
      await f.context.close();
    }
  }
});
test("a draft cannot be abandoned when local storage is unavailable", async () => {
  const f = await open("storage-unavailable");
  try {
    await start(f.page).click();
    const input = f.page.getByRole("textbox", {
      name: "我的作答",
      exact: true,
    });
    await input.waitFor();
    await f.page.evaluate(() => {
      Storage.prototype.setItem = () => {
        throw new Error("synthetic storage unavailable");
      };
    });
    await input.fill("SYNTHETIC_UNSAVED_DRAFT");
    await f.page
      .getByText("当前输入待保存；请保存到云端后再关闭页面。", { exact: true })
      .waitFor();
    assert.equal(
      await f.page
        .getByRole("button", { name: "返回追问准备", exact: true })
        .isDisabled(),
      true,
    );
    assert.equal(await input.inputValue(), "SYNTHETIC_UNSAVED_DRAFT");
    assert.equal(posts("storage-unavailable", "answer").length, 0);
    assert.equal(posts("storage-unavailable", "grade").length, 0);
    assert.deepEqual(f.errors, []);
  } finally {
    await f.context.close();
  }
});
for (const width of [390, 1280])
  test(`history uses server-confirmed followups and rechecks old records at ${width}px`, async () => {
    const scenario = "entry-availability-" + width;
    const f = await open(scenario, "/history");
    const { page } = f;
    try {
      await page.setViewportSize({ width, height: 844 });
      const card = (name) =>
        page
          .locator(".learning-history-card")
          .filter({ has: page.getByRole("heading", { name, exact: true }) });
      await card("只标记不会")
        .getByRole("button", { name: "回看原题" })
        .waitFor();
      await card("回答错误")
        .getByRole("button", { name: "继续追问 · 2 题" })
        .waitFor();
      for (const name of ["只标记不会", "已通过追问", "只读记录"])
        assert.equal(
          await card(name)
            .getByRole("button", { name: /继续追问|核对追问资格/ })
            .count(),
          0,
        );
      assert.equal(
        requests.filter(
          (r) => r.scenario === scenario && r.path.endsWith("/followups"),
        ).length,
        0,
      );
      await card("旧记录")
        .getByRole("button", { name: "核对追问资格" })
        .click();
      await card("旧记录")
        .getByText(/本轮没有待追问的错题/)
        .waitFor();
      assert.equal(
        await card("旧记录")
          .getByRole("button", { name: /继续追问|核对追问资格/ })
          .count(),
        0,
      );
      assert.equal(posts(scenario).length, 0);
      await card("部分正确")
        .getByRole("button", { name: "继续追问 · 1 题" })
        .click();
      const start = page.getByRole("button", { name: "开始这题追问" });
      await start.waitFor();
      assert.equal(posts(scenario).length, 0);
      await start.click();
      await page
        .getByRole("textbox", { name: "我的作答", exact: true })
        .waitFor();
      assert.deepEqual(
        posts(scenario).map((item) => item.route),
        ["open"],
      );
      assert.deepEqual(posts(scenario)[0].body.basis, basis);
      assert.deepEqual(f.errors, []);
      assert.deepEqual(f.external, []);
    } finally {
      await f.context.close();
    }
  });

for (const action of ["resume", "start"])
  test(`recall picker counts actual selection before ${action}`, async () => {
    const scenario = "picker-" + action;
    const f = await open(scenario, "/picker");
    const { page } = f;
    try {
      const button = (name) => page.getByRole("button", { name, exact: true });
      await button("继续上次作答").waitFor();
      for (const [label, size] of [
        ["快速 3 题", 3],
        ["标准 5 题", 5],
        ["全部 8 题", 8],
        ["自选题目", 0],
      ]) {
        await button(label).click();
        assert.equal(
          await button(`开始作答 · ${size} 题`).isDisabled(),
          size === 0,
        );
      }
      await page.getByRole("checkbox", { name: /第 4 题/ }).check();
      await button("开始作答 · 1 题").waitFor();
      assert.equal(posts(scenario).length, 0);
      await button(
        action === "resume" ? "继续上次作答" : "开始作答 · 1 题",
      ).click();
      await page.waitForFunction(() => Boolean(window.__opened));
      if (action === "resume") {
        assert.equal(await page.evaluate(() => window.__opened), parentId);
        assert.equal(posts(scenario).length, 0);
        assert.equal(
          await page.getByRole("textbox", { name: "第 1 题作答" }).inputValue(),
          parent.answers[0].text,
        );
      } else {
        assert.deepEqual(
          posts(scenario).map((item) => item.route),
          ["open"],
        );
        assert.deepEqual(posts(scenario)[0].body.source.questionIds, ["Q4"]);
      }
      assert.deepEqual(f.errors, []);
    } finally {
      await f.context.close();
    }
  });
for (const entry of ["feedback", "history"])
  test(`${entry} individual feedback opens the exact answer in one click and resumes by drill psid`, async () => {
    const scenario = "entry-" + entry,
      f = await open(scenario, "/" + entry),
      { page } = f;
    try {
      if (entry === "history")
        await page
          .getByRole("button", { name: "查看批改报告", exact: true })
          .click();
      else
        await page
          .getByRole("link", { name: "查看批改报告", exact: true })
          .click();
      await page
        .getByRole("button", { name: "练这道错题", exact: true })
        .click();
      await page
        .getByRole("textbox", { name: "我的作答", exact: true })
        .waitFor();
      await assertContext(page);
      assert.deepEqual(
        posts(scenario).map((x) => x.route),
        ["open"],
      );
      assert.ok(!page.url().includes("ORIGINAL_"));
      await page
        .getByRole("heading", { name: "当前小问题", exact: true })
        .waitFor();
      assert.equal(new URL(page.url()).searchParams.get("psid"), drillId);
      assert.equal(new URL(page.url()).pathname, "/practice/drill");
      assert.equal(posts(scenario, "open").length, 1);
      await page.reload();
      await page
        .getByRole("heading", { name: "当前小问题", exact: true })
        .waitFor();
      await assertContext(page);
      assert.equal(posts(scenario, "open").length, 1);
      assert.equal(posts(scenario, "grade").length, 0);
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      assert.deepEqual(f.errors, []);
      assert.deepEqual(f.external, []);
    } finally {
      await f.context.close();
    }
  });
test("active followup can return directly to its report while preserving a local draft", async () => {
  const scenario = "direct-return-draft",
    f = await open(scenario);
  const { page } = f;
  try {
    await start(page).click();
    const input = page.getByRole("textbox", { name: "我的作答", exact: true });
    await input.fill("SYNTHETIC_DIRECT_RETURN_DRAFT");
    await page
      .getByText("草稿仅在此标签页临时保留，最长 24 小时，请及时保存。", {
        exact: true,
      })
      .waitFor();
    const exit = page
      .locator(".followup-focus-header")
      .getByRole("button", { name: "返回批改报告", exact: true });
    assert.equal(await exit.isEnabled(), true);
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    await exit.click();
    await page
      .getByRole("heading", { name: "批改报告", exact: true })
      .waitFor();
    assert.equal(posts(scenario, "answer").length, 0);
    assert.equal(posts(scenario, "grade").length, 0);
    assert.ok(
      await page.evaluate(() =>
        Object.values(sessionStorage).some((value) =>
          value.includes("SYNTHETIC_DIRECT_RETURN_DRAFT"),
        ),
      ),
    );
    assert.deepEqual(f.errors, []);
  } finally {
    await f.context.close();
  }
});
test("followup help and finish are visible and describe the submitted text", async () => {
  // Own scenario: the focused-practice test now finishes presentation-success.
  const scenario = "presentation-help",
    f = await open(scenario);
  const { page } = f;
  try {
    await start(page).click();
    await page
      .getByRole("textbox", { name: "我的作答", exact: true })
      .waitFor();
    assert.equal(
      await page.getByText("错题追问 · 自己作答", { exact: true }).count(),
      1,
    );
    assert.equal(
      await page.getByText("错题追问 · 独立作答", { exact: true }).count(),
      0,
    );
    const help = page.getByRole("button", {
      name: "暂时不会",
      exact: true,
    });
    assert.equal(await help.isVisible(), true);
    assert.equal(
      await page
        .getByRole("button", { name: "稍后继续", exact: true })
        .isVisible(),
      true,
    );
    assert.equal(
      await page
        .getByRole("button", { name: "保存并提前结束", exact: true })
        .count(),
      0,
    );
    await page.getByText("其他操作", { exact: true }).click();
    await page
      .getByRole("button", { name: "保存并提前结束", exact: true })
      .waitFor();
    await page
      .getByText("本次检查计 1 题，提交时会核对今日批改额度。", { exact: true })
      .waitFor();
    assert.equal(posts(scenario, "answer").length, 0);
    assert.equal(posts(scenario, "grade").length, 0);
    await help.click();
    await page
      .getByText("已记录暂时不会，可以继续作答。", { exact: true })
      .waitFor();
    assert.equal(posts(scenario, "answer").length, 1);
    assert.equal(posts(scenario, "answer")[0].body.answer, "");
    assert.equal(posts(scenario, "answer")[0].body.answerKind, "dont_know");
    assert.equal(posts(scenario, "grade").length, 0);
    assert.deepEqual(f.errors, []);
  } finally {
    await f.context.close();
  }
});
test("guided unknown preserves saved draft and checks only the restored text", async () => {
  const scenario = "automatic-unknown-draft",
    f = await open(scenario);
  try {
    await start(f.page).click();
    await f.page
      .getByRole("textbox", { name: "我的作答", exact: true })
      .fill("SAVED_GUIDED_DRAFT");
    await f.page.getByText("其他操作", { exact: true }).click();
    await f.page.getByRole("button", { name: "保存草稿", exact: true }).click();
    await f.page
      .getByText("草稿已同步到云端，可继续编辑。未提交检查，不计作答轮次。", {
        exact: true,
      })
      .waitFor();
    await f.page.getByRole("button", { name: "暂时不会", exact: true }).click();
    await f.page
      .getByText("草稿已保留，已记录暂时不会。可恢复草稿继续作答。", {
        exact: true,
      })
      .waitFor();
    assert.equal(
      await f.page
        .getByRole("button", { name: "提交并检查", exact: true })
        .isDisabled(),
      true,
    );
    assert.equal(posts(scenario, "grade").length, 0);
    assert.deepEqual(
      states.get(scenario).session.answers.map((answer) => answer.text),
      [""],
    );
    assert.equal(
      states.get(scenario).session.guidedDraft.text,
      "SAVED_GUIDED_DRAFT",
    );
    const help = f.page.getByRole("region", { name: "暂时不会时的帮助" });
    await help.getByText("给我一个提示", { exact: true }).click();
    await help.getByText("ORIGINAL_FEEDBACK_2", { exact: true }).waitFor();
    await help
      .getByRole("button", { name: "看原文 · 第 1 页", exact: true })
      .click();
    await f.page.getByRole("dialog", { name: "查看题目来源" }).waitFor();
    await f.page.getByRole("button", { name: "关闭并返回题目" }).click();
    assert.equal(
      await help.getByRole("button", { name: "稍后再试" }).isVisible(),
      true,
    );
    assert.equal(posts(scenario, "grade").length, 0);
    await f.page
      .getByRole("button", { name: "恢复之前的草稿", exact: true })
      .click();
    assert.equal(
      await f.page
        .getByRole("textbox", { name: "我的作答", exact: true })
        .inputValue(),
      "SAVED_GUIDED_DRAFT",
    );
    await f.page
      .getByRole("button", { name: "提交并检查", exact: true })
      .click();
    await f.page
      .getByText("SYNTHETIC_FEEDBACK_CONFIRMED", { exact: true })
      .waitFor();
    assert.equal(posts(scenario, "grade").length, 1);
    assert.equal(
      states.get(scenario).session.answers.at(-1).text,
      "SAVED_GUIDED_DRAFT",
    );
    assert.deepEqual(states.get(scenario).session.job.answerIds, [
      states.get(scenario).session.answers.at(-1).answerId,
    ]);
  } finally {
    await f.context.close();
  }
});
test("guided unknown saves an unsaved draft before marking unknown", async () => {
  // Own scenario so the previous unknown-draft test cannot leave a resumed round.
  const scenario = "automatic-unknown-unsaved",
    f = await open(scenario);
  try {
    await start(f.page).click();
    await f.page
      .getByRole("textbox", { name: "我的作答", exact: true })
      .fill("UNSAVED_GUIDED_DRAFT");
    assert.equal(
      await f.page
        .getByRole("button", { name: "暂时不会", exact: true })
        .isDisabled(),
      false,
    );
    await f.page.getByRole("button", { name: "暂时不会", exact: true }).click();
    await f.page
      .getByText("草稿已保留，已记录暂时不会。可恢复草稿继续作答。", {
        exact: true,
      })
      .waitFor();
    assert.equal(posts(scenario, "answer").length, 2);
    assert.equal(
      posts(scenario, "answer")[0].body.answer,
      "UNSAVED_GUIDED_DRAFT",
    );
    assert.equal(posts(scenario, "answer")[0].body.draft, true);
    assert.equal(posts(scenario, "answer")[1].body.answer, "");
    assert.equal(posts(scenario, "answer")[1].body.answerKind, "dont_know");
    assert.equal(posts(scenario, "grade").length, 0);
    assert.deepEqual(
      states.get(scenario).session.answers.map((answer) => answer.text),
      [""],
    );
    assert.equal(
      states.get(scenario).session.guidedDraft.text,
      "UNSAVED_GUIDED_DRAFT",
    );
    await f.page
      .getByRole("button", { name: "恢复之前的草稿", exact: true })
      .click();
    assert.equal(
      await f.page
        .getByRole("textbox", { name: "我的作答", exact: true })
        .inputValue(),
      "UNSAVED_GUIDED_DRAFT",
    );
    assert.deepEqual(f.errors, []);
  } finally {
    await f.context.close();
  }
});

test("visible finish saves the draft and ends without checking", async () => {
  const scenario = "visible-finish",
    f = await open(scenario);
  const { page } = f;
  try {
    await start(page).click();
    await page
      .getByRole("textbox", { name: "我的作答", exact: true })
      .fill("SYNTHETIC_FINISH_DRAFT");
    await page.getByText("其他操作", { exact: true }).click();
    await page
      .getByRole("button", { name: "保存并提前结束", exact: true })
      .click();
    await page
      .getByText("已结束，仍在练习记录中，可以重新打开。", { exact: true })
      .waitFor();
    assert.deepEqual(
      posts(scenario).map((post) => post.route),
      ["open", "answer", "end"],
    );
    assert.equal(await page.getByRole("textbox").count(), 0);
    await page
      .getByRole("button", { name: "重新打开练习", exact: true })
      .click();
    await page.getByRole("textbox", { name: "我的作答" }).waitFor();
    assert.equal(posts(scenario, "answer").length, 1);
    assert.equal(states.get(scenario).session.answers.length, 0);
    assert.equal(
      states.get(scenario).session.guidedDraft.text,
      "SYNTHETIC_FINISH_DRAFT",
    );
    assert.equal(
      await page.getByRole("textbox", { name: "我的作答" }).inputValue(),
      "SYNTHETIC_FINISH_DRAFT",
    );
    assert.equal(
      posts(scenario, "answer")[0].body.answer,
      "SYNTHETIC_FINISH_DRAFT",
    );
    assert.equal(posts(scenario, "grade").length, 0);
    assert.deepEqual(f.errors, []);
  } finally {
    await f.context.close();
  }
});
test("a stalled followup-context GET times out with a reason and retry, without opening or grading", async () => {
  const scenario = "context-stalled";
  const f = await open(scenario);
  try {
    await f.page.getByText("正在读取原题…", { exact: true }).waitFor();
    await f.page
      .getByText(
        "原作答读取超时，尚不能确认这道题的追问。这次只读没有调用检查模型，未创建或改开其他题。",
        {
          exact: true,
        },
      )
      .waitFor({ timeout: 15000 });
    assert.equal(
      await f.page.getByText("正在读取原题…", { exact: true }).count(),
      0,
    );
    await f.page
      .getByRole("button", { name: "重新读取原题与反馈", exact: true })
      .click();
    await assertContext(f.page);
    assert.equal(await start(f.page).isEnabled(), true);
    assert.equal(posts(scenario).length, 0);
    assert.deepEqual(f.errors, []);
  } finally {
    await f.context.close();
  }
});
test("valid deep link and refresh only GET context; missing/readonly/foreign references never fall back to list candidate", async () => {
  for (const scenario of ["deep", "missing", "readonly", "foreign"]) {
    const f = await open(
      scenario,
      scenario === "missing" ? direct(randomUUID()) : direct(),
    );
    try {
      if (scenario === "deep") {
        await assertContext(f.page);
        await f.page.reload();
        await assertContext(f.page);
        assert.equal(await start(f.page).isEnabled(), true);
      } else if (scenario === "readonly") {
        await assertContext(f.page);
        await f.page
          .getByText("这条反馈当前没有可用的可靠小问题。", { exact: false })
          .waitFor();
      } else
        await f.page
          .getByText(
            scenario === "missing"
              ? "指定原作答或反馈当前不可用"
              : "原作答读取失败",
            { exact: false },
          )
          .waitFor();
      if (scenario !== "deep") assert.equal(await start(f.page).count(), 0);
      assert.equal(
        await f.page
          .getByRole("button", { name: "开始一个小问题", exact: true })
          .count(),
        0,
      );
      assert.equal(posts(scenario).length, 0);
      assert.deepEqual(f.errors, []);
    } finally {
      await f.context.close();
    }
  }
});
test("partial/invalid deep links retain only a safe marker and cannot select another question", async () => {
  for (const [scenario, pathname] of [
    ["partial", `/practice/drill?pbsid=${parentId}`],
    ["invalid", `/practice/drill?pbsid=${parentId}&pbaid=BAD_PRIVATE_VALUE`],
    ["marker", "/practice/drill?pbinvalid=true"],
  ]) {
    const f = await open(scenario, pathname);
    try {
      await f.page.getByText("追问链接无效", { exact: false }).waitFor();
      assert.equal(new URL(f.page.url()).searchParams.get("pbinvalid"), "true");
      assert.ok(!f.page.url().includes("BAD_PRIVATE_VALUE"));
      await f.page.reload();
      await f.page.getByText("追问链接无效", { exact: false }).waitFor();
      assert.equal(
        await f.page
          .getByRole("button", { name: "开始一个小问题", exact: true })
          .count(),
        0,
      );
      assert.equal(await start(f.page).count(), 0);
      assert.equal(posts(scenario).length, 0);
    } finally {
      await f.context.close();
    }
  }
});
test("server rejects stale specific feedback without opening an unrelated candidate", async () => {
  const f = await open("stale");
  try {
    await assertContext(f.page);
    await start(f.page).click();
    await f.page
      .getByText("这道题的追问当前不可用", { exact: false })
      .waitFor();
    await assertContext(f.page);
    assert.equal(posts("stale", "open").length, 1);
    assert.equal(
      await f.page
        .getByRole("heading", { name: "当前小问题", exact: true })
        .count(),
      0,
    );
  } finally {
    await f.context.close();
  }
});
for (const scenario of ["open-lost", "readback-lost"])
  test(`${scenario} retains exact operation recovery and writes psid only after confirmed session`, async () => {
    const f = await open(scenario);
    try {
      await assertContext(f.page);
      await start(f.page).click();
      await f.page
        .getByRole("button", { name: "确认上次操作结果", exact: true })
        .waitFor();
      assert.equal(new URL(f.page.url()).searchParams.has("psid"), false);
      await f.page
        .getByRole("button", { name: "确认上次操作结果", exact: true })
        .click();
      await f.page
        .getByRole("heading", { name: "当前小问题", exact: true })
        .waitFor();
      assert.equal(new URL(f.page.url()).searchParams.get("psid"), drillId);
      const sent = posts(scenario, "open");
      assert.equal(sent.length, scenario === "open-lost" ? 2 : 1);
      if (sent.length === 2) assert.deepEqual(sent[0].body, sent[1].body);
      assert.equal(posts(scenario, "grade").length, 0);
    } finally {
      await f.context.close();
    }
  });
test("a GET-confirmed preparation not_sent preserves the saved answer and unlocks editing without resending", async () => {
  const f = await open("unsent-preparation");
  try {
    await assertContext(f.page);
    await start(f.page).click();
    const input = f.page.getByRole("textbox", {
      name: "我的作答",
      exact: true,
    });
    await input.fill("SYNTHETIC_SAVED_BEFORE_REJECTION");
    await f.page
      .getByRole("button", { name: "提交并检查", exact: true })
      .click();
    await f.page
      .getByText("作答已保留，请查询本次结果，核对发送状态和额度。", {
        exact: true,
      })
      .waitFor();
    assert.equal(posts("unsent-preparation", "grade").length, 1);
    assert.equal(
      states.get("unsent-preparation").session.answers.at(-1).text,
      "SYNTHETIC_SAVED_BEFORE_REJECTION",
    );
    assert.ok(states.get("unsent-preparation").sessionReads >= 1);
    assert.equal(
      await f.page.getByRole("button", { name: "重新提交" }).count(),
      0,
    );
    await f.page
      .getByRole("button", { name: "查询本次结果", exact: true })
      .click();
    await f.page.getByText("确认未送达", { exact: true }).waitFor();
    assert.equal(
      await f.page.getByRole("button", { name: "重新提交" }).isEnabled(),
      true,
    );
    const correction = f.page.getByRole("textbox", {
      name: "我的作答",
      exact: true,
    });
    assert.equal(await correction.isEnabled(), true);
    await correction.fill("SYNTHETIC_EXPLICIT_NEW_DRAFT");
    assert.equal(
      await f.page
        .getByRole("button", { name: "提交新回答", exact: true })
        .isEnabled(),
      true,
    );
    assert.equal(posts("unsent-preparation", "grade").length, 1);
    assert.deepEqual(f.errors, []);
    assert.deepEqual(f.external, []);
  } finally {
    await f.context.close();
  }
});

test("active dirty/pending/UNKNOWN followup preserves its answer when another feedback is selected", async () => {
  const f = await open("protected");
  const { page } = f;
  try {
    await assertContext(page);
    await start(page).click();
    await page
      .getByRole("heading", { name: "当前小问题", exact: true })
      .waitFor();
    await page
      .getByRole("textbox", { name: "我的作答", exact: true })
      .fill("PRIVATE_CURRENT_DRAFT");
    await page.evaluate((target) => window.__target(target), {
      sessionId: parentId,
      answerId: answers[0],
    });
    await page.getByText("当前还有另一道追问", { exact: false }).waitFor();
    assert.equal(
      await page
        .getByRole("textbox", { name: "我的作答", exact: true })
        .inputValue(),
      "PRIVATE_CURRENT_DRAFT",
    );
    assert.equal(posts("protected", "open").length, 1);
    await page.getByRole("button", { name: "提交并检查", exact: true }).click();
    await page
      .getByRole("button", { name: "查看上次批改状态", exact: true })
      .waitFor();
    await page
      .getByRole("button", { name: "查看上次批改状态", exact: true })
      .click();
    await page.getByText("批改结果待确认", { exact: true }).waitFor();
    assert.equal(posts("protected", "grade").length, 1);
    assert.equal(posts("protected", "open").length, 1);
    assert.equal(await start(page).count(), 0);
    assert.deepEqual(f.errors, []);
  } finally {
    await f.context.close();
  }
});

test("an uncertain followup can release full-screen navigation while retaining its pending operation and answer", async () => {
  const scenario = "uncertain-exit";
  const f = await open(scenario);
  const { page } = f;
  try {
    await start(page).click();
    await page
      .getByRole("textbox", { name: "我的作答", exact: true })
      .fill("SYNTHETIC_UNCERTAIN_SAVED_ANSWER");
    await page.getByRole("button", { name: "提交并检查", exact: true }).click();
    const reconcile = page.getByRole("button", {
      name: "查看上次批改状态",
      exact: true,
    });
    await reconcile.waitFor();
    const back = page.getByRole("button", {
      name: "返回追问准备",
      exact: true,
    });
    assert.equal(
      await back.isEnabled(),
      true,
      "a saved uncertain check must not trap the user in full-screen practice",
    );
    await back.click();
    assert.equal(await page.locator("#root").isVisible(), true);
    assert.equal(
      await page.evaluate(() => window.__protected),
      true,
      "the pending operation still protects document exits",
    );
    await deepShot(page, "uncertain-followup-navigation-released");
    await page
      .getByRole("button", { name: "查看其他学习任务", exact: true })
      .click();
    await page.evaluate(() => window.__showFollowup());
    await reconcile.waitFor();
    await reconcile.click();
    await page.getByText("批改结果待确认", { exact: true }).waitFor();
    await page
      .getByText("SYNTHETIC_UNCERTAIN_SAVED_ANSWER", { exact: true })
      .waitFor();
    assert.equal(posts(scenario, "open").length, 1);
    assert.equal(posts(scenario, "answer").length, 1);
    assert.equal(
      posts(scenario, "grade").length,
      1,
      "leaving and read-only recovery cannot resubmit a paid check",
    );
    assert.deepEqual(f.errors, []);
    assert.deepEqual(f.external, []);
  } finally {
    await f.context.close();
  }
});

test("a report refresh does not move the reader back to the initially selected answer", async () => {
  const f = await open(
    "report-scroll",
    `/practice/reports/${parentId}?raid=${answers[0]}`,
  );
  const { page } = f;
  try {
    await page.getByText("REPORT_REFRESH_1", { exact: true }).waitFor();
    await page
      .getByRole("button", { name: "练这道错题", exact: true })
      .waitFor();
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );
    });
    await page.locator(".report-question").last().scrollIntoViewIfNeeded();
    const position = await page.evaluate(() => scrollY);
    assert.ok(position > 50);
    await deepShot(page, "selected-report-reading-position");
    await page.evaluate(() => {
      const original = Element.prototype.scrollIntoView;
      window.__reportScrollTargets = [];
      Element.prototype.scrollIntoView = function (...args) {
        if (this.classList.contains("report-question"))
          window.__reportScrollTargets.push(this.id);
        return original.apply(this, args);
      };
    });
    await page.evaluate(() => window.__refreshReport());
    await page.getByText("REPORT_REFRESH_2", { exact: true }).waitFor();
    const after = await page.evaluate(() => scrollY);
    assert.ok(
      Math.abs(after - position) < 20,
      "background confirmation must preserve the user's reading position",
    );
    console.log(
      "REPORT_BACKGROUND_POSITION " +
        JSON.stringify({ before: position, after }),
    );
    await deepShot(page, "selected-report-after-background-refresh");
    assert.deepEqual(
      await page.evaluate(() => window.__reportScrollTargets),
      [],
    );
    await page.evaluate((id) => window.__selectReportAnswer(id), answers[1]);
    await page
      .locator(`.report-question[data-selected-answer="${answers[1]}"]`)
      .waitFor();
    assert.deepEqual(
      await page.evaluate(() => window.__reportScrollTargets),
      ["report-question-1"],
      "a newly selected answer still receives its initial position",
    );
    await page.evaluate((id) => {
      window.__selectReportAnswer(id);
      history.replaceState(
        { workbenchTaskFocusId: "synthetic" },
        "",
        location.href,
      );
    }, answers[0]);
    await page
      .locator(`.report-question[data-selected-answer="${answers[0]}"]`)
      .waitFor();
    assert.deepEqual(
      await page.evaluate(() => window.__reportScrollTargets),
      ["report-question-1"],
      "task return restoration keeps its scroll ownership",
    );
    assert.deepEqual(f.errors, []);
    assert.deepEqual(f.external, []);
  } finally {
    await f.context.close();
  }
});

test("a stalled followup qualification read keeps the report available and exposes a retry without restarting practice", async () => {
  const scenario = "report-followup-stalled";
  const f = await open(scenario, `/practice/reports/${parentId}`);
  const { page } = f;
  try {
    await page.getByText("ORIGINAL_FEEDBACK_2", { exact: true }).waitFor();
    await page.getByText("正在核对可用错题追问…", { exact: true }).waitFor();
    const waitingSince = performance.now();
    const retry = page.getByRole("button", {
      name: "重新核对错题追问资格",
      exact: true,
    });
    await retry.waitFor({ timeout: 20000 });
    console.log(
      "REPORT_FOLLOWUP_TIMEOUT_MS " +
        Math.round(performance.now() - waitingSince),
    );
    await deepShot(page, "report-followup-qualification-timeout");
    assert.equal(
      await page.getByText("正在核对可用错题追问…", { exact: true }).count(),
      0,
    );
    await page.getByText("ORIGINAL_FEEDBACK_2", { exact: true }).waitFor();
    const state = states.get(scenario);
    state.followupReleased = true;
    state.releaseFollowups?.();
    await retry.click();
    const begin = page.getByRole("button", {
      name: "练这道错题 · 第 2 题",
      exact: true,
    });
    await begin.waitFor();
    assert.equal(
      posts(scenario).length,
      0,
      "qualification recovery only reads saved data",
    );
    await begin.click();
    await page
      .getByRole("textbox", { name: "我的作答", exact: true })
      .waitFor();
    await assertContext(page);
    assert.deepEqual(
      posts(scenario).map((x) => x.route),
      ["open"],
    );
    assert.deepEqual(f.errors, []);
    assert.deepEqual(f.external, []);
  } finally {
    const state = states.get(scenario);
    if (state) {
      state.followupReleased = true;
      state.releaseFollowups?.();
    }
    await f.context.close();
  }
});

test("ordinary next-question opening also records drill psid and resumes without a second open", async () => {
  const f = await open("ordinary", "/practice/drill");
  try {
    const startNext = f.page.getByRole("button", {
      name: "开始一个小问题",
      exact: true,
    });
    await startNext.waitFor();
    const summary = f.page.locator("p.followup-caption", {
      hasText: "下一问：",
    });
    await summary.waitFor();
    assert.match(
      (await summary.innerText()).replace(/\s+/g, " ").trim(),
      /^下一问：\s*Which condition for …$/,
    );
    await startNext.click();
    await f.page
      .getByRole("heading", { name: "当前小问题", exact: true })
      .waitFor();
    assert.equal(new URL(f.page.url()).searchParams.get("psid"), drillId);
    await f.page.reload();
    await f.page
      .getByRole("heading", { name: "当前小问题", exact: true })
      .waitFor();
    await assertContext(f.page);
    assert.equal(posts("ordinary", "open").length, 1);
    assert.equal(posts("ordinary", "grade").length, 0);
    assert.deepEqual(f.errors, []);
  } finally {
    await f.context.close();
  }
});

test("only the next question from this report is offered and a failed open retains completed feedback", async () => {
  const scenario = "round-with-more";
  const f = await open(scenario, `/practice/drill?psid=${drillId}`);
  const { page } = f;
  try {
    await page
      .getByText("本次错题追问已通过 1/2 题", { exact: true })
      .waitFor();
    assert.equal(posts(scenario, "open").length, 0);
    await page
      .getByRole("button", { name: /下一题 · Another question in this report/ })
      .click();
    await page.getByRole("alert").first().waitFor();
    assert.equal(posts(scenario, "open").length, 1);
    assert.equal(posts(scenario, "grade").length, 0);
    assert.equal(new URL(page.url()).searchParams.get("psid"), drillId);
    assert.equal(
      await page.getByText("Done", { exact: true }).isVisible(),
      true,
    );
    assert.deepEqual(f.errors, []);
  } finally {
    await f.context.close();
  }
});

test("one report question stays in its round, saves editable drafts, checks only confirmed supplements and returns to the exact answer", async () => {
  const scenario = "automatic-round";
  const f = await open(scenario, `/practice/reports/${parentId}`);
  const { page } = f;
  const button = (name) => page.getByRole("button", { name, exact: true });
  const input = (name) => page.getByRole("textbox", { name, exact: true });
  try {
    await button("练这道错题 · 第 2 题").click();
    // Entering directly from the report opens exactly this question.
    await input("我的作答").fill("在叶绿体的基质中。");
    await page.getByText("其他操作", { exact: true }).click();
    await button("保存草稿").click();
    await page
      .getByText("草稿已同步到云端，可继续编辑。未提交检查，不计作答轮次。", {
        exact: true,
      })
      .waitFor();
    const state = states.get(scenario);
    assert.equal(state.session.answers.length, 0);
    assert.equal(await page.locator(".followup-round").count(), 0);
    assert.equal(await input("我的作答").inputValue(), "在叶绿体的基质中。");
    await page.reload();
    await input("我的作答").waitFor();
    assert.equal(await input("我的作答").inputValue(), "在叶绿体的基质中。");
    await input("我的作答").fill("在叶绿体基质中。");
    await button("提交并检查").click();
    await page.getByText("发生部位正确", { exact: true }).waitFor();
    await page.getByText("还需要说明用途", { exact: true }).waitFor();
    assert.equal(state.session.answers.length, 1);
    const base = state.session.answers[0];
    assert.equal(base.text, "在叶绿体基质中。");
    const check = button("检查补充");
    const confirm = page.getByRole("checkbox", {
      name: "两部分没有矛盾，可以一起检查",
    });
    await input("我的补充").fill("其实在类囊体。");
    assert.equal(await check.isEnabled(), true);
    assert.equal(posts(scenario, "grade").length, 1);
    assert.equal(await confirm.count(), 0);
    await page.getByText(/提交补充即确认与原答没有矛盾/).waitFor();
    await button("改为完整重答").click();
    assert.equal(await input("我的完整重答").inputValue(), "其实在类囊体。");
    await button("改成补充原答").click();
    const add = "消耗 ATP 和 NADPH，将二氧化碳转化成糖。";
    await input("我的补充").fill(add);
    await input("我的补充").fill(add + " ");
    assert.equal(await confirm.count(), 0);
    await page.getByText("其他操作", { exact: true }).click();
    await button("保存草稿").click();
    await page
      .getByText("草稿已同步到云端，可继续编辑。未提交检查，不计作答轮次。", {
        exact: true,
      })
      .waitFor();
    await page.reload();
    await input("我的补充").waitFor();
    assert.equal(await input("我的补充").inputValue(), add + " ");
    assert.equal(await check.isEnabled(), true);
    assert.equal(state.session.answers.length, 1);
    await check.click();
    await page.getByText("本次错题追问 1/1 已完成", { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: /下一题/ }).count(), 0);
    assert.equal(await button("返回原题").isVisible(), true);
    const cross = page.getByRole("button", {
      name: /继续练习 · 经济学 · Seminar 2/,
    });
    assert.equal(posts(scenario, "open").length, 1);
    assert.equal(posts(scenario, "grade").length, 2);
    assert.equal(
      posts(scenario, "grade")[1].body.confirmedBaseAnswerId,
      base.answerId,
    );
    assert.deepEqual(
      state.session.answers.map((a) => a.text),
      [base.text, add + " "],
    );
    assert.deepEqual(
      state.session.answers.map((a) => a.condition),
      ["hinted", "hinted"],
    );
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await cross.scrollIntoViewIfNeeded();
    await cross.click();
    await page.getByRole("alert").first().waitFor();
    assert.equal(posts(scenario, "open").length, 2);
    assert.equal(posts(scenario, "open")[1].body.basis.sessionId, otherParent);
    await page.getByText("本次错题追问 1/1 已完成", { exact: true }).waitFor();
    assert.equal(posts(scenario, "grade").length, 2);
    await button("返回原题").click();
    await page
      .getByText("首次未答对 · 错题追问已通过（有提示）", { exact: true })
      .waitFor();
    await page
      .getByRole("region", { name: "批改报告" })
      .getByText("ORIGINAL_FEEDBACK_2", { exact: true })
      .waitFor();
    assert.equal(new URL(page.url()).searchParams.get("raid"), basis.answerId);
    assert.equal(await button("练这道错题 · 第 2 题").count(), 0);
    assert.deepEqual(f.errors, []);
    assert.deepEqual(f.external, []);
  } finally {
    await f.context.close();
  }
});

test("a queued full rewrite keeps its mode until the new result arrives", async () => {
  const scenario = "automatic-rewrite";
  const f = await open(scenario);
  const { page } = f;
  const button = (name) => page.getByRole("button", { name, exact: true });
  try {
    await start(page).click();
    await page
      .getByRole("textbox", { name: "我的作答", exact: true })
      .fill("First place.");
    await button("提交并检查").click();
    await page
      .getByRole("textbox", { name: "我的补充", exact: true })
      .fill("Only the purpose.");
    await button("改为完整重答").click();
    await button("检查完整重答").click();
    await page.getByText("等待开始批改", { exact: true }).waitFor();
    assert.equal(
      await page
        .getByRole("textbox", { name: "我的完整重答", exact: true })
        .isVisible(),
      true,
    );
    assert.equal(await button("检查补充").count(), 0);
    assert.deepEqual(posts(scenario, "answer")[1].body.guidedSubmission, {
      mode: "full",
    });
    assert.equal(
      posts(scenario, "grade")[1].body.confirmedBaseAnswerId,
      undefined,
    );
    assert.equal(posts(scenario, "grade").length, 2);
  } finally {
    await f.context.close();
  }
});

test("submitted followup displays background feedback without another action and never re-submits", async () => {
  const scenario = "automatic-feedback";
  const f = await open(scenario);
  const { page } = f;
  try {
    await start(page).click();
    await page
      .getByRole("textbox", { name: "我的作答", exact: true })
      .fill("SYNTHETIC_AUTOMATIC_FEEDBACK");
    // Two clicks in the same browser task exercise the synchronous queue guard.
    await page
      .getByRole("button", { name: "提交并检查", exact: true })
      .evaluate((button) => {
        button.click();
        button.click();
      });
    await page.getByText("等待开始批改", { exact: true }).waitFor();
    const waiting = page.locator(".followup-save-status .followup-waiting");
    assert.equal(await waiting.count(), 1);
    assert.equal(
      await waiting.evaluate(
        (element) => getComputedStyle(element).animationName,
      ),
      "followup-waiting-pulse",
    );
    await page.emulateMedia({ reducedMotion: "reduce" });
    assert.equal(
      await waiting.evaluate(
        (element) => getComputedStyle(element).animationName,
      ),
      "none",
    );
    await page
      .getByText("SYNTHETIC_FEEDBACK_CORRECT_ONCE_MORE", { exact: true })
      .waitFor();
    await page.locator('[data-followup-step="3"]').waitFor();
    assert.equal(
      await waiting.count(),
      0,
      "the activity indicator stops when feedback is saved",
    );
    assert.equal(posts(scenario, "answer").length, 1);
    assert.equal(posts(scenario, "grade").length, 1);
    assert.equal(
      requests.find(
        (request) =>
          request.scenario === scenario && request.path.endsWith("/grade"),
      )?.execution,
      "background",
    );
    assert.deepEqual(f.errors, []);
    assert.deepEqual(f.external, []);
  } finally {
    await f.context.close();
  }
});

test("lost grade receipt is recovered by reading the matching job without resubmitting", async () => {
  const scenario = "automatic-lost-receipt";
  const f = await open(scenario);
  try {
    await start(f.page).click();
    await f.page
      .getByRole("textbox", { name: "我的作答", exact: true })
      .fill("SYNTHETIC_LOST_RECEIPT");
    await f.page
      .getByRole("button", { name: "提交并检查", exact: true })
      .click();
    await f.page
      .getByText("SYNTHETIC_FEEDBACK_CORRECT_ONCE_MORE", { exact: true })
      .waitFor();
    assert.equal(posts(scenario, "grade").length, 1);
    assert.ok(states.get(scenario).sessionReads >= 1);
    assert.deepEqual(f.errors, []);
    assert.deepEqual(f.external, []);
  } finally {
    await f.context.close();
  }
});

test("a lost supplement receipt binds the promoted answer, never the previous basis", async () => {
  const scenario = "automatic-lost-supplement";
  const f = await open(scenario);
  const { page } = f;
  try {
    await start(page).click();
    await page.getByRole("textbox", { name: "我的作答" }).fill("FIRST_VERSION");
    await page.getByRole("button", { name: "提交并检查", exact: true }).click();
    await page
      .getByRole("textbox", { name: "我的补充" })
      .fill("SUPPLEMENT_ONLY");
    await page.getByText(/提交补充即确认与原答没有矛盾/).waitFor();
    await page.getByRole("button", { name: "检查补充", exact: true }).click();
    const lookup = page.getByRole("button", {
      name: "查看上次批改状态",
      exact: true,
    });
    await lookup.waitFor();
    const state = states.get(scenario);
    const [first, second] = state.session.answers;
    const marker = await page.evaluate(
      (k) => JSON.parse(sessionStorage.getItem(k)),
      "learning:followup-grade:" + owner + ":" + drillId,
    );
    assert.equal(marker.answerId, undefined);
    assert.equal(marker.answerIndex, 1);
    assert.equal(marker.confirmedBaseAnswerId, first.answerId);
    assert.equal(marker.operationId, state.session.job.operationId);
    assert.deepEqual(state.session.job.answerIds, [second.answerId]);
    await page.reload();
    await lookup.waitFor();
    state.hideJob = false;
    await lookup.click();
    await page
      .getByText("SYNTHETIC_FEEDBACK_CONFIRMED", { exact: true })
      .first()
      .waitFor();
    assert.equal(posts(scenario, "grade").length, 2);
    assert.deepEqual(
      state.session.answers.map((a) => a.text),
      ["FIRST_VERSION", "SUPPLEMENT_ONLY"],
    );
    assert.deepEqual(f.errors, []);
  } finally {
    await f.context.close();
  }
});

test("verified unsent supplement retries only with the same base and renewed consent", async () => {
  const scenario = "automatic-unsent-supplement";
  const f = await open(scenario);
  const { page } = f;
  const button = (name) => page.getByRole("button", { name, exact: true });
  const confirm = page.getByRole("checkbox", {
    name: "两部分没有矛盾，可以一起检查",
  });
  const supplement = "Demand is 20, so the shortage is 10.";
  try {
    await start(page).click();
    await page.getByRole("textbox", { name: "我的作答" }).fill("Supply is 10.");
    await button("提交并检查").click();
    await page.getByRole("textbox", { name: "我的补充" }).fill(supplement);
    await button("检查补充").click();
    await button("查询本次结果").click();
    await page.getByText("确认未送达", { exact: true }).waitFor();
    const retry = button("重新提交");
    await page.getByText("将重新提交已保存的补充", { exact: true }).waitFor();
    assert.equal(await retry.isEnabled(), true);
    await button("改为完整重答").click();
    assert.equal(
      await page.getByRole("textbox", { name: "我的完整重答" }).inputValue(),
      "",
    );
    assert.equal(await retry.count(), 0);
    assert.equal(await button("提交新回答").isDisabled(), true);
    assert.equal(posts(scenario, "grade").length, 2);
    await button("改成补充原答").click();
    assert.equal(await confirm.count(), 0);
    assert.equal(await retry.isEnabled(), true);
    await retry.click();
    await page.getByText("SYNTHETIC_FEEDBACK_CONFIRMED").first().waitFor();
    const [base, original, retried] = states.get(scenario).session.answers;
    assert.equal(retried.text, supplement);
    assert.deepEqual(retried.guidedSubmission, original.guidedSubmission);
    assert.equal(retried.guidedSubmission.baseAnswerId, base.answerId);
    const grades = posts(scenario, "grade");
    assert.equal(grades.length, 3);
    assert.equal(grades[2].body.confirmedBaseAnswerId, base.answerId);
    assert.notEqual(grades[1].body.operationId, grades[2].body.operationId);
    assert.deepEqual(f.errors, []);
    assert.deepEqual(f.external, []);
  } finally {
    await f.context.close();
  }
});

for (const state of ["paused", "ended", "passed"])
  test(`selecting a report question replaces a ${state} round without restoring the previous target`, async () => {
    const scenario = "automatic-switch-" + state;
    const f = await open(scenario, "/practice/reports/" + parentId);
    const { page } = f;
    const button = (name) => page.getByRole("button", { name, exact: true });
    try {
      await page.locator(".report-question-followup").nth(1).click();
      const input = page.getByRole("textbox", {
        name: "我的作答",
        exact: true,
      });
      await input.fill("Original answer to Q2");
      if (state === "passed") {
        await button("提交并检查").click();
        await page
          .getByRole("textbox", { name: "我的补充" })
          .fill("Q2 supplement");
        await page.getByText(/提交补充即确认与原答没有矛盾/).waitFor();
        await button("检查补充").click();
        await button("返回原题").click();
      } else {
        if (state !== "paused")
          await page.getByText("其他操作", { exact: true }).click();
        await button(
          state === "paused" ? "稍后继续" : "保存并提前结束",
        ).click();
        await button(
          state === "paused" ? "继续作答" : "重新打开练习",
        ).waitFor();
        await button("返回批改报告").click();
      }
      await button("练这道错题 · 第 1 题").waitFor();
      const before = requests.length;
      await button("练这道错题 · 第 1 题").click();
      await input.waitFor();
      await contextPanel(page)
        .getByText(/ORIGINAL_QUESTION_1/)
        .waitFor();
      assert.equal(await input.inputValue(), "");
      assert.equal(new URL(page.url()).searchParams.get("psid"), secondDrillId);
      assert.deepEqual(
        posts(scenario, "open").map(({ body }) => [
          body.basis,
          body.source.questionIds,
        ]),
        [
          [basis, ["Q2"]],
          [candidate.basis, ["Q1"]],
        ],
      );
      const previous = states.get(scenario).previousSession;
      if (state === "passed") assert.equal(previous.guided.state, state);
      else {
        assert.equal(previous.followupState, state);
        assert.equal(previous.guidedDraft.text, "Original answer to Q2");
      }
      assert.ok(
        !requests
          .slice(before)
          .some(
            (read) =>
              read.scenario === scenario &&
              (read.id === drillId || read.answerId === basis.answerId),
          ),
      );
      assert.equal(posts(scenario, "grade").length, state === "passed" ? 2 : 0);
      assert.deepEqual(f.errors, []);
      assert.deepEqual(f.external, []);
    } finally {
      await f.context.close();
    }
  });

test("the same saved followup reopens after leaving preparation without new writes", async () => {
  const scenario = "reopen-history";
  const f = await open(scenario, "/practice/drill?mid=" + material);
  const { page } = f;
  const row = page.getByRole("button", { name: /追问 1 ·/ });
  try {
    await row.click();
    const input = page.getByRole("textbox", { name: "我的作答" });
    await input.fill("SAVED_IN_THIS_TAB");
    await page.getByRole("button", { name: "返回追问准备" }).click();
    await row.click();
    await input.waitFor();
    await page.waitForFunction(
      () => !document.querySelector(".followup-cached"),
    );
    assert.equal(await input.inputValue(), "SAVED_IN_THIS_TAB");
    assert.equal(states.get(scenario).sessionReads, 2);
    assert.equal(posts(scenario).length, 0);
    assert.deepEqual(f.errors, []);
    assert.deepEqual(f.external, []);
  } finally {
    await f.context.close();
  }
});

test("a reload keeps an unknown grade blocked until its matching job appears", async () => {
  const scenario = "automatic-lost-reload";
  const f = await open(scenario);
  try {
    await start(f.page).click();
    await f.page
      .getByRole("textbox", { name: "我的作答", exact: true })
      .fill("SYNTHETIC_RELOAD_UNKNOWN");
    await f.page
      .getByRole("button", { name: "提交并检查", exact: true })
      .click();
    await f.page
      .getByRole("button", { name: "查看上次批改状态", exact: true })
      .waitFor();
    await f.page.reload();
    await f.page
      .getByRole("button", { name: "查看上次批改状态", exact: true })
      .waitFor();
    assert.equal(
      await f.page
        .getByRole("button", { name: /^(提交并检查|检查补充)$/ })
        .isDisabled(),
      true,
    );
    assert.equal(posts(scenario, "grade").length, 1);
    states.get(scenario).hideJob = false;
    await f.page
      .getByRole("button", { name: "查看上次批改状态", exact: true })
      .click();
    await f.page
      .getByText("SYNTHETIC_FEEDBACK_CORRECT_ONCE_MORE", { exact: true })
      .waitFor();
    assert.equal(posts(scenario, "grade").length, 1);
    assert.equal(
      await f.page.evaluate(() =>
        Object.keys(sessionStorage).some((key) =>
          key.startsWith("learning:followup-grade:"),
        ),
      ),
      false,
    );
    assert.deepEqual(f.errors, []);
  } finally {
    await f.context.close();
  }
});

test("a rejected disabled model unlocks the saved answer without retaining a grade", async () => {
  const scenario = "model-disabled";
  const f = await open(scenario);
  try {
    await start(f.page).click();
    await f.page
      .getByRole("textbox", { name: "我的作答", exact: true })
      .fill("SYNTHETIC_MODEL_DISABLED");
    await f.page
      .getByRole("button", { name: "提交并检查", exact: true })
      .click();
    await f.page
      .getByText("批改当前不可用，作答已保存；本次检查未发送。", {
        exact: true,
      })
      .waitFor();
    assert.equal(
      states.get(scenario).session.guidedDraft.text,
      "SYNTHETIC_MODEL_DISABLED",
    );
    assert.equal(
      await f.page
        .getByRole("button", { name: "提交并检查", exact: true })
        .isEnabled(),
      true,
    );
    assert.equal(
      await f.page.evaluate(() =>
        Object.keys(sessionStorage).some((key) =>
          key.startsWith("learning:followup-grade:"),
        ),
      ),
      false,
    );
    assert.equal(posts(scenario, "grade").length, 1);
  } finally {
    await f.context.close();
  }
});

test("a retained operation without a matching receipt stays read-only and never sends on lookup", async () => {
  const scenario = "automatic-before-send";
  const f = await open(scenario);
  try {
    await start(f.page).click();
    await f.page
      .getByRole("textbox", { name: "我的作答", exact: true })
      .fill("SYNTHETIC_BEFORE_SEND");
    await f.page.getByText("其他操作", { exact: true }).click();
    await f.page.getByRole("button", { name: "保存草稿", exact: true }).click();
    await f.page
      .getByText("草稿已同步到云端，可继续编辑。未提交检查，不计作答轮次。", {
        exact: true,
      })
      .waitFor();
    const session = states.get(scenario).session;
    // A legacy tab wrote unsubmitted drafts directly to answers. Keep
    // this path alongside the atomic draft-promotion test.
    session.answers.push({
      answerId: randomUUID(),
      questionId: session.guided.questionId,
      text: session.guidedDraft.text,
      savedAt: date,
      grade: null,
    });
    delete session.guidedDraft;
    const operationId = randomUUID();
    const record = {
      sessionId: drillId,
      questionId: session.guided.questionId,
      operationId,
      expectedRevision: session.revision,
    };
    await f.page.evaluate(
      ({ key, record }) => sessionStorage.setItem(key, JSON.stringify(record)),
      { key: `learning:followup-grade:${owner}:${drillId}`, record },
    );
    await f.page.reload();
    await f.page
      .getByRole("button", { name: "查看上次批改状态", exact: true })
      .click();
    await f.page
      .getByText("尚未读到这次检查的结果，请稍后再次核对。没有重新发送检查。", {
        exact: true,
      })
      .waitFor();
    assert.equal(posts(scenario, "grade").length, 0);
    const read = requests.find(
      (x) => x.scenario === scenario && x.path.endsWith("/followup-check"),
    );
    assert.deepEqual(
      [read.method, read.id, read.operationId, read.answerId],
      ["GET", drillId, operationId, session.answers[0].answerId],
    );
    const marker = await f.page.evaluate(
      (key) => JSON.parse(sessionStorage.getItem(key)),
      "learning:followup-grade:" + owner + ":" + drillId,
    );
    assert.deepEqual(marker, record);
  } finally {
    await f.context.close();
  }
});

test("a later rejection cannot prove an earlier unknown request was unsent", async () => {
  const scenario = "unknown-then-disabled";
  const f = await open(scenario);
  try {
    await start(f.page).click();
    await f.page
      .getByRole("textbox", { name: "我的作答", exact: true })
      .fill("SYNTHETIC_UNKNOWN");
    await f.page
      .getByRole("button", { name: "提交并检查", exact: true })
      .click();
    const retry = f.page.getByRole("button", {
      name: "查看上次批改状态",
      exact: true,
    });
    await retry.waitFor();
    await retry.click();
    await f.page
      .getByText("尚未读到这次检查的结果，请稍后再次核对。没有重新发送检查。", {
        exact: true,
      })
      .waitFor();
    assert.equal(await retry.isVisible(), true);
    assert.equal(posts(scenario, "grade").length, 1);
    assert.equal(
      await f.page.evaluate(() =>
        Object.keys(sessionStorage).some((key) =>
          key.startsWith("learning:followup-grade:"),
        ),
      ),
      true,
    );
  } finally {
    await f.context.close();
  }
});

test("a stalled followup read releases the page after the actual read deadline, retains input and can retry", async () => {
  const scenario = "stalled-read";
  const f = await open(scenario);
  const { page } = f;
  let state;
  try {
    await start(page).click();
    const input = page.getByRole("textbox", { name: "我的作答", exact: true });
    await input.fill("SYNTHETIC_RETAINED_DURING_READ");
    state = states.get(scenario);
    state.holdRead = true;
    await page.getByText("其他操作", { exact: true }).click();
    const started = new Promise((resolve) => {
      state.readStarted = resolve;
    });
    await page
      .getByRole("button", { name: "读取已有批改结果", exact: true })
      .click();
    await started;
    const back = page.getByRole("button", {
      name: "返回追问准备",
      exact: true,
    });
    assert.equal(await back.isDisabled(), true);
    await page
      .getByText("此次读取或操作未完成，当前作答已保留，请重试。", {
        exact: true,
      })
      .waitFor({ timeout: 20000 });
    assert.equal(await back.isEnabled(), true);
    assert.equal(await input.inputValue(), "SYNTHETIC_RETAINED_DURING_READ");
    state.holdRead = false;
    state.releaseRead();
    await page
      .getByRole("button", { name: "读取已有批改结果", exact: true })
      .click();
    await page.waitForFunction(
      () =>
        !window.__protected ||
        !document.querySelector('.followup-status-area[aria-busy="true"]'),
    );
    assert.equal(await input.inputValue(), "SYNTHETIC_RETAINED_DURING_READ");
    assert.equal(posts(scenario, "answer").length, 0);
    assert.equal(posts(scenario, "grade").length, 0);
    assert.deepEqual(f.errors, []);
    assert.deepEqual(f.external, []);
  } finally {
    if (state) {
      state.holdRead = false;
      state.releaseRead?.();
    }
    await f.context.close();
  }
});

test("leaving during a background read keeps preparation open and returning restores the same saved feedback", async () => {
  const scenario = "automatic-return";
  const f = await open(scenario);
  const { page } = f;
  let state;
  try {
    await start(page).click();
    await page
      .getByRole("textbox", { name: "我的作答", exact: true })
      .fill("SYNTHETIC_RETURN_TO_FEEDBACK");
    const savedUrl = page.url();
    state = states.get(scenario);
    state.holdRead = true;
    const started = new Promise((resolve) => {
      state.readStarted = resolve;
    });
    await page.getByRole("button", { name: "提交并检查", exact: true }).click();
    await page.getByText("等待开始批改", { exact: true }).waitFor();
    await started;
    await page
      .getByRole("button", { name: "返回追问准备", exact: true })
      .click();
    const response = page.waitForResponse((value) =>
      value.url().includes("/learning/session?sessionId=" + drillId),
    );
    state.holdRead = false;
    state.releaseRead();
    await response;
    assert.equal(
      await page.locator(".followup-focus-page").count(),
      0,
      "a late GET must not reopen the exited question",
    );
    await page.goto(savedUrl);
    await page
      .getByText("SYNTHETIC_FEEDBACK_CORRECT_ONCE_MORE", { exact: true })
      .waitFor();
    await page
      .getByText("SYNTHETIC_RETURN_TO_FEEDBACK", { exact: true })
      .waitFor();
    assert.equal(posts(scenario, "open").length, 1);
    assert.equal(posts(scenario, "answer").length, 1);
    assert.equal(posts(scenario, "grade").length, 1);
    assert.deepEqual(f.errors, []);
    assert.deepEqual(f.external, []);
  } finally {
    if (state) {
      state.holdRead = false;
      state.releaseRead?.();
    }
    await f.context.close();
  }
});

test("a stopped background read resumes when the network returns without a new grade", async () => {
  const scenario = "automatic-online-recovery",
    f = await open(scenario),
    { page } = f;
  try {
    await start(page).click();
    await page
      .getByRole("textbox", { name: "我的作答", exact: true })
      .fill("SYNTHETIC_ONLINE_RECOVERY");
    const state = states.get(scenario);
    state.failReads = true;
    await page.getByRole("button", { name: "提交并检查", exact: true }).click();
    await page
      .getByText(
        "批改状态读取中断，作答仍保留。请点击“读取已有批改结果”重试。",
        { exact: true },
      )
      .waitFor();
    state.failReads = false;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await page
      .getByText("SYNTHETIC_FEEDBACK_CORRECT_ONCE_MORE", { exact: true })
      .waitFor();
    assert.equal(posts(scenario, "grade").length, 1);
    assert.equal(posts(scenario, "answer").length, 1);
  } finally {
    await f.context.close();
  }
});

test("a returned failed check can be recovered without another grade submission", async () => {
  const scenario = "recover-returned",
    f = await open(scenario),
    { page } = f;
  try {
    await start(page).click();
    await page
      .getByRole("textbox", { name: "我的作答", exact: true })
      .fill("SYNTHETIC_RECOVERY_INPUT");
    await page.getByRole("button", { name: "提交并检查", exact: true }).click();
    await page
      .getByRole("button", { name: "恢复已返回结果", exact: true })
      .click();
    await page
      .getByText("SYNTHETIC_RECOVERED_FEEDBACK", { exact: true })
      .waitFor();
    assert.equal(posts(scenario, "grade").length, 1);
    assert.equal(posts(scenario, "recover-grade").length, 1);
    assert.equal(
      posts(scenario, "recover-grade")[0].body.operationId,
      posts(scenario, "grade")[0].body.operationId,
    );
  } finally {
    await f.context.close();
  }
});

test("repeated background read failures stop with a working recovery action and preserve the saved submission", async () => {
  const scenario = "automatic-read-failures";
  const f = await open(scenario);
  const { page } = f;
  try {
    await start(page).click();
    await page
      .getByRole("textbox", { name: "我的作答", exact: true })
      .fill("SYNTHETIC_SAVED_ON_READ_FAILURE");
    const state = states.get(scenario);
    state.failReads = true;
    await page.getByRole("button", { name: "提交并检查", exact: true }).click();
    await page
      .getByText(
        "批改状态读取中断，作答仍保留。请点击“读取已有批改结果”重试。",
        { exact: true },
      )
      .waitFor();
    const reads = state.sessionReads;
    assert.equal(reads, 3);
    assert.equal(
      await page.locator(".followup-save-status .followup-waiting").count(),
      0,
      "failed automatic reads must stop the waiting animation",
    );
    await page.waitForTimeout(3200);
    assert.equal(
      state.sessionReads,
      reads,
      "automatic reads stop after three failures",
    );
    assert.equal(
      await page
        .getByRole("button", { name: "返回追问准备", exact: true })
        .isEnabled(),
      true,
    );
    state.failReads = false;
    state.deferCompletionReads = 1;
    await page
      .getByRole("button", { name: "读取已有批改结果", exact: true })
      .click();
    await page
      .getByText("SYNTHETIC_FEEDBACK_CORRECT_ONCE_MORE", { exact: true })
      .waitFor();
    await page
      .getByText("SYNTHETIC_SAVED_ON_READ_FAILURE", { exact: true })
      .waitFor();
    assert.equal(
      state.sessionReads,
      reads + 2,
      "a manual recovery that is still queued resumes automatic feedback reads",
    );
    assert.equal(posts(scenario, "answer").length, 1);
    assert.equal(posts(scenario, "grade").length, 1);
    assert.deepEqual(f.errors, []);
    assert.deepEqual(f.external, []);
  } finally {
    await f.context.close();
  }
});

test("clearing device queries while checking stops unconfirmed waiting and can recover the saved feedback", async () => {
  const scenario = "automatic-cache-cleared";
  const f = await open(scenario);
  const { page } = f;
  try {
    await start(page).click();
    await page
      .getByRole("textbox", { name: "我的作答", exact: true })
      .fill("SYNTHETIC_SAVED_BEFORE_CACHE_CLEAR");
    await page.getByRole("button", { name: "提交并检查", exact: true }).click();
    await page.getByText("等待开始批改", { exact: true }).waitFor();
    await page.evaluate(() => window.__clearCache());
    await page
      .getByText(
        "批改状态读取中断，作答仍保留。请点击“读取已有批改结果”重试。",
        { exact: true },
      )
      .waitFor();
    assert.equal(
      await page.locator(".followup-save-status .followup-waiting").count(),
      0,
    );
    states.get(scenario).deferCompletionReads = 1;
    await page
      .getByRole("button", { name: "读取已有批改结果", exact: true })
      .click();
    await page
      .getByText("SYNTHETIC_FEEDBACK_CORRECT_ONCE_MORE", { exact: true })
      .waitFor();
    await page
      .getByText("SYNTHETIC_SAVED_BEFORE_CACHE_CLEAR", { exact: true })
      .waitFor();
    assert.equal(posts(scenario, "answer").length, 1);
    assert.equal(posts(scenario, "grade").length, 1);
    assert.deepEqual(f.errors, []);
    assert.deepEqual(f.external, []);
  } finally {
    await f.context.close();
  }
});

test("polished flow retains a tab draft/position, distinguishes queued work from feedback, and never auto-grades", async () => {
  const f = await open("polish");
  const { page } = f;
  const evidence = process.env.FOLLOWUP_EVIDENCE_DIR;
  const capture = async (name) => {
    if (!evidence) return;
    fs.mkdirSync(evidence, { recursive: true });
    await page.screenshot({
      path: path.join(evidence, name + ".png"),
      fullPage: true,
    });
  };
  try {
    await assertContext(page);
    await page
      .getByLabel("追问流程")
      .locator('[aria-current="step"]')
      .filter({ hasText: "看问题" })
      .waitFor();
    await capture("followup-01-question-mobile");
    await start(page).click();
    const input = page.getByRole("textbox", { name: "我的作答", exact: true });
    await input.fill("SYNTHETIC_LOCAL_DRAFT");
    await page
      .getByText("草稿仅在此标签页临时保留，最长 24 小时，请及时保存。", {
        exact: true,
      })
      .waitFor();
    await page.locator('[data-followup-step="2"]').waitFor();
    assert.equal(
      await page
        .getByRole("button", { name: "暂时不会", exact: true })
        .isDisabled(),
      false,
    );
    assert.equal(
      await page.locator(".followup-context details").getAttribute("open"),
      null,
    );
    await input.scrollIntoViewIfNeeded();
    const position = await page.evaluate(() => scrollY);
    await page.reload();
    await input.waitFor();
    assert.equal(await input.inputValue(), "SYNTHETIC_LOCAL_DRAFT");
    await page
      .getByText("已恢复本标签页草稿，请核对后保存到云端。", { exact: true })
      .waitFor();
    await page.waitForFunction(
      (position) => Math.abs(scrollY - position) < 80,
      position,
    );
    assert.equal(posts("polish", "answer").length, 0);
    assert.equal(posts("polish", "grade").length, 0);
    await capture("followup-02-draft-restored-mobile");
    await page.getByRole("button", { name: "提交并检查", exact: true }).click();
    await page.getByText("正在保存并核对作答…", { exact: true }).waitFor();
    assert.equal(
      await page
        .getByRole("button", { name: "提交并检查", exact: true })
        .isDisabled(),
      true,
    );
    await page
      .getByText("等待开始批改", {
        exact: true,
      })
      .waitFor();
    assert.equal(
      await page
        .getByText("作答与反馈已确认保存，请查看反馈。", { exact: true })
        .count(),
      0,
    );
    assert.equal(
      await page.evaluate(
        () =>
          Object.keys(sessionStorage).filter((key) =>
            key.startsWith("learning:followup-draft:"),
          ).length,
      ),
      0,
    );
    await capture("followup-03-queued-mobile");
    await page
      .getByText("SYNTHETIC_FEEDBACK_CORRECT_ONCE_MORE", { exact: true })
      .waitFor();
    await page.locator('[data-followup-step="3"]').waitFor();
    await capture("followup-04-correction-mobile");
    await page
      .getByRole("textbox", { name: "我的补充", exact: true })
      .fill("SYNTHETIC_CORRECTION");
    await page.getByText(/提交补充即确认与原答没有矛盾/).waitFor();
    await page.getByRole("button", { name: "检查补充", exact: true }).click();
    await page
      .getByText("等待开始批改", {
        exact: true,
      })
      .waitFor();
    await page
      .getByText("SYNTHETIC_FEEDBACK_CONFIRMED", { exact: true })
      .waitFor();
    await page.locator('[data-followup-step="4"]').waitFor();
    assert.equal(posts("polish", "answer").length, 2);
    assert.equal(posts("polish", "grade").length, 2);
    const returnToReport = page.getByRole("button", {
      name: "返回原题",
      exact: true,
    });
    assert.equal(await returnToReport.isVisible(), true);
    await capture("followup-04-feedback-mobile");
    await page.setViewportSize({ width: 1280, height: 900 });
    await capture("followup-05-feedback-desktop");
    await returnToReport.click();
    await page
      .getByRole("heading", { name: "批改报告", exact: true })
      .waitFor();
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    assert.deepEqual(f.errors, []);
    assert.deepEqual(f.external, []);
  } finally {
    await f.context.close();
  }
});

test("device-cached followup is immediate but read-only until revalidated; cache loss/corruption never sends work", async () => {
  const f = await open("cache");
  const { page } = f;
  try {
    await assertContext(page);
    await start(page).click();
    await page
      .getByRole("textbox", { name: "我的作答", exact: true })
      .fill("SYNTHETIC_CACHE_SAVED");
    await page.getByText("其他操作", { exact: true }).click();
    await page.getByRole("button", { name: "保存草稿", exact: true }).click();
    await page
      .getByText("草稿已同步到云端，可继续编辑。未提交检查，不计作答轮次。", {
        exact: true,
      })
      .waitFor();
    assert.equal(
      (await page.evaluate(() => window.__readCache())).guidedDraft.text,
      "SYNTHETIC_CACHE_SAVED",
    );
    assert.equal(
      await page.evaluate((id) => window.__readCache(id), randomUUID()),
      null,
      "another account cannot reuse the entry",
    );
    const state = states.get("cache");
    state.delayReads = 500;
    state.failReads = true;
    await page.reload();
    await page
      .getByText("正在显示设备缓存；云端状态尚未核对，暂不能提交或修改。", {
        exact: true,
      })
      .waitFor();
    assert.equal(
      await page
        .getByRole("textbox", { name: "我的作答", exact: true })
        .evaluate((el) => el.readOnly),
      true,
    );
    assert.equal(
      await page
        .getByRole("button", { name: "提交并检查", exact: true })
        .isDisabled(),
      true,
    );
    await page
      .getByRole("button", { name: "重新核对云端状态", exact: true })
      .waitFor();
    if (process.env.FOLLOWUP_EVIDENCE_DIR)
      await page.screenshot({
        path: path.join(
          process.env.FOLLOWUP_EVIDENCE_DIR,
          "followup-06-cache-offline-mobile.png",
        ),
        fullPage: true,
      });
    state.failReads = false;
    state.delayReads = 0;
    await page
      .getByRole("button", { name: "重新核对云端状态", exact: true })
      .click();
    await page
      .getByText("正在显示设备缓存；云端状态尚未核对，暂不能提交或修改。", {
        exact: true,
      })
      .waitFor({ state: "hidden" });
    const correction = page.getByRole("textbox", {
      name: "我的作答",
      exact: true,
    });
    assert.equal(await correction.isEnabled(), true);
    await page.evaluate((owner) => {
      for (let i = 0; i < 25; i++)
        sessionStorage.setItem(
          `learning:followup-draft:${owner}:${i}`,
          JSON.stringify({
            text: "Synthetic bounded draft",
            updatedAt: Date.now() - i * 1000,
          }),
        );
      sessionStorage.setItem(
        `learning:followup-draft:${owner}:expired`,
        JSON.stringify({ text: "Expired", updatedAt: Date.now() - 86400001 }),
      );
    }, owner);
    await correction.fill("SYNTHETIC_DRAFT_TO_CLEAR");
    state.session.guidedDraft.text = "SYNTHETIC_BACKGROUND_CONFIRMED";
    state.session.revision = randomUUID();
    await page.evaluate(() => window.__revalidateCache());
    await page.waitForFunction(
      () =>
        window.__readCache()?.guidedDraft?.text ===
        "SYNTHETIC_BACKGROUND_CONFIRMED",
    );
    assert.equal(
      await correction.inputValue(),
      "SYNTHETIC_DRAFT_TO_CLEAR",
      "background GET retains the student's input",
    );
    state.captureReads = true;
    state.delayReads = 300;
    const readStarted = new Promise((resolve) => {
      state.readStarted = resolve;
    });
    await page.evaluate(() => window.__revalidateCache());
    await readStarted;
    await page.getByText("其他操作", { exact: true }).click();
    await page.getByRole("button", { name: "保存草稿", exact: true }).click();
    await page
      .getByText("草稿已同步到云端，可继续编辑。未提交检查，不计作答轮次。", {
        exact: true,
      })
      .waitFor();
    await page.waitForTimeout(350);
    assert.equal(
      (await page.evaluate(() => window.__readCache())).guidedDraft.text,
      "SYNTHETIC_DRAFT_TO_CLEAR",
      "a pre-mutation GET cannot replace the confirmed write cache",
    );
    assert.equal(await correction.inputValue(), "SYNTHETIC_DRAFT_TO_CLEAR");
    state.captureReads = false;
    state.delayReads = 0;
    await correction.fill("SYNTHETIC_NEW_LOCAL_DRAFT_TO_CLEAR");
    assert.ok(
      await page.evaluate(
        () =>
          Object.keys(sessionStorage).filter((key) =>
            key.startsWith("learning:followup-draft:"),
          ).length <= 20,
      ),
    );
    assert.equal(
      await page.evaluate(
        (owner) =>
          sessionStorage.getItem(`learning:followup-draft:${owner}:expired`),
        owner,
      ),
      null,
    );
    assert.ok(
      await page.evaluate(() =>
        Object.keys(sessionStorage).some((key) =>
          key.startsWith("learning:followup-draft:"),
        ),
      ),
    );
    await page.evaluate(() => window.__clearCache());
    assert.equal(await correction.inputValue(), "");
    assert.equal(await page.evaluate(() => window.__readCache()), null);
    assert.equal(
      await page.evaluate(() =>
        Object.keys(sessionStorage).some((key) =>
          key.startsWith("learning:followup-draft:"),
        ),
      ),
      false,
    );
    await page.evaluate(() =>
      window.__writeCache({ sessionId: "forged", answers: [] }),
    );
    await page.reload();
    await page
      .getByRole("textbox", { name: "我的作答", exact: true })
      .waitFor();
    assert.equal(
      await page
        .getByText("正在显示设备缓存；云端状态尚未核对，暂不能提交或修改。", {
          exact: true,
        })
        .count(),
      0,
    );
    assert.equal(posts("cache", "answer").length, 2);
    assert.equal(posts("cache", "grade").length, 0);
    assert.equal(posts("cache", "open").length, 1);
    assert.deepEqual(f.errors, []);
    assert.deepEqual(f.external, []);
  } finally {
    await f.context.close();
  }
});

test("a paused dont-know round survives reload and resume without a second answer", async () => {
  const scenario = "pause-unknown",
    f = await open(scenario),
    { page } = f;
  try {
    await start(page).click();
    await page.getByRole("button", { name: "暂时不会", exact: true }).click();
    await page
      .getByText("已记录暂时不会，可以继续作答。", { exact: true })
      .waitFor();
    await page.getByRole("button", { name: "稍后继续", exact: true }).click();
    const resume = page.getByRole("button", { name: "继续作答", exact: true });
    await resume.waitFor();
    await page.reload();
    await resume.click();
    await page.getByRole("textbox", { name: "我的作答" }).waitFor();
    assert.deepEqual(
      posts(scenario).map((x) => x.route),
      ["open", "answer", "pause", "resume"],
    );
    assert.equal(states.get(scenario).session.answers.length, 1);
    assert.deepEqual(f.errors, []);
  } finally {
    await f.context.close();
  }
});
test("unknown guided delivery is read by operation and original answer, then a distinct version submits once", async () => {
  const scenario = "delivery-versions",
    f = await open(scenario),
    { page } = f;
  try {
    await page.setViewportSize({ width: 375, height: 812 });
    await start(page).click();
    await page
      .getByRole("textbox", { name: "我的作答" })
      .fill("SYNTHETIC_ORIGINAL");
    await page.getByRole("button", { name: "提交并检查", exact: true }).click();
    const lookup = page.getByRole("button", {
      name: "查询本次结果",
      exact: true,
    });
    await lookup.waitFor();
    const job = states.get(scenario).session.job;
    await page.reload();
    await lookup.click();
    await page
      .getByText("已按本版原请求查询，没有重新发送。", { exact: true })
      .waitFor();
    const reads = requests.filter(
      (q) => q.scenario === scenario && q.path.endsWith("/followup-check"),
    );
    assert.deepEqual(
      reads.map((q) => [q.method, q.id, q.operationId, q.answerId]),
      [["GET", drillId, job.operationId, job.answerIds[0]]],
    );
    assert.equal(posts(scenario, "grade").length, 1);
    await page.getByText("原请求与作答", { exact: true }).click();
    await page.getByText(job.operationId, { exact: true }).waitFor();
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    const box = page.getByRole("textbox", { name: "我的作答" });
    const another = page.getByRole("button", {
      name: "提交新回答",
      exact: true,
    });
    await box.fill("SYNTHETIC_ORIGINAL ");
    assert.equal(await another.isDisabled(), true);
    await box.fill("SYNTHETIC_DISTINCT_VERSION");
    await another.click();
    await page
      .locator(".followup-verdict-partial")
      .filter({ hasText: /^部分正确$/ })
      .waitFor();
    await page
      .getByText(/已经说明需要考虑放弃的选择/)
      .first()
      .waitFor();
    assert.deepEqual(
      posts(scenario).map((q) => q.route),
      ["open", "answer", "grade", "answer", "grade"],
    );
    assert.deepEqual(
      states.get(scenario).session.answers.map((a) => a.text),
      ["SYNTHETIC_ORIGINAL", "SYNTHETIC_DISTINCT_VERSION"],
    );
    assert.deepEqual(f.errors, []);
  } finally {
    await f.context.close();
  }
});

test("ending a dont-know round keeps it in ordinary history, report and reopening with no extra answers", async () => {
  const scenario = "ended-history",
    f = await open(scenario),
    { page } = f;
  try {
    await start(page).click();
    await page.getByRole("button", { name: "暂时不会", exact: true }).click();
    await page
      .getByText("已记录暂时不会，可以继续作答。", { exact: true })
      .waitFor();
    await page.getByText("其他操作", { exact: true }).click();
    await page
      .getByRole("button", { name: "保存并提前结束", exact: true })
      .click();
    await page
      .getByRole("button", { name: "重新打开练习", exact: true })
      .waitFor();
    await page.goto(origin + "/history");
    const inspect = page.getByRole("button", {
      name: "查看本轮结果",
      exact: true,
    });
    await inspect.waitFor();
    assert.equal(
      await page.getByRole("checkbox", { name: "显示回收站记录" }).isChecked(),
      false,
    );
    await page.getByText("不会 1 题", { exact: true }).first().waitFor();
    await inspect.click();
    await page
      .locator(".report-summary-count")
      .filter({ hasText: "不会 1 题" })
      .waitFor();
    assert.ok(
      !(await page.locator(".report-summary-count").innerText()).includes(
        "未作答 1 题",
      ),
    );
    await page.goto(origin + "/history?hmode=drill");
    await page
      .getByRole("button", { name: "查看已结束的练习", exact: true })
      .click();
    await page
      .getByRole("button", { name: "重新打开练习", exact: true })
      .click();
    await page.getByRole("textbox", { name: "我的作答" }).waitFor();
    assert.deepEqual(
      posts(scenario).map((x) => x.route),
      ["open", "answer", "end", "resume"],
    );
    assert.equal(states.get(scenario).session.answers.length, 1);
    assert.deepEqual(f.errors, []);
  } finally {
    await f.context.close();
  }
});
