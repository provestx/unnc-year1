// Synthetic browser transport; no real account, AI, or network access.
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
const root = path.resolve(import.meta.dirname, "../..");
const req = createRequire(path.join(root, "package.json"));
const { build } = createRequire(req.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = req("playwright");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "review-start-"));
const account = randomUUID(),
  basis = randomUUID(),
  answer = randomUUID(),
  opened = randomUUID(),
  rev = randomUUID();
const source = {
  materialVersionId: randomUUID(),
  setId: randomUUID(),
  setRevision: "v1",
  questionIds: ["Q1"],
};
await build({
  stdin: {
    contents: `import React from 'react';import {createRoot} from 'react-dom/client';import {useStartReview} from './app/learning/useStartReview';function App(){const {startReview,busy,error}=useStartReview({accountId:'${account}',csrfToken:'fixture',onOpen:id=>document.querySelector('#opened').textContent=id});return <><button disabled={busy} onClick={()=>startReview('${basis}','${answer}')}>开始</button><p role="alert">{error}</p><p id="opened" /></>};createRoot(document.querySelector('#root')).render(<App/>);`,
    resolveDir: root,
    sourcefile: "harness.tsx",
    loader: "tsx",
  },
  outfile: path.join(dir, "app.js"),
  bundle: true,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
});
const canonical = (v) =>
  JSON.stringify(
    (function sort(x) {
      return Array.isArray(x)
        ? x.map(sort)
        : x && typeof x === "object"
          ? Object.fromEntries(
              Object.entries(x)
                .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
                .map(([k, v]) => [k, sort(v)]),
            )
          : x;
    })(v),
  );
const calls = [];
let failNext = true;
let archived = false;
let existingAttempt = false;
let targetReads = 0;
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/app.js") {
    res.setHeader("Content-Type", "text/javascript");
    return res.end(fs.readFileSync(path.join(dir, "app.js")));
  }
  if (url.pathname.endsWith("/review-attempt")) {
    res.setHeader("Content-Type", "application/json");
    return res.end(
      JSON.stringify({
        contractVersion: "unnc-stage2-v1",
        remaining: null,
        sessionId: existingAttempt ? opened : null,
      }),
    );
  }
  if (url.pathname.endsWith("/session")) {
    res.setHeader("Content-Type", "application/json");
    return res.end(
      JSON.stringify({
        contractVersion: "unnc-stage2-v1",
        session: {
          ownerId: account,
          sessionId: opened,
          revision: rev,
          source: {
            selection: source,
            fingerprint: "a".repeat(64),
            questions: [
              {
                questionId: "Q1",
                prompt: "Synthetic question",
                sources: [{ page: 1, excerptHash: "b".repeat(64) }],
              },
            ],
          },
          mode: "recall",
          reviewBasis: { sessionId: basis, answerId: answer },
          answers: [],
          job: null,
          state: "active",
          createdAt: "2026-10-29T00:00:00.000Z",
          updatedAt: "2026-10-29T00:00:00.000Z",
          archivedAt: null,
          retentionUntil: null,
        },
        remaining: null,
      }),
    );
  }
  if (url.pathname.endsWith("/review-target")) {
    targetReads++;
    res.setHeader("Content-Type", "application/json");
    return res.end(JSON.stringify({ source }));
  }
  if (url.pathname.endsWith("/open")) {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const input = JSON.parse(Buffer.concat(chunks));
    calls.push(input);
    if (failNext) {
      failNext = false;
      res.writeHead(503, { "Content-Type": "application/json" });
      return res.end("{}");
    }
    const { contractVersion, ...payload } = input;
    const requestHash = createHash("sha256")
      .update(canonical(payload))
      .digest("hex");
    res.setHeader("Content-Type", "application/json");
    return res.end(
      JSON.stringify({
        contractVersion,
        receipt: {
          status: "saved",
          operationId: input.operationId,
          requestHash,
          sessionId: opened,
          revision: rev,
        },
        session: {
          ownerId: account,
          sessionId: opened,
          revision: rev,
          source: {
            selection: source,
            fingerprint: "a".repeat(64),
            questions: [
              {
                questionId: "Q1",
                prompt: "Synthetic question",
                sources: [{ page: 1, excerptHash: "b".repeat(64) }],
              },
            ],
          },
          mode: "recall",
          answers: [],
          job: null,
          state: archived ? "archived" : "active",
          createdAt: "2026-10-29T00:00:00.000Z",
          updatedAt: "2026-10-29T00:00:00.000Z",
          archivedAt: archived ? "2026-10-29T00:00:00.000Z" : null,
          retentionUntil: archived ? "2026-11-29T00:00:00.000Z" : null,
        },
      }),
    );
  }
  res.setHeader("Content-Type", "text/html");
  res.end(
    '<!doctype html><div id="root"></div><script src="/app.js"></script>',
  );
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch({
  executablePath: "/usr/bin/chromium",
  headless: true,
  args: ["--no-sandbox"],
});
try {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.getByRole("button", { name: "开始" }).click();
  await page.getByRole("alert").filter({ hasText: "复习暂未开启" }).waitFor();
  await page.reload();
  await page.getByRole("button", { name: "开始" }).click();
  await page.locator("#opened").getByText(opened).waitFor();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], calls[1]);
  failNext = true;
  const isolated = await browser.newContext();
  await isolated.addInitScript(() => {
    Object.defineProperty(navigator, "locks", { value: undefined });
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new Error("disabled");
      },
    });
  });
  const privatePage = await isolated.newPage();
  await privatePage.goto(`http://127.0.0.1:${server.address().port}`);
  await privatePage.getByRole("button", { name: "开始" }).click();
  await privatePage
    .getByRole("alert")
    .filter({ hasText: "复习暂未开启" })
    .waitFor();
  await privatePage.reload();
  await privatePage.getByRole("button", { name: "开始" }).click();
  await privatePage.locator("#opened").getByText(opened).waitFor();
  assert.deepEqual(calls[2], calls[3]);
  assert.deepEqual(calls[0], calls[2]);
  // The original operation exists but storage and the old recommendation no
  // longer do. Read the exact basis instead of creating another attempt.
  existingAttempt = true;
  const priorTargets = targetReads;
  const priorPosts = calls.length;
  await privatePage.reload();
  await privatePage.getByRole("button", { name: "开始" }).click();
  await privatePage.locator("#opened").getByText(opened).waitFor();
  assert.equal(targetReads, priorTargets);
  assert.equal(calls.length, priorPosts);
  existingAttempt = false;
  archived = true;
  await page.reload();
  await page.getByRole("button", { name: "开始" }).click();
  await page
    .getByRole("alert")
    .filter({ hasText: "在练习记录中恢复" })
    .waitFor();
  assert.equal(await page.locator("#opened").textContent(), "");
  await isolated.close();
  console.log(
    "review start lost response + refresh reuses exact request: passed",
  );
} finally {
  await browser.close();
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
