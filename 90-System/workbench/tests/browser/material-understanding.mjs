// Real component + authenticated client + local SQLite learning service.
// Synthetic accounts/source/model transport only; no external or paid calls.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import {
  setup,
  initialSet,
  materialId,
  aliceId,
  syntheticGrade,
} from "../stage3-learning-fixture.mjs";
const app = path.resolve(import.meta.dirname, "../..");
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");
const canonical = (value) =>
  JSON.stringify(value, (_key, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v).sort(([a], [b]) => a.localeCompare(b)),
        )
      : v,
  );
test("current-material understanding preserves drafts and exact pending operation through navigation", async (t) => {
  const temp = fs.mkdtempSync(
    path.join(os.tmpdir(), "unnc-understanding-browser-"),
  );
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const sourceText =
    "Synthetic source: the output doubles when the input doubles and the constant stays fixed. "
      .repeat(20)
      .trim();
  const hash = createHash("sha256").update(sourceText).digest("hex");
  const initial = structuredClone(initialSet);
  initial.questions = [initial.questions[0]];
  initial.questions[0].sources = [
    { page: 3, unit: "slide", excerptHash: hash },
  ];
  initial.questions[0].sourceText = [
    { ...initial.questions[0].sources[0], text: sourceText },
  ];
  const f = await setup(t, {
    send: async (request) => {
      modelRequests.push(structuredClone(request));
      const output = syntheticGrade(request),
        item = output.items[0];
      item.nextPrompt = "What must stay fixed?";
      if (!request.understanding.checkPrompt)
        item.understanding = {
          explanation: "Only change the input to make this comparison.",
          example:
            "Hypothetical example: fixed speed and doubled time gives doubled distance.",
          limitation: "Only the supplied synthetic source is confirmed.",
        };
      return { output, usage: { inputTokens: 20, outputTokens: 30 } };
    },
  });
  f.source(initial, aliceId);
  fs.writeFileSync(
    path.join(temp, "harness.tsx"),
    `
import {StrictMode,useState,useEffect} from 'react';
import {createRoot} from 'react-dom/client';
import {MaterialUnderstanding} from ${JSON.stringify(path.join(app, "app/materials/MaterialUnderstanding.tsx"))};
import {UnderstandingRecords} from ${JSON.stringify(path.join(app, "app/learning/UnderstandingRecords.tsx"))};
import {WorkbenchPageTransition} from ${JSON.stringify(path.join(app, "components/workbench-page-transition.tsx"))};
import {useRetainedState} from ${JSON.stringify(path.join(app, "hooks/use-retained-state.tsx"))};
function Evict({i}){const[,setValue]=useRetainedState('audit-evict:'+i,'');useEffect(()=>setValue('synthetic'),[setValue]);return null;}
const props={principal:${JSON.stringify(f.alice)},csrfToken:'synthetic-csrf',materialVersionId:'${materialId}',originalId:'${randomUUID()}',mode:'synthetic',onProtectionChange:(value)=>window.understandingProtected=value};
const reportMemory=(scope,contents)=>window.memoryContents=contents;
function App(){const[active,setActive]=useState(true);const[record,setRecord]=useState('');const[churn,setChurn]=useState(false);return <WorkbenchPageTransition cacheScope='synthetic' cacheAccountId='${aliceId}' location={{view:'history',mode:'',troute:'',hroute:''}} onUnderstandingMemoryProtection={reportMemory}><button onClick={()=>setActive(a=>!a)}>{active?'离开资料':'回到资料'}</button><button onClick={()=>setRecord(window.recordId)}>进入记录</button><button onClick={()=>setChurn(true)}>填满缓存</button>{churn&&Array.from({length:110},(_,i)=><Evict key={i} i={i}/>)}{active&&(record?<UnderstandingRecords {...props} sessionId={record} onSelect={setRecord} onMaterial={()=>{}}/>:<MaterialUnderstanding {...props}/>)}</WorkbenchPageTransition>;}
createRoot(document.getElementById('root')).render(<StrictMode><App/></StrictMode>);`,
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
    define: { "process.env.NODE_ENV": '"development"' },
  });
  const errors = [],
    gradeOperations = [],
    modelRequests = [],
    answerOperations = [],
    sessionOperations = [];
  let loseGradeResponse = true;
  let overriddenJob = null;
  let overriddenSessionId = "";
  let holdSessionId = "";
  let nextOpenGate;
  const holdNextOpen = () => {
    let signalHeld, release, signalSent;
    const held = new Promise((resolve) => {
      signalHeld = resolve;
    });
    const released = new Promise((resolve) => {
      release = resolve;
    });
    const sent = new Promise((resolve) => {
      signalSent = resolve;
    });
    return (nextOpenGate = {
      held,
      released,
      sent,
      signalHeld,
      release,
      signalSent,
    });
  };
  let failSessionId = "";
  let allowBeforeFailure = 0;
  let failedReadsRemaining = 0;
  let failHistory = 0;
  let failInitial = "";
  let holdAnswerSessionId = "";
  let releaseHeld;
  let signalHeld;
  let signalReleased;
  let signalAnswerHeld;
  let releaseAnswer;
  let signalOldGrade;
  let watchOldGrade = false;
  const answerHeld = new Promise((resolve) => {
    signalAnswerHeld = resolve;
  });
  const answerRelease = new Promise((resolve) => {
    releaseAnswer = resolve;
  });
  const oldGrade = new Promise((resolve) => {
    signalOldGrade = resolve;
  });
  const held = new Promise((resolve) => {
    signalHeld = resolve;
  });
  const release = new Promise((resolve) => {
    releaseHeld = resolve;
  });
  const released = new Promise((resolve) => {
    signalReleased = resolve;
  });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://local");
    const json = (value, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    try {
      if (url.pathname === "/harness.js" || url.pathname === "/harness.css") {
        res.setHeader(
          "Content-Type",
          url.pathname.endsWith("css") ? "text/css" : "text/javascript",
        );
        return res.end(fs.readFileSync(path.join(temp, url.pathname.slice(1))));
      }
      if (!url.pathname.startsWith("/api/")) {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        return res.end(
          '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}body{font:16px sans-serif;margin:20px}button{padding:10px}[hidden]{display:none!important}</style><link rel="stylesheet" href="/harness.css"><div id="root"></div><script src="/harness.js"></script>',
        );
      }
      if (url.pathname.endsWith("/initial-questions")) {
        if (failInitial) {
          return json(
            {
              contractVersion: "unnc-stage2-v1",
              error: {
                code: failInitial,
                retryable: false,
                requestId: randomUUID(),
              },
            },
            403,
          );
        }
        return json(initial);
      }
      if (url.pathname.endsWith("/history") && failHistory) {
        if (failHistory === -2) return; // Simulate an unresponsive read.
        if (failHistory === -403) {
          res.writeHead(403, { "Content-Type": "text/html" });
          return res.end("<html>Forbidden</html>");
        }
        return json(
          {
            contractVersion: "unnc-stage2-v1",
            error: {
              code:
                failHistory === 401
                  ? "AUTH_REQUIRED"
                  : failHistory === 403
                    ? "FORBIDDEN"
                    : "UNAVAILABLE",
              retryable: failHistory === 503,
              requestId: randomUUID(),
            },
          },
          failHistory,
        );
      }
      if (url.pathname.endsWith("/history"))
        return json({
          contractVersion: "unnc-stage2-v1",
          history: await f.service.readHistory(f.alice, 50, true, true),
        });
      if (url.pathname.endsWith("/session")) {
        const sessionId = url.searchParams.get("sessionId");
        sessionOperations.push(sessionId);
        if (sessionId === failSessionId) {
          if (allowBeforeFailure > 0) allowBeforeFailure--;
          else if (failedReadsRemaining > 0) {
            failedReadsRemaining--;
            return json(
              {
                contractVersion: "unnc-stage2-v1",
                error: {
                  code: "UNAVAILABLE",
                  retryable: true,
                  requestId: randomUUID(),
                },
              },
              503,
            );
          }
        }
        const session = await f.service.readSession(f.alice, sessionId);
        if (overriddenJob && sessionId === overriddenSessionId)
          session.job = { ...session.job, ...overriddenJob };
        let delayed = false;
        if (sessionId === holdSessionId) {
          holdSessionId = "";
          delayed = true;
          signalHeld();
          await release;
        }
        json({
          contractVersion: "unnc-stage2-v1",
          session,
        });
        if (delayed) signalReleased();
        return;
      }
      const buffers = [];
      for await (const part of req) buffers.push(part);
      const { contractVersion, ...input } = JSON.parse(Buffer.concat(buffers));
      assert.equal(contractVersion, "unnc-stage2-v1");
      const route = url.pathname.split("/").at(-1);
      let receipt;
      let delayedOpen;
      if (route === "open") {
        receipt = await f.service.open(f.alice, input);
        if (nextOpenGate) {
          delayedOpen = nextOpenGate;
          nextOpenGate = undefined;
          delayedOpen.signalHeld();
          await delayedOpen.released;
        }
      } else if (route === "answer") {
        answerOperations.push(structuredClone(input));
        receipt = await f.service.saveAnswer(f.alice, input);
        if (input.sessionId === holdAnswerSessionId) {
          holdAnswerSessionId = "";
          signalAnswerHeld();
          await answerRelease;
        }
      } else if (route === "grade") {
        gradeOperations.push(input.operationId);
        receipt = await f.service.requestGrade(f.alice, input);
        await f.service.executeGrade(
          f.alice,
          receipt.sessionId,
          receipt.operationId,
        );
        if (watchOldGrade && input.sessionId === originalId) {
          watchOldGrade = false;
          signalOldGrade();
        }
        if (loseGradeResponse) {
          loseGradeResponse = false;
          return json(
            {
              contractVersion: "unnc-stage2-v1",
              error: {
                code: "UNAVAILABLE",
                retryable: true,
                requestId: randomUUID(),
              },
            },
            503,
          );
        }
      } else throw Error("Unexpected route " + route);
      assert.equal(
        receipt.requestHash,
        createHash("sha256").update(canonical(input)).digest("hex"),
      );
      json({
        contractVersion: "unnc-stage2-v1",
        receipt,
        session: await f.service.readSession(f.alice, receipt.sessionId),
      });
      if (delayedOpen) delayedOpen.signalSent();
      return;
    } catch (error) {
      errors.push(error);
      json(
        {
          contractVersion: "unnc-stage2-v1",
          error: {
            code: error.code ?? "UNAVAILABLE",
            retryable: false,
            requestId: randomUUID(),
          },
        },
        error.status ?? 500,
      );
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const browser = await chromium.launch({
    headless: true,
    executablePath:
      process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox"],
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.route("**/*", (route) =>
    route.request().url().startsWith("http://127.0.0.1:")
      ? route.continue()
      : route.abort(),
  );
  const runtimeErrors = [];
  page.on("pageerror", (error) => runtimeErrors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  failHistory = 503;
  await page.getByRole("button", { name: "帮我理解", exact: true }).click();
  await page.getByRole("button", { name: "重试读取讲解记录" }).waitFor();
  await page.getByLabel("资料原文").waitFor();
  assert.equal(
    await page.getByRole("button", { name: "使用这一段" }).isDisabled(),
    true,
  );
  assert.equal(f.counters.sends, 0);
  await page.getByRole("button", { name: "重试读取讲解记录" }).click();
  await page.getByRole("button", { name: "重试读取讲解记录" }).waitFor();
  assert.equal(
    await page.getByRole("button", { name: "使用这一段" }).isDisabled(),
    true,
  );
  assert.equal(f.counters.sends, 0);
  failHistory = 0;
  await page.getByRole("button", { name: "重试读取讲解记录" }).click();
  await page
    .getByRole("button", { name: "使用这一段", disabled: false })
    .waitFor();
  assert.equal(
    await page.getByRole("button", { name: "使用这一段" }).isEnabled(),
    true,
  );
  for (const status of [401, 403, -403]) {
    failHistory = status;
    const deniedPage = await browser.newPage();
    await deniedPage.route("**/*", (route) =>
      route.request().url().startsWith("http://127.0.0.1:")
        ? route.continue()
        : route.abort(),
    );
    await deniedPage.goto(`http://127.0.0.1:${server.address().port}`);
    await deniedPage
      .getByRole("button", { name: "帮我理解", exact: true })
      .click();
    await deniedPage
      .getByRole("alert")
      .filter({ hasText: "已隐藏资料" })
      .waitFor();
    assert.equal(await deniedPage.getByLabel("资料原文").count(), 0);
    assert.equal((await deniedPage.content()).includes(sourceText), false);
    assert.equal(
      await deniedPage.getByRole("button", { name: "生成演示讲解" }).count(),
      0,
    );
    assert.equal(f.counters.sends, 0);
    await deniedPage.close();
  }
  failHistory = 503;
  const retryDeniedPage = await browser.newPage();
  await retryDeniedPage.route("**/*", (route) =>
    route.request().url().startsWith("http://127.0.0.1:")
      ? route.continue()
      : route.abort(),
  );
  await retryDeniedPage.goto(`http://127.0.0.1:${server.address().port}`);
  await retryDeniedPage
    .getByRole("button", { name: "帮我理解", exact: true })
    .click();
  await retryDeniedPage
    .getByRole("button", { name: "重试读取讲解记录" })
    .waitFor();
  await retryDeniedPage.getByLabel("资料原文").waitFor();
  failHistory = 403;
  await retryDeniedPage
    .getByRole("button", { name: "重试读取讲解记录" })
    .click();
  await retryDeniedPage
    .getByRole("alert")
    .filter({ hasText: "已隐藏资料" })
    .waitFor();
  assert.equal(await retryDeniedPage.getByLabel("资料原文").count(), 0);
  assert.equal((await retryDeniedPage.content()).includes(sourceText), false);
  assert.equal(f.counters.sends, 0);
  await retryDeniedPage.close();
  failHistory = -2;
  const timedOutPage = await browser.newPage();
  await timedOutPage.addInitScript(() => {
    const original = window.setTimeout.bind(window);
    window.setTimeout = (callback, delay, ...args) =>
      original(callback, delay === 15000 ? 1500 : delay, ...args);
  });
  await timedOutPage.route("**/*", (route) =>
    route.request().url().startsWith("http://127.0.0.1:")
      ? route.continue()
      : route.abort(),
  );
  await timedOutPage.goto(`http://127.0.0.1:${server.address().port}`);
  await timedOutPage
    .getByRole("button", { name: "帮我理解", exact: true })
    .click();
  await timedOutPage
    .getByRole("button", { name: "重试读取讲解记录" })
    .waitFor();
  await timedOutPage.getByLabel("资料原文").waitFor();
  assert.equal(
    await timedOutPage.getByRole("button", { name: "使用这一段" }).isDisabled(),
    true,
  );
  assert.equal(f.counters.sends, 0);
  failHistory = 0;
  await timedOutPage.getByRole("button", { name: "重试读取讲解记录" }).click();
  await timedOutPage.waitForFunction(() =>
    [...document.querySelectorAll("button")].some(
      (button) =>
        button.textContent.trim() === "使用这一段" && !button.disabled,
    ),
  );
  assert.equal(
    await timedOutPage.getByRole("button", { name: "使用这一段" }).isEnabled(),
    true,
  );
  await timedOutPage.close();
  failHistory = 0;
  await page.getByRole("button", { name: "跳到提问输入框" }).click();
  assert.equal(
    await page
      .getByLabel("针对当前资料的问题")
      .evaluate((el) => document.activeElement === el),
    true,
  );
  await page
    .getByLabel("针对当前资料的问题")
    .fill("Why must the constant stay fixed?");
  const locator = page.getByLabel("输入页码或搜索原文");
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await locator.fill("21");
    await page.getByText(/未找到匹配文字/).waitFor();
    assert.equal(
      await page.getByRole("button", { name: "生成演示讲解" }).isDisabled(),
      true,
    );
    await page.getByRole("button", { name: "清除原文搜索" }).click();
    assert.equal(await locator.inputValue(), "");
    assert.ok(await locator.evaluate((el) => el === document.activeElement));
    await locator.fill("DOUBLES");
    assert.equal(
      await page.getByLabel("当前资料页或片段").inputValue(),
      initial.questions[0].questionId,
    );
    await locator.fill("3");
    assert.equal(
      await page.getByLabel("当前资料页或片段").inputValue(),
      initial.questions[0].questionId,
    );
    await locator.clear();
    assert.equal(
      await page.getByLabel("针对当前资料的问题").inputValue(),
      "Why must the constant stay fixed?",
    );
  }
  await page.waitForFunction(() => window.understandingProtected === true);
  await page.waitForFunction(() => window.memoryContents?.length > 0);
  await page.getByRole("button", { name: "离开资料" }).click();
  await page.waitForFunction(() => window.memoryContents?.length > 0);
  await page.getByRole("button", { name: "填满缓存" }).click();
  await page.getByRole("button", { name: "回到资料" }).click();
  const understandingToggle = page.getByRole("button", {
    name: "帮我理解",
    exact: true,
  });
  await understandingToggle.waitFor();
  // Returning remounts with the retained open panel. The question box is
  // omitted while the source is still loading; clicking the toggle then
  // would close the panel instead of waiting for the restored draft.
  if ((await understandingToggle.getAttribute("aria-expanded")) !== "true")
    await understandingToggle.click();
  await page.getByLabel("针对当前资料的问题").waitFor();
  assert.equal(
    await page.getByLabel("针对当前资料的问题").inputValue(),
    "Why must the constant stay fixed?",
  );
  await page.locator(".understanding-source blockquote").evaluate((node) => {
    const range = document.createRange();
    range.setStart(node.firstChild, 0);
    range.setEnd(node.firstChild, 33);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  });
  await page
    .getByText("已选择：Synthetic source: the output doub", { exact: true })
    .waitFor();
  assert.match(await page.getByLabel("资料原文").innerText(), /第 3 张幻灯片/);
  assert.equal(await page.getByRole("link", { name: "查看原资料" }).count(), 1);
  await page
    .getByText("演示模式。讲解、追问和检查每次各计 1 题。", { exact: true })
    .waitFor();
  await page.getByRole("button", { name: "生成演示讲解" }).click();
  await page
    .getByRole("alert")
    .waitFor()
    .catch(async (error) => {
      t.diagnostic(await page.locator("body").innerText());
      t.diagnostic(
        JSON.stringify({
          gradeOperations,
          sends: f.counters.sends,
          errors: errors.map((e) => e.message),
        }),
      );
      throw error;
    });
  assert.equal(f.counters.sends, 1);
  await page.getByRole("button", { name: "离开资料" }).click();
  await page.getByRole("button", { name: "回到资料" }).click();
  await page.getByLabel("AI解释", { exact: true }).waitFor();
  await page
    .getByText("演示模式。讲解、追问和检查每次各计 1 题。", {
      exact: true,
    })
    .waitFor();
  await page.getByRole("button", { name: "测一下", exact: true }).click();
  await page
    .getByText("演示模式。讲解、追问和检查每次各计 1 题。", { exact: true })
    .waitFor();
  const usedSource = page.locator(".understanding-used-source");
  assert.match(await usedSource.innerText(), /选中的文字/);
  assert.equal(
    await usedSource.locator("blockquote").first().innerText(),
    "Synthetic source: the output doub",
  );
  assert.match(await usedSource.innerText(), /第 3 张幻灯片/);
  assert.match(
    await usedSource.innerText(),
    /Synthetic source: the output doubles/,
  );
  const retryPending = page.getByRole("button", {
    name: "核对／重试同一操作",
  });
  if (await retryPending.count()) await retryPending.click();
  await page
    .getByRole("button", { name: "重新读取当前状态", exact: true })
    .waitFor();
  assert.equal(
    gradeOperations.length,
    1,
    "lost response is reconciled with GET only",
  );
  assert.equal(f.counters.sends, 1);
  assert.match(
    await page.getByLabel("补充例子", { exact: true }).innerText(),
    /非资料原文/,
  );
  assert.equal(
    await page
      .getByLabel("补充例子", { exact: true })
      .locator("details")
      .getAttribute("open"),
    null,
  );
  await page
    .getByLabel("补充例子", { exact: true })
    .getByText("查看例子", { exact: true })
    .waitFor();
  await page.getByLabel("理解检查答案").fill("The constant stays fixed.");
  await page.getByRole("button", { name: "保存并检查我的理解" }).click();
  await page
    .getByText("理解已过关，下次独立回忆时再巩固一次。", {
      exact: true,
    })
    .waitFor();
  assert.equal(f.counters.sends, 2);
  assert.equal((await f.service.readHistory(f.alice)).length, 0);
  assert.equal((await f.repository.monitoringSessions(aliceId, 100)).length, 0);
  await page.getByLabel("理解检查答案").fill("A second attempt.");
  await page.getByRole("button", { name: "保存并检查我的理解" }).click();
  await page.getByText("第 2 次回答", { exact: true }).waitFor();
  assert.match(
    await page.getByLabel("辅助检查记录").innerText(),
    /The constant stays fixed/,
  );
  assert.match(
    await page.getByLabel("辅助检查记录").innerText(),
    /A second attempt/,
  );
  const originalUrl = await page
    .getByRole("link", { name: "查看这次理解记录" })
    .getAttribute("href");
  const originalId = new URL(originalUrl, "http://local").searchParams.get(
    "hsid",
  );
  await page.getByLabel("理解检查答案").fill("Draft for the original check.");
  await page.getByRole("button", { name: "返回追问", exact: true }).click();
  await page.getByLabel("继续追问").fill("Old pending follow-up");
  const lateMaterialOpen = holdNextOpen();
  await page.getByRole("button", { name: "生成追问讲解" }).click();
  await lateMaterialOpen.held;
  await page.evaluate((id) => {
    window.recordId = id;
  }, originalId);
  await page.getByRole("button", { name: "进入记录" }).click();
  await page.getByLabel("AI解释", { exact: true }).waitFor();
  await page.getByLabel("继续追问").fill("A newer follow-up draft");
  lateMaterialOpen.release();
  await lateMaterialOpen.sent;
  await page.getByRole("button", { name: "开始新提问" }).waitFor();
  assert.equal(
    await page.getByLabel("继续追问").inputValue(),
    "A newer follow-up draft",
  );
  assert.equal(
    f.counters.sends,
    3,
    "a revised follow-up must not start the stale grade",
  );
  await page.evaluate(() => {
    window.recordId = "";
  });
  await page.getByRole("button", { name: "进入记录" }).click();
  await page.getByText("你的问题：Why must the constant stay fixed?").waitFor();
  const returnedMaterialUrl = await page
    .getByRole("link", { name: "查看这次理解记录" })
    .getAttribute("href");
  assert.equal(
    new URL(returnedMaterialUrl, "http://local").searchParams.get("hsid"),
    originalId,
  );
  assert.equal(
    await page.getByLabel("继续追问").inputValue(),
    "A newer follow-up draft",
  );
  await page.evaluate((id) => {
    window.recordId = id;
  }, originalId);
  await page.getByRole("button", { name: "进入记录" }).click();
  await page.getByLabel("AI解释", { exact: true }).waitFor();
  await page.getByLabel("继续追问").fill("Why does this condition matter?");
  await page.getByRole("button", { name: "生成追问讲解" }).click();
  await page.getByText(/你的追问：Why does this condition matter/).waitFor();
  await page.getByLabel("AI解释", { exact: true }).waitFor();
  await page.getByText("上次问答摘要", { exact: true }).click();
  assert.match(
    await page.locator(".understanding-question").innerText(),
    /上次问题摘要：Why must the constant stay fixed/,
  );
  assert.equal(modelRequests.at(-1).understanding.checkPrompt, undefined);
  assert.match(
    modelRequests.at(-1).understanding.question,
    /Why does this condition matter/,
  );
  assert.equal(f.counters.sends, 4);
  const recordUrl = await page
    .getByRole("link", { name: "查看这次理解记录" })
    .getAttribute("href");
  const recordId = new URL(recordUrl, "http://local").searchParams.get("hsid");
  assert.notEqual(recordId, originalId);
  await page.getByRole("button", { name: "测一下", exact: true }).click();
  assert.equal(await page.getByLabel("理解检查答案").inputValue(), "");
  await page.waitForFunction(() => window.understandingProtected === true);
  await page.getByLabel("理解检查答案").fill("Answer for the follow-up check.");
  await page.getByRole("button", { name: "保存并检查我的理解" }).click();
  await page.getByText("第 1 次回答", { exact: true }).waitFor();
  assert.equal(answerOperations.at(-1).sessionId, recordId);
  assert.equal(
    answerOperations.at(-1).questionId,
    initial.questions[0].questionId,
  );
  assert.equal(
    answerOperations.at(-1).answer,
    "Answer for the follow-up check.",
  );
  await page.evaluate((id) => {
    window.recordId = id;
  }, recordId);
  await page.getByRole("button", { name: "进入记录" }).click();
  await page.waitForFunction(
    (id) =>
      [...document.querySelectorAll("a")].some(
        (link) =>
          link.textContent.trim() === "查看这次理解记录" &&
          new URL(link.href).searchParams.get("hsid") === id,
      ),
    recordId,
  );
  await page.evaluate((id) => {
    window.recordId = id;
  }, originalId);
  await page.getByRole("button", { name: "进入记录" }).click();
  await page.getByRole("button", { name: "测一下", exact: true }).click();
  await page.getByLabel("理解检查答案").waitFor();
  assert.equal(
    await page.getByLabel("理解检查答案").inputValue(),
    "Draft for the original check.",
  );
  holdAnswerSessionId = originalId;
  watchOldGrade = true;
  await page.getByRole("button", { name: "保存并检查我的理解" }).click();
  await answerHeld;
  await page.evaluate((id) => {
    window.recordId = id;
  }, recordId);
  await page.getByRole("button", { name: "进入记录" }).click();
  await page.getByRole("button", { name: "测一下", exact: true }).click();
  await page.getByLabel("理解检查答案").waitFor();
  assert.equal(
    await page.getByLabel("理解检查答案").inputValue(),
    "Answer for the follow-up check.",
  );
  await page
    .getByLabel("理解检查答案")
    .fill("Follow-up draft during old save.");
  releaseAnswer();
  await oldGrade;
  assert.equal(answerOperations.at(-1).sessionId, originalId);
  assert.equal(answerOperations.at(-1).answer, "Draft for the original check.");
  assert.equal(
    await page.getByLabel("理解检查答案").inputValue(),
    "Follow-up draft during old save.",
  );
  holdSessionId = originalId;
  await page.evaluate((id) => {
    window.recordId = id;
  }, originalId);
  await page.getByRole("button", { name: "进入记录" }).click();
  await held;
  await page.evaluate((id) => {
    window.recordId = id;
  }, recordId);
  await page.getByRole("button", { name: "进入记录" }).click();
  await page.getByRole("button", { name: /^(返回追问|测一下)$/ }).waitFor();
  // Reopening the same record can restore the active check pane directly.
  if (!(await page.getByLabel("理解检查答案").isVisible()))
    await page.getByRole("button", { name: "测一下", exact: true }).click();
  await page.getByLabel("理解检查答案").waitFor();
  assert.equal(
    await page.getByLabel("理解检查答案").inputValue(),
    "Follow-up draft during old save.",
  );
  await page
    .getByLabel("理解检查答案")
    .fill("Follow-up draft after switching.");
  releaseHeld();
  await released;
  assert.equal(
    await page.getByLabel("理解检查答案").inputValue(),
    "Follow-up draft after switching.",
  );
  await page.evaluate((id) => {
    window.recordId = id;
  }, recordId);
  await page.getByRole("button", { name: "进入记录" }).click();
  await page.getByLabel("AI解释", { exact: true }).waitFor();
  await page.getByRole("button", { name: "返回追问", exact: true }).click();
  await page.getByLabel("继续追问").fill("What changes in this case?");
  const lateHistoryOpen = holdNextOpen();
  await page.getByRole("button", { name: "生成追问讲解" }).click();
  await lateHistoryOpen.held;
  await page.evaluate((id) => {
    window.recordId = id;
  }, originalId);
  await page.getByRole("button", { name: "进入记录" }).click();
  await page.getByText("你的问题：Why must the constant stay fixed?").waitFor();
  await page.evaluate((id) => {
    window.recordId = id;
  }, recordId);
  await page.getByRole("button", { name: "进入记录" }).click();
  await page.waitForFunction(
    (id) =>
      [...document.querySelectorAll("a")].some(
        (link) =>
          link.textContent.trim() === "查看这次理解记录" &&
          new URL(link.href).searchParams.get("hsid") === id,
      ),
    recordId,
  );
  lateHistoryOpen.release();
  await lateHistoryOpen.sent;
  await page.getByRole("button", { name: "开始新提问" }).waitFor();
  const afterLateOpen = await page
    .getByRole("link", { name: "查看这次理解记录" })
    .getAttribute("href");
  assert.equal(
    new URL(afterLateOpen, "http://local").searchParams.get("hsid"),
    recordId,
  );
  assert.equal(f.counters.sends, 6, "stale open must not start a paid grade");
  assert.equal(
    await page.getByLabel("继续追问").inputValue(),
    "What changes in this case?",
  );
  await page.getByRole("button", { name: "生成追问讲解" }).click();
  await page.getByText(/你的追问：What changes in this case/).waitFor();
  await page.getByRole("button", { name: "离开资料" }).click();
  await page.getByRole("button", { name: "回到资料" }).click();
  await page.getByText(/你的追问：What changes in this case/).waitFor();
  assert.equal(f.counters.sends, 7);
  await page.evaluate((id) => {
    window.recordId = id;
  }, originalId);
  await page.getByRole("button", { name: "进入记录" }).click();
  await page.getByText("你的问题：Why must the constant stay fixed?").waitFor();
  await page.evaluate((id) => {
    window.recordId = id;
  }, recordId);
  failSessionId = recordId;
  failedReadsRemaining = 4;
  await page.getByRole("button", { name: "进入记录" }).click();
  await page
    .getByRole("alert")
    .filter({ hasText: "理解记录读取未完成" })
    .waitFor();
  assert.equal(await page.getByLabel("AI解释", { exact: true }).count(), 0);
  const sendsBeforeRetry = f.counters.sends;
  // Completed records use the history response. An unresolved grade still
  // needs the editor's own reconciliation, which can also fail independently.
  overriddenSessionId = recordId;
  overriddenJob = {
    state: "failed",
    delivery: "possibly_sent",
    failureCode: "UNAVAILABLE",
  };
  allowBeforeFailure = 1;
  failedReadsRemaining = 4;
  await page.getByRole("button", { name: "重试读取理解记录" }).click();
  await page.getByRole("alert").filter({ hasText: "资料尚未就绪" }).waitFor();
  failSessionId = "";
  overriddenJob = null;
  await page.getByRole("button", { name: "重新读取资料" }).click();
  await page.waitForFunction(
    (id) =>
      [...document.querySelectorAll("a")].some(
        (link) =>
          link.textContent.trim() === "查看这次理解记录" &&
          new URL(link.href).searchParams.get("hsid") === id,
      ),
    recordId,
  );
  await page.getByText(/你的追问：Why does this condition matter/).waitFor();
  assert.equal(f.counters.sends, sendsBeforeRetry);
  const selectedUrl = await page
    .getByRole("link", { name: "查看这次理解记录" })
    .getAttribute("href");
  assert.equal(
    new URL(selectedUrl, "http://local").searchParams.get("hsid"),
    recordId,
    JSON.stringify(sessionOperations.slice(-12)),
  );
  assert.equal(
    await page.getByText(/你的追问：What changes in this case/).count(),
    0,
  );
  await page.getByLabel("继续追问").fill("An unsent follow-up draft.");
  await page.waitForFunction(() => window.memoryContents?.length > 0);
  await page.getByRole("button", { name: "开始新提问" }).click();
  await page.getByLabel("针对当前资料的问题").waitFor();
  await page.evaluate((id) => {
    window.recordId = id;
  }, originalId);
  await page.getByRole("button", { name: "进入记录" }).click();
  await page.getByText("你的问题：Why must the constant stay fixed?").waitFor();
  await page.evaluate((id) => {
    window.recordId = id;
  }, recordId);
  await page.getByRole("button", { name: "进入记录" }).click();
  await page.waitForFunction(
    (id) =>
      [...document.querySelectorAll("a")].some(
        (link) =>
          link.textContent.trim() === "查看这次理解记录" &&
          new URL(link.href).searchParams.get("hsid") === id,
      ),
    recordId,
  );
  assert.equal(
    await page.getByLabel("继续追问").inputValue(),
    "An unsent follow-up draft.",
  );
  await page.getByRole("button", { name: "开始新提问" }).click();
  await page.getByLabel("针对当前资料的问题").waitFor();
  await page.evaluate((id) => {
    window.recordId = id;
  }, originalId);
  await page.getByRole("button", { name: "进入记录" }).click();
  await page.getByText("你的问题：Why must the constant stay fixed?").waitFor();
  await page.evaluate((id) => {
    window.recordId = id;
  }, recordId);
  await page.getByRole("button", { name: "进入记录" }).click();
  await page.waitForFunction(
    (id) =>
      [...document.querySelectorAll("a")].some(
        (link) =>
          link.textContent.trim() === "查看这次理解记录" &&
          new URL(link.href).searchParams.get("hsid") === id,
      ),
    recordId,
  );
  assert.equal(
    await page.getByLabel("继续追问").inputValue(),
    "An unsent follow-up draft.",
  );
  await page.getByRole("button", { name: "开始新提问" }).click();
  await page
    .getByLabel("针对当前资料的问题")
    .fill("Keep this new draft after navigation.");
  await page.waitForFunction(() => window.memoryContents?.length > 0);
  await page.getByRole("button", { name: "离开资料" }).click();
  await page.waitForFunction(() => window.memoryContents?.length > 0);
  await page.getByRole("button", { name: "回到资料" }).click();
  await page.getByLabel("针对当前资料的问题").waitFor();
  assert.equal(
    await page.getByLabel("针对当前资料的问题").inputValue(),
    "Keep this new draft after navigation.",
  );
  assert.equal(await page.getByLabel("AI解释", { exact: true }).count(), 0);
  await page.evaluate((id) => {
    window.recordId = id;
  }, originalId);
  await page.getByRole("button", { name: "进入记录" }).click();
  await page.getByText("你的问题：Why must the constant stay fixed?").waitFor();
  await page.evaluate((id) => {
    window.recordId = id;
  }, recordId);
  await page.getByRole("button", { name: "进入记录" }).click();
  await page.waitForFunction(
    (id) =>
      [...document.querySelectorAll("a")].some(
        (link) =>
          link.textContent.trim() === "查看这次理解记录" &&
          new URL(link.href).searchParams.get("hsid") === id,
      ),
    recordId,
  );
  await page.getByRole("button", { name: "开始新提问" }).click();
  await page.getByLabel("针对当前资料的问题").waitFor();
  assert.equal(
    await page.getByLabel("针对当前资料的问题").inputValue(),
    "Keep this new draft after navigation.",
  );
  assert.match(
    await page.getByRole("alert").innerText(),
    /已恢复此记录下未提交的问题草稿/,
  );
  await page
    .getByRole("button", { name: "重新读取当前状态", exact: true })
    .click();
  await page.getByLabel("针对当前资料的问题").waitFor();
  assert.equal(
    await page.getByLabel("针对当前资料的问题").inputValue(),
    "Keep this new draft after navigation.",
  );
  assert.equal(await page.getByLabel("AI解释", { exact: true }).count(), 0);

  overriddenSessionId = originalId;
  overriddenJob = {
    state: "failed",
    delivery: "not_sent",
    failureCode: "USAGE_LIMIT",
  };
  await page.evaluate((id) => {
    window.recordId = id;
  }, originalId);
  await page.getByRole("button", { name: "进入记录" }).click();
  await page.getByText(/额度不足，本次未发送/).waitFor();
  if (!(await page.getByLabel("理解检查答案").isVisible()))
    await page.getByRole("button", { name: "测一下", exact: true }).click();
  await page.getByLabel("理解检查答案").waitFor();
  const sendsBeforeStatus = f.counters.sends;
  overriddenJob = {
    state: "failed",
    delivery: "possibly_sent",
    failureCode: "UNAVAILABLE",
  };
  await page
    .getByRole("button", { name: "重新读取当前状态", exact: true })
    .click();
  await page.getByText(/发送结果和批改额度待确认/).waitFor();
  assert.equal(
    await page.getByRole("button", { name: "保存并检查我的理解" }).isDisabled(),
    true,
  );
  overriddenJob = {
    state: "queued",
    delivery: "possibly_sent",
    failureCode: "UNAVAILABLE",
  };
  await page
    .getByRole("button", { name: "重新读取当前状态", exact: true })
    .click();
  await page.getByText(/发送结果和批改额度待确认/).waitFor();
  assert.equal(
    await page.getByText("等待生成讲解", { exact: true }).count(),
    0,
  );
  overriddenJob = {
    state: "failed",
    delivery: "returned",
    failureCode: "UNSAFE_OUTPUT",
  };
  await page
    .getByRole("button", { name: "重新读取当前状态", exact: true })
    .click();
  await page.getByText(/本次结果不可用/).waitFor();
  assert.equal(
    f.counters.sends,
    sendsBeforeStatus,
    "status reads never resend the model",
  );

  failInitial = "SOURCE_UNAVAILABLE";
  const sourceUnavailablePage = await browser.newPage();
  await sourceUnavailablePage.route("**/*", (route) =>
    route.request().url().startsWith("http://127.0.0.1:")
      ? route.continue()
      : route.abort(),
  );
  await sourceUnavailablePage.goto(`http://127.0.0.1:${server.address().port}`);
  await sourceUnavailablePage
    .getByRole("button", { name: "帮我理解", exact: true })
    .click();
  await sourceUnavailablePage
    .getByRole("alert")
    .filter({ hasText: "资料尚未就绪" })
    .waitFor();
  assert.equal(
    await sourceUnavailablePage
      .getByRole("alert")
      .filter({ hasText: "已隐藏资料" })
      .count(),
    0,
  );
  assert.equal(await sourceUnavailablePage.getByLabel("资料原文").count(), 0);
  await sourceUnavailablePage.close();
  failInitial = "";
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(runtimeErrors, []);
});
