// Synthetic account and local HTTP responses only; no real data or AI.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
const app = path.resolve(import.meta.dirname, "../.."),
  require = createRequire(app + "/package.json");
const { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  ),
  { chromium } = require("playwright");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "practice-focus-stability-"));
const owner = "11111111-1111-4111-8111-111111111111",
  sidA = "22222222-2222-4222-8222-222222222222",
  sidB = "33333333-3333-4333-8333-333333333333",
  midA = "44444444-4444-4444-8444-444444444444",
  midB = "55555555-5555-4555-8555-555555555555";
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
const session = (sid) => ({
  ownerId: owner,
  sessionId: sid,
  revision: "66666666-6666-4666-8666-666666666666",
  mode: "recall",
  source: {
    selection: {
      materialVersionId: sid === sidA ? midA : midB,
      setId: "77777777-7777-4777-8777-777777777777",
      setRevision: "one",
      questionIds: ["Q1", "Q2"],
    },
    questions: ["Q1", "Q2"].map((questionId) => ({
      questionId,
      prompt: "Synthetic question",
      sources: [{ page: 1, excerptHash: "a".repeat(64) }],
    })),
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
const source = `import {useState} from 'react';import {createRoot} from 'react-dom/client';import {PrivateLearningPanel} from './app/learning/PrivateLearningPanel';function App(){const [route,setRoute]=useState({sid:'${sidA}',mid:'${midA}',n:1});window.selectPractice=(sid,mid)=>setRoute(r=>({sid,mid,n:r.n+1}));return <PrivateLearningPanel principal={${JSON.stringify(principal)}} csrfToken='synthetic' materialVersionId={route.mid} mode='synthetic' presentation='practice' practiceSessionId={route.sid} practiceRequestId={route.n} />;}createRoot(document.getElementById('root')).render(<App/>);`;
await build({
  stdin: { contents: source, resolveDir: app, loader: "tsx" },
  outfile: dir + "/app.js",
  bundle: true,
  platform: "browser",
  jsx: "automatic",
  alias: { "@": app },
  define: { "process.env.NODE_ENV": '"production"' },
  loader: { ".css": "css" },
});
const strictSource = `import {StrictMode,useEffect,useState} from 'react';import {createRoot} from 'react-dom/client';import {RecallAnswerPage} from './app/learning/RecallAnswerPage';import {ViewReadCacheProvider,useRetainedState} from './hooks/use-retained-state';function App(){const [,setEnded]=useRetainedState('ui:recall-ended:${sidA}',false);const [ready,setReady]=useState(false);useEffect(()=>{setEnded(true);const t=setTimeout(()=>setReady(true),1200);return()=>clearTimeout(t)},[]);const no=()=>{};return ready?<RecallAnswerPage session={${JSON.stringify(session(sidA))}} allowInitialFocus={()=>false} locked={false} pending={false} conflict={false} gradeable={false} grading={false} aiEnabled={false} messages={null} onSave={async()=>undefined} onGrade={no} onRefresh={no} onBack={no} onDraftChange={no}/>:null;}createRoot(document.getElementById('root')).render(<StrictMode><ViewReadCacheProvider scope='synthetic'><App/></ViewReadCacheProvider></StrictMode>);`;
await build({
  stdin: { contents: strictSource, resolveDir: app, loader: "tsx" },
  outfile: dir + "/strict.js",
  bundle: true,
  platform: "browser",
  jsx: "automatic",
  alias: { "@": app },
  define: { "process.env.NODE_ENV": '"development"' },
  loader: { ".css": "css" },
});
const server = http.createServer((request, response) => {
  const url = new URL(request.url, "http://local");
  if (url.pathname === "/app.js" || url.pathname === "/strict.js") {
    response.setHeader("Content-Type", "text/javascript");
    return response.end(fs.readFileSync(dir + url.pathname));
  }
  if (url.pathname.startsWith("/api/")) {
    response.setHeader("Content-Type", "application/json");
    const send = (value) =>
      response.end(
        JSON.stringify({ contractVersion: "unnc-stage2-v1", ...value }),
      );
    if (url.pathname.endsWith("/session"))
      return setTimeout(
        () => send({ session: session(url.searchParams.get("sessionId")) }),
        1200,
      );
    if (url.pathname.endsWith("/history")) return send({ history: [] });
    if (url.pathname.endsWith("/initial-questions"))
      return send({
        setId: "77777777-7777-4777-8777-777777777777",
        materialVersionId: url.searchParams.get("materialVersionId"),
        revision: "one",
        provenance: "existing_verified",
        questions: session(sidA).source.questions,
      });
    return send({});
  }
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  response.end(
    '<meta name="viewport" content="width=device-width"><style>body{margin:0} #spacer{height:1200px} #tail{height:1800px}</style><button id="outside" style="position:fixed;top:0" onpointerdown="event.stopPropagation()" onkeydown="event.stopPropagation()">其他操作</button><div id="spacer"></div><main class="paper-workbench" id="root"></main><div id="tail"></div><script src="' +
      (url.pathname === "/strict" ? "/strict.js" : "/app.js") +
      '"></script>',
  );
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch({
  executablePath: "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
after(async () => {
  await browser.close();
  await new Promise((r) => server.close(r));
  fs.rmSync(dir, { recursive: true, force: true });
});
const url = `http://127.0.0.1:${server.address().port}`;
async function open(t) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  t.after(() => context.close());
  const page = await context.newPage();
  await page.goto(url);
  return page;
}
test("StrictMode retained ended overview never steals focus when initial focus is blocked", async (t) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  t.after(() => context.close());
  const page = await context.newPage();
  await page.goto(url + "/strict");
  await page.locator("#outside").click();
  await page.mouse.wheel(0, 400);
  await page.waitForTimeout(100);
  const before = await page.evaluate(() => ({
    y: scrollY,
    active: document.activeElement.id,
  }));
  await page.locator(".recall-ended-overview").waitFor();
  await page.waitForTimeout(100);
  assert.deepEqual(
    await page.evaluate(() => ({
      y: scrollY,
      active: document.activeElement.id,
    })),
    before,
  );
  await page.getByRole("button", { name: "继续本轮作答" }).click();
  await page.waitForFunction(
    (id) => document.activeElement.id === id,
    `recall-question-${sidA}-Q1`,
  );
});
test("late practice read preserves the user's scroll and button focus", async (t) => {
  const page = await open(t);
  await page.locator("#outside").click();
  await page.mouse.wheel(0, 400);
  await page.waitForTimeout(150);
  const before = await page.evaluate(() => ({
    y: scrollY,
    active: document.activeElement.id,
  }));
  await page.locator(`#recall-question-${sidA}-Q1`).waitFor();
  await page.waitForTimeout(100);
  const after = await page.evaluate(() => ({
    y: scrollY,
    active: document.activeElement.id,
  }));
  console.log("delayed practice", JSON.stringify({ before, after }));
  assert.deepEqual(after, before);
});
test("without intervention a newly opened practice still focuses its first question", async (t) => {
  const page = await open(t);
  const question = page.locator(`#recall-question-${sidA}-Q1`);
  await question.waitFor();
  await page.waitForFunction(
    (id) => document.activeElement.id === id,
    `recall-question-${sidA}-Q1`,
  );
});
for (const action of ["pointer", "keyboard"]) {
  test(`late practice respects ${action} stopped from bubbling`, async (t) => {
    const page = await open(t);
    if (action === "pointer") await page.locator("#outside").click();
    else {
      await page.locator("#outside").focus();
      await page.keyboard.press("a");
    }
    await page.locator(`#recall-question-${sidA}-Q1`).waitFor();
    await page.waitForTimeout(100);
    assert.equal(
      await page.evaluate(() => document.activeElement.id),
      "outside",
    );
    assert.equal(await page.evaluate(() => scrollY), 0);
  });
}
test("a new course and session reset the pending interaction state", async (t) => {
  const page = await open(t);
  await page.locator("#outside").click();
  await page.locator(`#recall-question-${sidA}-Q1`).waitFor();
  await page.evaluate(({ sid, mid }) => window.selectPractice(sid, mid), {
    sid: sidB,
    mid: midB,
  });
  await page.locator(`#recall-question-${sidB}-Q1`).waitFor();
  await page.waitForFunction(
    (id) => document.activeElement.id === id,
    `recall-question-${sidB}-Q1`,
  );
  await page.evaluate(({ sid, mid }) => window.selectPractice(sid, mid), {
    sid: sidA,
    mid: midA,
  });
  await page.locator("#outside").click();
  await page.locator(`#recall-question-${sidA}-Q1`).waitFor();
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(() => document.activeElement.id), "outside");
});
