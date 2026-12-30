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
test(
  "understanding read retries, bounded pause and exact record recovery never resend a model",
  { timeout: 100000 },
  async (t) => {
    const evidence = {
      scopeKind: "regression",
      scope:
        "component + real local SQLite service; synthetic source/identity/model; custom async dispatcher, not production worker scheduler",
      scenarios: [],
      events: [],
    };
    const output =
      process.env.RECOVERY_EVIDENCE_DIR ||
      path.join(app, "outputs/understanding-recovery");
    fs.mkdirSync(output, { recursive: true });
    let modelGate = null;
    t.after(() =>
      fs.writeFileSync(
        path.join(output, "async-results.json"),
        JSON.stringify(evidence, null, 2),
      ),
    );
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
        if (modelGate) await modelGate;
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
function App(){const[active,setActive]=useState(true);const[target,setTarget]=useState(undefined);window.__selectUnderstandingRecord=setTarget;return <ViewReadCacheProvider scope='synthetic' accountId='${aliceId}'><button onClick={()=>setActive(a=>!a)}>{active?'离开资料':'回到资料'}</button>{active&&<MaterialUnderstanding {...props} initialSessionId={target} initialOpen={!!target}/>}</ViewReadCacheProvider>;}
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
      gradeOperations = [];
    let loseGradeResponse = false,
      failSessionReads = 0,
      sessionReads = 0,
      lastReceipt = null;
    const jobs = new Map();
    const start = async (hold = false) => {
      let release;
      modelGate = hold ? new Promise((resolve) => (release = resolve)) : null;
      const job = jobs.get(lastReceipt.operationId);
      assert.ok(job && !job.started);
      job.started = true;
      const execution = f.service.executeGrade(
        f.alice,
        job.receipt.sessionId,
        job.receipt.operationId,
      );
      execution.catch((error) =>
        evidence.events.push({
          event: "execute-error",
          message: error.message,
        }),
      );
      if (hold) {
        for (let i = 0; i < 100; i++) {
          const current = await f.service.readSession(
            f.alice,
            job.receipt.sessionId,
          );
          if (current.job?.state === "running") return { release, execution };
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        throw Error("model did not enter running");
      }
      await execution;
      return { execution };
    };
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
          return res.end(
            fs.readFileSync(path.join(temp, url.pathname.slice(1))),
          );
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
        if (url.pathname.endsWith("/session")) {
          sessionReads++;
          evidence.events.push({
            event: "session-get",
            at: Date.now(),
            fail: failSessionReads > 0,
          });
          if (failSessionReads > 0) {
            failSessionReads--;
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
          return json({
            contractVersion: "unnc-stage2-v1",
            session: await f.service.readSession(
              f.alice,
              url.searchParams.get("sessionId"),
            ),
          });
        }
        const buffers = [];
        for await (const part of req) buffers.push(part);
        const { contractVersion, ...input } = JSON.parse(
          Buffer.concat(buffers),
        );
        assert.equal(contractVersion, "unnc-stage2-v1");
        const route = url.pathname.split("/").at(-1);
        let receipt;
        if (route === "open") receipt = await f.service.open(f.alice, input);
        else if (route === "answer")
          receipt = await f.service.saveAnswer(f.alice, input);
        else if (route === "grade") {
          gradeOperations.push(input.operationId);
          receipt = await f.service.requestGrade(f.alice, input);
          lastReceipt = receipt;
          if (!jobs.has(receipt.operationId))
            jobs.set(receipt.operationId, { receipt, started: false });
          evidence.events.push({
            event: "grade-post",
            operationId: input.operationId,
            at: Date.now(),
          });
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
    const page = await browser.newPage({
      viewport: { width: 1280, height: 1000 },
    });
    page.setDefaultTimeout(12000);
    await page.route("**/*", (route) =>
      route.request().url().startsWith("http://127.0.0.1:")
        ? route.continue()
        : route.abort(),
    );
    const runtimeErrors = [];
    page.on("pageerror", (error) => runtimeErrors.push(error.message));
    const shot = async (name) => {
      await page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          ),
      );
      await page.waitForTimeout(100);
      await page.screenshot({
        path: path.join(output, name + ".png"),
        fullPage: true,
      });
      fs.writeFileSync(
        path.join(output, name + ".txt"),
        await page.locator("body").innerText(),
      );
    };
    const open = async () => {
      const toggle = page.getByRole("button", {
        name: "帮我理解",
        exact: true,
      });
      if ((await toggle.getAttribute("aria-expanded")) !== "true") {
        await toggle.click();
      }
      await page
        .getByRole("button", { name: "重新读取当前状态", exact: true })
        .waitFor();
    };
    const waitGrade = async (previous) => {
      for (let i = 0; i < 200; i++) {
        if (
          gradeOperations.length > previous &&
          lastReceipt?.operationId === gradeOperations.at(-1) &&
          jobs.has(lastReceipt.operationId)
        )
          return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw Error("no new grade accepted");
    };
    const fill = async (text) => {
      const previous = gradeOperations.length;
      await page.getByLabel("针对当前资料的问题").fill(text);
      await page
        .getByRole("button", { name: "生成演示讲解", exact: true })
        .click();
      await page.getByText("你的问题：" + text, { exact: true }).waitFor();
      await page.waitForFunction(
        () => !document.querySelector('[aria-label="针对当前资料的问题"]'),
      );
      await waitGrade(previous);
      await page.waitForFunction(() =>
        [...document.querySelectorAll("button")].some(
          (b) =>
            ["重新读取当前状态", "核对／重试同一操作"].includes(
              b.textContent.trim(),
            ) && !b.disabled,
        ),
      );
    };
    const waitModel = async () => {
      await page.getByLabel("AI解释", { exact: true }).waitFor();
      assert.match(
        await page.getByLabel("AI解释", { exact: true }).innerText(),
        /Only change/,
      );
    };
    const newQuestion = async () => {
      await page
        .getByRole("button", { name: "开始新提问", exact: true })
        .click();
      await page.getByLabel("针对当前资料的问题").waitFor();
    };
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await open();
    await fill("Normal async explanation");
    assert.equal(
      (await f.service.readSession(f.alice, lastReceipt.sessionId)).job.state,
      "queued",
    );
    assert.match(await page.locator("body").innerText(), /等待生成讲解/);
    await shot("01-confirmed-queued");
    const normal = await start(true);
    await page.getByText("正在生成讲解", { exact: true }).waitFor();
    await shot("02-normal-running-uncertain-copy");
    await page.getByRole("button", { name: "离开资料", exact: true }).click();
    await page.getByRole("button", { name: "回到资料", exact: true }).click();
    await page.getByText("正在生成讲解", { exact: true }).waitFor();
    await page.reload();
    await open();
    await page
      .getByText("你的问题：Normal async explanation", { exact: true })
      .waitFor();
    await page.getByText("正在生成讲解", { exact: true }).waitFor();
    await shot("02b-confirmed-running-reload-recovery");
    normal.release();
    await normal.execution;
    await waitModel();
    assert.equal(f.counters.sends, 1);
    await shot("03-explanation-complete");
    await page.getByRole("button", { name: "测一下", exact: true }).click();
    await page.getByLabel("理解检查答案").fill("The constant stays fixed.");
    const checkPrevious = gradeOperations.length;
    await page
      .getByRole("button", { name: "保存并检查我的理解", exact: true })
      .click();
    await waitGrade(checkPrevious);
    await page
      .getByLabel("辅助检查记录", { exact: true })
      .getByText("The constant stays fixed.", { exact: true })
      .waitFor();
    await start(false);
    await page
      .getByText("理解已过关，下次独立回忆时再巩固一次。", {
        exact: true,
      })
      .waitFor();
    assert.equal(f.counters.sends, 2);
    await shot("04-check-complete");
    evidence.scenarios.push({
      id: "normal",
      result:
        "queued then running; confirmed running session recovers on same-document remount and whole-document refresh; polling resumes into explanation; check completes; running has an unambiguous progress state",
      modelSends: 2,
      sessionReads,
    });
    await page.getByRole("button", { name: "离开资料", exact: true }).click();
    await page.getByRole("button", { name: "回到资料", exact: true }).click();
    await waitModel();
    await page
      .getByText("理解已过关，下次独立回忆时再巩固一次。", {
        exact: true,
      })
      .waitFor();
    await page.reload();
    await open();
    await waitModel();
    await page
      .getByText("理解已过关，下次独立回忆时再巩固一次。", {
        exact: true,
      })
      .waitFor();
    assert.equal(f.counters.sends, 2);
    await shot("05-refresh-confirmed-recovery");
    evidence.scenarios.push({
      id: "confirmed-recovery",
      result:
        "confirmed explanation and checked answer recovered after component unmount/remount and whole document reload then reopening understanding",
      modelSends: 2,
    });
    await newQuestion();
    await page
      .getByLabel("针对当前资料的问题")
      .fill("Unsaved draft must not be called cloud saved");
    await page.getByRole("button", { name: "离开资料", exact: true }).click();
    await page.getByRole("button", { name: "回到资料", exact: true }).click();
    assert.equal(
      await page.getByLabel("针对当前资料的问题").inputValue(),
      "Unsaved draft must not be called cloud saved",
    );
    await shot("06-unsaved-draft-remount");
    await page.reload();
    await open();
    // A confirmed session remains available in history, but must never
    // replace a newer question draft from the same owner and tab.
    assert.equal(
      await page.getByLabel("针对当前资料的问题").inputValue(),
      "Unsaved draft must not be called cloud saved",
    );
    assert.equal(await page.getByLabel("AI解释", { exact: true }).count(), 0);
    const previous = await f.service.readSession(
      f.alice,
      lastReceipt.sessionId,
    );
    assert.equal(previous.understanding.question, "Normal async explanation");
    assert.equal(previous.answers.at(-1).grade.verdict, "correct");
    assert.equal(f.counters.sends, 2);
    assert.equal(gradeOperations.length, 2);
    await shot("07-unsaved-draft-reload");
    evidence.scenarios.push({
      id: "unsaved-draft",
      result:
        "unsent local question survives remount and refresh without overwriting the completed server session or sending again",
      modelSends: 2,
    });
    await fill("One failed polling GET");
    const interrupted = await start(true);
    failSessionReads = 1;
    await page.getByText("正在重新核对讲解状态", { exact: true }).waitFor();
    const readsAfterFailure = sessionReads;
    interrupted.release();
    await interrupted.execution;
    await waitModel();
    assert.ok(
      sessionReads > readsAfterFailure,
      "one 503 is followed by an automatic GET",
    );
    assert.equal(f.counters.sends, 3);
    await shot("08-read-retry-recovers-complete");
    evidence.scenarios.push({
      id: "one-poll-503",
      result:
        "automatic read retry recovers the completed result without another model call",
    });

    await newQuestion();
    await fill("Repeated read failure");
    const paused = await start(true);
    failSessionReads = 4;
    await page
      .getByText("自动核对已暂停", { exact: true })
      .waitFor({ timeout: 15000 });
    const readsAtPause = sessionReads;
    paused.release();
    await paused.execution;
    await page
      .getByRole("button", { name: "重新读取当前状态", exact: true })
      .click();
    await page
      .getByRole("alert")
      .filter({ hasText: "操作结果未确认" })
      .waitFor();
    assert.equal(
      await page.getByText("自动核对已暂停", { exact: true }).count(),
      1,
      "failed manual read must not claim automatic polling resumed",
    );
    assert.equal(sessionReads, readsAtPause + 1);
    await new Promise((resolve) => setTimeout(resolve, 2300));
    assert.equal(
      sessionReads,
      readsAtPause + 1,
      "paused reads have a finite budget",
    );
    await page
      .getByRole("button", { name: "重新读取当前状态", exact: true })
      .click();
    await waitModel();
    assert.equal(f.counters.sends, 4);
    await shot("08b-bounded-pause-manual-recovery");
    await newQuestion();
    loseGradeResponse = true;
    await fill("Lost grade acceptance receipt");
    await page
      .getByRole("alert")
      .filter({ hasText: "操作结果未确认" })
      .waitFor();
    const lostOperation = lastReceipt.operationId;
    await start(false);
    await page.getByRole("button", { name: "离开资料", exact: true }).click();
    await page.getByRole("button", { name: "回到资料", exact: true }).click();
    await waitModel();
    const retryBtn = page.getByRole("button", {
      name: "核对／重试同一操作",
      exact: true,
    });
    if (await retryBtn.isVisible()) {
      await retryBtn.click();
    }
    await page
      .getByRole("button", { name: "重新读取当前状态", exact: true })
      .waitFor();
    assert.deepEqual(
      gradeOperations.filter((id) => id === lostOperation),
      [lostOperation],
    );
    assert.equal(gradeOperations.length, 5);
    assert.equal(f.counters.sends, 5);
    await shot("09-lost-receipt-same-operation-recovered");
    evidence.scenarios.push({
      id: "lost-receipt",
      result:
        "lost acceptance response recovered by a matching session GET after leave/back, one POST and one model send",
      gradeOperationIds: gradeOperations.slice(-1),
      totalModelSends: 5,
    });
    const older = (await f.service.readHistory(f.alice, 50, true, true)).find(
      (entry) =>
        entry.summary?.understandingQuestion === "Normal async explanation",
    );
    assert.ok(older);
    failSessionReads = 4;
    await page.evaluate(
      (id) => window.__selectUnderstandingRecord(id),
      older.sessionId,
    );
    await page.getByRole("alert").filter({ hasText: "资料尚未就绪" }).waitFor();
    failSessionReads = 0;
    await page
      .getByRole("button", { name: "重新读取资料", exact: true })
      .click();
    await page
      .getByText("你的问题：Normal async explanation", { exact: true })
      .waitFor();
    assert.equal(
      await page
        .getByText("你的问题：Lost grade acceptance receipt", { exact: true })
        .count(),
      0,
      "exact record reload cannot pick the latest question instead",
    );
    assert.equal(f.counters.sends, 5);
    await shot("10-exact-record-read-recovery");
    assert.equal((await f.service.readHistory(f.alice)).length, 0);
    assert.equal(
      (await f.repository.monitoringSessions(aliceId, 100)).length,
      0,
    );
    evidence.scenarios.push({
      id: "history-isolation",
      result:
        "understanding sessions excluded from ordinary history and monitoring as intended; custom understanding history remains separate",
    });
    assert.deepEqual(errors, []);
    assert.deepEqual(runtimeErrors, []);
    evidence.runtimeErrors = runtimeErrors;
    evidence.modelSends = f.counters.sends;
    evidence.gradePostCount = gradeOperations.length;
  },
);
