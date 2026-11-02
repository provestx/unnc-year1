// Synthetic HTTP and browser only; no real account, AI or production writes.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
const root = path.resolve(import.meta.dirname, "../..");
const require = createRequire(path.join(root, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");
test("review arrangement distinguishes saving, read-only recovery and explicit same-operation retry", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "review-status-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const account = randomUUID(),
    session = randomUUID(),
    answer = randomUUID(),
    material = randomUUID(),
    question = randomUUID(),
    day = "2026-11-03";
  await build({
    stdin: {
      contents: `import React from 'react';import{createRoot}from'react-dom/client';import{ReviewSchedule}from './app/learning/ReviewSchedule';createRoot(document.getElementById('root')).render(<ReviewSchedule accountId="${account}" csrfToken="synthetic" sessionId="${session}" materialVersionId="${material}" answer={{answerId:'${answer}',questionId:'${question}',kind:'text'}}/>);`,
      resolveDir: root,
      sourcefile: "review-status.tsx",
      loader: "tsx",
    },
    outfile: path.join(dir, "app.js"),
    bundle: true,
    platform: "browser",
    format: "iife",
    jsx: "automatic",
  });
  let mode = "hold",
    pendingResponse,
    saved = false,
    receipt = null,
    posts = [],
    reads = 0;
  const responseFor = (body) => {
    const task = {
      id: "site_" + body.operationId,
      pageId: "site_" + body.operationId,
      title: "Synthetic",
      completed: false,
      archived: false,
      due: body.date,
      version: "v1",
      savedAt: new Date().toISOString(),
      reviewLink: {
        sessionId: body.sessionId,
        answerId: body.answerId,
        materialVersionId: material,
      },
    };
    return {
      saved: true,
      operationId: body.operationId,
      task,
      committedTask: task,
    };
  };
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, "http://localhost");
    res.setHeader("Content-Type", "application/json");
    if (u.pathname === "/app.js") {
      res.setHeader("Content-Type", "text/javascript");
      return res.end(fs.readFileSync(path.join(dir, "app.js")));
    }
    if (u.pathname === "/api/local/v2/me")
      return res.end(
        JSON.stringify({
          contractVersion: "unnc-stage2-v1",
          kind: "account",
          accountId: account,
          dataOwner: account,
        }),
      );
    if (u.pathname.endsWith("/review-results"))
      return res.end(
        JSON.stringify({
          results: [
            {
              state: "ready",
              answerId: answer,
              date: day,
              reason: "复习",
              scheduled: saved,
              ...(saved ? { scheduledDate: day } : {}),
            },
          ],
        }),
      );
    if (u.pathname.endsWith("/review-arrangement-receipt")) {
      reads++;
      if (receipt) {
        assert.equal(u.searchParams.get("operationId"), receipt.operationId);
        return res.end(JSON.stringify(receipt));
      }
      return res.end(JSON.stringify({ saved: false }));
    }
    if (u.pathname.endsWith("/arrange-review")) {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks));
      posts.push(body);
      if (mode === "hold") {
        pendingResponse = () => {
          saved = true;
          receipt = responseFor(body);
          res.end(JSON.stringify(receipt));
        };
        return;
      }
      if (mode === "lost-saved") {
        saved = true;
        receipt = responseFor(body);
        res.writeHead(503);
        return res.end(JSON.stringify({ error: "uncertain" }));
      }
      if (mode === "lost-absent") {
        res.writeHead(503);
        return res.end(JSON.stringify({ error: "uncertain" }));
      }
      saved = true;
      receipt = responseFor(body);
      return res.end(JSON.stringify(receipt));
    }
    res.setHeader("Content-Type", "text/html");
    return res.end('<div id="root"></div><script src="/app.js"></script>');
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  const browser = await chromium.launch({
    executablePath:
      process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox"],
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const url = `http://127.0.0.1:${server.address().port}`;
  await page.goto(url);
  await page.getByRole("button", { name: "按建议安排复习" }).click();
  await page.getByText(/正在保存复习安排/).waitFor();
  assert.equal(await page.getByText(/结果尚未确认/).count(), 0);
  assert.equal(
    await page.getByRole("button", { name: "核对原复习安排" }).count(),
    0,
  );
  while (!pendingResponse) await new Promise((r) => setTimeout(r, 5));
  pendingResponse();
  await page.getByText(`已安排复习：${day}`, { exact: false }).waitFor();
  assert.equal(posts.length, 1);
  assert.equal(reads, 0);
  saved = false;
  receipt = null;
  mode = "lost-saved";
  await page.reload();
  await page.getByRole("button", { name: "按建议安排复习" }).click();
  await page.getByText(`已安排复习：${day}`, { exact: false }).waitFor();
  assert.equal(posts.length, 2);
  assert.equal(reads, 1);
  saved = false;
  receipt = null;
  mode = "lost-absent";
  await page.reload();
  await page.getByRole("button", { name: "按建议安排复习" }).click();
  await page.getByText(/暂未找到原安排的保存回执/).waitFor();
  assert.equal(posts.length, 3);
  const original = posts.at(-1);
  mode = "ok";
  await page.getByRole("button", { name: "使用原操作重试" }).click();
  await page.getByText(`已安排复习：${day}`, { exact: false }).waitFor();
  assert.equal(posts.length, 4);
  assert.deepEqual(posts.at(-1), original);
});
