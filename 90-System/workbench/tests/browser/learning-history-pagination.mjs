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
older.summary.hasFeedback = true;
older.summary.answeredQuestions = 1;
const entry = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {PrivateLearningPanel} from './app/learning/PrivateLearningPanel';
import {ViewReadCacheProvider} from './hooks/use-retained-state';
const principal = ${JSON.stringify(principal)};
function History() {
  const [report, show] = React.useState(null);
  return report
    ? <button onClick={() => show(null)}>返回练习记录</button>
    : <PrivateLearningPanel principal={principal} csrfToken='synthetic'
        mode='approved_live' presentation='history' onViewReport={show} />;
}
createRoot(document.getElementById('root')).render(
  <ViewReadCacheProvider scope='synthetic' accountId='${owner}' sessionToken='synthetic'>
    <History />
  </ViewReadCacheProvider>
);`;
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
let failNextPage = false;
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/app.js") {
    res.writeHead(200, { "Content-Type": "text/javascript" });
    return res.end(compiled.outputFiles[0].contents);
  }
  if (url.pathname === "/api/local/v2/learning/history") {
    calls.push(url);
    if (calls.length === 2 || (url.search && failNextPage)) {
      failNextPage = false;
      res.writeHead(503, { "Content-Type": "application/json" });
      return res.end("{}");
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
  const search = page.getByRole("searchbox", {
    name: "在已加载的记录中查找课件",
  });
  const match = page.getByText("OLDER_SYNTHETIC_RECORD", { exact: true });
  await search.fill("SYNTHETIC_RECORD");
  await page.getByRole("button", { name: "查看批改报告" }).click();
  const head = page.waitForResponse((r) =>
    r.url().endsWith("/learning/history"),
  );
  await page.getByRole("button", { name: "返回练习记录" }).click();
  await (await head).finished();
  await match.waitFor();
  assert.equal(await search.inputValue(), "SYNTHETIC_RECORD");
  assert.equal(calls.length, 5, "unchanged first page reuses the loaded tail");
  assert.equal(await page.locator(".learning-history-card").count(), 1);

  // A new document must recover the depth from fresh account-scoped reads.
  // A failed read keeps the search and offers an explicit retry at that cursor.
  failNextPage = true;
  await page.reload();
  await page.getByText(/较早记录读取失败/).waitFor();
  assert.equal(await search.inputValue(), "SYNTHETIC_RECORD");
  assert.equal(await page.getByText(/已加载的记录中没有匹配项/).count(), 0);
  assert.equal(calls.length, 7);
  await page
    .getByRole("button", { name: /加载更早记录|重试读取较早记录/ })
    .click();
  await match.waitFor();
  assert.equal(calls.length, 9);
  assert.equal(calls[6].search, calls[7].search);
  assert.equal(
    calls[8].searchParams.get("beforeSessionId"),
    second.at(-1).sessionId,
  );
  assert.equal(await page.locator(".learning-history-card").count(), 1);
  // An explicit refresh must follow the new boundary, even if the number
  // of records on the first page is unchanged.
  first[49] = item("REPLACED_BOUNDARY");
  const refreshed = page.waitForResponse(
    (r) =>
      new URL(r.url()).searchParams.get("beforeSessionId") ===
      second.at(-1).sessionId,
  );
  await page.getByRole("button", { name: "刷新练习列表" }).click();
  await refreshed;
  await match.waitFor();
  assert.equal(calls.length, 12);
  assert.equal(
    calls[10].searchParams.get("beforeSessionId"),
    first.at(-1).sessionId,
  );
  await search.clear();
  assert.equal(await page.locator(".learning-history-card").count(), 100);
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
