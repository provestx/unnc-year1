// Local synthetic HTTP and browser only.
import assert from "node:assert/strict";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { build } from "esbuild";
import { chromium } from "playwright";
const owner = randomUUID(),
  material = randomUUID();
const principal = {
  kind: "account",
  accountId: owner,
  dataOwner: owner,
  username: "Synthetic",
  role: "user",
  grantRevision: "fixture",
  capabilities: ["own:learning:read", "own:learning:write"],
};
const stamp = "2026-10-28T10:00:00.000Z";
const item = (title) => ({
  sessionId: randomUUID(),
  revision: randomUUID(),
  state: "active",
  createdAt: stamp,
  updatedAt: stamp,
  mode: "recall",
  summary: {
    materialVersionId: material,
    materialTitle: title,
    answeredQuestions: 0,
    totalQuestions: 1,
    hasFeedback: false,
    sourceAvailable: true,
    readOnly: false,
  },
});
const first = Array.from({ length: 50 }, (_, i) => item(`RECENT_${i}`)),
  second = [
    ...Array.from({ length: 49 }, (_, i) => item(`OLDER_${i}`)),
    first[0],
  ],
  older = item("OLDER_SYNTHETIC_RECORD");
const entry = `import React from 'react';import{createRoot}from'react-dom/client';import{PrivateLearningPanel}from'./app/learning/PrivateLearningPanel';import{ViewReadCacheProvider}from'./hooks/use-retained-state';const principal=${JSON.stringify(principal)};createRoot(document.getElementById('root')).render(<ViewReadCacheProvider scope='synthetic' accountId='${owner}' sessionToken='synthetic'><PrivateLearningPanel principal={principal} csrfToken='synthetic' mode='approved_live' presentation='history'/></ViewReadCacheProvider>);`;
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
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/app.js") {
    res.writeHead(200, { "Content-Type": "text/javascript" });
    return res.end(compiled.outputFiles[0].contents);
  }
  if (url.pathname === "/api/local/v2/learning/history") {
    calls.push(url);
    if (calls.length === 2) {
      res.writeHead(503, { "Content-Type": "application/json" });
      return res.end("{}");
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(
      JSON.stringify({
        contractVersion: "unnc-stage2-v1",
        history: !url.search ? first : calls.length === 3 ? second : [older],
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
  await page.getByText("RECENT_0").waitFor();
  await page.getByRole("button", { name: "加载更早记录" }).click();
  await page.getByText(/较早记录读取失败/).waitFor();
  assert.equal(await page.getByText("RECENT_0").count(), 1);
  await page.getByRole("button", { name: "加载更早记录" }).click();
  await page.getByText("OLDER_0").waitFor();
  await page.getByRole("button", { name: "加载更早记录" }).click();
  await page.getByText("OLDER_SYNTHETIC_RECORD").waitFor();
  assert.equal(calls.length, 4);
  assert.equal(
    calls[2].searchParams.get("beforeSessionId"),
    calls[1].searchParams.get("beforeSessionId"),
  );
  assert.equal(
    calls[3].searchParams.get("beforeSessionId"),
    second.at(-1).sessionId,
  );
  assert.equal(
    calls[1].searchParams.get("beforeUpdatedAt"),
    first.at(-1).updatedAt,
  );
  assert.equal(
    calls[1].searchParams.get("beforeSessionId"),
    first.at(-1).sessionId,
  );
  assert.equal(
    await page.getByRole("button", { name: "加载更早记录" }).count(),
    0,
  );
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
