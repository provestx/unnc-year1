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
function CalendarApp(){const [available,setAvailable]=useState(true);window.setAvailable=setAvailable;const account=location.search.includes('other')?'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb':'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';const [task,setTask]=useState({id:'site_11111111-1111-4111-8111-111111111111',pageId:'site_11111111-1111-4111-8111-111111111111',version:'v1',title:'synthetic review',due:null,completed:false,archived:false,reviewLink:{sessionId:'synthetic',materialVersionId:'material'}});const [,bump]=useState(0);const [notice,setNotice]=useState('');const save=useTaskDeadlineMutation(account,'synthetic-csrf',()=>{});window.finishTask=(change)=>setTask(t=>({...t,version:'v3',due:'2026-12-31',...change}));const schedule=async(t,d,cancel)=>{try{return await save(t,d,true,cancel)}finally{bump(x=>x+1)}};const confirm=async(id)=>{try{window.lastSaved=await save.retryReview(id);setNotice('已确认原排期，任务当前状态以最新记录为准。')}catch(e){setNotice(e.message);throw e}finally{bump(x=>x+1)}};return <TodayCalendar today='2026-11-01' tasks={[task]} calendar={{activity:{},coverage:'partial',reviewCoverage:'partial',reviews:[],provenance:{materials:[{materialVersionId:'material',title:'synthetic'}],activeSessionIds:['synthetic'],taskSources:[]}}} initialView={{selected:'2026-11-01',module:'review'}} onTask={()=>{}} onReview={()=>{}} onScheduleTask={schedule} isTaskAvailable={()=>available} pendingReviews={save.pendingReviews()} onConfirmPendingReview={confirm} pendingReviewNotice={save.storageWarning()||notice}/>};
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
let denyNext = 0;
let meAccount = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
let denyMe = 0;
let terminal = null;
let forgedProof = false;
const server = http.createServer(async (req, res) => {
  if (req.url === "/api/local/v2/me") {
    res.setHeader("Content-Type", "application/json");
    if (denyMe) {
      const status = denyMe;
      denyMe = 0;
      res.writeHead(status);
      return res.end("{}");
    }
    return res.end(
      JSON.stringify({
        contractVersion: "unnc-stage2-v1",
        kind: "account",
        accountId: meAccount,
        dataOwner: meAccount,
      }),
    );
  }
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
    if (denyNext) {
      const status = denyNext;
      denyNext = 0;
      res.writeHead(status);
      return res.end(
        JSON.stringify({
          contractVersion: "unnc-stage2-v1",
          error: {
            code: {
              401: "AUTH_REQUIRED",
              403: "FORBIDDEN",
              404: "NOT_FOUND",
              409: "IDEMPOTENCY_CONFLICT",
              422: "INVALID_INPUT",
            }[status],
            retryable: false,
            requestId: "11111111-1111-4111-8111-111111111111",
          },
        }),
      );
    }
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
      archived: body.patch.archived ?? false,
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
  async function closeUnconfirmed(editor) {
    await editor.getByRole("alert").waitFor();
    await editor.getByRole("button", { name: "关闭日期调整" }).click();
  }
  async function editUndated(page) {
    const ledger = page.getByRole("region", { name: "复习与复测" });
    await ledger.locator(".ledger-toggle").click();
    await ledger.getByRole("button", { name: /未定日/ }).click();
    await ledger.getByRole("button", { name: "调整日期", exact: true }).click();
  }
  const stale = await browser.newPage();
  await stale.goto(`http://127.0.0.1:${server.address().port}/?calendar=1`);
  await editUndated(stale);
  const staleEditor = stale.getByRole("dialog", { name: "调整复习日期" });
  const typedDate = staleEditor.getByLabel("复习日期", { exact: true });
  await typedDate.press("ArrowUp");
  await typedDate.fill("2026-12-13");
  await stale.evaluate(() => window.finishTask({}));
  await staleEditor
    .getByRole("alert")
    .filter({ hasText: /复习安排已更新.*2026-12-31/ })
    .waitFor();
  assert.equal(await typedDate.inputValue(), "2026-12-13");
  assert.equal(await typedDate.isDisabled(), true);
  for (const name of ["保存日期", "取消安排"]) {
    assert.equal(
      await staleEditor.getByRole("button", { name }).isDisabled(),
      true,
    );
  }
  await staleEditor.getByRole("button", { name: "关闭日期调整" }).click();
  assert.equal(calls.length, 0);
  await stale.close();

  const sourceCheck = await browser.newPage();
  await sourceCheck.goto(
    `http://127.0.0.1:${server.address().port}/?calendar=1`,
  );
  await editUndated(sourceCheck);
  const sourceEdit = sourceCheck.getByRole("dialog", { name: "调整复习日期" });

  await sourceCheck.evaluate(() => window.setAvailable(false));
  await sourceEdit.getByText("任务来源未确认，请稍候或刷新。").waitFor();
  assert.equal(
    await sourceEdit.getByRole("button", { name: "取消安排" }).isDisabled(),
    true,
  );
  assert.equal(
    await sourceEdit.getByLabel("复习日期", { exact: true }).isDisabled(),
    true,
  );
  assert.equal(calls.length, 0);
  await sourceCheck.evaluate(() => window.setAvailable(true));
  const dateInput = sourceEdit.getByLabel("复习日期", { exact: true });
  await dateInput.focus();
  await dateInput.press("ArrowUp");
  await dateInput.fill("2026-12-13");
  await sourceEdit
    .getByRole("button", { name: "保存日期", exact: true })
    .waitFor();
  assert.equal(calls.length, 0);
  await dateInput.press("Enter");
  await closeUnconfirmed(sourceEdit);
  await sourceCheck.getByRole("region", { name: "待确认的复习排期" }).waitFor();
  assert.equal(calls.length, 1);
  await sourceCheck.close();
  calls.length = 0;
  first = undefined;
  const cancellation = await browser.newPage();
  await cancellation.goto(
    `http://127.0.0.1:${server.address().port}/?calendar=1`,
  );
  await editUndated(cancellation);
  const cancelDialog = cancellation.getByRole("dialog", {
    name: "调整复习日期",
  });
  await cancelDialog.getByRole("button", { name: "取消安排" }).click();
  await cancelDialog.getByRole("button", { name: "重试取消安排" }).click();
  await cancelDialog.waitFor({ state: "hidden" });
  assert.deepEqual(calls[0].patch, { archived: true });
  assert.deepEqual(calls[1], calls[0]);
  await cancellation.close();
  for (const status of [401, 403]) {
    calls.length = 0;
    first = undefined;
    const auth = await browser.newPage();
    auth.setDefaultTimeout(5000);
    await auth.goto(`http://127.0.0.1:${server.address().port}/?calendar=1`);
    await editUndated(auth);
    const edit = auth.getByRole("dialog", { name: "调整复习日期" });
    await edit.getByLabel("复习日期", { exact: true }).fill("2026-12-13");
    await closeUnconfirmed(edit);
    await auth.getByRole("region", { name: "待确认的复习排期" }).waitFor();
    denyMe = status;
    await auth.getByRole("button", { name: "确认之前的排期" }).click();
    await auth
      .getByText(/重新登录.*核对/)
      .first()
      .waitFor();
    assert.equal(calls.length, 1);
    denyNext = status;
    const deniedPost = auth.waitForResponse(
      (r) =>
        r.url().endsWith("/api/local/v2/tasks/save") &&
        r.request().method() === "POST",
    );
    await auth.getByRole("button", { name: "确认之前的排期" }).click();
    assert.equal((await deniedPost).status(), status);
    await auth
      .getByText(/重新登录.*核对/)
      .first()
      .waitFor();
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1], calls[0]);
    meAccount = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const wrongIdentity = auth.waitForResponse((r) =>
      r.url().endsWith("/api/local/v2/me"),
    );
    await auth.getByRole("button", { name: "确认之前的排期" }).click();
    await wrongIdentity;
    await auth
      .getByText(/重新登录.*核对/)
      .first()
      .waitFor();
    assert.equal(calls.length, 2);
    meAccount = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    await auth.goto(
      `http://127.0.0.1:${server.address().port}/?calendar=other`,
    );
    assert.equal(
      await auth.getByRole("button", { name: "确认之前的排期" }).count(),
      0,
    );
    assert.equal(calls.length, 2);
    await auth.goto(`http://127.0.0.1:${server.address().port}/?calendar=1`);
    await auth.getByRole("button", { name: "确认之前的排期" }).click();
    await auth
      .getByText("已确认原排期，任务当前状态以最新记录为准。", { exact: true })
      .waitFor();
    assert.deepEqual(calls[2], calls[0]);
    await auth.close();
  }
  for (const status of [404, 409, 422]) {
    calls.length = 0;
    first = undefined;
    const pending = await browser.newPage();
    await pending.goto(`http://127.0.0.1:${server.address().port}/?calendar=1`);
    await editUndated(pending);
    const edit = pending.getByRole("dialog", { name: "调整复习日期" });
    await edit.getByLabel("复习日期", { exact: true }).fill("2026-12-13");
    await closeUnconfirmed(edit);
    await pending.getByRole("region", { name: "待确认的复习排期" }).waitFor();
    denyNext = status;
    await pending.getByRole("button", { name: "确认之前的排期" }).click();
    await pending
      .getByText(/原排期结果尚未确认，请核对账号和任务/)
      .first()
      .waitFor();
    await pending.reload();
    await pending.getByRole("button", { name: "确认之前的排期" }).click();
    await pending
      .getByText("已确认原排期，任务当前状态以最新记录为准。", { exact: true })
      .waitFor();
    assert.deepEqual(calls[2], calls[0]);
    await pending.close();
  }
  calls.length = 0;
  first = undefined;
  const conflictAfterUnknown = await browser.newPage();
  await conflictAfterUnknown.goto(
    `http://127.0.0.1:${server.address().port}/?calendar=1`,
  );
  await editUndated(conflictAfterUnknown);
  const conflictEdit = conflictAfterUnknown.getByRole("dialog", {
    name: "调整复习日期",
  });
  await conflictEdit.getByLabel("复习日期", { exact: true }).fill("2026-12-13");
  await closeUnconfirmed(conflictEdit);
  await conflictAfterUnknown
    .getByRole("region", { name: "待确认的复习排期" })
    .waitFor();
  // This case models an unknown transport failure before the first write.
  first = undefined;
  rejectFirst = true;
  await conflictAfterUnknown
    .getByRole("button", { name: "确认之前的排期" })
    .click();
  await conflictAfterUnknown
    .getByText("任务已更新，请刷新列表后再安排。")
    .first()
    .waitFor();
  assert.equal(
    await conflictAfterUnknown
      .getByRole("region", { name: "待确认的复习排期" })
      .count(),
    0,
  );
  await conflictAfterUnknown
    .getByRole("button", { name: "调整日期", exact: true })
    .click();
  await conflictEdit.getByLabel("复习日期", { exact: true }).fill("2026-12-14");
  await closeUnconfirmed(conflictEdit);
  await conflictAfterUnknown
    .getByRole("region", { name: "待确认的复习排期" })
    .waitFor();
  assert.notEqual(calls[2].opId, calls[0].opId);
  await conflictAfterUnknown.close();
  for (const status of [401, 403]) {
    calls.length = 0;
    first = undefined;
    const initial = await browser.newPage();
    await initial.goto(`http://127.0.0.1:${server.address().port}`);
    denyNext = status;
    await initial.getByRole("button", { name: "保存日期" }).click();
    await initial
      .getByText("此次排期未保存，请核对任务状态。", { exact: true })
      .waitFor();
    await initial.getByRole("button", { name: "其他日期" }).click();
    await initial
      .getByText("排期结果尚未确认，请重试原操作。", { exact: true })
      .waitFor();
    assert.notEqual(calls[1].opId, calls[0].opId);
    await initial.close();
  }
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
    await editUndated(ui);
    const edit = ui.getByRole("dialog", { name: "调整复习日期" });
    await edit.getByLabel("复习日期", { exact: true }).fill("2026-12-13");
    await closeUnconfirmed(edit);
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
  await editUndated(isolated);
  await isolated.getByLabel("复习日期", { exact: true }).fill("2026-12-13");
  await closeUnconfirmed(
    isolated.getByRole("dialog", { name: "调整复习日期" }),
  );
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
  await editUndated(isolated);
  await isolated.getByLabel("复习日期", { exact: true }).fill("2026-12-13");
  await closeUnconfirmed(
    isolated.getByRole("dialog", { name: "调整复习日期" }),
  );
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
  await editUndated(inaccessible);
  await inaccessible.getByLabel("复习日期", { exact: true }).fill("2026-12-13");
  await closeUnconfirmed(
    inaccessible.getByRole("dialog", { name: "调整复习日期" }),
  );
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
  await editUndated(readonlyStorage);
  await readonlyStorage
    .getByLabel("复习日期", { exact: true })
    .fill("2026-12-13");
  await closeUnconfirmed(
    readonlyStorage.getByRole("dialog", { name: "调整复习日期" }),
  );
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
