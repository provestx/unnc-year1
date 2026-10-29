// Local synthetic HTTP only; never sends to a real account.
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
const root = path.resolve(import.meta.dirname, "../..");
const req = createRequire(path.join(root, "package.json"));
const { build } = createRequire(req.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = req("playwright");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "review-arrange-"));
const account = randomUUID(),
  sessionId = randomUUID(),
  answerId = randomUUID();
await build({
  stdin: {
    contents: `import React from 'react';import {createRoot} from 'react-dom/client';import {useArrangeReview} from './app/learning/useArrangeReview';function App(){const {arrange,busy,error}=useArrangeReview({accountId:'${account}',csrfToken:'fixture',onSaved:()=>document.querySelector('#saved').textContent='saved'});return <><button disabled={busy} onClick={()=>arrange({sessionId:'${sessionId}',answerId:'${answerId}'},'2026-11-01')}>安排</button><p role='alert'>{error}</p><p id='saved'/></>};createRoot(document.querySelector('#root')).render(<App/>);`,
    resolveDir: root,
    sourcefile: "arrange-harness.tsx",
    loader: "tsx",
  },
  outfile: path.join(dir, "app.js"),
  bundle: true,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
});
const calls = [];
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/app.js") {
    res.setHeader("Content-Type", "text/javascript");
    return res.end(fs.readFileSync(path.join(dir, "app.js")));
  }
  if (url.pathname.endsWith("/arrange-review")) {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks));
    calls.push(body);
    res.setHeader("Content-Type", "application/json");
    if (calls.length === 1) {
      res.writeHead(503);
      return res.end("{}");
    }
    return res.end(
      JSON.stringify({
        saved: true,
        operationId: body.operationId,
        task: {
          id: "site_" + body.operationId,
          pageId: "site_" + body.operationId,
          title: "Synthetic review",
          completed: false,
          due: "2026-11-03",
          version: "site:" + body.operationId,
          savedAt: new Date().toISOString(),
          reviewLink: { sessionId, answerId },
        },
      }),
    );
  }
  res.setHeader("Content-Type", "text/html");
  res.end(
    '<!doctype html><div id="root"></div><script src="/app.js"></script>',
  );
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
  await page.getByRole("button", { name: "安排" }).click();
  await page.getByRole("alert").filter({ hasText: "尚未确认安排" }).waitFor();
  await page.reload();
  await page.getByRole("button", { name: "安排" }).click();
  await page.locator("#saved").getByText("saved").waitFor();
  assert.deepEqual(calls[0], calls[1]);
  console.log(
    "review arrangement lost response + current task rescheduled + refresh: passed",
  );
} finally {
  await browser.close();
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
