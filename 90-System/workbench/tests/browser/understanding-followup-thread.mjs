// Follow-up thread context: after two follow-ups, the model request for the
// second follow-up must still carry the first round's explanation.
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
const { chromium, webkit } = require("playwright");

test("second follow-up still carries the first round's explanation", async (t) => {
  const temp = fs.mkdtempSync(
    path.join(os.tmpdir(), "unnc-understanding-thread-"),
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
  const modelRequests = [];
  const withInstruction =
    "哪个量需要保持不变？请结合上一轮的例子用一句话说明。";
  const markers = [
    "THREAD-SEED-ALPHA",
    "THREAD-SEED-BETA",
    "THREAD-SEED-GAMMA",
  ];
  const f = await setup(t, {
    send: async (request) => {
      modelRequests.push(structuredClone(request));
      const output = syntheticGrade(request);
      const item = output.items[0];
      item.nextPrompt =
        modelRequests.length === 3 ? withInstruction : "What must stay fixed?";
      const marker = markers[modelRequests.length - 1] ?? "THREAD-SEED-LATE";
      if (!request.understanding.checkPrompt)
        item.understanding = {
          explanation: `Explanation carrying ${marker}. Only change the input to make this comparison.`,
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
import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import {MaterialUnderstanding} from ${JSON.stringify(path.join(app, "app/materials/MaterialUnderstanding.tsx"))};
import {WorkbenchPageTransition} from ${JSON.stringify(path.join(app, "components/workbench-page-transition.tsx"))};
const props={principal:${JSON.stringify(f.alice)},csrfToken:'synthetic-csrf',materialVersionId:'${materialId}',originalId:'${randomUUID()}',mode:'synthetic'};
function App(){return <WorkbenchPageTransition cacheScope='synthetic' cacheAccountId='${aliceId}' location={{view:'history',mode:'',troute:'',hroute:''}}><MaterialUnderstanding {...props}/></WorkbenchPageTransition>;}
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
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://local");
    const json = (value, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    try {
      if (url.pathname === "/harness.js") {
        res.setHeader("Content-Type", "text/javascript");
        return res.end(fs.readFileSync(path.join(temp, "harness.js")));
      }
      if (!url.pathname.startsWith("/api/")) {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        return res.end(
          '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}body{font:16px sans-serif;margin:20px}button{padding:10px}[hidden]{display:none!important}</style><div id="root"></div><script src="/harness.js"></script>',
        );
      }
      if (url.pathname.endsWith("/initial-questions")) return json(initial);
      if (url.pathname.endsWith("/history"))
        return json({
          contractVersion: "unnc-stage2-v1",
          history: await f.service.readHistory(f.alice, 50, true, true),
        });
      if (url.pathname.endsWith("/session")) {
        const session = await f.service.readSession(
          f.alice,
          url.searchParams.get("sessionId"),
        );
        return json({ contractVersion: "unnc-stage2-v1", session });
      }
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
        receipt = await f.service.requestGrade(f.alice, input);
        await f.service.executeGrade(
          f.alice,
          receipt.sessionId,
          receipt.operationId,
        );
      } else throw Error("Unexpected route " + route);
      json({
        contractVersion: "unnc-stage2-v1",
        receipt,
        session: await f.service.readSession(f.alice, receipt.sessionId),
      });
    } catch (error) {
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
  const browser =
    process.env.TEST_BROWSER === "webkit"
      ? await webkit.launch()
      : await chromium.launch({
          headless: true,
          executablePath:
            process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
            process.env.CHROMIUM_EXECUTABLE ||
            undefined,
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
  const resultVisible = async (selector) => {
    const result = page.locator(selector);
    await result.waitFor();
    assert.ok(
      await result.evaluate((node) => {
        const box = node.getBoundingClientRect();
        return (
          box.top >= 0 &&
          box.bottom <= innerHeight &&
          node.contains(
            document.elementFromPoint(
              box.x + box.width / 2,
              box.y + box.height / 2,
            ),
          )
        );
      }),
      "the new response should be visible without scrolling past the source",
    );
  };
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.getByRole("button", { name: "帮我理解", exact: true }).click();
  await page.getByRole("button", { name: "使用这一段" }).waitFor();
  await page
    .getByLabel("针对当前资料的问题")
    .fill("Why must the constant stay fixed?");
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
  await page.getByRole("button", { name: "生成演示讲解" }).click();
  await page.getByText(/THREAD-SEED-ALPHA/).waitFor();
  await resultVisible(".understanding-result h4:focus");
  assert.equal(f.counters.sends, 1, "initial explanation is one model call");

  await page.evaluate(() => {
    window.phases = [];
    new MutationObserver(() => {
      const phase = document.querySelector(
        "[data-understanding-phase]",
      )?.textContent;
      if (phase) window.phases.push(phase);
    }).observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  });
  await page.getByLabel("继续追问").fill("Why does this condition matter?");
  await page.getByRole("button", { name: "生成追问讲解" }).click();
  await page.getByText(/你的追问：Why does this condition matter/).waitFor();
  await page.getByText(/THREAD-SEED-BETA/).waitFor();
  await resultVisible(".understanding-result h4:focus");
  const phases = await page.evaluate(() => window.phases.join(" "));
  assert.match(phases, /正在生成讲解/);
  assert.doesNotMatch(phases, /正在批改检查/);
  assert.equal(f.counters.sends, 2, "first follow-up is one more model call");
  assert.match(
    modelRequests[1].understanding.question,
    /THREAD-SEED-ALPHA/,
    "first follow-up carries the initial explanation",
  );

  await page
    .getByLabel("继续追问")
    .fill("What changes when the input doubles?");
  await page.getByLabel("继续追问").press("Control+Enter");
  await page
    .getByText(/你的追问：What changes when the input doubles/)
    .waitFor();
  await page.getByText(/THREAD-SEED-GAMMA/).waitFor();
  await resultVisible(".understanding-result h4:focus");
  assert.equal(f.counters.sends, 3, "second follow-up is one more model call");
  const secondFollowup = modelRequests[2].understanding.question;
  assert.ok(
    secondFollowup.length <= 2000,
    `follow-up question fits the schema cap: ${secondFollowup.length}`,
  );
  assert.match(
    secondFollowup,
    /THREAD-SEED-ALPHA/,
    "second follow-up still carries the first round's explanation",
  );
  assert.match(
    secondFollowup,
    /THREAD-SEED-BETA/,
    "second follow-up carries the previous round's explanation",
  );
  assert.match(
    secondFollowup,
    /Why does this condition matter\?/,
    "second follow-up carries the previous round's question",
  );
  assert.match(
    secondFollowup,
    /What changes when the input doubles\?/,
    "second follow-up asks its own question",
  );
  await page.getByText(/本次追问将带上之前 3 轮问答/).waitFor();
  assert.match(
    await page.locator(".understanding-question").innerText(),
    /共带上 2 轮问答/,
    "the panel says how many rounds the follow-up carried",
  );
  await page.getByRole("button", { name: "测一下", exact: true }).click();
  await page.getByText(withInstruction, { exact: true }).waitFor();
  await page.getByLabel("理解检查答案").fill("The constant stays fixed.");
  await page.getByRole("button", { name: "保存并检查我的理解" }).click();
  await page.getByText(/理解已过关/).waitFor();
  await resultVisible('[aria-label="辅助检查记录"] p:focus');
  assert.equal(f.counters.sends, 4);
  assert.equal(modelRequests[3].understanding.checkPrompt, withInstruction);
  assert.equal(modelRequests[3].sessionId, modelRequests[2].sessionId);
  // Let the learner leave the result area before a later reply comes back.
  await page.getByRole("button", { name: "返回追问" }).click();
  await page.getByLabel("继续追问").fill("What if we reverse that example?");
  let moved = false;
  await page.route(
    "**/learning/grade*",
    async (route) => {
      await page.keyboard.press("End");
      moved = true;
      await route.continue();
    },
    { times: 1 },
  );
  await page.getByRole("button", { name: "生成追问讲解" }).click();
  await page.getByText(/THREAD-SEED-LATE/).waitFor();
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  assert.equal(moved, true);
  assert.equal(await page.locator(".understanding-result h4:focus").count(), 0);
  assert.ok(await page.evaluate(() => scrollY > innerHeight / 2));
  assert.equal(f.counters.sends, 5);
  assert.equal((await f.repository.monitoringSessions(aliceId, 100)).length, 0);
  assert.deepEqual(runtimeErrors, []);
});
