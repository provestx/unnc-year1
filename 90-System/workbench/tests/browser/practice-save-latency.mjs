// Component + real client/queue + real service/SQLite, synthetic identity/source.
// Fixed 60ms each-way transport delay. No production account, provider or CI.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { setup, selection, op } from "../stage3-learning-fixture.mjs";
import { textPdf } from "../fixtures/stage2-dataset.mjs";

const app = path.resolve(import.meta.dirname, "../..");
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright"
);
const baseline = process.env.SAVE_FLOW_BASELINE;
const phase = baseline ? "before" : "after";
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test(`practice save latency and recovery (${phase})`, async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-save-latency-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  await build({
    stdin: {
      resolveDir: app,
      loader: "tsx",
      contents: `
        import React, {useState, useRef, useCallback} from 'react';
        import {createRoot} from 'react-dom/client';
        import {RecallAnswerPage} from './app/learning/RecallAnswerPage';
        import {createLearningClient, LearningMutationQueue} from './lib/learning/client';
        import {allQuestionsAnswered} from './lib/learning/completion';
        window.samples=[];
        const send=window.fetch.bind(window);
        const client=createLearningClient({accountId:window.initial.ownerId,csrfToken:'synthetic',signal:new AbortController().signal,
          fetch:async (...args)=>{const start=performance.now();const body=JSON.parse(args[1].body);let response;try{response=await send(...args);}catch(error){window.samples.push({question:body.questionId,text:body.answer,operationId:body.operationId,start,end:performance.now(),failed:true});throw error;}window.samples.push({question:body.questionId,text:body.answer,operationId:body.operationId,start,end:performance.now(),server:response.headers.get('Server-Timing')});return response;}});
        const queue=new LearningMutationQueue(client);
        function Harness(){
          const [session,setSession]=useState(window.initial),[busy,setBusy]=useState(false),[pending,setPending]=useState(false);
          const current=useRef(session);current.current=session;
          const onDraftChange=useCallback(value=>{window.dirty=value;},[]);
          const save=async (questionId,text,answerKind,condition)=>{setBusy(true);try{const result=await queue.perform('answer',{sessionId:current.current.sessionId,expectedRevision:current.current.revision,questionId,answer:text,answerKind,condition,draft:true});setSession(result.session);return result.session;}catch{setPending(queue.hasPending);}finally{setBusy(false);}};
          return <><button onClick={async()=>{const result=await queue.retry();setSession(result.session);setPending(false);}}>Confirm original operation</button><RecallAnswerPage session={session} locked={busy||pending} pending={pending} conflict={false} grading={false} aiEnabled={true} gradeable={allQuestionsAnswered(session)} messages={null} onSave={save} onGrade={()=>window.gradeAt=performance.now()} onBack={()=>window.backAt=performance.now()} onRefresh={()=>{}} onDraftChange={onDraftChange}/></>;
        }
        createRoot(document.getElementById('root')).render(<Harness/>);`,
    },
    outfile: path.join(temp, "harness.js"),
    bundle: true,
    format: "iife",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: baseline
      ? [
          {
            name: "baseline",
            setup(build) {
              build.onLoad(
                { filter: /app\/learning\/RecallAnswerPage\.tsx$/ },
                ({ path: file }) => ({
                  contents: execFileSync(
                    "git",
                    [
                      "show",
                      `${baseline}:90-System/workbench/app/learning/RecallAnswerPage.tsx`,
                    ],
                    { cwd: app, encoding: "utf8" },
                  ),
                  loader: "tsx",
                  resolveDir: path.dirname(file),
                }),
              );
            },
          },
        ]
      : [],
  });
  const f = await setup(t, { noModel: true });
  let session,
    dropReply = false;
  const serverTimings = [];
  const server = http.createServer(async (request, response) => {
    try {
      if (request.url === "/harness.js" || request.url === "/harness.css") {
        response.setHeader(
          "Content-Type",
          request.url.endsWith("js") ? "text/javascript" : "text/css",
        );
        response.end(fs.readFileSync(path.join(temp, request.url.slice(1))));
        return;
      }
      if (!request.url.startsWith("/api/")) {
        response.setHeader("Content-Type", "text/html");
        response.end(
          `<meta charset="utf-8"><link rel="stylesheet" href="/harness.css"><div id="root"></div><script>window.initial=${JSON.stringify(session)}</script><script src="/harness.js"></script>`,
        );
        return;
      }
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const input = JSON.parse(Buffer.concat(chunks).toString());
      delete input.contractVersion;
      await pause(60);
      const start = performance.now();
      const receipt = await f.service.saveAnswer(f.alice, input);
      const committed = performance.now();
      const confirmed = await f.service.readSession(f.alice, receipt.sessionId);
      const end = performance.now();
      const timing = {
        save: committed - start,
        readback: end - committed,
        total: end - start,
      };
      serverTimings.push(timing);
      await pause(60);
      if (dropReply) {
        dropReply = false;
        response.statusCode = 503;
        response.setHeader("Content-Type", "application/json");
        response.end(
          JSON.stringify({
            contractVersion: "unnc-stage2-v1",
            error: { code: "UNAVAILABLE", retryable: true, requestId: op() },
          }),
        );
        return;
      }
      response.setHeader("Content-Type", "application/json");
      response.setHeader(
        "Server-Timing",
        Object.entries(timing)
          .map(([name, ms]) => `${name};dur=${ms.toFixed(3)}`)
          .join(", "),
      );
      response.end(
        JSON.stringify({
          contractVersion: "unnc-stage2-v1",
          receipt,
          session: confirmed,
        }),
      );
    } catch (error) {
      response.statusCode = 500;
      response.end(JSON.stringify({ error: String(error) }));
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  const browser = await chromium.launch({
    headless: true,
    executablePath:
      process.env.CHROMIUM_EXECUTABLE ||
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  });
  t.after(() => browser.close());
  const componentPath = "app/learning/RecallAnswerPage.tsx";
  const componentSource = baseline
    ? execFileSync(
        "git",
        ["show", `${baseline}:90-System/workbench/${componentPath}`],
        { cwd: app },
      )
    : fs.readFileSync(path.join(app, componentPath));
  const report = {
    node: process.version,
    browser: browser.version(),
    componentSha256: createHash("sha256").update(componentSource).digest("hex"),
    limitations:
      "Isolated component/client/queue plus real local service/SQLite with synthetic identity and source. Fixed transport delay; no production account, production network, full Workbench navigation or model-call acceptance is claimed.",
    phase,
    baseline,
    transportDelayEachWayMs: 60,
    measurements: [],
    serverTimings,
  };
  for (const width of [375, 390, 1280]) {
    for (const mode of ["recall"]) {
      const receipt = await f.service.open(f.alice, {
        operationId: op(),
        source: selection,
      });
      session = await f.service.readSession(f.alice, receipt.sessionId);
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      page.setDefaultTimeout(5000);
      const errors = [];
      page.on("pageerror", (e) => {
        errors.push(e.message);
        console.log("PAGE_ERROR", e.message);
      });
      await page.goto(`http://127.0.0.1:${server.address().port}`);
      console.log("START", width, mode);
      const fields = page.locator("textarea");
      await fields.first().waitFor();
      const gradeButton = page.getByRole("button", {
        name: "开始 AI 批改",
        exact: true,
      });
      const gradePosition = () =>
        gradeButton.evaluate((button) => {
          const bar = button
            .closest(".recall-floating-actions")
            .getBoundingClientRect();
          const box = button.getBoundingClientRect();
          return { x: box.x - bar.x, y: box.y - bar.y, barHeight: bar.height };
        });
      const beforeSave = await gradePosition();
      await page.evaluate(() => {
        window.inputAt = performance.now();
      });
      await fields.nth(0).fill("Superseded synthetic draft");
      await fields.nth(0).fill("First synthetic answer");
      await fields.nth(1).fill("Second synthetic answer");
      const grade = gradeButton;
      assert.equal(await grade.isDisabled(), true);
      await page.locator(".recall-save-indicator svg").waitFor();
      const duringSave = await gradePosition();
      assert.deepEqual(duringSave, beforeSave);
      await page.waitForFunction(
        () => document.querySelectorAll('[data-confirmed="true"]').length === 2,
      );
      const metrics = await page.evaluate(() => ({
        input: window.inputAt,
        confirmed: performance.now(),
        samples: window.samples,
      }));

      assert.equal(metrics.samples.length, 2);
      assert.equal(metrics.samples[0].text, "First synthetic answer");
      report.measurements.push({
        width,
        mode,
        inputToFirstRequestMs: metrics.samples[0].start - metrics.input,
        queueGapMs: metrics.samples[1].start - metrics.samples[0].end,
        requestMs: metrics.samples.map((x) => x.end - x.start),
        serverTiming: metrics.samples.map((x) => x.server),
        responseToConfirmedUiMs: metrics.confirmed - metrics.samples.at(-1).end,
        inputToConfirmedMs: metrics.confirmed - metrics.input,
      });
      assert.equal(await grade.isEnabled(), true);
      const afterSave = await gradePosition();
      assert.deepEqual(afterSave, beforeSave);
      assert.equal(await page.locator(".recall-save-indicator svg").count(), 0);
      // Edit/clear while an old answer is in flight; old replies cannot restore it.
      await fields.nth(0).fill("Intermediate synthetic answer");
      await page.waitForFunction(
        () =>
          window.samples.length === 3 ||
          document.querySelector(".recall-question-save-state")?.textContent ===
            "保存中",
      );
      await fields.nth(0).fill("");
      await page.waitForFunction(
        () =>
          document.querySelector(".recall-question-save-state")?.dataset
            .confirmed === "true" &&
          document.querySelector("textarea").value === "",
      );
      assert.equal(await fields.nth(0).inputValue(), "");
      assert.equal(await grade.isDisabled(), true);
      const cleared = await f.service.readSession(f.alice, session.sessionId);
      assert.equal(
        cleared.answers.findLast((a) => a.questionId === "SYN-Q1").text.trim(),
        "",
      );
      // Confirmation unavailable after commit: retry must replay the exact operation.
      dropReply = true;
      await fields.nth(0).fill("Retained synthetic answer");
      await page.waitForFunction(() =>
        document.querySelector('[data-unconfirmed="true"]'),
      );
      assert.equal(
        await fields.nth(0).inputValue(),
        "Retained synthetic answer",
      );
      assert.equal(await grade.isDisabled(), true);
      assert.equal(
        await page
          .getByRole("button", { name: "返回回忆练习", exact: true })
          .isDisabled(),
        false,
      );
      await page
        .getByRole("button", { name: "Confirm original operation" })
        .click();
      await page.waitForFunction(
        () =>
          !document.querySelector('[data-unconfirmed="true"]') &&
          document.querySelector('[data-confirmed="true"]'),
      );
      const samples = await page.evaluate(() => window.samples);
      assert.equal(samples.at(-1).operationId, samples.at(-2).operationId);
      const originalId = op();
      await page.route("**/api/local/v2/materials/preview?**", (route) =>
        route.fulfill({
          json: {
            contractVersion: "unnc-stage2-v1",
            materialVersionId: selection.materialVersionId,
            personalOriginal: {
              materialVersionId: selection.materialVersionId,
              receiptId: op(),
              originalId,
            },
          },
        }),
      );
      await page.route("**/api/local/v2/materials/original?**", (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/pdf",
          body: Buffer.from(textPdf()),
        }),
      );
      await page.route("**/pdf.worker.min.mjs", (route) =>
        route.fulfill({
          status: 200,
          contentType: "text/javascript",
          body: fs.readFileSync(
            path.join(app, "node_modules/pdfjs-dist/build/pdf.worker.min.mjs"),
          ),
        }),
      );
      dropReply = true;
      const sourceButton = page.getByRole("button", {
        name: "参考原资料第 1 页",
        exact: true,
      });
      await sourceButton.click();
      await page.waitForFunction(() =>
        document.querySelector('[data-unconfirmed="true"]'),
      );
      assert.equal(
        await page.getByRole("dialog", { name: "查看题目来源" }).count(),
        0,
      );
      assert.equal(
        await fields.first().inputValue(),
        "Retained synthetic answer",
      );
      await page
        .getByRole("button", { name: "Confirm original operation" })
        .click();
      const dialog = page.getByRole("dialog", { name: "查看题目来源" });
      await dialog.getByRole("img", { name: "原资料 第 1 页" }).waitFor();
      const sourceSession = await f.service.readSession(
        f.alice,
        session.sessionId,
      );
      assert.equal(
        sourceSession.answers.findLast((a) => a.questionId === "SYN-Q1")
          .condition,
        "hinted",
      );
      await dialog.getByRole("button", { name: "关闭并返回题目" }).click();
      await page.waitForFunction(
        () => document.activeElement?.textContent === "参考原资料第 1 页",
      );
      assert.equal(
        await fields.first().inputValue(),
        "Retained synthetic answer",
      );
      assert.equal(
        await sourceButton.evaluate(
          (button) => document.activeElement === button,
        ),
        true,
      );
      assert.deepEqual(errors, []);
      await page.close();
    }
  }
  const output = path.join(app, "outputs/save-flow");
  fs.mkdirSync(output, { recursive: true });
  fs.writeFileSync(
    path.join(output, `${phase}.json`),
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify({ phase, measurements: report.measurements }));
});
