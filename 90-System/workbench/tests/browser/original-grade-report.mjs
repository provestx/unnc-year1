// Real report UI with synthetic owner-scoped HTTP; no model or production data.
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
const root = path.resolve(import.meta.dirname, "../.."),
  req = createRequire(path.join(root, "package.json"));
const { build } = createRequire(req.resolve("wrangler/package.json"))(
    "esbuild",
  ),
  { chromium } = req("playwright");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "original-grade-report-"));
const owner = randomUUID(),
  sessionId = randomUUID(),
  oldOp = randomUUID(),
  newOp = randomUUID(),
  material = randomUUID(),
  setId = randomUUID();
const stamp = "2026-10-29T00:00:00.000Z",
  sources = [{ page: 1, excerptHash: "a".repeat(64) }];
function answer(text, feedback) {
  const answerId = randomUUID();
  return {
    answerId,
    questionId: "Q1",
    text,
    savedAt: stamp,
    grade: {
      answerId,
      questionId: "Q1",
      verdict: "incorrect",
      errorKind: "core",
      feedback,
      nextPrompt: "Which synthetic point?",
      sources,
    },
  };
}
const first = answer("FIRST_SYNTHETIC_ANSWER", "FIRST_SYNTHETIC_FEEDBACK"),
  second = answer("SECOND_SYNTHETIC_ANSWER", "SECOND_SYNTHETIC_FEEDBACK");
const source = {
  selection: {
    materialVersionId: material,
    setId,
    setRevision: "v1",
    questionIds: ["Q1"],
  },
  questions: [{ questionId: "Q1", prompt: "Synthetic question", sources }],
  fingerprint: "b".repeat(64),
};
const job = (operationId, answerId) => ({
  operationId,
  attemptId: randomUUID(),
  requestHash: "c".repeat(64),
  state: "complete",
  delivery: "returned",
  answerIds: [answerId],
});
const common = {
  ownerId: owner,
  sessionId,
  source,
  mode: "recall",
  state: "active",
  createdAt: stamp,
  updatedAt: stamp,
  archivedAt: null,
  retentionUntil: null,
};
const current = {
    ...common,
    revision: randomUUID(),
    answers: [first, second],
    job: job(newOp, second.answerId),
  },
  original = {
    ...common,
    revision: randomUUID(),
    answers: [first],
    job: job(oldOp, first.answerId),
    readOnly: true,
  };
await build({
  stdin: {
    contents: `import React,{useState} from 'react';import{createRoot}from'react-dom/client';import{GradingReportPage}from'./app/learning/GradingReportPage';import{ViewReadCacheProvider}from'./hooks/use-retained-state';const principal={kind:'account',accountId:'${owner}',dataOwner:'${owner}',username:'synthetic',role:'user',grantRevision:'fixture',capabilities:['own:learning:read','own:learning:write']};function App(){const[op,setOp]=useState('${oldOp}');window.showLatest=()=>setOp(undefined);return <ViewReadCacheProvider scope='synthetic' accountId='${owner}' sessionToken='fixture'><GradingReportPage principal={principal} csrfToken='fixture' sessionId='${sessionId}' operationId={op} onBack={()=>{}}/></ViewReadCacheProvider>}createRoot(document.querySelector('#root')).render(<App/>);`,
    resolveDir: root,
    sourcefile: "harness.tsx",
    loader: "tsx",
  },
  outfile: path.join(dir, "app.js"),
  bundle: true,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  alias: { "@": root },
});
const calls = [];
let historicalAttempts = 0;
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/app.js") {
    res.setHeader("Content-Type", "text/javascript");
    return res.end(fs.readFileSync(path.join(dir, "app.js")));
  }
  if (url.pathname.startsWith("/api/")) {
    calls.push({ method: req.method, path: url.pathname });
    res.setHeader("Content-Type", "application/json");
    if (url.pathname.endsWith("/session"))
      return res.end(
        JSON.stringify({
          contractVersion: "unnc-stage2-v1",
          session: current,
          remaining: null,
        }),
      );
    if (url.pathname.endsWith("/grade-report")) {
      historicalAttempts++;
      if (historicalAttempts === 1) {
        res.writeHead(503);
        return res.end("{}");
      }
      if (historicalAttempts === 2)
        return res.end(
          JSON.stringify({
            contractVersion: "unnc-stage2-v1",
            session: null,
            remaining: null,
          }),
        );
      return res.end(
        JSON.stringify({
          contractVersion: "unnc-stage2-v1",
          session: original,
          remaining: null,
        }),
      );
    }
    res.writeHead(404);
    return res.end("{}");
  }
  res.setHeader("Content-Type", "text/html");
  res.end('<div id="root"></div><script src="/app.js"></script>');
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const browser = await chromium.launch({
  executablePath: "/usr/bin/chromium",
  headless: true,
  args: ["--no-sandbox"],
});
try {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.getByText(/历史报告暂时读取失败/).waitFor({ timeout: 5000 });
  await page.getByRole("button", { name: "重试读取历史报告" }).click();
  await page.getByText(/未找到本次提交的历史报告/).waitFor({ timeout: 5000 });
  await page.getByRole("button", { name: "重试读取历史报告" }).click();
  await page.getByText(/这是本次提交的历史报告/).waitFor({ timeout: 5000 });
  assert.match(
    await page.locator("body").innerText(),
    /FIRST_SYNTHETIC_FEEDBACK/,
  );
  assert.doesNotMatch(
    await page.locator("body").innerText(),
    /SECOND_SYNTHETIC_FEEDBACK/,
  );
  assert.equal(
    await page.getByRole("button", { name: "删除记录", exact: true }).count(),
    0,
  );
  await page.evaluate(() => window.showLatest());
  await page
    .getByText("SECOND_SYNTHETIC_FEEDBACK", { exact: true })
    .waitFor({ timeout: 5000 });
  assert.equal(await page.getByText(/这是本次提交的历史报告/).count(), 0);
  assert.equal(
    calls.some((call) => call.method !== "GET"),
    false,
  );
  assert.equal(
    calls.filter((call) => call.path.endsWith("/grade-report")).length,
    3,
  );
  current.state = "archived";
  current.archivedAt = stamp;
  current.retentionUntil = "2026-11-28T00:00:00.000Z";
  await page.reload();
  await page.getByText(/当前练习已归档/).waitFor({ timeout: 5000 });
  assert.equal(
    await page.getByRole("button", { name: "删除记录", exact: true }).count(),
    0,
  );
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
}
