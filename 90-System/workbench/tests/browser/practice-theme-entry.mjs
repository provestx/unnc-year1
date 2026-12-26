import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";

const app = path.resolve(import.meta.dirname, "../..");
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "practice-theme-entry-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));

const owner = randomUUID();
const materialId = randomUUID();
const sessionId = randomUUID();

const principal = {
  kind: "account",
  accountId: owner,
  dataOwner: owner,
  username: "TestUser",
  role: "user",
  grantRevision: "test",
  capabilities: [
    "own:learning:read",
    "own:learning:write",
    "own:learning:grade",
  ],
};

const session = {
  sessionId,
  ownerId: owner,
  revision: "rev1",
  state: "active",
  mode: "recall",
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  archivedAt: null,
  retentionUntil: null,
  source: {
    materialVersionId: materialId,
    setId: randomUUID(),
    revision: 1,
    selection: {
      materialVersionId: materialId,
      setId: randomUUID(),
      setRevision: 1,
      questionIds: ["Q1", "Q2"],
    },
    questions: [
      {
        questionId: "Q1",
        prompt: "Question 1: What is heart failure?",
        sources: [{ page: 1, excerptHash: "1".repeat(64) }],
      },
      {
        questionId: "Q2",
        prompt: "Question 2: What are the primary causes?",
        sources: [{ page: 2, excerptHash: "2".repeat(64) }],
      },
    ],
  },
  answers: [],
  job: null,
};

const entry = `
import React, { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { PrivateLearningPanel } from './app/learning/PrivateLearningPanel';
import { RecallAnswerPage } from './app/learning/RecallAnswerPage';
import { resolvePracticeTheme } from './lib/learning/practice-theme';

const principal = ${JSON.stringify(principal)};
const testSession = ${JSON.stringify(session)};

function TestHarness() {
  const [themeMode, setThemeMode] = useState('initial');
  const [answering, setAnswering] = useState(false);
  const theme = resolvePracticeTheme({ pentry: themeMode });

  return (
    <div style={{ padding: 24, maxWidth: 860, margin: '0 auto', background: '#fafafa', minHeight: '100vh' }}>
      <div style={{ marginBottom: 16, display: 'flex', gap: 8 }}>
        <button id="btn-initial" onClick={() => { setThemeMode('initial'); setAnswering(false); }}>切换初次练习</button>
        <button id="btn-review" onClick={() => { setThemeMode('review'); setAnswering(false); }}>切换复测模块</button>
        <button id="btn-recall" onClick={() => { setThemeMode('recall'); setAnswering(false); }}>切换常规练习</button>
        <button id="btn-toggle-answer" onClick={() => setAnswering(!answering)}>切换作答</button>
      </div>

      {answering ? (
        <RecallAnswerPage
          session={testSession}
          theme={theme}
          locked={false}
          pending={false}
          conflict={false}
          gradeable={true}
          grading={false}
          aiEnabled={true}
          messages={null}
          onSave={async () => testSession}
          onGrade={() => {}}
          onRefresh={() => {}}
          onBack={() => setAnswering(false)}
          onDraftChange={() => {}}
        />
      ) : (
        <PrivateLearningPanel
          principal={principal}
          csrfToken="token"
          materialVersionId="${materialId}"
          pentry={themeMode}
          mode="approved_live"
          presentation="practice"
        />
      )}
    </div>
  );
}

createRoot(document.getElementById('root')).render(<StrictMode><TestHarness /></StrictMode>);
`;

const bundle = await build({
  stdin: { contents: entry, resolveDir: app, loader: "tsx" },
  outfile: path.join(temp, "app.js"),
  bundle: true,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  alias: { "@": app },
  loader: { ".css": "css" },
  define: { "process.env.NODE_ENV": '"production"' },
});
void bundle;

const compiledCss = (
  await require("postcss")([require("@tailwindcss/postcss")()]).process(
    fs.readFileSync(path.join(app, "app/globals.css"), "utf8"),
    { from: path.join(app, "app/globals.css") },
  )
).css;

const server = http.createServer((req, res) => {
  if (req.url === "/app.js") {
    res.setHeader("content-type", "text/javascript");
    return res.end(fs.readFileSync(path.join(temp, "app.js")));
  }
  if (req.url === "/app.css") {
    res.setHeader("content-type", "text/css");
    return res.end(
      compiledCss + "\n" + fs.readFileSync(path.join(temp, "app.css"), "utf8"),
    );
  }
  if (req.url?.startsWith("/api/local/v2/learning/history")) {
    res.setHeader("content-type", "application/json");
    res.setHeader("X-Workbench-Read-Owner", owner);
    res.setHeader("X-Workbench-Read-Grant", "test");
    return res.end(
      JSON.stringify({
        contractVersion: "unnc-stage2-v1",
        history: [],
      }),
    );
  }
  if (req.url?.startsWith("/api/local/v2/materials/initial-questions")) {
    res.setHeader("content-type", "application/json");
    res.setHeader("X-Workbench-Read-Owner", owner);
    res.setHeader("X-Workbench-Read-Grant", "test");
    return res.end(
      JSON.stringify({
        questions: session.source.questions,
        setId: session.source.selection.setId,
        revision: "v1",
        materialVersionId: materialId,
        provenance: "existing_verified",
      }),
    );
  }
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.end(
    `<!doctype html><html lang="zh-CN"><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script src="/app.js"></script></body></html>`,
  );
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch({
  executablePath:
    process.env.CHROMIUM_EXECUTABLE ||
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  args: ["--no-sandbox"],
  headless: true,
});

const artifacts =
  process.env.TEST_ARTIFACTS ||
  (fs.existsSync("/opt/cursor")
    ? "/opt/cursor/artifacts"
    : path.join(temp, "artifacts"));
fs.mkdirSync(artifacts, { recursive: true });

test(
  "practice entry distinguishes initial, review, and recall themes",
  { timeout: 60000 },
  async (t) => {
    t.after(async () => {
      await browser.close();
      await new Promise((resolve) => server.close(resolve));
    });

    const page = await browser.newPage({
      viewport: { width: 1024, height: 768 },
    });
    page.on("console", (msg) => console.log("[BROWSER]", msg.text()));
    page.on("pageerror", (err) => console.log("[PAGEERROR]", err));
    await page.goto(origin);

    // Theme information lives in the practice controls and disclosure.
    const panel = page.getByRole("region", { name: "我的私人练习" });
    await panel
      .getByRole("button", { name: "开始初次练习", exact: true })
      .waitFor({ timeout: 7000 });
    await panel.locator("details.learning-secondary-details > summary").click();
    await panel.getByText("本课件的首次学习检测").waitFor();
    assert.match(await panel.innerText(), /复习建议由你确认后才加入待办/);
    assert.doesNotMatch(await panel.innerText(), /自动加入后续间隔复习计划/);
    await page.screenshot({
      path: path.join(artifacts, "practice_theme_initial.png"),
      fullPage: true,
    });

    // 2. Switch to review theme
    await page.click("#btn-review");
    await panel
      .getByRole("button", { name: "开始间隔复测", exact: true })
      .waitFor();
    await panel.getByText("巩固复测").waitFor();
    assert.doesNotMatch(await panel.innerText(), /到期复测|已逾期/);
    await page.screenshot({
      path: path.join(artifacts, "practice_theme_review.png"),
      fullPage: true,
    });

    // 3. Switch to answering in review mode
    await page.click("#btn-toggle-answer");
    await page.waitForSelector(".recall-answer-page");
    assert.equal(
      (await page.getByRole("region", { name: "间隔复测作答页" }).count()) > 0,
      true,
    );
    assert.equal(
      (await page.getByRole("button", { name: "返回复测" }).count()) > 0,
      true,
    );
    await page.screenshot({
      path: path.join(artifacts, "practice_answer_review.png"),
      fullPage: true,
    });

    // 4. Switch back and toggle to initial mode answering
    await page.click("#btn-toggle-answer");
    await page.click("#btn-initial");
    await page.click("#btn-toggle-answer");
    await page.waitForSelector(".recall-answer-page");
    assert.equal(
      (await page.getByRole("region", { name: "初次练习作答页" }).count()) > 0,
      true,
    );
    assert.equal(
      (await page.getByRole("button", { name: "返回初次练习" }).count()) > 0,
      true,
    );
    await page.screenshot({
      path: path.join(artifacts, "practice_answer_initial.png"),
      fullPage: true,
    });
  },
);
