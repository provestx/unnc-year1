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
  mode: "understanding",
  summary: {
    materialVersionId: material,
    materialTitle: "Synthetic material",
    understandingQuestion: title,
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
const entry = `import React from 'react';import{createRoot}from'react-dom/client';import{UnderstandingRecords}from'./app/learning/UnderstandingRecords';import{ViewReadCacheProvider}from'./hooks/use-retained-state';const principal=${JSON.stringify(principal)};createRoot(document.getElementById('root')).render(<ViewReadCacheProvider scope='synthetic' accountId='${owner}' sessionToken='synthetic'><UnderstandingRecords principal={principal} csrfToken='synthetic' mode='approved_live' sessionId='' onSelect={()=>{}} onMaterial={()=>{}} onProtectionChange={()=>{}}/></ViewReadCacheProvider>);`;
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
let hangNextHistory = false;
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/app.js") {
    res.writeHead(200, { "Content-Type": "text/javascript" });
    return res.end(compiled.outputFiles[0].contents);
  }
  if (url.pathname === "/api/local/v2/learning/history") {
    assert.equal(req.headers["x-learning-history"], "understanding-summary");
    calls.push(url);
    if (hangNextHistory) {
      hangNextHistory = false;
      req.on("close", () => res.destroy());
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(
      JSON.stringify({
        contractVersion: "unnc-stage2-v1",
        history: !url.search ? first : calls.length === 2 ? second : [older],
        remaining: null,
      }),
    );
  }
  res.writeHead(200, { "Content-Type": "text/html" });
  res.end('<div id="root"></div><script src="/app.js"></script>');
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  headless: true,
  args: ["--no-sandbox"],
});
try {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.getByText("RECENT_0").waitFor();
  await page.getByRole("button", { name: "加载更早理解记录" }).click();
  await page.getByText("OLDER_0").waitFor();
  await page.getByRole("button", { name: "加载更早理解记录" }).click();
  await page.getByText("OLDER_SYNTHETIC_RECORD").waitFor();
  assert.equal(calls.length, 3);
  assert.equal(
    calls[2].searchParams.get("beforeSessionId"),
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
    await page.getByRole("button", { name: "加载更早理解记录" }).count(),
    0,
  );
  const retryPage = await browser.newPage();
  await retryPage.addInitScript(() => {
    const originalTimeout = AbortSignal.timeout.bind(AbortSignal);
    AbortSignal.timeout = (ms) => originalTimeout(ms === 30000 ? 100 : ms);
  });
  hangNextHistory = true;
  await retryPage.goto(`http://127.0.0.1:${server.address().port}`);
  await retryPage
    .getByText("理解记录读取未完成。请重试读取，不会重新生成讲解。")
    .waitFor();
  await retryPage.getByRole("button", { name: "重试读取理解记录" }).click();
  await retryPage.getByText("RECENT_0").waitFor();
  hangNextHistory = true;
  await retryPage.getByRole("button", { name: "加载更早理解记录" }).click();
  await retryPage
    .getByText("较早理解记录读取失败，请重试。已显示的记录仍保留。")
    .waitFor();
  assert.ok(await retryPage.getByText("RECENT_0").isVisible());
  await retryPage.getByRole("button", { name: "加载更早理解记录" }).click();
  await retryPage.getByText("OLDER_SYNTHETIC_RECORD").waitFor();
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
