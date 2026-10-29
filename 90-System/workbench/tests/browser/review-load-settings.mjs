// Local browser with synthetic HTTP; no live account or model.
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
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "review-settings-"));
const account = randomUUID(),
  aRevision = randomUUID(),
  bRevision = randomUUID();
await build({
  stdin: {
    contents: `import React from 'react';import {createRoot} from 'react-dom/client';import {ReviewLoadSettings} from './app/account/ReviewLoadSettings';createRoot(document.querySelector('#root')).render(<ReviewLoadSettings accountId='${account}' csrfToken='fixture' onSaved={()=>{}}/>);`,
    resolveDir: root,
    sourcefile: "settings-harness.tsx",
    loader: "tsx",
  },
  alias: { "@": root },
  outfile: path.join(dir, "app.js"),
  bundle: true,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
});
const canonical = (value) =>
  JSON.stringify(
    Object.fromEntries(
      Object.entries(value).sort(([a], [b]) => a.localeCompare(b)),
    ),
  );
let current = { revision: null, maxItems: 10, maxMinutes: 25 };
const calls = [];
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/app.js") {
    res.setHeader("Content-Type", "text/javascript");
    return res.end(fs.readFileSync(path.join(dir, "app.js")));
  }
  if (url.pathname.endsWith("/review-preferences")) {
    res.setHeader("Content-Type", "application/json");
    if (req.method === "GET")
      return res.end(JSON.stringify({ preferences: current }));
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks));
    calls.push(body);
    const request = { ...body };
    delete request.contractVersion;
    const hash = createHash("sha256").update(canonical(request)).digest("hex");
    if (calls.length === 1) {
      current = { revision: bRevision, maxItems: 12, maxMinutes: 30 };
      res.writeHead(503);
      return res.end("{}");
    }
    return res.end(
      JSON.stringify({
        preferences: current,
        receipt: {
          status: "saved",
          operationId: body.operationId,
          requestHash: hash,
          revision: aRevision,
          preferences: {
            revision: aRevision,
            maxItems: body.maxItems,
            maxMinutes: body.maxMinutes,
          },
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
  const context = await browser.newContext();
  const page = await context.newPage();
  const other = await context.newPage();
  await other.goto(`http://127.0.0.1:${server.address().port}`);
  await other.locator("summary").click();
  await other.getByLabel("每天最多题数").fill("5");
  await other.getByLabel("每天最多分钟").fill("15");
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.locator("summary").click();
  await page.getByLabel("每天最多题数").fill("8");
  await page.getByLabel("每天最多分钟").fill("20");
  await page.getByRole("button", { name: "保存设置" }).click();
  await page.getByRole("alert").filter({ hasText: "尚未确认" }).waitFor();
  await page.reload();
  await page.locator("summary").click();
  await page.getByRole("button", { name: "确认上次保存" }).waitFor();
  await other.getByRole("button", { name: "保存设置" }).click();
  await other.getByRole("alert").filter({ hasText: "另有未确认" }).waitFor();
  assert.equal(await other.getByLabel("每天最多题数").inputValue(), "5");
  await other.getByRole("button", { name: "确认上次保存" }).click();
  await other.getByRole("alert").filter({ hasText: "修改尚未保存" }).waitFor();
  assert.equal(await other.getByLabel("每天最多题数").inputValue(), "5");
  assert.equal(await other.getByLabel("每天最多分钟").inputValue(), "15");
  await page.getByRole("button", { name: "确认上次保存" }).click();
  await page.getByRole("button", { name: "保存设置" }).waitFor();
  assert.deepEqual(calls[0], calls[1]);
  assert.deepEqual(calls[0], calls[2]);
  assert.equal(await page.getByLabel("每天最多题数").inputValue(), "12");
  assert.equal(await page.getByLabel("每天最多分钟").inputValue(), "30");
  assert.equal(
    await page.evaluate(
      (key) => localStorage.getItem(key),
      `learning:review-preferences:v1:${account}`,
    ),
    null,
  );
  console.log("preference response loss + cross-tab pending + refresh: passed");
} finally {
  await browser.close();
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
