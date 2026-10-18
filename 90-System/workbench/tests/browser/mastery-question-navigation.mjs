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
  source: { questions },
  mode: "mastery",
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
fs.writeFileSync(
  path.join(temp, "harness.tsx"),
  `
import {useState,useCallback} from 'react';
import {createRoot} from 'react-dom/client';
import {MasteryAnswerPage} from ${JSON.stringify(path.join(app, "app/learning/MasteryAnswerPage.tsx"))};
function Harness(){
 const[session,setSession]=useState(window.initialSession);
 const[locked,setLocked]=useState(false);
 const onDraftChange=useCallback(()=>{},[]);
 return <MasteryAnswerPage session={session} locked={locked} pending={false} conflict={false}
 gradeable={session.source.questions.every(q=>session.answers.findLast(a=>a.questionId===q.questionId)?.text.trim()) && session.answers.some(a=>!a.grade)}
 grading={false} aiEnabled initialShowFeedback={new URLSearchParams(location.search).has('feedback')}
 messages={null} onDraftChange={onDraftChange} onGrade={()=>window.gradeCalls++} onRefresh={()=>{}} onBack={()=>{}}
 onSave={async(questionId,text)=>{setLocked(true);try{const response=await fetch('/answer'+location.search,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({questionId,text})});const value=await response.json();setSession(value);return value;}finally{setLocked(false);}}}/>;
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
    requests.push({ method: request.method, path: url.pathname, scenario });
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    await saveGate;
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
  assert.ok(
    await heading.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return rect.top >= 0 && rect.bottom < innerHeight;
    }),
  );
}
try {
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
        .locator(".mastery-question-links button")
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
      .querySelector('header p[role="status"]')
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
  await all
    .getByRole("region", { name: "本轮批改反馈", exact: true })
    .waitFor();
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
      .getByRole("link", { name: "查看本轮反馈", exact: true })
      .count(),
    0,
  );
  assert.deepEqual(errors, []);
  console.log(
    "PASS 20 questions stay mounted; accessible number/first-incomplete navigation focuses headings without opening editors; 320/390/1280px touch targets/layout; no navigation requests; filled versus saved, whitespace, reload/resume and AI gating; initial feedback requires all latest grades and hides on edits; synthetic only.",
  );
} finally {
  for (const page of pages) await page.close();
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(temp, { recursive: true, force: true });
}
