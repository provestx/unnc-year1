// Browser and local HTTP only. No real account or remote requests.
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
const root = path.resolve(import.meta.dirname, "../..");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "review-deadline-retry-"));
const require = createRequire(path.join(root, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");
await build({
  stdin: {
    resolveDir: root,
    loader: "tsx",
    contents: `
import React,{useState} from 'react';import{createRoot}from'react-dom/client';
import{useTaskDeadlineMutation}from'./hooks/use-task-deadline-mutation';import{ViewReadCacheProvider}from'./hooks/use-retained-state';import{TodayCalendar}from'./app/account/TodayCalendar';
function App(){const [task,setTask]=useState({id:'site_11111111-1111-4111-8111-111111111111',pageId:'site_11111111-1111-4111-8111-111111111111',version:'v1',title:'synthetic review',completed:false,archived:false,reviewLink:{sessionId:'synthetic'}});const [notice,setNotice]=useState('');const [visible,setVisible]=useState(true);const save=useTaskDeadlineMutation('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','synthetic-csrf',()=>{});window.refreshTask=(change={})=>setTask(t=>({...t,version:'v2',...change}));window.show=()=>setVisible(true);return <><button onClick={()=>setVisible(false)}>取消</button>{visible&&<><button onClick={()=>void save(task,'2026-12-13',true).then(value=>(window.lastSaved=value,setNotice('saved')),e=>(window.failCount=(window.failCount||0)+1,setNotice(e.message)))}>保存日期</button><button onClick={()=>void save(task,'2026-12-14',true).then(value=>(window.lastSaved=value,setNotice('saved')),e=>(window.failCount=(window.failCount||0)+1,setNotice(e.message)))}>其他日期</button></>}<p role="status">{notice}</p></>};
function CalendarApp(){const account=location.search.includes('other')?'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb':'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';const [task,setTask]=useState({id:'site_11111111-1111-4111-8111-111111111111',pageId:'site_11111111-1111-4111-8111-111111111111',version:'v1',title:'synthetic review',due:null,completed:false,archived:false,reviewLink:{sessionId:'synthetic',materialVersionId:'material'}});const [,bump]=useState(0);const [notice,setNotice]=useState('');const save=useTaskDeadlineMutation(account,'synthetic-csrf',()=>{});window.finishTask=(change)=>setTask(t=>({...t,version:'v3',due:'2026-12-31',...change}));const schedule=async(t,d)=>{try{return await save(t,d,true)}finally{bump(x=>x+1)}};const confirm=async(id)=>{try{window.lastSaved=await save.retryReview(id);setNotice('已确认原排期，任务当前状态以最新记录为准。')}finally{bump(x=>x+1)}};return <TodayCalendar today='2026-11-01' tasks={[task]} calendar={{activity:{},coverage:'partial',reviewCoverage:'partial',reviews:[],provenance:{materials:[{materialVersionId:'material',title:'synthetic'}],activeSessionIds:['synthetic'],taskSources:[]}}} initialView={{selected:'2026-11-01',module:'review'}} onTask={()=>{}} onReview={()=>{}} onScheduleTask={schedule} pendingReviews={save.pendingReviews()} onConfirmPendingReview={confirm} pendingReviewNotice={save.storageWarning()||notice}/>};
createRoot(document.getElementById('root')).render(<ViewReadCacheProvider scope='synthetic' accountId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' sessionToken='synthetic-csrf'>{location.search ? <CalendarApp/> : <App/>}</ViewReadCacheProvider>);`,
  },
  outfile: path.join(dir, "app.js"),
  bundle: true,
  platform: "browser",
  jsx: "automatic",
  alias: { "@": root },
  nodePaths: [path.join(root, "node_modules")],
  loader: { ".css": "empty" },
});
const calls = [];
let first;
let rejectFirst = false;
let terminal = null;
let forgedProof = false;
const server = http.createServer(async (req, res) => {
  if (req.url === "/app.js") {
    res.setHeader("Content-Type", "text/javascript");
    return res.end(fs.readFileSync(path.join(dir, "app.js")));
  }
  if (req.url === "/api/local/v2/tasks/save") {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    calls.push(body);
    res.setHeader("Content-Type", "application/json");
    if (rejectFirst) {
      rejectFirst = false;
      res.writeHead(409);
      return res.end(
        JSON.stringify({
          contractVersion: "unnc-stage2-v1",
          error: {
            code: "REVISION_CONFLICT",
            retryable: false,
            requestId: "11111111-1111-4111-8111-111111111111",
          },
        }),
      );
    }
    if (!first) {
      first = body;
      res.writeHead(503);
      return res.end("{}");
    }
    if (JSON.stringify(body) !== JSON.stringify(first)) {
      res.writeHead(409);
      return res.end("{}");
    }
    const committedTask = {
      id: body.pageId,
      pageId: body.pageId,
      title: "synthetic review",
      version: "v2",
      savedAt: "2026-11-01T00:00:00.000Z",
      due: body.patch.due,
      completed: false,
      archived: false,
    };
    return res.end(
      JSON.stringify({
        saved: true,
        operationId: body.opId,
        task: terminal
          ? { ...committedTask, ...terminal, version: "v3", due: "2026-12-31" }
          : committedTask,
        committedTask: forgedProof
          ? { ...committedTask, due: "2026-01-01" }
          : committedTask,
      }),
    );
  }
  res.end('<div id="root"></div><script src="/app.js"></script>');
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const browser = await chromium.launch({
  executablePath: "/usr/bin/chromium",
  headless: true,
  args: ["--no-sandbox"],
});
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.getByRole("button", { name: "保存日期" }).click();
  await page.getByText("排期结果尚未确认，请重试原操作。").waitFor();
  await page.evaluate(() => window.refreshTask());
  await page.getByRole("button", { name: "其他日期" }).click();
  await page.getByText("上次排期尚未确认，请先重试原操作。").waitFor();
  assert.equal(calls.length, 1);
  await page.getByRole("button", { name: "取消" }).click();
  await page.evaluate(() => window.show());
  await page.getByRole("button", { name: "保存日期" }).click();
  await page.getByText("saved", { exact: true }).waitFor();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], calls[0]);
  await page.close();
  calls.length = 0;
  first = undefined;
  rejectFirst = true;
  const denied = await browser.newPage();
  denied.setDefaultTimeout(5000);
  await denied.goto(`http://127.0.0.1:${server.address().port}`);
  await denied.getByRole("button", { name: "保存日期" }).click();
  await denied
    .getByText("任务已更新，请刷新列表后再安排。", { exact: true })
    .waitFor();
  await denied.evaluate(() => window.refreshTask());
  await denied.getByRole("button", { name: "其他日期" }).evaluate((button) => {
    button.click();
    button.click();
  });
  await denied
    .getByText("排期结果尚未确认，请重试原操作。", { exact: true })
    .waitFor();
  assert.equal(calls.length, 2);
  assert.notEqual(calls[1].opId, calls[0].opId);
  assert.equal(calls[1].baseVersion, "v2");
  assert.equal(calls[1].patch.due, "2026-12-14");
  await denied.getByRole("button", { name: "其他日期" }).click();
  await denied.getByText("saved", { exact: true }).waitFor();
  assert.deepEqual(calls[2], calls[1]);
  await denied.close();
  for (const change of [{ completed: true }, { archived: true }]) {
    calls.length = 0;
    first = undefined;
    terminal = change;
    const changed = await browser.newPage();
    changed.setDefaultTimeout(5000);
    await changed.goto(`http://127.0.0.1:${server.address().port}`);
    await changed.getByRole("button", { name: "保存日期" }).click();
    await changed.getByText("排期结果尚未确认，请重试原操作。").waitFor();
    await changed.evaluate((value) => window.refreshTask(value), change);
    await changed.getByRole("button", { name: "保存日期" }).click();
    await changed.getByText("saved", { exact: true }).waitFor();
    assert.deepEqual(calls[1], calls[0]);
    assert.equal(
      await changed.evaluate(() => window.lastSaved.due),
      "2026-12-31",
    );
    assert.equal(
      await changed.evaluate(
        (key) => window.lastSaved[key],
        Object.keys(change)[0],
      ),
      true,
    );
    await changed.close();
  }
  for (const change of [{ completed: true }, { archived: true }]) {
    calls.length = 0;
    first = undefined;
    terminal = change;
    const ui = await browser.newPage();
    ui.setDefaultTimeout(5000);
    await ui.goto(`http://127.0.0.1:${server.address().port}/?calendar=1`);
    await ui.getByRole("button", { name: "调整复习日期", exact: true }).click();
    const edit = ui.getByRole("region", { name: "调整复习日期" });
    await edit.getByLabel("复习日期", { exact: true }).fill("2026-12-13");
    await edit.getByRole("button", { name: "保存日期" }).click();
    await ui.getByRole("region", { name: "待确认的复习排期" }).waitFor();
    await ui.reload();
    await ui.getByRole("region", { name: "待确认的复习排期" }).waitFor();
    await ui.evaluate((value) => window.finishTask(value), change);
    await ui.getByRole("button", { name: "确认之前的排期" }).click();
    await ui
      .getByText("已确认原排期，任务当前状态以最新记录为准。", { exact: true })
      .waitFor();
    assert.deepEqual(calls[1], calls[0]);
    assert.equal(await ui.evaluate(() => window.lastSaved.due), "2026-12-31");
    assert.equal(
      await ui.evaluate((key) => window.lastSaved[key], Object.keys(change)[0]),
      true,
    );
    await ui.close();
  }
  calls.length = 0;
  first = undefined;
  terminal = null;
  const isolated = await browser.newPage();
  await isolated.goto(`http://127.0.0.1:${server.address().port}/?calendar=1`);
  await isolated
    .getByRole("button", { name: "调整复习日期", exact: true })
    .click();
  await isolated.getByLabel("复习日期", { exact: true }).fill("2026-12-13");
  await isolated
    .getByRole("region", { name: "调整复习日期" })
    .getByRole("button", { name: "保存日期" })
    .click();
  await isolated.getByRole("region", { name: "待确认的复习排期" }).waitFor();
  await isolated.goto(
    `http://127.0.0.1:${server.address().port}/?calendar=other`,
  );
  await isolated.waitForTimeout(200);
  assert.equal(
    await isolated.getByRole("region", { name: "待确认的复习排期" }).count(),
    0,
  );
  await isolated.goto(`http://127.0.0.1:${server.address().port}/?calendar=1`);
  await isolated.getByRole("region", { name: "待确认的复习排期" }).waitFor();
  await isolated.getByRole("button", { name: "确认之前的排期" }).click();
  await isolated
    .getByText("已确认原排期，任务当前状态以最新记录为准。", { exact: true })
    .waitFor();
  assert.deepEqual(calls[1], calls[0]);
  await isolated.evaluate(() =>
    sessionStorage.setItem(
      "review-deadline-pending:v1:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      "{broken",
    ),
  );
  await isolated.reload();
  await isolated.getByText(/待确认排期的本地记录不可读取/).waitFor();
  await isolated
    .getByRole("button", { name: "调整复习日期", exact: true })
    .click();
  await isolated.getByLabel("复习日期", { exact: true }).fill("2026-12-13");
  await isolated
    .getByRole("region", { name: "调整复习日期" })
    .getByRole("button", { name: "保存日期" })
    .click();
  assert.equal(calls.length, 2);
  assert.equal(
    await isolated.evaluate(() =>
      sessionStorage.getItem(
        "review-deadline-pending:v1:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      ),
    ),
    "{broken",
  );
  await isolated.close();
  const inaccessible = await browser.newPage();
  await inaccessible.addInitScript(() => {
    Object.defineProperty(window, "sessionStorage", {
      get() {
        throw Error("synthetic storage unavailable");
      },
    });
  });
  await inaccessible.goto(
    `http://127.0.0.1:${server.address().port}/?calendar=1`,
  );
  await inaccessible.getByText(/待确认排期的本地记录不可读取/).waitFor();
  await inaccessible
    .getByRole("button", { name: "调整复习日期", exact: true })
    .click();
  await inaccessible.getByLabel("复习日期", { exact: true }).fill("2026-12-13");
  await inaccessible
    .getByRole("region", { name: "调整复习日期" })
    .getByRole("button", { name: "保存日期" })
    .click();
  assert.equal(calls.length, 2);
  await inaccessible.close();
  const readonlyStorage = await browser.newPage();
  await readonlyStorage.addInitScript(() => {
    Storage.prototype.setItem = () => {
      throw Error("synthetic quota error");
    };
  });
  await readonlyStorage.goto(
    `http://127.0.0.1:${server.address().port}/?calendar=1`,
  );
  await readonlyStorage
    .getByRole("button", { name: "调整复习日期", exact: true })
    .click();
  await readonlyStorage
    .getByLabel("复习日期", { exact: true })
    .fill("2026-12-13");
  await readonlyStorage
    .getByRole("region", { name: "调整复习日期" })
    .getByRole("button", { name: "保存日期" })
    .click();
  await readonlyStorage
    .getByText(/无法保存待确认排期/)
    .first()
    .waitFor();
  assert.equal(calls.length, 2);
  await readonlyStorage.close();
  calls.length = 0;
  first = undefined;
  terminal = null;
  forgedProof = false;
  const invalid = await browser.newPage();
  invalid.setDefaultTimeout(5000);
  await invalid.goto(`http://127.0.0.1:${server.address().port}`);
  await invalid.getByRole("button", { name: "保存日期" }).click();
  await invalid.getByText("排期结果尚未确认，请重试原操作。").waitFor();
  forgedProof = true;
  await invalid.getByRole("button", { name: "保存日期" }).click();
  await invalid.waitForFunction(() => window.failCount === 2);
  assert.equal(await invalid.getByText("saved", { exact: true }).count(), 0);
  assert.equal(calls.length, 2);
  forgedProof = false;
  await invalid.getByRole("button", { name: "保存日期" }).click();
  await invalid.getByText("saved", { exact: true }).waitFor();
  assert.deepEqual(calls[2], calls[0]);
  await invalid.close();
  console.log(
    "PASS lost response, refreshed version, rejected different date, cancel, exact retry",
  );
} finally {
  await browser.close();
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
