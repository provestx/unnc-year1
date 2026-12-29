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
// A navigation can leave a speculative Chromium connection idle. The local
// server's cleanup runs before the browser's cleanup in this fixture.
const closeServer = (server) =>
  new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  });
const canonical = (value) =>
  JSON.stringify(value, (_key, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v).sort(([a], [b]) => a.localeCompare(b)),
        )
      : v,
  );
test("restored question refuses changed source until the learner explicitly selects a replacement", async (t) => {
  const temp = fs.mkdtempSync(
    path.join(os.tmpdir(), "unnc-understanding-browser-"),
  );
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const sourceText =
    "Synthetic source: the output doubles when the input doubles and the constant stays fixed.";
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
    openOperations = [];
  let loseGradeResponse = true;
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
      if (url.pathname.endsWith("/initial-questions")) return json(initial);
      if (url.pathname.endsWith("/history"))
        return json({
          contractVersion: "unnc-stage2-v1",
          history: await f.service.readHistory(f.alice, 50, true, true),
        });
      if (url.pathname.endsWith("/session"))
        return json({
          contractVersion: "unnc-stage2-v1",
          session: await f.service.readSession(
            f.alice,
            url.searchParams.get("sessionId"),
          ),
        });
      const buffers = [];
      for await (const part of req) buffers.push(part);
      const { contractVersion, ...input } = JSON.parse(Buffer.concat(buffers));
      assert.equal(contractVersion, "unnc-stage2-v1");
      const route = url.pathname.split("/").at(-1);
      let receipt;
      if (route === "open") {
        openOperations.push(structuredClone(input));
        receipt = await f.service.open(f.alice, input);
      } else if (route === "answer") {
        receipt = await f.service.saveAnswer(f.alice, input);
      } else if (route === "grade") {
        receipt = await f.service.requestGrade(f.alice, input);
        await f.service.executeGrade(
          f.alice,
          receipt.sessionId,
          receipt.operationId,
        );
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
  t.after(() => closeServer(server));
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
  await page.getByRole("button", { name: "帮我理解", exact: true }).click();
  await page.getByRole("button", { name: "使用这一段" }).waitFor();
  const originalQuestionId = initial.questions[0].questionId;
  await page
    .getByLabel("针对当前资料的问题")
    .fill("Why must the constant stay fixed?");
  await page.waitForFunction(() => window.understandingProtected === true);
  await page.waitForFunction(() => window.memoryContents?.length > 0);
  await page.getByRole("button", { name: "离开资料" }).click();
  await page.waitForFunction(() => window.memoryContents?.length > 0);
  // A stale set id, revision and question id may all agree even though the
  // passage has changed. The earlier text still occurs as a substring.
  const changed = initial.questions[0].sourceText[0];
  changed.text = sourceText + " The constant is now allowed to vary.";
  changed.excerptHash = createHash("sha256").update(changed.text).digest("hex");
  initial.questions[0].sources[0].excerptHash = changed.excerptHash;
  f.source(initial, aliceId);
  await page.getByRole("button", { name: "回到资料" }).click();
  await page
    .getByRole("alert")
    .filter({ hasText: "原资料片段或题集已变化" })
    .waitFor();
  const question = page.getByLabel("针对当前资料的问题");
  assert.equal(await question.inputValue(), "Why must the constant stay fixed?");
  assert.equal(await page.getByLabel("当前资料页或片段").inputValue(), "");
  assert.equal(
    await page.getByRole("button", { name: "生成演示讲解" }).isDisabled(),
    true,
  );
  await question.press("Control+Enter");
  assert.equal(openOperations.length, 0);
  await page.getByRole("button", { name: "离开资料" }).click();
  // Genuinely changed source: new revision, a different question id and
  // unrelated text. No auto-rebind may happen here; the learner must pick.
  initial.revision = "synthetic-set-v2";
  initial.questions[0].questionId = "SYN-CHANGED";
  initial.questions[0].sourceText[0].text =
    "Synthetic changed source with an unrelated topic.";
  const changedHash = createHash("sha256")
    .update(initial.questions[0].sourceText[0].text)
    .digest("hex");
  initial.questions[0].sourceText[0].excerptHash = changedHash;
  initial.questions[0].sources[0].excerptHash = changedHash;
  f.source(initial, aliceId);
  await page.getByRole("button", { name: "回到资料" }).click();
  await page
    .getByRole("alert")
    .filter({ hasText: "原资料片段或题集已变化" })
    .waitFor();
  assert.equal(
    await page.getByRole("button", { name: "生成演示讲解" }).isDisabled(),
    true,
  );
  assert.equal(openOperations.length, 0);
  await page.getByRole("button", { name: "离开资料" }).click();
  initial.questions[0].questionId = "SYN-REPLACEMENT";
  initial.questions[0].sourceText[0].text =
    "Synthetic replacement source with unrelated topic.";
  const newHash = createHash("sha256")
    .update(initial.questions[0].sourceText[0].text)
    .digest("hex");
  initial.questions[0].sourceText[0].excerptHash = newHash;
  initial.questions[0].sources[0].excerptHash = newHash;
  f.source(initial, aliceId);
  await page.getByRole("button", { name: "填满缓存" }).click();
  await page.getByRole("button", { name: "回到资料" }).click();
  const toggle = page.getByRole("button", { name: "帮我理解", exact: true });
  if ((await toggle.getAttribute("aria-expanded")) !== "true") {
    await toggle.click();
  }
  await page.getByLabel("针对当前资料的问题").waitFor();
  assert.equal(
    await page.getByLabel("针对当前资料的问题").inputValue(),
    "Why must the constant stay fixed?",
  );
  await page
    .getByRole("alert")
    .filter({ hasText: "原资料片段或题集已变化" })
    .waitFor();
  assert.equal(await page.getByLabel("当前资料页或片段").inputValue(), "");
  assert.equal(
    await page.getByRole("button", { name: "生成演示讲解" }).isDisabled(),
    true,
  );
  assert.equal(openOperations.length, 0);
  await page.getByLabel("当前资料页或片段").selectOption("SYN-REPLACEMENT");
  assert.equal(
    await page.getByLabel("针对当前资料的问题").inputValue(),
    "Why must the constant stay fixed?",
  );
  await page.getByRole("button", { name: "生成演示讲解" }).click();
  await page.getByRole("alert").filter({ hasText: "操作结果未确认" }).waitFor();
  assert.equal(openOperations.length, 1);
  assert.equal(openOperations[0].source.questionIds[0], "SYN-REPLACEMENT");
  assert.equal(openOperations[0].source.setRevision, "synthetic-set-v2");
  assert.notEqual(openOperations[0].source.questionIds[0], originalQuestionId);
  assert.deepEqual(errors, []);
  assert.deepEqual(runtimeErrors, []);
});

test("revision bump with the same passage auto-rebinds and keeps the excerpt", async (t) => {
  const temp = fs.mkdtempSync(
    path.join(os.tmpdir(), "unnc-understanding-browser-"),
  );
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const sourceText =
    "Synthetic source: the output doubles when the input doubles and the constant stays fixed.";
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
    openOperations = [];
  let loseGradeResponse = true;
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
      if (url.pathname.endsWith("/initial-questions")) return json(initial);
      if (url.pathname.endsWith("/history"))
        return json({
          contractVersion: "unnc-stage2-v1",
          history: await f.service.readHistory(f.alice, 50, true, true),
        });
      if (url.pathname.endsWith("/session"))
        return json({
          contractVersion: "unnc-stage2-v1",
          session: await f.service.readSession(
            f.alice,
            url.searchParams.get("sessionId"),
          ),
        });
      const buffers = [];
      for await (const part of req) buffers.push(part);
      const { contractVersion, ...input } = JSON.parse(Buffer.concat(buffers));
      assert.equal(contractVersion, "unnc-stage2-v1");
      const route = url.pathname.split("/").at(-1);
      let receipt;
      if (route === "open") {
        openOperations.push(structuredClone(input));
        receipt = await f.service.open(f.alice, input);
      } else if (route === "answer") {
        receipt = await f.service.saveAnswer(f.alice, input);
      } else if (route === "grade") {
        receipt = await f.service.requestGrade(f.alice, input);
        await f.service.executeGrade(
          f.alice,
          receipt.sessionId,
          receipt.operationId,
        );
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
  t.after(() => closeServer(server));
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
  await page.getByRole("button", { name: "帮我理解", exact: true }).click();
  await page.getByRole("button", { name: "使用这一段" }).waitFor();
  const originalQuestionId = initial.questions[0].questionId;
  await page.getByRole("button", { name: "使用这一段" }).click();
  await page
    .getByLabel("针对当前资料的问题")
    .fill("Why must the constant stay fixed?");
  await page.waitForFunction(() => window.understandingProtected === true);
  await page.waitForFunction(() => window.memoryContents?.length > 0);
  await page.getByRole("button", { name: "离开资料" }).click();
  await page.waitForFunction(() => window.memoryContents?.length > 0);
  // Same passage, only the set revision moves: the draft must rebind itself
  // instead of asking the learner to reselect.
  initial.revision = "synthetic-set-v2";
  f.source(initial, aliceId);
  await page.getByRole("button", { name: "回到资料" }).click();
  await page.getByLabel("针对当前资料的问题").waitFor();
  await page.waitForFunction((expectedId) => {
    const select = document.querySelector("select");
    const generate = [...document.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("生成演示讲解"),
    );
    return (
      select?.value === expectedId &&
      Boolean(generate) &&
      !generate.disabled &&
      !document.body.textContent?.includes("原资料片段或题集已变化")
    );
  }, originalQuestionId);
  assert.equal(
    await page.getByLabel("当前资料页或片段").inputValue(),
    originalQuestionId,
  );
  assert.equal(
    await page.getByLabel("针对当前资料的问题").inputValue(),
    "Why must the constant stay fixed?",
  );
  assert.ok(
    (await page.locator(".understanding-excerpt").innerText()).includes(
      sourceText,
    ),
  );
  assert.equal(openOperations.length, 0);
  await page.getByRole("button", { name: "生成演示讲解" }).click();
  await page.getByRole("alert").filter({ hasText: "操作结果未确认" }).waitFor();
  assert.equal(openOperations.length, 1);
  assert.equal(openOperations[0].source.questionIds[0], originalQuestionId);
  assert.equal(openOperations[0].source.setRevision, "synthetic-set-v2");
  assert.deepEqual(errors, []);
  assert.deepEqual(runtimeErrors, []);
});

test("same passage under a new question id auto-rebinds to the new id", async (t) => {
  const temp = fs.mkdtempSync(
    path.join(os.tmpdir(), "unnc-understanding-browser-"),
  );
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const sourceText =
    "Synthetic source: the output doubles when the input doubles and the constant stays fixed.";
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
    openOperations = [];
  let loseGradeResponse = true;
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
      if (url.pathname.endsWith("/initial-questions")) return json(initial);
      if (url.pathname.endsWith("/history"))
        return json({
          contractVersion: "unnc-stage2-v1",
          history: await f.service.readHistory(f.alice, 50, true, true),
        });
      if (url.pathname.endsWith("/session"))
        return json({
          contractVersion: "unnc-stage2-v1",
          session: await f.service.readSession(
            f.alice,
            url.searchParams.get("sessionId"),
          ),
        });
      const buffers = [];
      for await (const part of req) buffers.push(part);
      const { contractVersion, ...input } = JSON.parse(Buffer.concat(buffers));
      assert.equal(contractVersion, "unnc-stage2-v1");
      const route = url.pathname.split("/").at(-1);
      let receipt;
      if (route === "open") {
        openOperations.push(structuredClone(input));
        receipt = await f.service.open(f.alice, input);
      } else if (route === "answer") {
        receipt = await f.service.saveAnswer(f.alice, input);
      } else if (route === "grade") {
        receipt = await f.service.requestGrade(f.alice, input);
        await f.service.executeGrade(
          f.alice,
          receipt.sessionId,
          receipt.operationId,
        );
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
  t.after(() => closeServer(server));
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
  await page.getByRole("button", { name: "帮我理解", exact: true }).click();
  await page.getByRole("button", { name: "使用这一段" }).waitFor();
  const originalQuestionId = initial.questions[0].questionId;
  await page.getByRole("button", { name: "使用这一段" }).click();
  await page
    .getByLabel("针对当前资料的问题")
    .fill("Why must the constant stay fixed?");
  await page.waitForFunction(() => window.understandingProtected === true);
  await page.waitForFunction(() => window.memoryContents?.length > 0);
  await page.getByRole("button", { name: "离开资料" }).click();
  await page.waitForFunction(() => window.memoryContents?.length > 0);
  // Same page/unit and identical text, only the question id changed: the
  // draft must follow the passage to its new id, keeping the excerpt.
  initial.revision = "synthetic-set-v2";
  initial.questions[0].questionId = "SYN-REBOUND";
  f.source(initial, aliceId);
  await page.getByRole("button", { name: "回到资料" }).click();
  await page.getByLabel("针对当前资料的问题").waitFor();
  await page.waitForFunction((expectedId) => {
    const select = document.querySelector("select");
    const generate = [...document.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("生成演示讲解"),
    );
    return (
      select?.value === expectedId &&
      Boolean(generate) &&
      !generate.disabled &&
      !document.body.textContent?.includes("原资料片段或题集已变化")
    );
  }, "SYN-REBOUND");
  assert.equal(
    await page.getByLabel("当前资料页或片段").inputValue(),
    "SYN-REBOUND",
  );
  assert.equal(
    await page.getByLabel("针对当前资料的问题").inputValue(),
    "Why must the constant stay fixed?",
  );
  assert.ok(
    (await page.locator(".understanding-excerpt").innerText()).includes(
      sourceText,
    ),
  );
  assert.ok(
    (await page.getByText("已自动对应到同一段原文").count()) >= 1,
  );
  assert.equal(openOperations.length, 0);
  await page.getByRole("button", { name: "生成演示讲解" }).click();
  await page.getByRole("alert").filter({ hasText: "操作结果未确认" }).waitFor();
  assert.equal(openOperations.length, 1);
  assert.equal(openOperations[0].source.questionIds[0], "SYN-REBOUND");
  assert.equal(openOperations[0].source.setRevision, "synthetic-set-v2");
  assert.notEqual(openOperations[0].source.questionIds[0], originalQuestionId);
  assert.deepEqual(errors, []);
  assert.deepEqual(runtimeErrors, []);
});
