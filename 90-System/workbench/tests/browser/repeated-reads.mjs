// Synthetic browser-only test: no production accounts, writes or model calls.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const app = fileURLToPath(new URL("../..", import.meta.url));
const require = createRequire(app + "/package.json");
const { build } = require("esbuild");
const { chromium } = require("playwright");
const account = "11111111-1111-4111-8111-111111111111";
const other = "99999999-9999-4999-8999-999999999999";
const session = "22222222-2222-4222-8222-222222222222";
const material = "33333333-3333-4333-8333-333333333333";
const entry = `
import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ViewReadCacheProvider,useMemoryRead} from './hooks/use-retained-state';
import {invalidatePrivateReads,clearDeviceResults,removeResourceResults,revalidateResultQueries} from './lib/device-result-cache';
import {privateWriteCoordinator} from './lib/private-write-coordinator';
import {ContinueLearning} from './app/account/ContinueLearning';
import {TaskDetailView} from './app/task-detail-view';
const first=${JSON.stringify(account)}, second=${JSON.stringify(other)};
function KeyHarness(){const [key,setKey]=useState('A');const read=useMemoryRead('tasks:key:'+key,async()=>{window.keyReads.push(key);await new Promise(r=>setTimeout(r,120));return key},{enabled:true,timeoutMs:5000});return <div><button onClick={()=>setKey('B')}>key B</button><span data-testid='key-result'>{read.value||'loading'}</span></div>}
function App(){const [screen,setScreen]=useState('home'), [owner,setOwner]=useState(first), [revision,setRevision]=useState('v1'), [scopeRevision,setScopeRevision]=useState(0); window.remountScope=()=>setScopeRevision(v=>v+1); window.beginWrite=()=>{const scope=JSON.stringify([owner,'synthetic']);const finish=privateWriteCoordinator.begin(scope,['tasks:']);window.dispatchEvent(new CustomEvent('workbench-write-activity',{detail:{accountId:owner,active:true}}));invalidatePrivateReads(owner,['tasks:'],{deferRefresh:true});window.endWrite=()=>{const settled=finish();window.dispatchEvent(new CustomEvent('workbench-write-activity',{detail:{accountId:owner,active:privateWriteCoordinator.hasActive(scope)}}));if(settled){invalidatePrivateReads(owner,settled);revalidateResultQueries(owner,settled)}};}; window.bumpVersion=()=>setRevision('v2'); window.invalidate=(prefix)=>invalidatePrivateReads(owner,[prefix]); window.clearReads=()=>clearDeviceResults(owner); window.finishWrite=(prefix)=>revalidateResultQueries(owner,[prefix]); window.removeResource=(id)=>removeResourceResults(owner,id);
return <ViewReadCacheProvider scope={owner+':'+scopeRevision} accountId={owner} sessionToken='synthetic'>
<button onClick={()=>setScreen('home')}>home</button><button onClick={()=>setScreen('task')}>task</button><button onClick={()=>setScreen('dualtask')}>dualtask</button><button onClick={()=>setScreen('away')}>away</button><button onClick={()=>setScreen('key')}>key</button><button onClick={()=>setOwner(owner===first?second:first)}>switch</button>
{screen==='key' && <KeyHarness/>}
{screen==='home' && <ContinueLearning principal={{kind:'account',accountId:owner}} csrfToken='synthetic' onResume={()=>{}} onReport={()=>{}} onHistory={()=>{}} onCourses={()=>{}} />}
{screen==='dualtask' && <><TaskDetailView taskId='aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa' data={{userRole:'user',account:{id:owner},courses:[],tasks:[{id:'task-1',version:'v1'},{id:'task-2',pageId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',version:revision}]}} onBack={()=>true}/><TaskDetailView taskId='aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa' data={{userRole:'user',account:{id:owner},courses:[],tasks:[{id:'task-1',version:'v1'},{id:'task-2',pageId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',version:revision}]}} onBack={()=>true}/></>}
{screen==='task' && <TaskDetailView taskId='task-1' data={{userRole:'user',account:{id:owner},courses:[],tasks:[{id:'task-1',version:'v1'},{id:'task-2',pageId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',version:revision}]}} onBack={()=>{setScreen('home');return true}} />}
</ViewReadCacheProvider>}
createRoot(document.getElementById('root')).render(<App/>);
`;
const fakeClient = `
export class LearningClientError extends Error {constructor(code){super(code);this.code=code}}
export const canUsePrivateLearning=()=>true;
export function createLearningClient({accountId,signal}) {
 const wait=(kind,result)=> new Promise((resolve,reject)=>{ window.counts[kind]++; const timer=setTimeout(()=>resolve(result),250); signal.addEventListener('abort',()=>{if(!window.ignoreAbort){clearTimeout(timer);reject(new Error('aborted'))}},{once:true}); });
 return {history:()=>wait('history',[{sessionId:'${session}',state:'active',updatedAt:'2026-10-29T10:00:00Z',summary:{materialVersionId:'${material}',materialTitle:'Synthetic '+accountId,sourceAvailable:true,readOnly:false,answeredQuestions:0,totalQuestions:1}}]), session:()=>wait('session',{ownerId:accountId,sessionId:'${session}',revision:'rev',updatedAt:'2026-10-29T10:00:00Z',state:'active',readOnly:false,mode:'recall',source:{selection:{materialVersionId:'${material}'},questions:[{questionId:'q1',prompt:'Synthetic'}]},answers:[],job:null}).then(value=>{if(window.learningFailure)throw new LearningClientError(window.learningFailure);return value;})};
}`;
const compiled = await build({
  stdin: { contents: entry, resolveDir: app, loader: "tsx" },
  bundle: true,
  outfile: "app.js",
  write: false,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [
    {
      name: "fake-learning",
      setup(build) {
        // The shared history reader imports the same client by relative path.
        build.onResolve({ filter: /^\.\/client$/ }, ({ importer }) =>
          importer.endsWith("/learning/shared-history.ts")
            ? { path: "learning-client", namespace: "fixture" }
            : undefined,
        );
        build.onResolve({ filter: /^@\/lib\/learning\/client$/ }, () => ({
          path: "learning-client",
          namespace: "fixture",
        }));
        build.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
          contents: fakeClient,
          loader: "js",
        }));
      },
    },
  ],
});
const server = http.createServer((req, res) => {
  if (req.url === "/app.js") {
    res.writeHead(200, { "content-type": "text/javascript" });
    res.end(
      compiled.outputFiles.find((file) => file.path.endsWith("app.js"))
        .contents,
    );
    return;
  }
  res.writeHead(200, { "content-type": "text/html" });
  res.end(
    '<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div><script>window.counts={history:0,session:0,task:0};window.keyReads=[]</script><script src="/app.js"></script>',
  );
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  executablePath: "/usr/bin/chromium",
  args: ["--no-sandbox"],
  headless: true,
});
test(
  "warm navigation keeps confirmed content, deduplicates reads and scopes identity",
  { timeout: 30000 },
  async (t) => {
    t.after(async () => {
      await browser.close();
      await new Promise((r) => server.close(r));
    });
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    let taskOwner = account,
      taskVersion = "",
      taskFail = false,
      taskForbidden = false;
    await page.route("**/api/local/tasks/detail?*", async (route) => {
      await page.evaluate(() => window.counts.task++);
      await new Promise((r) => setTimeout(r, 250));
      if (taskForbidden) {
        await route.fulfill({
          status: 403,
          json: { error: "Synthetic forbidden" },
        });
        return;
      }
      if (taskFail) {
        await route.fulfill({
          status: 503,
          json: { error: "Synthetic failure" },
        });
        return;
      }
      await route.fulfill({
        json: {
          ownerId: taskOwner,
          task: {
            id: "task-1",
            title: "Synthetic task " + taskOwner + taskVersion,
            completed: false,
          },
          body: {
            state: "complete",
            blocks: [
              {
                type: "paragraph",
                richText: [{ text: "Synthetic task body" }],
                children: [],
              },
            ],
            warnings: [],
          },
          source: { url: null, editedAt: null },
          readOnly: true,
        },
      });
    });
    await page.goto(origin);
    await page.getByText("Synthetic " + account, { exact: true }).waitFor();
    await page.getByRole("button", { name: "task", exact: true }).click();
    await page
      .getByRole("heading", { name: "Synthetic task " + account })
      .waitFor();
    await page.getByRole("button", { name: "away", exact: true }).click();
    const start = Date.now();
    await page.getByRole("button", { name: "task", exact: true }).click();
    await page
      .getByRole("heading", { name: "Synthetic task " + account })
      .waitFor();
    const taskMs = Date.now() - start;
    await page.getByRole("button", { name: "away", exact: true }).click();
    const start2 = Date.now();
    await page.getByRole("button", { name: "home", exact: true }).click();
    await page.getByText("Synthetic " + account, { exact: true }).waitFor();
    const homeMs = Date.now() - start2;
    const counts = await page.evaluate(() => ({ ...window.counts }));
    console.log("MEASURE " + JSON.stringify({ counts, taskMs, homeMs }));
    if (process.env.BASELINE === "1") {
      assert.deepEqual(counts, { history: 2, session: 2, task: 2 });
      return;
    }
    assert.deepEqual(counts, { history: 1, session: 1, task: 1 });
    for (let i = 0; i < 3; i++) {
      await page.getByRole("button", { name: "task", exact: true }).click();
      await page
        .getByRole("heading", { name: "Synthetic task " + account })
        .waitFor();
      await page.getByRole("button", { name: "home", exact: true }).click();
      await page.getByText("Synthetic " + account, { exact: true }).waitFor();
    }
    assert.deepEqual(await page.evaluate(() => ({ ...window.counts })), counts);
    await page.getByRole("button", { name: "away", exact: true }).click();
    await page.evaluate(() => {
      window.invalidate("learning:");
      window.finishWrite("learning:");
    });
    await page.waitForFunction(
      () => window.counts.history === 2 && window.counts.session === 2,
    );
    await page.getByRole("button", { name: "home", exact: true }).click();
    await page.getByText("Synthetic " + account, { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.counts.history), 2);
    assert.equal(await page.evaluate(() => window.counts.session), 2);
    // The non-idle-callback fallback also performs a single deferred refresh.
    await page.getByRole("button", { name: "away", exact: true }).click();
    await page.evaluate(() => {
      window.savedIdle = window.requestIdleCallback;
      window.requestIdleCallback = undefined;
      window.invalidate("learning:");
      window.finishWrite("learning:");
    });
    await page.waitForFunction(
      () => window.counts.history === 3 && window.counts.session === 3,
    );
    await page.evaluate(() => {
      window.requestIdleCallback = window.savedIdle;
    });
    await page.getByRole("button", { name: "home", exact: true }).click();
    await page.getByText("Synthetic " + account, { exact: true }).waitFor();
    // Confirmed deletion or source loss must remove the obsolete action.
    await page.evaluate(() => {
      window.learningFailure = "NOT_FOUND";
      window.invalidate("learning:");
    });
    await page
      .getByRole("button", { name: "重新读取最近学习", exact: true })
      .waitFor();
    assert.equal(
      await page.getByText("Synthetic " + account, { exact: true }).count(),
      0,
    );
    await page.evaluate(() => {
      window.learningFailure = null;
    });
    await page
      .getByRole("button", { name: "重新读取最近学习", exact: true })
      .click();
    await page.getByText("Synthetic " + account, { exact: true }).waitFor();
    // Invalidation while unmounted must retain old content while fetching the updated task.
    await page.getByRole("button", { name: "away", exact: true }).click();
    taskVersion = " updated";
    await page.evaluate(() => window.invalidate("tasks:"));
    await page.getByRole("button", { name: "task", exact: true }).click();
    await page
      .getByRole("heading", { name: "Synthetic task " + account })
      .waitFor();
    await page
      .getByRole("heading", { name: "Synthetic task " + account + " updated" })
      .waitFor();
    assert.equal(await page.evaluate(() => window.counts.task), 2);
    // A background failure preserves the last confirmed content and offers retry.
    taskFail = true;
    await page.evaluate(() => window.invalidate("tasks:"));
    await page
      .getByText("更新失败，显示上次读取的内容。", { exact: false })
      .waitFor();
    await page
      .getByRole("heading", { name: "Synthetic task " + account + " updated" })
      .waitFor();
    taskFail = false;
    await page.getByRole("button", { name: "重试", exact: true }).click();
    await page
      .getByText("更新失败，显示上次读取的内容。", { exact: false })
      .waitFor({ state: "detached" });
    await page.evaluate(() => {
      window.authExpired = 0;
      window.addEventListener(
        "workbench-auth-expired",
        () => window.authExpired++,
      );
    });
    taskForbidden = true;
    await page.evaluate(() => window.invalidate("tasks:"));
    await page.getByRole("heading", { name: "任务详情暂时无法读取" }).waitFor();
    assert.equal(await page.evaluate(() => window.authExpired), 0);
    assert.equal(
      await page
        .getByRole("heading", {
          name: "Synthetic task " + account + " updated",
        })
        .count(),
      0,
    );
    taskForbidden = false;
    await page.getByRole("button", { name: "重试读取详情" }).click();
    await page
      .getByRole("heading", { name: "Synthetic task " + account + " updated" })
      .waitFor();
    // Two simultaneous views of one task share the same in-flight request.
    const beforeDual = await page.evaluate(() => window.counts.task);
    await page.getByRole("button", { name: "dualtask", exact: true }).click();
    await page
      .getByRole("heading", { name: "Synthetic task " + account + " updated" })
      .first()
      .waitFor();
    assert.equal(
      (await page.evaluate(() => window.counts.task)) - beforeDual,
      1,
    );
    const beforeVersion = await page.evaluate(() => window.counts.task);
    taskVersion = " v2";
    await page.evaluate(() => window.bumpVersion());
    await page.waitForFunction(
      (title) =>
        [...document.querySelectorAll(".task-detail-heading h1")].filter(
          (e) => e.textContent === title,
        ).length === 2,
      "Synthetic task " + account + " v2",
    );
    assert.equal(
      (await page.evaluate(() => window.counts.task)) - beforeVersion,
      1,
    );
    taskVersion = " updated";
    taskFail = true;
    await page.evaluate(() => window.invalidate("tasks:"));
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll("[role=status]")].filter((e) =>
          e.textContent.includes("更新失败，显示上次读取的内容"),
        ).length === 2,
    );
    taskFail = false;
    await page
      .getByRole("button", { name: "重试", exact: true })
      .first()
      .click();
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll("[role=status]")].filter((e) =>
          e.textContent.includes("更新失败，显示上次读取的内容"),
        ).length === 0,
    );
    // Clearing while a read is pending cannot revive the old content. One retry updates both consumers.
    const pendingAt = await page.evaluate(() => window.counts.task);
    await page.evaluate(() => window.invalidate("tasks:"));
    await page.waitForFunction((n) => window.counts.task > n, pendingAt);
    await page.evaluate(() => window.clearReads());
    await page.waitForTimeout(400);
    assert.equal(
      await page
        .getByRole("heading", {
          name: "Synthetic task " + account + " updated",
        })
        .count(),
      0,
    );
    assert.equal(
      await page
        .getByRole("button", { name: "重试读取详情", exact: true })
        .count(),
      2,
    );
    await page
      .getByRole("button", { name: "重试读取详情", exact: true })
      .first()
      .click();
    await page.waitForFunction(
      () => document.querySelectorAll(".task-detail-heading").length === 2,
    );
    await page.getByRole("button", { name: "home", exact: true }).click();
    await page.getByText("Synthetic " + account, { exact: true }).waitFor();
    await page.evaluate((id) => window.removeResource(id), material);
    assert.equal(
      await page.getByText("Synthetic " + account, { exact: true }).count(),
      0,
    );
    taskVersion = "";
    taskOwner = other;
    await page.getByRole("button", { name: "switch", exact: true }).click();
    await page.getByText("Synthetic " + other, { exact: true }).waitFor();
    assert.equal(
      await page.getByText("Synthetic " + account, { exact: true }).count(),
      0,
    );
    await page.getByRole("button", { name: "task", exact: true }).click();
    await page
      .getByRole("heading", { name: "Synthetic task " + other })
      .waitFor();
    assert.equal(
      await page
        .getByRole("heading", { name: "Synthetic task " + account })
        .count(),
      0,
    );
    assert.equal(
      await page.evaluate(() =>
        Object.keys(localStorage).some(
          (x) => x.includes("continuation") || x.includes("task-1"),
        ),
      ),
      false,
    );
    // Hidden tabs do not start the idle refresh; returning starts only the needed read.
    await page.getByRole("button", { name: "away", exact: true }).click();
    const beforeHidden = await page.evaluate(() => window.counts.task);
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "hidden",
      });
      window.invalidate("tasks:");
      window.finishWrite("tasks:");
    });
    await page.waitForTimeout(600);
    assert.equal(await page.evaluate(() => window.counts.task), beforeHidden);
    await page.evaluate(() => {
      delete document.visibilityState;
    });
    // A deleted resource cannot be revived by a late first-read response, even if the adapter ignores abort.
    await page.evaluate(() => {
      window.clearReads();
      window.ignoreAbort = true;
    });
    const beforeLate = await page.evaluate(() => window.counts.history);
    await page.getByRole("button", { name: "home", exact: true }).click();
    await page.waitForFunction((n) => window.counts.history > n, beforeLate);
    await page.evaluate((id) => window.removeResource(id), material);
    await page.waitForTimeout(700);
    assert.equal(
      await page.getByText("Synthetic " + other, { exact: true }).count(),
      0,
    );
    // A provider remount during the same session's write waits for the affected write to settle.
    await page.getByRole("button", { name: "away", exact: true }).click();
    await page.evaluate(() => {
      window.ignoreAbort = false;
      window.clearReads();
      window.beginWrite();
      window.remountScope();
    });
    const beforeBlocked = await page.evaluate(() => window.counts.task);
    await page.getByRole("button", { name: "task", exact: true }).click();
    await page.getByRole("heading", { name: "正在读取任务详情…" }).waitFor();
    await page.waitForTimeout(400);
    assert.equal(await page.evaluate(() => window.counts.task), beforeBlocked);
    await page.evaluate(() => window.endWrite());
    await page
      .getByRole("heading", { name: "Synthetic task " + other })
      .waitFor();
    assert.equal(
      await page.evaluate(() => window.counts.task),
      beforeBlocked + 1,
    );
    // A late 401 from the former account cannot expire the current account.
    await page.getByRole("button", { name: "away", exact: true }).click();
    await page.getByRole("button", { name: "switch", exact: true }).click();
    await page.evaluate(() => {
      window.pendingFetch = [];
      window.authExpired = 0;
      window.addEventListener(
        "workbench-auth-expired",
        () => window.authExpired++,
      );
      window.fetch = () =>
        new Promise((resolve) => window.pendingFetch.push(resolve));
    });
    await page.getByRole("button", { name: "task", exact: true }).click();
    await page.waitForFunction(() => window.pendingFetch.length === 1);
    await page.getByRole("button", { name: "switch", exact: true }).click();
    await page.waitForFunction(() => window.pendingFetch.length === 2);
    await page.evaluate(
      (owner) =>
        window.pendingFetch[1](
          Response.json({
            ownerId: owner,
            task: {
              id: "task-1",
              title: "Current account task",
              completed: false,
            },
            body: { state: "complete", blocks: [], warnings: [] },
            source: { url: null },
            readOnly: true,
          }),
        ),
      other,
    );
    await page.getByRole("heading", { name: "Current account task" }).waitFor();
    await page.evaluate(() =>
      window.pendingFetch[0](new Response("", { status: 401 })),
    );
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => window.authExpired), 0);
    await page.getByRole("heading", { name: "Current account task" }).waitFor();
    // Switching a mounted component's key must not make its old background loader read the new key.
    await page.getByRole("button", { name: "key", exact: true }).click();
    await page
      .getByTestId("key-result")
      .getByText("A", { exact: true })
      .waitFor();
    for (const width of [375, 1280]) {
      const view = await browser.newPage({ viewport: { width, height: 900 } });
      await view.route("**/api/local/tasks/detail?*", async (route) => {
        await view.evaluate(() => window.counts.task++);
        await new Promise((resolve) => setTimeout(resolve, 250));
        await route.fulfill({
          json: {
            ownerId: account,
            task: { id: "task-1", title: "Synthetic task", completed: false },
            body: { state: "complete", blocks: [], warnings: [] },
            source: { url: null },
            readOnly: true,
          },
        });
      });
      await view.goto(origin);
      await view.getByText("Synthetic " + account, { exact: true }).waitFor();
      await view.getByRole("button", { name: "task", exact: true }).click();
      await view
        .getByRole("heading", { name: "Synthetic task", exact: true })
        .waitFor();
      await view.getByRole("button", { name: "away", exact: true }).click();
      await view.getByRole("button", { name: "task", exact: true }).click();
      await view
        .getByRole("heading", { name: "Synthetic task", exact: true })
        .waitFor();
      assert.equal(await view.evaluate(() => window.counts.task), 1);
      await view.screenshot({ path: `/tmp/repeated-task-${width}.png` });
      await view.close();
    }
    await page.getByRole("button", { name: "key B", exact: true }).click();
    await page
      .getByTestId("key-result")
      .getByText("B", { exact: true })
      .waitFor();
    await page.getByRole("button", { name: "away", exact: true }).click();
    const oldCount = await page.evaluate(() => window.keyReads.length);
    await page.evaluate(() => {
      window.invalidate("tasks:");
      window.finishWrite("tasks:");
    });
    await page.waitForFunction(
      (n) => window.keyReads.length >= n + 2,
      oldCount,
    );
    const refreshed = await page.evaluate(() =>
      window.keyReads.slice(-2).sort(),
    );
    assert.deepEqual(refreshed, ["A", "B"]);
    await page.getByRole("button", { name: "key", exact: true }).click();
    await page
      .getByTestId("key-result")
      .getByText("A", { exact: true })
      .waitFor();
  },
);
