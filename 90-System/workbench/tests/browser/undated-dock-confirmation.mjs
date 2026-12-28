import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import os from "node:os";
import { createRequire } from "node:module";
const root =
    process.env.UNDATED_REVIEW_ROOT ||
    path.resolve(import.meta.dirname, "../.."),
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "undated-confirmed-")),
  evidence =
    process.env.UNDATED_REVIEW_EVIDENCE ||
    path.join(os.tmpdir(), "ux-undated-final-review"),
  req = createRequire(root + "/package.json");
fs.mkdirSync(evidence, { recursive: true });
const { build } = createRequire(req.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = req("playwright");
await build({
  stdin: {
    resolveDir: root,
    loader: "tsx",
    contents: `import{createRoot}from'react-dom/client';import{useState}from'react';import{UndatedTasksDock,undatedAgeDays}from'./app/account/UndatedTasksDock';import{useTaskDeadlineMutation}from'./hooks/use-task-deadline-mutation';import{ViewReadCacheProvider}from'./hooks/use-retained-state';const scenario=new URLSearchParams(location.search).get('case');window.age=undatedAgeDays;window.changed=0;function Owned({owner}){const initial={id:owner==='A'?'site_11111111-1111-4111-8111-111111111111':'site_22222222-2222-4222-8222-222222222222',pageId:owner==='A'?'site_11111111-1111-4111-8111-111111111111':'site_22222222-2222-4222-8222-222222222222',title:owner+' synthetic',due:null,version:'v1',savedAt:'2026-10-15T16:00:00Z',completed:false,archived:false};const[tasks,setTasks]=useState(scenario==='cap'?Array.from({length:10},(_,i)=>({...initial,id:initial.id+'-'+i,pageId:initial.id+'-'+i,title:'Synthetic '+i})):scenario==='filter'?[initial,{...initial,id:'review',reviewLink:{sessionId:'s'}},{...initial,id:'archived',archived:true},{...initial,id:'complete',completed:true},{...initial,id:'dated',due:'2026-10-30'}]:[initial]);const[available,setAvailable]=useState(true);const[unavailable,setUnavailable]=useState([]);window.setUnavailable=id=>setUnavailable(old=>[...old,id]);window.setSnapshot=setTasks;window.setAvailable=setAvailable;const mutate=useTaskDeadlineMutation(owner==='A'?'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa':'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','csrf-'+owner,()=>window.changed++);return <UndatedTasksDock tasks={tasks} taskSnapshot={tasks} today='2026-10-30' selected='2026-11-04' sourceLabel={()=>'手动添加 · 无关联资料'} isTaskAvailable={t=>available&&!unavailable.includes(t.id)} onTask={()=>{}} onScheduleTask={scenario==='missing'?undefined:async(t,d)=>{if(scenario==='false')return false;const saved=await mutate(t,d);setTasks(current=>current.map(row=>row.id===saved.id?saved:row));return saved;}}/>}function App(){const[owner,setOwner]=useState('A');window.switchOwner=()=>setOwner('B');return <ViewReadCacheProvider key={owner} scope={owner} accountId={owner==='A'?'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa':'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'} sessionToken={'csrf-'+owner}><Owned owner={owner}/></ViewReadCacheProvider>};createRoot(document.querySelector('#root')).render(<App/>);`,
  },
  outfile: dir + "/app.js",
  bundle: true,
  platform: "browser",
  jsx: "automatic",
  alias: { "@": root },
  nodePaths: [root + "/node_modules"],
});
const calls = [],
  states = new Map(),
  gates = new Map();
let server;
server = http.createServer(async (request, response) => {
  const u = new URL(request.url, "http://local");
  if (u.pathname === "/app.js") {
    response.setHeader("Content-Type", "text/javascript");
    return response.end(fs.readFileSync(dir + "/app.js"));
  }
  if (u.pathname === "/api/local/v2/tasks/save") {
    const chunks = [];
    for await (const c of request) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks)),
      scenario = new URL(request.headers.referer).searchParams.get("case"),
      owner = request.headers["x-workbench-csrf"];
    calls.push({ scenario, owner, body });
    let state = states.get(scenario + owner) ?? {
      id: body.pageId,
      pageId: body.pageId,
      title: (owner === "csrf-A" ? "A" : "B") + " synthetic",
      version: "v1",
      due: null,
      completed: false,
      archived: false,
      savedAt: new Date().toISOString(),
    };
    const count = calls.filter(
      (c) => c.scenario === scenario && c.owner === owner,
    ).length;
    response.setHeader("Content-Type", "application/json");
    if (
      (scenario === "delayed" ||
        scenario === "switch" ||
        scenario === "double") &&
      count === 1 &&
      owner === "csrf-A"
    )
      await new Promise((r) => gates.set(scenario, r));
    if (
      (scenario === "unknown" ||
        scenario === "independent" ||
        scenario === "pending-target") &&
      count === 1
    ) {
      response.writeHead(503);
      return response.end(JSON.stringify({ error: "unknown" }));
    }
    if (scenario === "proxy" && count === 1) {
      response.writeHead(403);
      return response.end(JSON.stringify({ error: "proxy denied" }));
    }
    if (scenario === "race" && count === 2)
      state = { ...state, version: "manual-v3", due: "2026-12-31" };
    if (body.baseVersion !== state.version) {
      states.set(scenario + owner, state);
      response.writeHead(409);
      return response.end(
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
    state = {
      ...state,
      ...body.patch,
      version: state.version === "v1" ? "v2" : "v3",
      savedAt: new Date().toISOString(),
    };
    states.set(scenario + owner, state);
    return response.end(
      JSON.stringify({ saved: true, operationId: body.opId, task: state }),
    );
  }
  response.setHeader("Content-Type", "text/html");
  const css =
    fs.readFileSync(root + "/app/design-tokens.css", "utf8") +
    fs.readFileSync(root + "/app/account/today-calendar.css", "utf8");
  response.end(
    "<style>*{box-sizing:border-box}body{margin:16px}.calendar-summary{width:100%}" +
      css +
      '</style><div class="paper-workbench"><div class="calendar-summary" id="root"></div></div><script src="/app.js"></script>',
  );
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = "http://127.0.0.1:" + server.address().port,
  browser = await chromium.launch({
    executablePath: "/usr/bin/chromium",
    headless: true,
    args: ["--no-sandbox"],
  });
const results = [];
const open = async (scenario) => {
  const page = await browser.newPage({ timezoneId: "America/New_York" });
  await page.goto(origin + "/?case=" + scenario);
  await page.getByRole("button", { name: /未定日待办/ }).click();
  return page;
};
const own = (scenario) => calls.filter((c) => c.scenario === scenario);
try {
  for (const width of [390, 1280]) {
    const custom = await open("custom-date-" + width);
    await custom.setViewportSize({ width, height: 900 });
    await custom.getByRole("button", { name: "其他日期", exact: true }).click();
    assert.equal(own("custom-date-" + width).length, 0);
    const date = custom.getByLabel("安排日期", { exact: true });
    await date.focus();
    await date.press("ArrowUp");
    await date.fill("2026-12-12");
    await custom
      .getByRole("button", { name: "保存日期", exact: true })
      .waitFor();
    assert.equal(own("custom-date-" + width).length, 0);
    await custom.getByRole("button", { name: "取消", exact: true }).click();
    assert.equal(own("custom-date-" + width).length, 0);
    await custom.getByRole("button", { name: "其他日期", exact: true }).click();
    for (const control of await custom
      .locator(".dock-schedule-actions button")
      .all())
      assert.ok((await control.boundingBox()).height >= 44);
    assert.equal(
      await custom.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    await date.fill("2026-12-13");
    await custom.locator(".dock-toast").waitFor();
    assert.equal(own("custom-date-" + width).length, 1);
    assert.equal(own("custom-date-" + width)[0].body.patch.due, "2026-12-13");
    results.push({
      scenario: "custom-date",
      width,
      cancelPosts: 0,
      explicitDate: "2026-12-13",
      confirmed: true,
    });
    await custom.close();
  }
  let page = await open("false");
  await page.getByRole("button", { name: "纳入今日", exact: true }).click();
  assert.equal(await page.locator(".dock-toast").count(), 0);
  await page.getByRole("button", { name: "重试原排期", exact: true }).waitFor();
  results.push({ scenario: "false", falseSuccessPrevented: true });
  await page.close();
  page = await open("missing");
  assert.ok(
    await page
      .getByRole("button", { name: "纳入今日", exact: true })
      .isDisabled(),
  );
  results.push({ scenario: "missing", disabled: true });
  await page.close();
  page = await open("last");
  await page.getByRole("button", { name: "纳入今日", exact: true }).click();
  await page.locator(".dock-toast").waitFor();
  assert.equal(await page.locator(".dock-item").count(), 0);
  await page.getByRole("button", { name: "撤销", exact: true }).click();
  await page.getByText("已撤销排期。", { exact: true }).waitFor();
  assert.equal(own("last").length, 2);
  assert.equal(own("last")[1].body.baseVersion, "v2");
  assert.equal(own("last")[1].body.patch.due, null);
  assert.equal(await page.locator(".dock-item").count(), 1);
  results.push({
    scenario: "last",
    toastSurvivesEmpty: true,
    undoVersion: "v2",
  });
  await page.close();
  page = await open("unknown");
  await page.getByRole("button", { name: "纳入今日", exact: true }).click();
  await page.getByRole("button", { name: "重试原排期", exact: true }).waitFor();
  assert.equal(await page.locator(".dock-toast").count(), 0);
  await page.getByRole("button", { name: "重试原排期", exact: true }).click();
  await page.locator(".dock-toast").waitFor();
  assert.equal(own("unknown").length, 2);
  assert.deepEqual(own("unknown")[0].body, own("unknown")[1].body);
  results.push({ scenario: "unknown", exactRetry: true, posts: 2 });
  await page.close();
  page = await open("pending-target");
  await page.getByRole("button", { name: "纳入今日", exact: true }).click();
  await page.getByRole("button", { name: "重试原排期", exact: true }).waitFor();
  assert.ok(
    await page
      .getByRole("button", { name: "纳入明天", exact: true })
      .isDisabled(),
  );
  assert.ok(
    await page
      .getByRole("button", { name: "安排至所选日", exact: true })
      .isDisabled(),
  );
  await page.getByRole("button", { name: "重试原排期", exact: true }).click();
  await page.locator(".dock-toast").waitFor();
  assert.equal(own("pending-target").length, 2);
  assert.deepEqual(
    own("pending-target")[0].body,
    own("pending-target")[1].body,
  );
  results.push({
    scenario: "pending-target",
    differentDateDisabled: true,
    originalRetryRemainsReachable: true,
  });
  await page.close();
  page = await open("proxy");
  await page.getByRole("button", { name: "纳入今日", exact: true }).click();
  await page.getByRole("button", { name: "重试原排期", exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.changed), 0);
  await page.getByRole("button", { name: "重试原排期", exact: true }).click();
  await page.locator(".dock-toast").waitFor();
  assert.deepEqual(own("proxy")[0].body, own("proxy")[1].body);
  results.push({ scenario: "proxy", untrusted4xxRetainsExactPending: true });
  await page.close();
  page = await open("independent");
  await page.getByRole("button", { name: "纳入今日", exact: true }).click();
  await page.getByRole("button", { name: "重试原排期", exact: true }).waitFor();
  await page.evaluate(() => {
    window.setUnavailable("site_11111111-1111-4111-8111-111111111111");
    window.setSnapshot([
      {
        id: "site_33333333-3333-4333-8333-333333333333",
        pageId: "site_33333333-3333-4333-8333-333333333333",
        title: "B independent",
        version: "v1",
        due: null,
        completed: false,
        archived: false,
      },
    ]);
  });
  assert.equal(
    await page.getByRole("button", { name: "重试原排期", exact: true }).count(),
    0,
  );
  await page.getByRole("button", { name: "纳入明天", exact: true }).click();
  await page.locator(".dock-toast").waitFor();
  assert.equal(own("independent").length, 2);
  assert.equal(
    own("independent")[1].body.pageId,
    "site_33333333-3333-4333-8333-333333333333",
  );
  results.push({ scenario: "independent", removedAUnknownDoesNotBlockB: true });
  await page.close();
  page = await open("double");
  await page
    .getByRole("button", { name: "纳入今日", exact: true })
    .evaluate((b) => {
      b.click();
      b.click();
    });
  await page.getByText("正在确认排期…", { exact: true }).waitFor();
  assert.equal(own("double").length, 1);
  assert.ok(
    await page
      .getByRole("button", { name: "纳入明天", exact: true })
      .isDisabled(),
  );
  gates.get("double")();
  await page.locator(".dock-toast").waitFor();
  results.push({ scenario: "double", posts: 1 });
  await page.close();
  page = await open("delayed");
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  await page.getByRole("button", { name: "纳入今日", exact: true }).click();
  await page.getByText("正在确认排期…", { exact: true }).waitFor();
  await page.clock.runFor(6001);
  assert.equal(await page.locator(".dock-toast").count(), 0);
  gates.get("delayed")();
  await page.locator(".dock-toast").waitFor();
  await page.clock.runFor(600_000);
  assert.equal(await page.locator(".dock-toast").count(), 1);
  await page.getByRole("button", { name: "撤销", exact: true }).click();
  await page.getByText("已撤销排期。", { exact: true }).waitFor();
  assert.equal(states.get("delayedcsrf-A").due, null);
  results.push({
    scenario: "delayed",
    windowStartsAtConfirmation: true,
    undoAfterTenMinutes: true,
  });
  await page.close();
  page = await open("manual");
  await page.getByRole("button", { name: "纳入今日", exact: true }).click();
  await page.locator(".dock-toast").waitFor();
  await page.evaluate(() =>
    window.setSnapshot((old) =>
      old.map((t) => ({ ...t, version: "manual-v3", due: "2026-12-31" })),
    ),
  );
  assert.ok(
    await page.getByRole("button", { name: "撤销", exact: true }).isDisabled(),
  );
  assert.equal(own("manual").length, 1);
  results.push({ scenario: "manual", noOverwrite: true });
  await page.close();
  page = await open("race");
  await page.getByRole("button", { name: "纳入今日", exact: true }).click();
  await page.locator(".dock-toast").waitFor();
  await page.getByRole("button", { name: "撤销", exact: true }).click();
  await page
    .getByText("任务已更新，请刷新列表后再安排。", { exact: true })
    .waitFor();
  assert.equal(states.get("racecsrf-A").due, "2026-12-31");
  assert.equal(own("race")[1].body.baseVersion, "v2");
  assert.equal(
    await page.getByText("已撤销排期。", { exact: true }).count(),
    0,
  );
  results.push({
    scenario: "race",
    casRejectedUndo: true,
    manualDuePreserved: true,
  });
  await page.close();
  page = await open("switch");
  await page.getByRole("button", { name: "纳入今日", exact: true }).click();
  await page.getByText("正在确认排期…", { exact: true }).waitFor();
  await page.evaluate(() => window.switchOwner());
  await page.getByRole("button", { name: /未定日待办/ }).click();
  gates.get("switch")();
  await page
    .getByRole("button", { name: "B synthetic", exact: true })
    .waitFor();
  assert.equal(await page.locator(".dock-toast").count(), 0);
  assert.equal(await page.getByText("A synthetic", { exact: true }).count(), 0);
  assert.equal(await page.evaluate(() => window.changed), 0);
  await page.getByRole("button", { name: "纳入明天", exact: true }).click();
  await page.locator(".dock-toast").waitFor();
  assert.deepEqual(
    own("switch").map((c) => c.owner),
    ["csrf-A", "csrf-B"],
  );
  results.push({
    scenario: "switch",
    oldResponseSuppressed: true,
    newOwnerUsesOwnCsrf: true,
  });
  await page.close();
  page = await open("filter");
  assert.equal(await page.locator(".dock-item").count(), 1);
  results.push({
    scenario: "filter",
    reviewArchivedCompletedDatedExcluded: true,
  });
  await page.close();
  page = await open("cap");
  assert.equal(await page.locator(".dock-item").count(), 10);
  assert.ok(
    await page
      .getByRole("button", { name: "纳入今日", exact: true })
      .last()
      .isEnabled(),
  );
  assert.equal(
    await page.evaluate(() => window.age("2026-10-16T16:00:00Z", "2026-10-30")),
    13,
  );
  assert.equal(
    await page.evaluate(() => window.age("2026-10-15T16:00:00Z", "2026-10-30")),
    14,
  );
  assert.equal(
    await page.evaluate(() =>
      window.age("2026-10-16T00:00:00+08:00", "2026-10-30"),
    ),
    14,
  );
  results.push({
    scenario: "cap",
    tenVisible: true,
    noHardCap: true,
    shanghaiBoundaryCorrectInNewYork: true,
  });
  await page.close();
  fs.writeFileSync(
    evidence + "/result.json",
    JSON.stringify({ results, calls }, null, 2),
  );
  console.log("PASS " + JSON.stringify(results));
} catch (error) {
  fs.writeFileSync(
    evidence + "/failure.json",
    JSON.stringify(
      { error: error.message, stack: error.stack, results, calls },
      null,
      2,
    ),
  );
  throw error;
} finally {
  await browser.close();
  for (const release of gates.values()) release();
  await new Promise((r) => server.close(r));
}
