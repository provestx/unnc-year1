// Real PrivateLearningPanel and LearningMutationQueue; local synthetic transport only.
import assert from "node:assert/strict";
import http from "node:http";
import { randomUUID, createHash } from "node:crypto";
import { test } from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright";
const owner = randomUUID(),
  mid = randomUUID(),
  sid = randomUUID(),
  setId = randomUUID(),
  basis = { sessionId: randomUUID(), answerId: randomUUID() };
const question = {
  questionId: "Q1",
  prompt: "Synthetic review question",
  sources: [{ page: 1, excerptHash: "a".repeat(64) }],
};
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
const initial = () => ({
  ownerId: owner,
  sessionId: sid,
  revision: randomUUID(),
  mode: "recall",
  reviewBasis: basis,
  source: {
    selection: {
      materialVersionId: mid,
      setId,
      setRevision: "one",
      questionIds: ["Q1"],
    },
    questions: [question],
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
const canonical = (value) =>
  JSON.stringify(value, function (_key, item) {
    return item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => a.localeCompare(b, "en")),
        )
      : item;
  });
const entry = `import React,{useState,useRef} from 'react';import{createRoot}from'react-dom/client';import{PrivateLearningPanel}from'./app/learning/PrivateLearningPanel';import{LearningCalendar}from'./app/account/LearningCalendar';import{ViewReadCacheProvider}from'./hooks/use-retained-state';import{privateWriteCoordinator}from'./lib/private-write-coordinator';import{invalidatePrivateReads}from'./lib/device-result-cache';const principal=${JSON.stringify(principal)},account=${JSON.stringify(owner)},scope=JSON.stringify([account,'synthetic']);function App(){const[view,setView]=useState('practice'),active=useRef('practice'),dirty=useRef(false);active.current=view;const refresh=()=>{if(dirty.current&&active.current==='today'&&!privateWriteCoordinator.blocks(scope,'tasks:')){dirty.current=false;fetch('/api/local/tasks/data')}};const changed=()=>{dirty.current=true;if(!privateWriteCoordinator.blocks(scope,'tasks:')){invalidatePrivateReads(account,['tasks:']);refresh()}};window.goToday=()=>{active.current='today';setView('today');refresh()};window.goPractice=()=>{active.current='practice';setView('practice')};window.goHistory=()=>{active.current='history';setView('history')};return <ViewReadCacheProvider scope='synthetic' accountId={account} sessionToken='synthetic'><div hidden={view!=='practice'}><PrivateLearningPanel principal={principal} csrfToken='synthetic' mode='approved_live' presentation='practice' practiceSessionId=${JSON.stringify(sid)} suspended={view!=='practice'} onReviewTaskChanged={changed}/></div>{view==='history'&&<PrivateLearningPanel principal={principal} csrfToken='synthetic' mode='approved_live' presentation='history'/>}{view==='today'&&<LearningCalendar today='2026-10-29' tasks={[]} accountId={account} csrfToken='synthetic' onTask={()=>{}} onOpen={()=>{}} onTasksChanged={()=>{}}/>}</ViewReadCacheProvider>}createRoot(document.getElementById('root')).render(<App/>);`;
const compiled = await build({
  stdin: { contents: entry, resolveDir: process.cwd(), loader: "tsx" },
  bundle: true,
  write: false,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  loader: { ".css": "empty" },
  define: { "process.env.NODE_ENV": '"production"' },
});
let state;
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://local");
  if (url.pathname === "/app.js") {
    res.writeHead(200, { "content-type": "text/javascript" });
    return res.end(compiled.outputFiles[0].contents);
  }
  if (!url.pathname.startsWith("/api/")) {
    res.writeHead(200, { "content-type": "text/html" });
    return res.end('<div id="root"></div><script src="/app.js"></script>');
  }
  const json = (body, status = 200) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify({ contractVersion: "unnc-stage2-v1", ...body }));
  };
  if (req.method === "POST") {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    delete body.contractVersion;
    state.posts.push(body);
    if (state.gate) await state.gate;
    if (state.failure === "before_commit") {
      state.failure = "none";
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
    let receipt = state.operations.get(body.operationId);
    if (!receipt) {
      const answer = {
        answerId: randomUUID(),
        questionId: body.questionId,
        text: body.answer,
        kind: body.answerKind,
        savedAt: "2026-10-28T10:00:00.000Z",
        grade: null,
      };
      state.session.answers.push(answer);
      state.session.revision = randomUUID();
      receipt = {
        status: "saved",
        operationId: body.operationId,
        requestHash: createHash("sha256").update(canonical(body)).digest("hex"),
        sessionId: sid,
        revision: state.session.revision,
      };
      state.operations.set(body.operationId, receipt);
    }
    if (state.failure === "lost_receipt") {
      state.failure = "none";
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
  }
  if (url.pathname.endsWith("/history")) {
    if (state.historyFails)
      return json({ error: { code: "UNAVAILABLE" } }, 503);
    return json({ history: [] });
  }
  if (url.pathname.endsWith("/session"))
    return json({ session: state.session });
  if (url.pathname.endsWith("/calendar")) {
    state.taskReads++;
    return json({
      calendar: {
        from: url.searchParams.get("from"),
        to: url.searchParams.get("to"),
        coverage: "complete",
        activity: {},
      },
    });
  }
  if (url.pathname.endsWith("/review-plan")) {
    state.taskReads++;
    return json({
      reviewPlan: {
        from: url.searchParams.get("from"),
        to: url.searchParams.get("to"),
        coverage: "complete",
        reviews: [],
      },
    });
  }
  if (url.pathname.endsWith("/task-deadlines")) {
    state.taskReads++;
    return json({
      taskDeadlines: { coverage: "complete", basis: {}, due: {} },
    });
  }
  if (url.pathname === "/api/local/tasks/data") {
    state.taskReads++;
    return json({ tasks: [] });
  }
  return json({});
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
test(
  "linked review choice keeps calendar reads behind real delayed client POST; failed request keeps same operation",
  { timeout: 45000 },
  async (t) => {
    t.after(async () => {
      await browser.close();
      await new Promise((r) => server.close(r));
    });
    for (const failure of ["none", "before_commit", "lost_receipt"]) {
      let release;
      state = {
        session: initial(),
        posts: [],
        taskReads: 0,
        operations: new Map(),
        failure,
        gate: new Promise((r) => (release = r)),
      };
      const page = await browser.newPage({
        viewport: { width: 390, height: 844 },
      });
      await page.goto(`http://127.0.0.1:${server.address().port}`);
      await page
        .getByRole("button", { name: "第 1 题选择不会", exact: true })
        .click({ timeout: 12000 });
      await page.waitForFunction(
        () => document.querySelector('[role="status"]') !== null,
      );
      assert.equal(state.posts.length, 1, "exactly one POST is sent");
      assert.equal(state.posts[0].answerKind, "dont_know");
      await page.evaluate(() => window.goToday());
      await page.waitForTimeout(900);
      assert.equal(
        state.taskReads,
        0,
        "no task/calendar GET while save is in flight",
      );
      assert.equal(state.posts.length, 1);
      state.gate = null;
      release();
      await page.waitForTimeout(1200);
      assert.equal(state.posts.length, 1, "no automatic replay");
      assert.ok(state.taskReads >= 3, "reads resume when request settles");
      if (failure !== "none") {
        await page.evaluate(() => window.goPractice());
        await page.getByText("保存与恢复", { exact: true }).click();
        const retry = page
          .getByRole("button", { name: "确认上次保存结果", exact: true })
          .first();
        try {
          await retry.click({ timeout: 5000 });
        } catch (error) {
          throw new Error(
            `${error}\nSynthetic page: ${await page.locator("body").innerText()}`,
          );
        }
        await page.waitForTimeout(500);
        assert.equal(state.posts.length, 2);
        assert.equal(
          state.posts[0].operationId,
          state.posts[1].operationId,
          "manual recovery reuses the original operation",
        );
        assert.equal(
          state.session.answers.length,
          1,
          "replay never duplicates an answer",
        );
      } else assert.equal(state.session.answers[0].kind, "dont_know");
      await page.close();
    }
    state = {
      session: initial(),
      posts: [],
      taskReads: 0,
      operations: new Map(),
      historyFails: true,
    };
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.evaluate(() => window.goHistory());
    await page
      .getByRole("alert")
      .filter({ hasText: /练习记录读取(失败|未完成)/ })
      .waitFor();
    assert.equal(
      await page.getByText("暂无练习记录。", { exact: true }).count(),
      0,
      "failed read must not become an empty result",
    );
    state.historyFails = false;
    await page
      .getByRole("button", { name: "刷新练习列表", exact: true })
      .click();
    await page.getByText("暂无练习记录。", { exact: true }).waitFor();
    await page
      .getByRole("alert")
      .filter({ hasText: /练习记录读取(失败|未完成)/ })
      .waitFor({ state: "detached" });
    await page.close();
  },
);
