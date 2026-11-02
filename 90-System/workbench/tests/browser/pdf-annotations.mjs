import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
const app = path.resolve(import.meta.dirname, "../.."),
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-notes-ui-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const require = createRequire(path.join(app, "package.json")),
  { chromium } = require("playwright");
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
await build({
  stdin: {
    contents: `import React from "react";import {createRoot} from "react-dom/client";import {PdfAnnotations} from "./app/materials/PdfAnnotations.tsx";createRoot(document.getElementById("root")).render(<PdfAnnotations materialVersionId="22222222-2222-4222-8222-222222222222"/>);`,
    resolveDir: app,
    loader: "tsx",
  },
  outfile: path.join(temp, "app.js"),
  bundle: true,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
});
test("PDF comments render as inert labelled text and handwriting remains unrecognized", async () => {
  const server = http.createServer((req, res) => {
    if (req.url === "/") {
      res.setHeader("content-type", "text/html");
      res.end('<div id="root"></div><script src="/app.js"></script>');
      return;
    }
    if (req.url === "/app.js") {
      res.setHeader("content-type", "text/javascript");
      res.end(fs.readFileSync(path.join(temp, "app.js")));
      return;
    }
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        contractVersion: "unnc-stage2-v1",
        materialVersionId: "22222222-2222-4222-8222-222222222222",
        annotations: {
          version: 1,
          entries: [{ page: 1, text: '<img src=x onerror="window.bad=1">' }],
          handwritingPages: [1],
          partial: false,
        },
      }),
    );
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
    await page.getByText("PDF 批注与手写标记").click();
    await page.getByText("第 1 页文字批注：").waitFor();
    assert.match(await page.locator("details").innerText(), /不是讲义正文/);
    assert.match(await page.locator("details").innerText(), /笔迹未转换为文字/);
    assert.equal(await page.locator("details img").count(), 0);
    assert.equal(await page.evaluate(() => window.bad), undefined);
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
});
