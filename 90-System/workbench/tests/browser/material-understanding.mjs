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
import {StrictMode,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {MaterialUnderstanding} from ${JSON.stringify(path.join(app, "app/materials/MaterialUnderstanding.tsx"))};
import {ViewReadCacheProvider} from ${JSON.stringify(path.join(app, "hooks/use-retained-state.tsx"))};
const props={principal:${JSON.stringify(f.alice)},csrfToken:'synthetic-csrf',materialVersionId:'${materialId}',originalId:'${randomUUID()}',mode:'synthetic',onProtectionChange:(value)=>window.understandingProtected=value};
function App(){const[active,setActive]=useState(true);const[record,setRecord]=useState('');return <ViewReadCacheProvider scope='synthetic' accountId='${aliceId}'><button onClick={()=>setActive(a=>!a)}>{active?'离开资料':'回到资料'}</button><button onClick={()=>setRecord(window.recordId)}>进入记录</button>{active&&<MaterialUnderstanding {...props} initialSessionId={record||undefined} initialOpen={Boolean(record)}/>}</ViewReadCacheProvider>;}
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
    modelRequests = [];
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
      if (route === "open") receipt = await f.service.open(f.alice, input);
      else if (route === "answer")
        receipt = await f.service.saveAnswer(f.alice, input);
      else if (route === "grade") {
        gradeOperations.push(input.operationId);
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
      return json({
        contractVersion: "unnc-stage2-v1",
        receipt,
        session: await f.service.readSession(f.alice, receipt.sessionId),
      });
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
  await page.getByRole("button", { name: "帮我理解", exact: true }).click();
  await page.getByRole("button", { name: "使用这一段" }).waitFor();
  await page.getByRole("button", { name: "使用这一段" }).click();
  await page
    .getByLabel("针对当前资料的问题")
    .fill("Why must the constant stay fixed?");
  await page.waitForFunction(() => window.understandingProtected === true);
  assert.match(await page.getByLabel("资料原文").innerText(), /第 3 张幻灯片/);
  assert.equal(await page.getByRole("link", { name: "返回原资料" }).count(), 1);
  await page.getByRole("button", { name: "生成合成讲解" }).click();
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
  await page.getByRole("button", { name: "核对／重试同一操作" }).click();
  await page
    .getByRole("button", { name: "重新读取当前状态", exact: true })
    .waitFor();
  assert.equal(gradeOperations.length, 2);
  assert.equal(
    gradeOperations[0],
    gradeOperations[1],
    "response-loss retry uses original operation ID",
  );
  assert.equal(f.counters.sends, 1);
  assert.match(
    await page.getByLabel("补充例子", { exact: true }).innerText(),
    /非资料原文/,
  );
  await page.getByLabel("理解检查答案").fill("The constant stays fixed.");
  await page.getByRole("button", { name: "保存并检查我的理解" }).click();
  await page
    .getByText("本次辅助检查通过；这不代表无提示独立检测通过。", {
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
  await page.getByRole("button", { name: "继续追问" }).click();
  await page.getByLabel("继续追问").fill("Why does this condition matter?");
  await page.getByRole("button", { name: "生成追问讲解" }).click();
  await page
    .getByText(/针对上次讲解继续追问：Why does this condition matter/)
    .waitFor();
  await page.getByLabel("AI解释", { exact: true }).waitFor();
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
  await page.evaluate((id) => {
    window.recordId = id;
  }, recordId);
  await page.getByRole("button", { name: "进入记录" }).click();
  await page.getByLabel("AI解释", { exact: true }).waitFor();
  await page.getByRole("button", { name: "继续追问" }).click();
  await page.getByLabel("继续追问").fill("What changes in this case?");
  await page.getByRole("button", { name: "生成追问讲解" }).click();
  await page
    .getByText(/针对上次讲解继续追问：What changes in this case/)
    .waitFor();
  await page.getByRole("button", { name: "离开资料" }).click();
  await page.getByRole("button", { name: "回到资料" }).click();
  await page
    .getByText(/针对上次讲解继续追问：What changes in this case/)
    .waitFor();
  assert.equal(f.counters.sends, 5);
  await page.getByRole("button", { name: "新建空白问题" }).click();
  await page
    .getByLabel("针对当前资料的问题")
    .fill("Keep this new draft after navigation.");
  await page.getByRole("button", { name: "离开资料" }).click();
  await page.getByRole("button", { name: "回到资料" }).click();
  await page.getByLabel("针对当前资料的问题").waitFor();
  assert.equal(
    await page.getByLabel("针对当前资料的问题").inputValue(),
    "Keep this new draft after navigation.",
  );
  assert.equal(await page.getByLabel("AI解释", { exact: true }).count(), 0);
  await page
    .getByRole("button", { name: "重新读取当前状态", exact: true })
    .click();
  await page.getByLabel("针对当前资料的问题").waitFor();
  assert.equal(
    await page.getByLabel("针对当前资料的问题").inputValue(),
    "Keep this new draft after navigation.",
  );
  assert.equal(await page.getByLabel("AI解释", { exact: true }).count(), 0);

  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(runtimeErrors, []);
});
