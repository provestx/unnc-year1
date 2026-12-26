import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
const app = path.resolve(import.meta.dirname, "../.."),
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "ocr-ui-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json")),
  { chromium } = require("playwright");
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents: `import React from "react";import {createRoot} from "react-dom/client";import {QuestionRegeneration} from "./app/materials/QuestionRegeneration.tsx";createRoot(document.getElementById("root")).render(<QuestionRegeneration accountId="11111111-1111-4111-8111-111111111111" csrfToken="synthetic" materialVersionId="22222222-2222-4222-8222-222222222222" initialQuestionReader={async()=>null} onReady={()=>document.body.dataset.ready="yes"}/>);`,
    resolveDir: app,
    loader: "tsx",
  },
  outfile: path.join(temp, "app.js"),
  bundle: true,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  plugins: [
    {
      name: "synthetic-render",
      setup(build) {
        build.onResolve({ filter: /lib\/intake\/pdf-upload$/ }, () => ({
          path: "pdf-stub",
          namespace: "stub",
        }));
        build.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
          contents: `export async function prepareArchivedPdfBatch(){return [new File(["image"],"page.png",{type:"image/png"})]}`,
          loader: "js",
        }));
      },
    },
  ],
});
const material = "22222222-2222-4222-8222-222222222222",
  revision = "33333333-3333-4333-8333-333333333333",
  original = "44444444-4444-4444-8444-444444444444",
  receipt = "55555555-5555-4555-8555-555555555555";
test("browser prepares a scanned PDF and recovers an unknown batch without restarting", async () => {
  let current = {
      revisionId: revision,
      operationId: receipt,
      materialVersionId: material,
      state: "unknown",
      pageCount: 1,
      stagedPages: 1,
      resumable: false,
    },
    advances = 0,
    pages = 0,
    starts = 0;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const json = (value) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(value));
    };
    if (url.pathname === "/") {
      res.setHeader("content-type", "text/html");
      res.end('<div id="root"></div><script src="/app.js"></script>');
      return;
    }
    if (url.pathname === "/app.js") {
      res.setHeader("content-type", "text/javascript");
      res.end(fs.readFileSync(path.join(temp, "app.js")));
      return;
    }
    if (url.pathname.endsWith("/preview")) {
      json({
        contractVersion: "unnc-stage2-v1",
        materialVersionId: material,
        personalOriginal: {
          materialVersionId: material,
          receiptId: receipt,
          originalId: original,
        },
      });
      return;
    }
    if (url.pathname.endsWith("/original")) {
      res.setHeader("content-type", "application/pdf");
      res.end("synthetic pdf");
      return;
    }
    if (url.pathname.endsWith("/archived-ocr") && req.method === "GET") {
      json({ contractVersion: "unnc-stage2-v1", progress: current });
      return;
    }
    if (url.pathname.endsWith("/regenerate-questions")) {
      res.statusCode = 403;
      json({
        contractVersion: "unnc-stage2-v1",
        error: {
          code: "SOURCE_UNAVAILABLE",
          retryable: false,
          requestId: "synthetic",
        },
      });
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (url.pathname.endsWith("/archived-ocr") && req.method === "POST") {
      starts++;
      const input = JSON.parse(Buffer.concat(chunks).toString());
      current = {
        revisionId: revision,
        operationId: input.operationId,
        materialVersionId: material,
        state: "preparing",
        pageCount: 1,
        stagedPages: 0,
        resumable: false,
      };
      json({ contractVersion: "unnc-stage2-v1", progress: current });
      return;
    }
    if (url.pathname.endsWith("/archived-ocr-page")) {
      pages++;
      current = { ...current, state: "queued", stagedPages: 1 };
      json({ contractVersion: "unnc-stage2-v1", progress: current });
      return;
    }
    if (url.pathname.endsWith("/archived-ocr-advance")) {
      advances++;
      current = {
        ...current,
        state:
          advances === 1 ? "unknown" : advances === 2 ? "queued" : "complete",
        ...(advances === 3 ? { hasQuestions: true } : {}),
      };
      json({ contractVersion: "unnc-stage2-v1", progress: current });
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
    args: ["--no-sandbox"],
  });
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    // A progress check cannot start OCR or send remaining pages, even if
    // another tab already recovered the original response.
    const check = page.getByRole("button", { name: "查看识别进度" });
    await page.getByText(/暂时无法确认识别结果/).waitFor();
    const initial = current;
    current = { ...initial, state: "queued" };
    await check.click();
    await page.getByText(/还有页面待识别/).waitFor();
    await page.getByRole("button", { name: "继续识别" }).waitFor();
    current = initial;
    await page.reload();
    await page.getByText(/暂时无法确认识别结果/).waitFor();
    current = null;
    await check.click();
    await page.getByText(/识别进度已变化/).waitFor();
    assert.equal(starts, 0);
    assert.equal(advances, 0);
    await page.reload();
    await page.getByRole("button", { name: "补识别并生成练习" }).click();
    await page.waitForFunction(() => document.body.dataset.ready === "yes");
    assert.equal(starts, 1);
    assert.equal(pages, 1);
    assert.equal(advances, 3);
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("oversized archived OCR page shows a visible failure instead of the start prompt", async () => {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const json = (status, value) => {
      res.statusCode = status;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(value));
    };
    if (url.pathname === "/") {
      res.setHeader("content-type", "text/html");
      res.end('<div id="root"></div><script src="/app.js"></script>');
      return;
    }
    if (url.pathname === "/app.js") {
      res.setHeader("content-type", "text/javascript");
      res.end(fs.readFileSync(path.join(temp, "app.js")));
      return;
    }
    if (url.pathname.endsWith("/preview")) {
      json(200, {
        contractVersion: "unnc-stage2-v1",
        materialVersionId: material,
        personalOriginal: {
          materialVersionId: material,
          receiptId: receipt,
          originalId: original,
        },
      });
      return;
    }
    if (url.pathname.endsWith("/original")) {
      res.setHeader("content-type", "application/pdf");
      res.end("synthetic pdf");
      return;
    }
    if (url.pathname.endsWith("/archived-ocr") && req.method === "GET") {
      json(200, { contractVersion: "unnc-stage2-v1", progress: null });
      return;
    }
    if (url.pathname.endsWith("/regenerate-questions")) {
      json(403, {
        contractVersion: "unnc-stage2-v1",
        error: {
          code: "SOURCE_UNAVAILABLE",
          retryable: false,
          requestId: "synthetic",
        },
      });
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (url.pathname.endsWith("/archived-ocr") && req.method === "POST") {
      json(200, {
        contractVersion: "unnc-stage2-v1",
        progress: {
          revisionId: revision,
          operationId: JSON.parse(Buffer.concat(chunks).toString()).operationId,
          materialVersionId: material,
          state: "preparing",
          pageCount: 2,
          stagedPages: 0,
          resumable: false,
        },
      });
      return;
    }
    if (url.pathname.endsWith("/archived-ocr-page")) {
      json(413, {
        contractVersion: "unnc-stage2-v1",
        error: {
          code: "INVALID_INPUT",
          retryable: false,
          requestId: "synthetic",
        },
      });
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
    args: ["--no-sandbox"],
  });
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.getByRole("button", { name: "补识别并生成练习" }).click();
    await page.getByText("页面截图超过发送上限", { exact: false }).waitFor();
    assert.equal(
      await page.getByRole("button", { name: "查看识别进度" }).count(),
      1,
    );
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
});
