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
let conflictScenario = false,
  failNextRead = false;
const calls = [];
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/app.js") {
    res.setHeader("Content-Type", "text/javascript");
    return res.end(fs.readFileSync(path.join(dir, "app.js")));
  }
  if (url.pathname === "/app.css") {
    res.setHeader("Content-Type", "text/css");
    return res.end(fs.readFileSync(path.join(dir, "app.css")));
  }
  if (url.pathname.endsWith("/review-preferences")) {
    res.setHeader("Content-Type", "application/json");
    if (req.method === "GET" && failNextRead) {
      failNextRead = false;
      res.writeHead(503);
      return res.end("{}");
    }
    if (req.method === "GET")
      return res.end(JSON.stringify({ preferences: current }));
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks));
    calls.push(body);
    const request = { ...body };
    delete request.contractVersion;
    const hash = createHash("sha256").update(canonical(request)).digest("hex");
    if (conflictScenario && body.expectedRevision !== current.revision) {
      res.writeHead(409);
      return res.end(JSON.stringify({ error: { code: "REVISION_CONFLICT" } }));
    }
    if (conflictScenario) {
      current = {
        revision: aRevision,
        maxItems: body.maxItems,
        maxMinutes: body.maxMinutes,
      };
      return res.end(
        JSON.stringify({
          preferences: current,
          receipt: {
            status: "saved",
            operationId: body.operationId,
            requestHash: hash,
            revision: aRevision,
            preferences: current,
          },
        }),
      );
    }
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
    '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"><div id="root"></div><script src="/app.js"></script>',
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
  await context.close();
  conflictScenario = true;
  for (const width of [320, 390, 1280]) {
    current = { revision: null, maxItems: 10, maxMinutes: 25 };
    const conflictContext = await browser.newContext({
      viewport: { width, height: 800 },
    });
    const conflictPage = await conflictContext.newPage();
    await conflictPage.goto(`http://127.0.0.1:${server.address().port}`);
    await conflictPage.locator("summary").click();
    for (const element of [
      conflictPage.locator("summary"),
      conflictPage.getByLabel("每天最多题数"),
      conflictPage.getByLabel("每天最多分钟"),
      conflictPage.getByRole("button", { name: "保存设置" }),
    ]) {
      assert.ok((await element.boundingBox()).height >= 44);
    }
    await conflictPage.getByLabel("每天最多题数").fill("8");
    await conflictPage.getByLabel("每天最多分钟").fill("20");
    current = { revision: bRevision, maxItems: 12, maxMinutes: 30 };
    await conflictPage.getByRole("button", { name: "保存设置" }).click();
    await conflictPage
      .getByRole("alert")
      .filter({ hasText: "设置已在别处更新" })
      .waitFor();
    assert.equal(
      await conflictPage.getByRole("button", { name: "保存设置" }).isDisabled(),
      true,
    );
    failNextRead = true;
    await conflictPage.getByRole("button", { name: "读取最新设置" }).click();
    await conflictPage
      .getByRole("alert")
      .filter({ hasText: "读取失败" })
      .waitFor();
    assert.equal(
      await conflictPage.getByLabel("每天最多题数").inputValue(),
      "8",
    );
    await conflictPage.getByRole("button", { name: "读取最新设置" }).click();
    await conflictPage
      .getByRole("status")
      .filter({ hasText: "每天最多 12 题、30 分钟" })
      .waitFor();
    assert.equal(
      await conflictPage.getByLabel("每天最多分钟").inputValue(),
      "20",
    );
    await conflictPage.getByRole("button", { name: "保存设置" }).click();
    await conflictPage
      .getByRole("button", { name: "保存设置" })
      .waitFor({ state: "visible" });
    await conflictPage.waitForFunction(
      () =>
        !document
          .querySelector('[role="status"]')
          ?.textContent?.includes("当前已保存"),
    );
    assert.deepEqual(current, {
      revision: aRevision,
      maxItems: 8,
      maxMinutes: 20,
    });
    assert.equal(
      await conflictPage.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    await conflictContext.close();
  }
  console.log(
    "conflict + failed refresh + preserved draft + explicit save at 320/390/1280: passed",
  );
} finally {
  await browser.close();
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
