// Component-level React checks with disposable synthetic HTTP responses only.
// No framework build, production service, account data or real AI is used.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import quotesPlugin from "../../build/quotes-plugin.mjs";

const app = path.resolve(import.meta.dirname, "../.."),
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-navigation-panels-")),
  require = createRequire(path.join(app, "package.json")),
  { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  ),
  { chromium } = require("playwright"),
  owner = "11111111-1111-4111-8111-111111111111",
  material = "22222222-2222-4222-8222-222222222222",
  set = "33333333-3333-4333-8333-333333333333",
  sessionId = "44444444-4444-4444-8444-444444444444",
  basis = { sessionId: randomUUID(), answerId: randomUUID() },
  source = {
    materialVersionId: material,
    setId: set,
    setRevision: "synthetic-1",
    questionIds: ["Q1"],
  },
  sources = [{ page: 1, excerptHash: "a".repeat(64) }],
  date = "2026-10-17T04:00:00.000Z";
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
const candidate = {
  source,
  basis,
  questionId: "Q1",
  prompt: "Which condition was missing?",
  feedback: "A condition was missing.",
};
const fresh = () => ({
  ownerId: owner,
  sessionId,
  revision: randomUUID(),
  source: {
    selection: source,
    questions: [
      { questionId: "Q1", prompt: "Explain the original concept.", sources },
    ],
    fingerprint: "b".repeat(64),
  },
  mode: "drill",
  guided: {
    basis,
    questionId: "Q1",
    prompt: candidate.prompt,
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
const tasks = [
  ["older", "2026-10-16", false, false],
  ["morning", "2026-10-17T02:00:00Z", false, false],
  ["afternoon", "2026-10-17 13:00", false, false],
  ["all-day", "2026-10-17", false, false],
  ["later", "2026-10-20", false, false],
  ["completed", "2026-10-10", true, false],
  ["archived", "2026-10-09", false, true],
].map(([title, due, completed, archived], i) => ({
  id: i === 0 ? "T-007" : `site_${randomUUID()}`,
  title,
  due,
  completed,
  archived,
  type: "作业",
  next: "",
  notion: "",
  course: null,
  courseIds: [material],
  optional: false,
  verified: true,
  overdue: false,
  withinWeek: false,
  changed: false,
}));
const data = {
  today: "2026-10-17",
  readAt: date,
  courses: [{ id: material, name: "Economics", code: "ECON", files: [] }],
  tasks,
};
fs.writeFileSync(
  path.join(temp, "harness.tsx"),
  `import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {AccountToday} from ${JSON.stringify(path.join(app, "app/account/AccountToday.tsx"))};
import {PrivateLearningPanel} from ${JSON.stringify(path.join(app, "app/learning/PrivateLearningPanel.tsx"))};
import {NativeFollowupPanel} from ${JSON.stringify(path.join(app, "app/learning/NativeFollowupPanel.tsx"))};
import ${JSON.stringify(path.join(app, "app/today-workspace.css"))};
window.events=[];const log=(...v)=>window.events.push(v);
const props={principal:${JSON.stringify(principal)},csrfToken:'${"c".repeat(64)}',mode:'synthetic'};
const route=location.pathname;
function Followup(){
  const[active,setActive]=useState(route!='/inactive');
  const[target,setTarget]=useState({sessionId:undefined,requestId:0});
  window.setPanelActive=setActive;
  window.requestSession=()=>setTarget(t=>({sessionId:'${sessionId}',requestId:t.requestId+1}));
  return <NativeFollowupPanel {...props} active={active} practiceSessionId={target.sessionId} practiceRequestId={target.requestId}/>;
}
createRoot(document.getElementById('root')).render(route==='/today'?<AccountToday data={${JSON.stringify(data)}} onTask={t=>log('task',t.title)} onTasks={()=>log('tasks')} onCourses={()=>log('courses')} onPractice={m=>log('practice',m)} onHistory={()=>log('history')} practiceAvailable drillAvailable/>:route==='/mastery'?<PrivateLearningPanel {...props} presentation='practice' materialVersionId='${material}'/>:route==='/history'?<PrivateLearningPanel {...props} presentation='history' onContinue={(...v)=>log('continue',...v)}/>:<Followup/>);`,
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
  plugins: [
    {
      name: "quotes",
      setup(build) {
        build.onResolve({ filter: /^virtual:study-quotes$/ }, () => ({
          path: "quotes",
          namespace: "quotes",
        }));
        build.onLoad({ filter: /.*/, namespace: "quotes" }, () => ({
          contents: quotesPlugin().load.call(
            { addWatchFile() {} },
            "\0virtual:study-quotes",
          ),
          loader: "js",
        }));
      },
    },
  ],
});
let recoveredReads = false;
const states = new Map(),
  conflicted = new Set(),
  heldReads = new Map(),
  requests = [],
  errors = [];
const canonical = (value) =>
  JSON.stringify(value, function (_key, v) {
    return v && !Array.isArray(v) && typeof v === "object"
      ? Object.fromEntries(
          Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        )
      : v;
  });
const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, "http://local"),
    scenario = request.headers["x-test-scenario"] || "main";
  let current = states.get(scenario);
  if (!current) {
    current = fresh();
    if (scenario === "mastery-busy") {
      current.mode = "recall";
      delete current.guided;
    }
    states.set(scenario, current);
  }
  const json = (value, status = 200) => {
    response.writeHead(status, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({ contractVersion: "unnc-stage2-v1", ...value }),
    );
  };
  if (!url.pathname.startsWith("/api/")) {
    if (url.pathname === "/harness.js" || url.pathname === "/harness.css") {
      response.setHeader(
        "Content-Type",
        url.pathname.endsWith("css") ? "text/css" : "text/javascript",
      );
      return response.end(
        fs.readFileSync(path.join(temp, url.pathname.slice(1))),
      );
    }
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    return response.end(
      '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>:root{--primary:#173f38;--card:white;--border:#dfe5e9}*{box-sizing:border-box}body{margin:0;background:#f4f6f5;font:16px/1.6 sans-serif}#root{max-width:1100px;margin:auto;padding:16px}button{font:inherit;cursor:pointer}button:disabled{cursor:default}button svg{vertical-align:middle}button:focus-visible{outline:3px solid #49766e;outline-offset:3px}[hidden]{display:none!important}</style><link rel="stylesheet" href="/harness.css"><main id="root"></main><script src="/harness.js"></script>',
    );
  }
  requests.push({ scenario, method: request.method, path: url.pathname });
  if (
    scenario === "read-failure" &&
    !recoveredReads &&
    (url.pathname.endsWith("/followups") || url.pathname.endsWith("/history"))
  )
    return json(
      {
        error: {
          code: "READ_FAILED",
          retryable: true,
          requestId: randomUUID(),
        },
      },
      503,
    );
  if (scenario === "mastery-busy")
    await heldReads.get(url.pathname.split("/").at(-1))?.promise;
  if (url.pathname.endsWith("/initial-questions")) {
    response.writeHead(200, { "Content-Type": "application/json" });
    return response.end(
      JSON.stringify({
        setId: set,
        materialVersionId: material,
        revision: source.setRevision,
        provenance: "existing_verified",
        questions: current.source.questions,
      }),
    );
  }
  if (url.pathname.endsWith("/history") && url.searchParams.has("followupPage"))
    return json({ history: [], nextCursor: null });
  if (url.pathname.endsWith("/history"))
    return json({
      history: [
        {
          sessionId,
          revision: current.revision,
          state: current.state,
          mode: current.mode,
          createdAt: date,
          updatedAt: date,
        },
      ],
    });
  if (url.pathname.endsWith("/followup-context"))
    return json({ context: null });
  if (url.pathname.endsWith("/followups"))
    return json({
      ...(url.searchParams.has("page") ? { nextCursor: null } : {}),
      candidates: current.guided.state === "passed" ? [] : [candidate],
    });
  if (url.pathname.endsWith("/session")) return json({ session: current });
  if (url.pathname.endsWith("/mastery")) return json({ mastery: [null] });
  const bytes = [];
  for await (const chunk of request) bytes.push(chunk);
  const body = JSON.parse(Buffer.concat(bytes).toString());
  delete body.contractVersion;
  const route = url.pathname.split("/").at(-1);
  if (
    route === "answer" &&
    scenario === "conflict" &&
    !conflicted.has(scenario)
  ) {
    conflicted.add(scenario);
    current.revision = randomUUID();
    return json(
      {
        error: {
          code: "REVISION_CONFLICT",
          retryable: false,
          requestId: randomUUID(),
        },
      },
      409,
    );
  }
  if (route === "answer")
    current.answers.push({
      answerId: randomUUID(),
      questionId: "Q1",
      text: body.answer,
      savedAt: date,
      grade: null,
    });
  if (route === "grade") {
    const answer = current.answers.at(-1),
      correct = answer.text === "COMPLETE";
    current.job = {
      operationId: body.operationId,
      attemptId: randomUUID(),
      requestHash: "d".repeat(64),
      answerIds: [answer.answerId],
      state: "complete",
      delivery: "returned",
    };
    if (scenario === "uncertain") {
      current.job.state = "unknown";
      current.job.delivery = "possibly_sent";
      return json(
        {
          error: {
            code: "GRADE_UNCERTAIN",
            retryable: false,
            requestId: randomUUID(),
          },
        },
        503,
      );
    }
    answer.grade = {
      answerId: answer.answerId,
      questionId: "Q1",
      verdict: correct ? "correct" : "incorrect",
      errorKind: correct ? "none" : "core",
      feedback: correct
        ? "Current explanation is complete."
        : "The condition is still missing.",
      keyPoints: ["State the condition and explain its consequence."],
      nextPrompt: candidate.prompt,
      sources,
    };
    current.guided.state = correct ? "passed" : "needs_correction";
  }
  if (route === "restore") {
    current.state = "active";
    current.archivedAt = null;
    current.retentionUntil = null;
  }
  if (route === "archive") {
    current.state = "archived";
    current.archivedAt = date;
    current.retentionUntil = "2026-11-16T04:00:00.000Z";
  }
  current.revision = randomUUID();
  return json({
    receipt: {
      status: "saved",
      operationId: body.operationId,
      requestHash: createHash("sha256").update(canonical(body)).digest("hex"),
      sessionId,
      revision: current.revision,
    },
  });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`,
  browser = await chromium.launch({
    executablePath:
      process.env.CHROMIUM_EXECUTABLE || chromium.executablePath(),
    headless: true,
    args: ["--no-sandbox"],
  });
const contexts = [];
async function open(
  route,
  width = 390,
  scenario = "main",
  reducedMotion = "no-preference",
) {
  const context = await browser.newContext({
    viewport: { width, height: 844 },
    reducedMotion,
    extraHTTPHeaders: { "x-test-scenario": scenario },
  });
  contexts.push(context);
  await context.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin
      ? route.continue()
      : route.abort(),
  );
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(origin + route);
  return page;
}
async function layout(page) {
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  assert.deepEqual(
    await page
      .locator("button:visible")
      .evaluateAll((buttons) =>
        buttons
          .filter((button) => button.getBoundingClientRect().height < 44)
          .map((button) => button.textContent),
      ),
    [],
  );
}
try {
  const hold = (name) => {
    let release;
    const promise = new Promise((resolve) => (release = resolve));
    heldReads.set(name, { promise, release });
    return () => {
      heldReads.delete(name);
      release();
    };
  };
  const mastery = await open("/mastery", 390, "mastery-busy");
  const start = mastery.getByRole("button", {
    name: "开始个人练习",
    exact: true,
  });
  await start.waitFor();
  const releaseOpen = hold("open");
  await start.click();
  const saving = mastery.getByText(
    "正在保存并核对练习，请稍候，无需重复提交。",
    { exact: true },
  );
  await saving.waitFor();
  assert.equal(await start.isDisabled(), true);
  const releaseHistory = hold("history");
  releaseOpen();
  await mastery
    .getByRole("region", { name: "回忆练习作答页", exact: true })
    .waitFor();
  assert.equal(await saving.isVisible(), false);
  assert.equal(
    await mastery
      .getByRole("textbox", { name: "第 1 题作答", exact: true })
      .isEnabled(),
    true,
  );
  releaseHistory();
  await mastery
    .getByRole("button", { name: "返回回忆练习", exact: true })
    .click();
  assert.equal(await start.isEnabled(), true);
  assert.equal(
    requests.filter(
      (r) =>
        r.scenario === "mastery-busy" &&
        r.method === "POST" &&
        r.path.endsWith("/open"),
    ).length,
    1,
  );
  const releaseRead = hold("history");
  await mastery
    .getByRole("button", { name: "刷新练习列表", exact: true })
    .click();
  const reading = mastery.getByText("正在读取练习记录，请稍候。", {
    exact: true,
  });
  await reading.waitFor();
  assert.equal(await saving.isVisible(), false);
  releaseRead();
  await reading.waitFor({ state: "hidden" });
  for (const width of [320, 390, 1280]) {
    await mastery.setViewportSize({ width, height: 844 });
    await mastery
      .getByRole("button", { name: "查看作答记录", exact: true })
      .click();
    const card = mastery.getByRole("dialog");
    await card.waitFor();
    await mastery
      .getByRole("button", { name: "继续答题", exact: true })
      .waitFor();
    const bounds = await card.boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width + 1);
    assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 844);
    await mastery.keyboard.press("Tab");
    assert.ok(
      await card.evaluate((element) =>
        element.contains(document.activeElement),
      ),
    );
    await mastery
      .getByRole("button", { name: "继续答题", exact: true })
      .click();
    await mastery
      .getByRole("textbox", { name: "第 1 题作答", exact: true })
      .waitFor();
    await mastery
      .getByRole("button", { name: "返回回忆练习", exact: true })
      .click();
    assert.equal(await mastery.locator(".learning-current").count(), 0);
  }
  for (const width of [320, 390, 1280]) {
    const page = await open("/today", width);
    await page.getByRole("blockquote", { name: "今日金句" }).waitFor();
    const publicQuotes = JSON.parse(
      quotesPlugin()
        .load.call({ addWatchFile() {} }, "\0virtual:study-quotes")
        .slice("export default ".length)
        .trim()
        .slice(0, -1),
    );
    assert.ok(
      publicQuotes.includes(await page.locator(".today-quote").innerText()),
    );
    assert.deepEqual(
      await page.locator(".today-task-copy strong").allTextContents(),
      ["older", "morning", "afternoon", "all-day"],
    );
    assert.match(
      await page.locator(".today-task-note").innerText(),
      /2 项已逾期/,
    );
    assert.doesNotMatch(
      await page.locator("#root").innerText(),
      /site_|未登记|尚未读取|0\s*份/,
    );
    await layout(page);
    await page
      .getByRole("button", { name: "查看任务：morning", exact: true })
      .click();
    await page.getByRole("button", { name: "全部任务", exact: true }).click();
    await page.getByRole("button", { name: "进入练习", exact: true }).click();
    await page.getByRole("button", { name: "进入追问", exact: true }).click();
    assert.deepEqual(await page.evaluate(() => window.events), [
      ["task", "morning"],
      ["tasks"],
      ["practice", "recall"],
      ["practice", "drill"],
    ]);
    await page.keyboard.press("Tab");
    assert.ok(
      await page.evaluate(() => document.activeElement.tagName === "BUTTON"),
    );
  }
  const failedRead = await open("/followup", 390, "read-failure");
  await failedRead
    .getByText("可用追问读取失败，暂时无法判断是否有可用追问。请重试读取。", {
      exact: true,
    })
    .waitFor();
  assert.equal(await failedRead.getByText(/暂时没有可用追问/).count(), 0);
  await failedRead
    .getByText("正在读取追问与最近记录…", { exact: true })
    .waitFor({ state: "hidden" });
  recoveredReads = true;
  await failedRead
    .getByRole("button", { name: "刷新追问与最近记录", exact: true })
    .click();
  await failedRead
    .getByRole("button", { name: "开始一个小问题", exact: true })
    .waitFor();
  await layout(failedRead);
  const page = await open("/followup");
  await page
    .getByRole("button", { name: "开始一个小问题", exact: true })
    .click();
  await page.getByLabel("我的作答", { exact: true }).fill("FIRST");
  await page.getByRole("button", { name: "提交并检查", exact: true }).click();
  await page
    .getByText("The condition is still missing.", { exact: true })
    .waitFor();
  assert.equal(
    await page.getByRole("button", { name: "继续下一项", exact: true }).count(),
    0,
  );
  await page.getByLabel("我的补答", { exact: true }).fill("COMPLETE");
  await page.getByRole("button", { name: "提交并检查", exact: true }).click();
  await page
    .getByText("这一小问已通过，可以继续下一项。", { exact: true })
    .waitFor();
  assert.deepEqual(
    await page.locator(".followup-answer > p").allTextContents(),
    ["FIRST", "COMPLETE"],
  );
  await layout(page);
  for (let repeat = 0; repeat < 2; repeat++) {
    await page
      .getByRole("button", { name: "返回追问准备", exact: true })
      .click();
    await page
      .getByRole("button", { name: "开始一个小问题", exact: true })
      .waitFor({ state: "hidden" });
    await page.evaluate(() => window.requestSession());
    await page
      .getByRole("heading", { name: "当前小问题", exact: true })
      .waitFor();
  }
  const history = await open("/history");
  await history
    .getByRole("button", { name: "查看作答记录", exact: true })
    .click();
  await history
    .getByRole("heading", { name: "原答与补答记录", exact: true })
    .waitFor();
  assert.equal(await history.locator("textarea").count(), 0);
  assert.match(
    await history.locator(".learning-answer-history").innerText(),
    /FIRST[\s\S]*COMPLETE/,
  );
  await history.getByRole("button", { name: "继续答题", exact: true }).click();
  assert.deepEqual(await history.evaluate(() => window.events), [
    ["continue", sessionId, "drill"],
  ]);
  await layout(history);
  // Reopening a saved item stays in a focus-trapped card; dismissal restores
  // the trigger and never creates an inline answer editor.
  const entry = history.getByRole("button", {
    name: "查看作答记录",
    exact: true,
  });
  await entry.click();
  await history.getByRole("dialog").waitFor();
  await history
    .getByRole("button", { name: "删除该练习", exact: true })
    .waitFor();
  const beforeDelete = requests.filter((r) =>
    r.path.endsWith("/archive"),
  ).length;
  await history
    .getByRole("button", { name: "删除该练习", exact: true })
    .click();
  await history.getByRole("alertdialog").waitFor();
  await history.getByRole("button", { name: "保留练习", exact: true }).click();
  assert.equal(
    requests.filter((r) => r.path.endsWith("/archive")).length,
    beforeDelete,
  );
  await history.keyboard.press("Escape");
  await history.getByRole("dialog").waitFor({ state: "hidden" });
  await history.waitForFunction(() =>
    document.activeElement?.textContent?.startsWith("查看作答记录"),
  );
  assert.equal(await history.locator(".learning-current").count(), 0);
  await entry.click();
  await history
    .getByRole("button", { name: "删除该练习", exact: true })
    .click();
  await history
    .getByRole("button", { name: "确认删除练习", exact: true })
    .click();
  await history.getByRole("dialog").waitFor({ state: "hidden" });
  assert.equal(
    requests.filter((r) => r.path.endsWith("/archive")).length,
    beforeDelete + 1,
  );
  await history.getByText("暂无练习记录。", { exact: true }).waitFor();
  await history.getByLabel("显示已删除记录").check();
  await entry.click();
  await history.getByRole("button", { name: "恢复练习", exact: true }).click();
  await history.getByRole("dialog").waitFor({ state: "hidden" });
  assert.equal(requests.filter((r) => r.path.endsWith("/restore")).length, 1);
  await entry.click();
  await history
    .getByRole("button", { name: "删除该练习", exact: true })
    .waitFor();
  await history.evaluate(() =>
    document.documentElement.setAttribute(
      "data-workbench-session-hidden",
      "true",
    ),
  );
  await history.getByRole("dialog").waitFor({ state: "hidden" });
  await history.evaluate(() =>
    document.documentElement.removeAttribute("data-workbench-session-hidden"),
  );
  assert.equal(await history.getByRole("dialog").count(), 0);

  const unknown = await open("/followup", 320, "uncertain", "reduce");
  await unknown
    .getByRole("button", { name: "开始一个小问题", exact: true })
    .click();
  await unknown.getByLabel("我的作答", { exact: true }).fill("UNCERTAIN");
  await unknown
    .getByRole("button", { name: "提交并检查", exact: true })
    .click();
  await unknown
    .getByRole("button", { name: "查看上次批改状态", exact: true })
    .waitFor();
  const before = requests.filter(
    (r) =>
      r.scenario === "uncertain" &&
      r.method === "POST" &&
      r.path.endsWith("/grade"),
  ).length;
  await unknown
    .getByRole("button", { name: "查看上次批改状态", exact: true })
    .click();
  await unknown.locator('[data-learning-phase="uncertain"]').waitFor();
  await unknown.getByText(/发送结果尚未确认时/).waitFor();
  assert.equal(
    requests.filter(
      (r) =>
        r.scenario === "uncertain" &&
        r.method === "POST" &&
        r.path.endsWith("/grade"),
    ).length,
    before,
  );
  await layout(unknown);
  const inactive = await open("/inactive", 390, "inactive");
  await inactive.evaluate(() => new Promise(requestAnimationFrame));
  assert.equal(requests.filter((r) => r.scenario === "inactive").length, 0);
  await inactive.evaluate(() => window.setPanelActive(true));
  await inactive
    .getByRole("button", { name: "开始一个小问题", exact: true })
    .click();
  await inactive.getByLabel("我的作答", { exact: true }).fill("HIDDEN_KEEP");
  await inactive.evaluate(() => window.setPanelActive(false));
  await inactive.locator(".native-followup").waitFor({ state: "hidden" });
  const inactiveReads = requests.filter(
    (r) => r.scenario === "inactive" && r.path.endsWith("/followups"),
  ).length;
  const activeRefresh = inactive.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith("/followups"),
  );
  await inactive.evaluate(() => window.setPanelActive(true));
  await activeRefresh;
  await inactive.getByLabel("我的作答", { exact: true }).waitFor();
  assert.equal(
    await inactive.getByLabel("我的作答", { exact: true }).inputValue(),
    "HIDDEN_KEEP",
  );
  await inactive
    .getByRole("heading", { name: "当前小问题", exact: true })
    .waitFor();
  await inactive.waitForFunction(
    () => document.querySelector("textarea")?.value === "HIDDEN_KEEP",
  );
  assert.ok(
    requests.filter(
      (r) => r.scenario === "inactive" && r.path.endsWith("/followups"),
    ).length > inactiveReads,
  );
  const dontKnow = await open("/followup", 390, "dont-know");
  await dontKnow
    .getByRole("button", { name: "开始一个小问题", exact: true })
    .click();
  await dontKnow
    .getByRole("button", { name: "提交“不会”并检查", exact: true })
    .click();
  await dontKnow
    .getByText(
      "看过要点后，请用自己的话重新解释当前问题。补答会追加保存，原答会保留。",
      { exact: true },
    )
    .waitFor();
  assert.equal(
    await dontKnow.locator(".followup-answer > p").innerText(),
    "不会",
  );
  assert.equal(
    await dontKnow
      .getByRole("button", { name: "继续下一项", exact: true })
      .count(),
    0,
  );
  const conflict = await open("/followup", 320, "conflict");
  await conflict
    .getByRole("button", { name: "开始一个小问题", exact: true })
    .click();
  await conflict.getByLabel("我的作答", { exact: true }).fill("CONFLICT_KEEP");
  await conflict.getByRole("button", { name: "保存草稿", exact: true }).click();
  await conflict
    .getByRole("button", { name: "刷新当前练习并保留草稿", exact: true })
    .click();
  await conflict
    .getByText("已读取最新记录，草稿仍保留，请核对后再决定是否保存。", {
      exact: true,
    })
    .waitFor();
  assert.equal(
    await conflict.locator("textarea").inputValue(),
    "CONFLICT_KEEP",
  );
  assert.equal(
    requests.filter(
      (r) =>
        r.scenario === "conflict" &&
        r.method === "POST" &&
        r.path.endsWith("/answer"),
    ).length,
    1,
  );
  assert.deepEqual(errors, []);
  console.log(
    "PASS delayed mastery open/read busy status and single POST; today sorting/navigation/320/390/1280; guided correction, 不会, repeated targets, inactive reads and hidden drafts; read-only history; uncertain grade and 409 GET-only reconciliation; synthetic component harness only.",
  );
} finally {
  for (const held of heldReads.values()) held.release();
  for (const context of contexts) await context.close();
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(temp, { recursive: true, force: true });
}
