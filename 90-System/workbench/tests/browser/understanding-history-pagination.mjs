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
first[1].summary.understandingQuestion =
  "针对上次讲解继续追问（长度3）：那它们\n对话记录（共1轮，仅供上下文）：\n【第1轮】问（长度3）：ATP\n答（长度2）：利用";
first[1].summary.understandingPage = 7;
first[1].summary.understandingCheck = "partial";
first[2].summary.understandingQuestion = "ATP";
first[2].createdAt = first[2].updatedAt = "2026-10-28T09:00:00.000Z";
const entry = `import React from 'react';import{createRoot}from'react-dom/client';import{UnderstandingRecords}from'./app/learning/UnderstandingRecords';import{ViewReadCacheProvider}from'./hooks/use-retained-state';const principal=${JSON.stringify(principal)};
function History(){
  const [away, setAway] = React.useState(false);
  if (away) return <button onClick={() => setAway(false)}>返回理解记录</button>;
  return <UnderstandingRecords principal={principal} csrfToken='synthetic' mode='approved_live' sessionId='' onSelect={id=>{
    window.__selected=id;
    if (id === "${older.sessionId}") setAway(true);
  }} onMaterial={()=>{}} onProtectionChange={()=>{}}/>
}
createRoot(document.getElementById('root')).render(<ViewReadCacheProvider scope='synthetic' accountId='${owner}' sessionToken='synthetic'><History/></ViewReadCacheProvider>);`;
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
let failOlder = false;
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/app.js") {
    res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" });
    return res.end(compiled.outputFiles[0].contents);
  }
  if (url.pathname === "/api/local/v2/learning/history") {
    assert.equal(req.headers["x-learning-history"], "understanding-summary");
    calls.push(url);
    if (url.search && failOlder) {
      failOlder = false;
      res.writeHead(503, { "Content-Type": "application/json" });
      return res.end("{}");
    }
    if (hangNextHistory) {
      hangNextHistory = false;
      req.on("close", () => res.destroy());
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(
      JSON.stringify({
        contractVersion: "unnc-stage2-v1",
        history: !url.search
          ? first
          : url.searchParams.get("beforeSessionId") === first.at(-1).sessionId
            ? second
            : [older],
        remaining: null,
      }),
    );
  }
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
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
  await page.setViewportSize({ width: 375, height: 812 });
  const search = page.getByRole("searchbox", { name: "搜索会话" });
  await search.fill("ATP 那它们");
  await page.getByText("2 轮问答 · 第 7 页", { exact: false }).waitFor();
  assert.equal(await page.getByRole("listitem").count(), 1);
  await page.getByText("辅助检查部分正确", { exact: true }).waitFor();
  await page.getByRole("link", { name: "继续阅读", exact: true }).click();
  assert.equal(
    await page.evaluate(() => window.__selected),
    first[1].sessionId,
  );
  await page.getByText("逐轮查看提问与检查").click();
  await page.getByRole("link", { name: "第 1 轮 · ATP", exact: true }).click();
  assert.equal(
    await page.evaluate(() => window.__selected),
    first[2].sessionId,
  );
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await search.fill("");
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
  const match = page.getByText("OLDER_SYNTHETIC_RECORD");
  await search.fill("SYNTHETIC_RECORD");
  await page.getByRole("link", { name: "继续阅读", exact: true }).click();
  await page.getByRole("button", { name: "返回理解记录" }).click();
  await match.waitFor();
  assert.equal(await search.inputValue(), "SYNTHETIC_RECORD");
  assert.equal(calls.length, 4, "same first page keeps the previous cursors");
  assert.equal(await page.getByRole("listitem").count(), 1);
  await page.getByRole("link", { name: "继续阅读", exact: true }).click();
  first[49] = item("NEW_BOUNDARY");
  await page.getByRole("button", { name: "返回理解记录" }).click();
  await match.waitFor();
  assert.equal(calls.length, 7);
  assert.equal(
    calls[5].searchParams.get("beforeSessionId"),
    first[49].sessionId,
  );
  failOlder = true;
  await page.reload();
  await page.getByText(/较早理解记录读取失败/).waitFor();
  assert.equal(await search.inputValue(), "SYNTHETIC_RECORD");
  assert.equal(await page.getByText(/没有匹配项/).count(), 0);
  await page.getByRole("button", { name: "加载更早理解记录" }).click();
  await match.waitFor();
  assert.equal(calls.length, 11);
  assert.equal(calls[8].search, calls[9].search);
  assert.equal(await page.getByRole("listitem").count(), 1);
  const retryPage = await browser.newPage();
  await retryPage.addInitScript(() => {
    const originalTimeout = AbortSignal.timeout.bind(AbortSignal);
    window.simulateTimeout = true;
    AbortSignal.timeout = (ms) =>
      originalTimeout(ms === 30000 && window.simulateTimeout ? 100 : ms);
  });
  hangNextHistory = true;
  await retryPage.goto(`http://127.0.0.1:${server.address().port}`);
  await retryPage
    .getByText("理解记录读取未完成。请重试读取，不会重新生成讲解。")
    .waitFor();
  await retryPage.evaluate(() => {
    window.simulateTimeout = false;
  });
  await retryPage.getByRole("button", { name: "重试读取理解记录" }).click();
  await retryPage.getByText("RECENT_0").waitFor();
  hangNextHistory = true;
  await retryPage.evaluate(() => {
    window.simulateTimeout = true;
  });
  await retryPage.getByRole("button", { name: "加载更早理解记录" }).click();
  await retryPage
    .getByText("较早理解记录读取失败，请重试。已显示的记录仍保留。")
    .waitFor();
  assert.ok(await retryPage.getByText("RECENT_0").isVisible());
  await retryPage.evaluate(() => {
    window.simulateTimeout = false;
  });
  await retryPage.getByRole("button", { name: "加载更早理解记录" }).click();
  await retryPage.getByText("OLDER_0").waitFor();
  await retryPage.getByRole("button", { name: "加载更早理解记录" }).click();
  await retryPage.getByText("OLDER_SYNTHETIC_RECORD").waitFor();
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
