// Actual all-question React page; isolated synthetic HTTP saves, no AI or accounts.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
const app = path.resolve(import.meta.dirname, "../..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "mastery-navigation-"));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");
const questions = Array.from({ length: 20 }, (_, index) => ({
  questionId: `Q${index + 1}`,
  prompt: `Explain synthetic concept ${index + 1}.`,
  sources: [],
}));
const makeSession = (scenario) => ({
  ownerId: randomUUID(),
  sessionId: randomUUID(),
  revision: randomUUID(),
  source: {
    questions,
    selection: { materialVersionId: "11111111-1111-4111-8111-111111111111" },
  },
  mode: "recall",
  state: "active",
  job: null,
  answers: questions
    .filter((_, index) => scenario.includes("graded") || index === 0)
    .map((question, index) => ({
      answerId: randomUUID(),
      questionId: question.questionId,
      text: `Saved answer ${index + 1}`,
      savedAt: new Date().toISOString(),
      grade:
        scenario === "all-graded" || (scenario === "part-graded" && index === 0)
          ? { verdict: "correct", feedback: `Feedback ${index + 1}` }
          : null,
    })),
});
const sessions = new Map(),
  requests = [],
  errors = [];
let saveGate = Promise.resolve();
const failingSaves = new Map();
fs.writeFileSync(
  path.join(temp, "harness.tsx"),
  `
import {useState,useCallback} from 'react';
import {createRoot} from 'react-dom/client';
import {RecallAnswerPage} from ${JSON.stringify(path.join(app, "app/learning/RecallAnswerPage.tsx"))};
function Harness(){
 const[session,setSession]=useState(window.initialSession);
 const[locked,setLocked]=useState(false);
 window.refreshSession=async()=>setSession(await (await fetch('/session'+location.search)).json());
 const onDraftChange=useCallback(()=>{},[]);
 return <RecallAnswerPage session={session} locked={locked} pending={false} conflict={false}
 gradeable={session.source.questions.every(q=>session.answers.findLast(a=>a.questionId===q.questionId)?.text.trim()) && session.answers.some(a=>!a.grade)}
 grading={['queued','running','validated'].includes(session.job?.state)} aiEnabled initialShowFeedback={new URLSearchParams(location.search).has('feedback')}
 messages={null} onDraftChange={onDraftChange} onGrade={()=>window.gradeCalls++} onRefresh={()=>{}} onBack={()=>{}}
 onSave={async(questionId,text)=>{setLocked(true);try{const response=await fetch('/answer'+location.search,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({questionId,text})});if(!response.ok)return;const value=await response.json();setSession(value);return value;}finally{setLocked(false);}}}/>;
}
window.gradeCalls=0;
createRoot(document.getElementById('root')).render(<Harness/>);`,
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
});
const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, "http://local"),
    scenario = url.searchParams.get("scenario") || "normal";
  if (url.pathname === "/harness.js" || url.pathname === "/harness.css") {
    response.setHeader(
      "Content-Type",
      url.pathname.endsWith("css") ? "text/css" : "text/javascript",
    );
    return response.end(
      fs.readFileSync(path.join(temp, url.pathname.slice(1))),
    );
  }
  let session = sessions.get(scenario);
  if (!session) {
    session = makeSession(scenario);
    sessions.set(scenario, session);
  }
  if (url.pathname === "/answer") {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    requests.push({
      method: request.method,
      path: url.pathname,
      scenario,
      body,
    });
    await saveGate;
    if (failingSaves.get(scenario)) {
      failingSaves.set(scenario, failingSaves.get(scenario) - 1);
      response.writeHead(503);
      return response.end("Synthetic save failure");
    }
    const answer = {
      answerId: randomUUID(),
      questionId: body.questionId,
      text: body.text,
      savedAt: new Date().toISOString(),
      grade: null,
    };
    session.answers = [
      ...session.answers.filter(
        (entry) => entry.questionId !== body.questionId,
      ),
      answer,
    ];
    session.revision = randomUUID();
    response.setHeader("Content-Type", "application/json");
    return response.end(JSON.stringify(session));
  }
  if (url.pathname === "/session") {
    response.setHeader("Content-Type", "application/json");
    return response.end(JSON.stringify(session));
  }
  response.setHeader("Content-Type", "text/html");
  response.end(
    `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}body{margin:16px;font:16px/1.5 sans-serif}</style><link rel="stylesheet" href="/harness.css"><div id="root"></div><script>window.initialSession=${JSON.stringify(session)}</script><script src="/harness.js"></script>`,
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
const pages = [];
async function open(width, scenario = "normal", feedback = false) {
  const page = await browser.newPage({ viewport: { width, height: 844 } });
  pages.push(page);
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.goto(
    `${origin}/?scenario=${scenario}${feedback ? "&feedback=1" : ""}`,
  );
  await page.getByRole("navigation", { name: "本轮题号导航" }).waitFor();
  return page;
}
async function assertFocus(page, number) {
  assert.equal(
    await page.evaluate(() => document.activeElement?.textContent),
    `第 ${number} 题`,
  );
  assert.equal(
    await page.evaluate(() => document.activeElement?.tagName),
    "H3",
  );
  const heading = page.getByRole("heading", {
    name: `第 ${number} 题`,
    exact: true,
  });
  await page.waitForFunction(
    (element) => {
      const rect = element.getBoundingClientRect();
      return rect.top >= 0 && rect.bottom < innerHeight;
    },
    await heading.elementHandle(),
  );
}
try {
  const reduced = await open(390, "reduced-motion");
  await reduced.emulateMedia({ reducedMotion: "reduce" });
  await reduced.evaluate(() => {
    window.testScrollBehaviors = [];
    const scroll = Element.prototype.scrollIntoView;
    const windowScroll = window.scrollTo;
    window.scrollTo = function (options) {
      window.testScrollBehaviors.push(options?.behavior);
      return windowScroll.call(this, options);
    };
    Element.prototype.scrollIntoView = function (options) {
      window.testScrollBehaviors.push(options?.behavior);
      return scroll.call(this, options);
    };
  });
  await reduced
    .getByRole("navigation", { name: "本轮题号导航" })
    .getByRole("button", { name: "第 20 题，未填写", exact: true })
    .click();
  await assertFocus(reduced, 20);
  assert.ok(
    await reduced.evaluate(() =>
      window.testScrollBehaviors.includes("instant"),
    ),
  );
  assert.equal(
    await reduced.evaluate(() => window.testScrollBehaviors.includes("smooth")),
    false,
  );
  await reduced
    .getByRole("navigation", { name: "本轮题号导航" })
    .getByRole("button", { name: "第 2 题，未填写", exact: true })
    .click();
  await reduced.getByRole("button", { name: "单题聚焦", exact: true }).click();
  await reduced.getByRole("button", { name: "下一题", exact: true }).click();
  assert.equal(
    await reduced.evaluate(() => window.testScrollBehaviors.includes("smooth")),
    false,
  );
  await reduced.close();
  pages.pop();
  for (const width of [320, 390, 1280]) {
    const page = await open(width, `normal-${width}`),
      nav = page.getByRole("navigation", { name: "本轮题号导航" });
    assert.equal(await page.getByRole("textbox").count(), 20);
    assert.equal(
      await nav.getByRole("button", { name: /第 \d+ 题，/ }).count(),
      20,
    );
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    assert.equal(
      await nav
        .locator(".recall-question-links button")
        .evaluateAll((buttons) =>
          buttons.every((button) => {
            const rect = button.getBoundingClientRect();
            return rect.width >= 44 && rect.height >= 44;
          }),
        ),
      true,
    );
    await nav
      .getByRole("button", { name: "第 20 题，未填写", exact: true })
      .click();
    await assertFocus(page, 20);
    await page.keyboard.press("Tab");
    assert.equal(
      await page
        .getByRole("textbox", { name: "第 20 题作答", exact: true })
        .evaluate((element) => element === document.activeElement),
      true,
    );
    const firstEmpty = nav.getByRole("button", {
      name: "跳到首道未完成题",
      exact: true,
    });
    await firstEmpty.focus();
    await page.keyboard.press("Enter");
    await assertFocus(page, 2);
    assert.equal(await page.evaluate(() => window.gradeCalls), 0);
  }
  for (const page of pages) {
    await page.getByRole("button", { name: "单题聚焦", exact: true }).click();
    assert.equal(await page.locator(".recall-question:visible").count(), 1);
    assert.equal(await page.locator(".recall-question").count(), 20);
    await page.getByRole("button", { name: "下一题", exact: true }).click();
    assert.equal(await page.locator(".recall-question:visible").count(), 1);
    await page.getByRole("button", { name: "上一题", exact: true }).click();
    await page.waitForFunction(() => Math.abs(window.scrollY) <= 2);
    assert.equal(
      await page
        .getByRole("button", { name: "上一题", exact: true })
        .evaluate((node) => node === document.activeElement),
      true,
    );
    await page.getByRole("button", { name: "下一题", exact: true }).click();
    await page.getByRole("button", { name: "全景滚动", exact: true }).click();
    assert.equal(await page.locator(".recall-question:visible").count(), 20);
    const trace = await page.evaluate(async () => {
      const positions = [];
      for (let i = 0; i <= 8; i++) {
        window.scrollTo(
          0,
          ((document.documentElement.scrollHeight - innerHeight) * i) / 8,
        );
        await new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        );
        const rect = document
          .querySelector(".recall-floating-actions")
          .getBoundingClientRect();
        positions.push({
          top: rect.top,
          bottom: rect.bottom,
          width: document.documentElement.scrollWidth,
          viewport: innerWidth,
        });
      }
      return positions;
    });
    assert.ok(
      trace.every(
        (p) =>
          p.width <= p.viewport &&
          (p.viewport <= 700 || (p.top >= 0 && p.bottom <= 900)),
      ),
      JSON.stringify(trace),
    );
  }
  assert.equal(requests.length, 0, "navigation must not read, save or grade");
  const page = pages[1],
    nav = page.getByRole("navigation", { name: "本轮题号导航" });
  let releaseSave;
  saveGate = new Promise((resolve) => {
    releaseSave = resolve;
  });
  await page
    .getByRole("textbox", { name: "第 2 题作答", exact: true })
    .fill("Draft answer 2");
  await nav
    .getByRole("button", { name: "第 2 题，已填写", exact: true })
    .waitFor();
  assert.equal(
    await page
      .getByRole("button", { name: "开始 AI 批改", exact: true })
      .isDisabled(),
    true,
  );
  await nav
    .getByRole("button", { name: "跳到首道未完成题", exact: true })
    .click();
  await assertFocus(page, 3);
  releaseSave();
  saveGate = Promise.resolve();
  await page.waitForFunction(() =>
    document
      .querySelector('header [role="status"]')
      ?.textContent.includes("作答已自动保存并确认"),
  );
  await page.reload();
  await nav.waitFor();
  await nav
    .getByRole("button", { name: "第 2 题，已填写", exact: true })
    .waitFor();
  assert.equal(
    await page
      .getByRole("textbox", { name: "第 2 题作答", exact: true })
      .inputValue(),
    "Draft answer 2",
  );
  await page
    .getByRole("textbox", { name: "第 2 题作答", exact: true })
    .fill(" \n ");
  await nav
    .getByRole("button", { name: "第 2 题，未填写", exact: true })
    .waitFor();
  await nav
    .getByRole("button", { name: "跳到首道未完成题", exact: true })
    .click();
  await assertFocus(page, 2);
  const all = await open(390, "all-graded", true);
  await all.getByRole("link", { name: "查看批改报告", exact: true }).waitFor();
  assert.equal(
    await all
      .getByRole("button", { name: "跳到首道未完成题", exact: true })
      .first()
      .isDisabled(),
    true,
  );
  await all
    .getByRole("textbox", { name: "第 1 题作答", exact: true })
    .fill("New draft hides old feedback");
  assert.equal(
    await all
      .getByRole("region", { name: "本轮批改反馈", exact: true })
      .count(),
    0,
  );
  const partial = await open(390, "part-graded", true);
  assert.equal(
    await partial
      .getByRole("region", { name: "本轮批改反馈", exact: true })
      .count(),
    0,
  );
  assert.equal(
    await partial
      .getByRole("link", { name: "查看批改报告", exact: true })
      .count(),
    1,
  );
  for (const page of pages) await page.close();
  pages.length = 0;
  const editor = (page, number) =>
    page.getByRole("textbox", { name: `第 ${number} 题作答`, exact: true });
  const settled = (page) =>
    page.waitForFunction(() =>
      document
        .querySelector('header [role="status"]')
        ?.textContent.includes("作答已自动保存并确认"),
    );
  const ownRequests = (scenario) =>
    requests.filter((entry) => entry.scenario === scenario);
  const savedText = (scenario, number) =>
    sessions
      .get(scenario)
      .answers.findLast((answer) => answer.questionId === `Q${number}`)?.text ??
    "";
  for (const [number, original] of [
    [2, ""],
    [1, "Saved answer 1"],
  ]) {
    const scenario = `revert-in-flight-${number}`;
    const page = await open(390, scenario);
    let release;
    saveGate = new Promise((resolve) => {
      release = resolve;
    });
    const sent = page.waitForRequest(
      (request) => new URL(request.url()).pathname === "/answer",
    );
    await editor(page, number).fill("Synthetic answer in flight");
    await sent;
    await editor(page, number).fill(original);
    release();
    saveGate = Promise.resolve();
    await settled(page);
    assert.equal(await editor(page, number).inputValue(), original);
    assert.equal(savedText(scenario, number).trim(), original);
    assert.equal(ownRequests(scenario).length, 2);
    await page.close();
  }
  const scenario = "multiple-local-edits";
  const boundary = await open(390, scenario);
  await boundary.clock.install();
  await boundary.clock.pauseAt(new Date());
  await editor(boundary, 1).fill("");
  await editor(boundary, 2).fill("Synthetic local second draft");
  const changed = sessions.get(scenario);
  changed.answers = [1, 2, 3].map((number) => ({
    answerId: randomUUID(),
    questionId: `Q${number}`,
    text: `Synthetic remote answer ${number}`,
    savedAt: new Date().toISOString(),
    grade: null,
  }));
  changed.revision = randomUUID();
  await boundary.evaluate(() => window.refreshSession());
  assert.equal(await editor(boundary, 1).inputValue(), "");
  assert.equal(
    await editor(boundary, 2).inputValue(),
    "Synthetic local second draft",
  );
  await boundary.waitForFunction(
    () =>
      document.querySelector("#recall-Q3").value ===
      "Synthetic remote answer 3",
  );
  assert.equal(ownRequests(scenario).length, 0);
  await boundary.clock.resume();
  await settled(boundary);
  assert.equal(savedText(scenario, 1).trim(), "");
  assert.equal(savedText(scenario, 2), "Synthetic local second draft");
  assert.deepEqual(
    ownRequests(scenario).map((entry) => entry.body.questionId),
    ["Q1", "Q2"],
  );
  changed.answers.find((answer) => answer.questionId === "Q3").text = "";
  await boundary.evaluate(() => window.refreshSession());
  await boundary.waitForFunction(
    () => document.querySelector("#recall-Q3").value === "",
  );
  // A server snapshot confirming the current local value must release its
  // edit marker, so a later remote update is adopted rather than overwritten.
  await boundary.clock.pauseAt(new Date());
  await editor(boundary, 2).fill("Synthetic externally confirmed local value");
  changed.answers.find((answer) => answer.questionId === "Q2").text =
    "Synthetic externally confirmed local value";
  await boundary.evaluate(() => window.refreshSession());
  await settled(boundary);
  changed.answers.find((answer) => answer.questionId === "Q2").text =
    "Synthetic later remote value";
  await boundary.evaluate(() => window.refreshSession());
  await boundary.waitForFunction(
    () =>
      document.querySelector("#recall-Q2").value ===
      "Synthetic later remote value",
  );
  await boundary.clock.resume();
  failingSaves.set(scenario, 2);
  await editor(boundary, 2).fill(
    "Synthetic draft retained through two failures",
  );
  for (let attempt = 0; attempt < 2; attempt++) {
    const retry = boundary.getByRole("button", {
      name: "重试自动保存",
      exact: true,
    });
    const trigger = boundary.getByRole("button", {
      name: "保存与恢复",
      exact: true,
    });
    await trigger.waitFor();
    if ((await trigger.getAttribute("data-state")) !== "open")
      await trigger.click();
    await retry.waitFor();
    assert.equal(
      await editor(boundary, 2).inputValue(),
      "Synthetic draft retained through two failures",
    );
    await boundary
      .getByRole("button", { name: "重试自动保存", exact: true })
      .click();
  }
  await settled(boundary);
  assert.equal(
    savedText(scenario, 2),
    "Synthetic draft retained through two failures",
  );
  const beforeGrading = ownRequests(scenario).length;
  await boundary.clock.pauseAt(new Date());
  await editor(boundary, 2).fill(
    "Synthetic draft retained during background grading",
  );
  for (const job of [
    { state: "queued" },
    { state: "running" },
    { state: "validated" },
    { state: "unknown" },
    { state: "failed", delivery: "possibly_sent" },
  ]) {
    changed.job = job;
    changed.revision = randomUUID();
    await boundary.evaluate(() => window.refreshSession());
    await boundary.waitForFunction(
      () => document.querySelector("#recall-Q2").disabled,
    );
    await boundary.clock.runFor(2000);
    assert.equal(ownRequests(scenario).length, beforeGrading);
    assert.equal(
      await editor(boundary, 2).inputValue(),
      "Synthetic draft retained during background grading",
    );
  }
  changed.job = null;
  await boundary.evaluate(() => window.refreshSession());
  await boundary.clock.resume();
  await settled(boundary);
  assert.equal(
    savedText(scenario, 2),
    "Synthetic draft retained during background grading",
  );
  assert.equal(await boundary.evaluate(() => window.gradeCalls), 0);
  assert.equal(
    ownRequests(scenario).filter((entry) => entry.body.questionId === "Q3")
      .length,
    0,
  );
  assert.deepEqual(errors, []);
  console.log(
    "PASS 20 questions stay mounted; accessible number/first-incomplete navigation focuses headings without opening editors; 320/390/1280px touch targets/layout; no navigation requests; filled versus saved, whitespace, reload/resume and AI gating; saved report entry remains visible while edits preserve prior feedback; synthetic only.",
  );
} finally {
  for (const page of pages) await page.close();
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(temp, { recursive: true, force: true });
}
