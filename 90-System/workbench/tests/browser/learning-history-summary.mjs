// Real React/client UI with synthetic HTTP metadata/session responses; no AI.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
const app = path.resolve(import.meta.dirname, "../..");
const temp = fs.mkdtempSync(
  path.join(os.tmpdir(), "learning-history-summary-"),
);
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");
const owner = randomUUID(),
  material = randomUUID(),
  setId = randomUUID();
const ids = [randomUUID(), randomUUID(), randomUUID()];
const principal = {
  contractVersion: "unnc-stage2-v1",
  kind: "account",
  accountId: owner,
  dataOwner: owner,
  username: "Synthetic",
  role: "user",
  grantRevision: "test",
  capabilities: [
    "own:learning:read",
    "own:learning:write",
    "own:learning:grade",
  ],
};
const time = "2026-10-18T10:00:00.000Z";
const sources = [{ page: 1, excerptHash: "a".repeat(64) }];
const questions = [1, 2].map((n) => ({
  questionId: "Q" + n,
  prompt: "Synthetic question " + n,
  sources,
}));
const selection = {
  materialVersionId: material,
  setId,
  setRevision: "test-1",
  questionIds: ["Q1", "Q2"],
};
const title = "已核对的资料名 " + "LongVerifiedTitle".repeat(9);
function session(id, feedback) {
  const answers = (feedback ? [1, 2] : [1]).map((n) => {
    const answerId = randomUUID();
    return {
      answerId,
      questionId: "Q" + n,
      text: "SAVED_ANSWER_" + n,
      savedAt: time,
      grade: feedback
        ? {
            answerId,
            questionId: "Q" + n,
            verdict: "correct",
            errorKind: "none",
            feedback: "SAVED_FEEDBACK_" + n,
            nextPrompt: "Next synthetic prompt?",
            sources,
          }
        : null,
    };
  });
  return {
    ownerId: owner,
    sessionId: id,
    revision: randomUUID(),
    source: { selection, questions, fingerprint: "b".repeat(64) },
    answers,
    job: feedback
      ? {
          operationId: randomUUID(),
          attemptId: randomUUID(),
          requestHash: "c".repeat(64),
          state: "complete",
          answerIds: answers.map((answer) => answer.answerId),
          delivery: "returned",
        }
      : null,
    state: "active",
    createdAt: time,
    updatedAt: time,
    archivedAt: null,
    retentionUntil: null,
  };
}
const sessions = [
  session(ids[0], false),
  session(ids[1], true),
  session(ids[2], false),
];
const history = sessions.map((session, index) => ({
  sessionId: session.sessionId,
  revision: session.revision,
  state: "active",
  createdAt: time,
  updatedAt: time,
  summary: {
    materialVersionId: material,
    materialTitle:
      index === 2 ? null : index === 0 ? title : "已批改的可信资料",
    answeredQuestions: index === 1 ? 2 : 1,
    totalQuestions: 2,
    hasFeedback: index === 1,
    sourceAvailable: index !== 2,
    readOnly: index === 2,
  },
}));
const calls = { history: 0, session: 0, mutation: 0 };
fs.writeFileSync(
  path.join(temp, "harness.tsx"),
  `import {createRoot} from 'react-dom/client'; import {PrivateLearningPanel} from ${JSON.stringify(path.join(app, "app/learning/PrivateLearningPanel.tsx"))}; createRoot(document.getElementById('root')).render(<PrivateLearningPanel principal={${JSON.stringify(principal)}} csrfToken='synthetic' mode='synthetic' presentation='practice'/>);`,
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
const errors = [];
const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, "http://local");
  if (url.pathname === "/harness.js" || url.pathname === "/harness.css") {
    response.setHeader(
      "Content-Type",
      url.pathname.endsWith("css") ? "text/css" : "text/javascript",
    );
    response.end(fs.readFileSync(path.join(temp, url.pathname.slice(1))));
    return;
  }
  if (!url.pathname.startsWith("/api/")) {
    response.end(
      '<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/harness.css"><style>*{box-sizing:border-box}body{margin:16px;font-family:sans-serif}button{font:inherit}</style></head><body><div id="root"></div><script src="/harness.js"></script></body></html>',
    );
    return;
  }
  let value;
  if (url.pathname.endsWith("/history")) {
    calls.history++;
    assert.equal(request.headers["x-learning-history"], "summary");
    value = { history };
  } else if (url.pathname.endsWith("/session")) {
    calls.session++;
    value = {
      session: sessions.find(
        (session) => session.sessionId === url.searchParams.get("sessionId"),
      ),
    };
  } else if (url.pathname.endsWith("/mastery"))
    value = { mastery: [null, null] };
  else {
    calls.mutation++;
    response.writeHead(500);
    response.end("unexpected mutation");
    return;
  }
  response.setHeader("Content-Type", "application/json");
  response.end(JSON.stringify({ contractVersion: "unnc-stage2-v1", ...value }));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
try {
  for (const width of [390, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(10000);
    const before = calls.session;
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.getByText(title, { exact: true }).waitFor();
    await page.getByText("已答 1/2 题", { exact: false }).first().waitFor();
    assert.equal(
      calls.session,
      before,
      "list rendering must not fetch per-session details",
    );
    assert.equal(
      await page.getByText("SAVED_ANSWER_1", { exact: true }).count(),
      0,
    );
    await page.getByText("资料名称未提供", { exact: true }).waitFor();
    assert.equal(
      await page
        .locator(".learning-history li")
        .nth(2)
        .getByRole("button")
        .isDisabled(),
      true,
    );
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
      true,
    );
    await page
      .getByRole("button", { name: /^继续作答/ })
      .first()
      .click();
    await page.locator("textarea").first().waitFor();
    assert.equal(
      await page.locator("textarea").first().inputValue(),
      "SAVED_ANSWER_1",
    );
    assert.equal(
      await page.getByRole("region", { name: "本轮批改反馈" }).count(),
      0,
    );
    await page
      .getByRole("button", { name: "返回练习列表", exact: true })
      .click();
    await page.getByRole("button", { name: /^查看反馈/ }).click();
    await page.getByRole("region", { name: "本轮批改反馈" }).waitFor();
    await page.getByText(/SAVED_FEEDBACK_1/).waitFor();
    assert.equal(calls.session, before + 2);
    assert.equal(calls.mutation, 0);
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
      true,
    );
    await page.close();
  }
  assert.deepEqual(errors, []);
  console.log(
    "PASS: desktop/mobile recovery titles, counts, draft continuation, direct feedback, unavailable source and zero list detail GETs",
    JSON.stringify(calls),
  );
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(temp, { recursive: true, force: true });
}
