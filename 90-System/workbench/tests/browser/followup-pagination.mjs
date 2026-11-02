// Synthetic loopback and React; no provider or real user data.
import assert from "node:assert/strict";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { build } from "esbuild";
import { chromium } from "playwright";
const owner = randomUUID(),
  material = randomUUID(),
  setId = randomUUID();
const principal = {
  kind: "account",
  accountId: owner,
  dataOwner: owner,
  username: "Synthetic",
  role: "user",
  grantRevision: "fixture",
  capabilities: ["own:learning:read", "own:learning:write"],
};
const cursor = {
  updatedAt: "2026-10-28T10:00:00.000Z",
  sessionId: randomUUID(),
  answerId: randomUUID(),
};
const candidate = {
  source: {
    materialVersionId: material,
    setId,
    setRevision: "one",
    questionIds: ["Q1"],
  },
  basis: { sessionId: randomUUID(), answerId: randomUUID() },
  questionId: "Q1",
  prompt: "Which condition was missed?",
  feedback: "Synthetic feedback",
};
const entry = `import React from 'react';import{createRoot}from'react-dom/client';import{NativeFollowupPanel}from'./app/learning/NativeFollowupPanel';import{ViewReadCacheProvider}from'./hooks/use-retained-state';const principal=${JSON.stringify(principal)};createRoot(document.getElementById('root')).render(<ViewReadCacheProvider scope='synthetic' accountId='${owner}' sessionToken='synthetic'><NativeFollowupPanel principal={principal} csrfToken='synthetic' mode='approved_live'/></ViewReadCacheProvider>);`;
const compiled = await build({
  stdin: { contents: entry, resolveDir: process.cwd(), loader: "tsx" },
  bundle: true,
  write: false,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  loader: { ".css": "empty" },
  define: { "process.env.NODE_ENV": '"production"' },
});
const calls = [];
let legacyMode = false;
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/app.js") {
    res.writeHead(200, { "Content-Type": "text/javascript" });
    return res.end(compiled.outputFiles[0].contents);
  }
  if (url.pathname === "/api/local/v2/learning/followups") {
    calls.push(url);
    if (legacyMode && url.search) {
      res.writeHead(422, { "Content-Type": "application/json" });
      return res.end(
        JSON.stringify({
          contractVersion: "unnc-stage2-v1",
          error: {
            code: "INVALID_INPUT",
            retryable: false,
            requestId: randomUUID(),
          },
        }),
      );
    }
    if (legacyMode) {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(
        JSON.stringify({
          contractVersion: "unnc-stage2-v1",
          candidates: [candidate],
          remaining: null,
        }),
      );
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(
      JSON.stringify({
        contractVersion: "unnc-stage2-v1",
        candidates: url.searchParams.has("afterSessionId") ? [candidate] : [],
        nextCursor: url.searchParams.has("afterSessionId") ? null : cursor,
        remaining: null,
      }),
    );
  }
  if (url.pathname === "/api/local/v2/learning/history") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(
      JSON.stringify({
        contractVersion: "unnc-stage2-v1",
        history: [],
        remaining: null,
      }),
    );
  }
  res.writeHead(200, { "Content-Type": "text/html" });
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
  await page.getByRole("button", { name: "查找更多追问" }).click();
  await page.getByRole("button", { name: "开始一个小问题" }).waitFor();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].searchParams.get("afterSessionId"), cursor.sessionId);
  assert.equal(
    await page.getByRole("button", { name: "查找更多追问" }).count(),
    0,
  );
  legacyMode = true;
  const legacy = await browser.newPage();
  await legacy.goto(`http://127.0.0.1:${server.address().port}`);
  await legacy.getByRole("button", { name: "开始一个小问题" }).waitFor();
  assert.equal(calls.length, 4);
  assert.equal(calls[2].searchParams.get("page"), "1");
  assert.equal(calls[3].search, "");
  assert.equal(
    await legacy.getByRole("button", { name: "查找更多追问" }).count(),
    0,
  );
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
