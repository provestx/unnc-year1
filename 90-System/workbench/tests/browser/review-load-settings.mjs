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
    contents: `import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import {ReviewLoadSettings} from './app/account/ReviewLoadSettings';function App(){const [accountId,setAccountId]=useState('${account}');window.__setAccount=setAccountId;return <ReviewLoadSettings accountId={accountId} csrfToken='fixture' onSaved={()=>{}}/>}createRoot(document.querySelector('#root')).render(<App/>);`,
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
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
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
  await page.getByLabel("每天最多分钟").fill("15");
  await page.getByText(/实际每日上限 6 题，约 15 分钟 · 按时间上限/).waitFor();
  await page.getByLabel("每天最多分钟").fill("20");
  await page.getByRole("button", { name: "保存修改" }).click();
  await page.getByRole("alert").filter({ hasText: "保存未成功" }).waitFor();
  await page.reload();
  await page.locator("summary").click();
  await page.getByRole("button", { name: "保存修改" }).waitFor();
  const storageOnly = await context.newPage();
  await storageOnly.addInitScript(() => {
    delete window.BroadcastChannel;
  });
  await storageOnly.goto(page.url());
  await storageOnly.locator("summary").click();
  await storageOnly.getByRole("button", { name: "重试上次保存修改" }).waitFor();
  await other.getByText(/另一标签页提交了 8 题、20 分钟/).waitFor();
  await other.getByText(/实际每日上限 5 题，约 12.5 分钟/).waitFor();
  await other.getByRole("button", { name: "保存修改" }).click();
  await other
    .getByRole("alert")
    .filter({ hasText: "另一标签页还有未确认" })
    .waitFor();
  assert.equal(await other.getByLabel("每天最多题数").inputValue(), "5");
  await other.getByRole("status").filter({ hasText: "设置未保存" }).waitFor();
  await other.getByRole("button", { name: "保存修改" }).click();
  await other.getByRole("alert").filter({ hasText: "修改尚未保存" }).waitFor();
  assert.equal(await other.getByLabel("每天最多题数").inputValue(), "5");
  assert.equal(await other.getByLabel("每天最多分钟").inputValue(), "15");
  await page.getByText(/网站最新设置为 12 题/).waitFor();
  await page.getByRole("button", { name: "确认覆盖最新设置" }).waitFor();
  assert.equal(await page.getByLabel("每天最多题数").inputValue(), "8");
  assert.equal(await page.getByLabel("每天最多分钟").inputValue(), "20");
  await storageOnly
    .getByRole("button", { name: "保存修改", exact: true })
    .waitFor();
  assert.equal(await storageOnly.getByLabel("每天最多题数").inputValue(), "12");
  assert.equal(await storageOnly.getByLabel("每天最多分钟").inputValue(), "30");
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], calls[1]);
  await page.getByRole("button", { name: "使用最新设置" }).click();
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
  await other.close();
  await storageOnly.close();
  const journal = `learning:review-preferences:v1:${account}`;
  for (const event of ["saved", "conflict", "missed"]) {
    await page.evaluate(
      ([key, pending]) => localStorage.setItem(key, JSON.stringify(pending)),
      [journal, calls[0]],
    );
    await page.reload();
    await page.locator("summary").click();
    const retry = page.getByRole("button", { name: "重试上次保存修改" });
    await retry.waitFor();
    await page.getByLabel("每天最多题数").fill("7");
    // Same-document removal does not emit a storage event. Exercise the
    // channel alone, then the lock guard when neither event was delivered.
    failNextRead = event === "missed";
    await page.evaluate(
      ([key, message]) => {
        localStorage.removeItem(key);
        if (message !== "missed") {
          const channel = new BroadcastChannel(key);
          channel.postMessage(message);
          channel.close();
        }
      },
      [journal, event],
    );
    if (event === "missed") {
      await retry.click();
      await page.getByRole("alert").filter({ hasText: "读取失败" }).waitFor();
      assert.equal(await retry.isDisabled(), true);
      await page.getByRole("button", { name: "读取最新设置" }).click();
    }
    await page.getByText(/网站最新设置为 12 题/).waitFor();
    assert.equal(await page.getByLabel("每天最多题数").inputValue(), "7");
    assert.equal(await retry.count(), 0);
    assert.equal(
      await page.evaluate((key) => localStorage.getItem(key), journal),
      null,
    );
    assert.equal(calls.length, 2);
    await page.getByRole("button", { name: "使用最新设置" }).click();
  }
  console.log(
    "settled pending op never replayed via storage, channel, or stale retry: passed",
  );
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
      conflictPage.getByRole("button", { name: "保存修改" }),
    ]) {
      assert.ok((await element.boundingBox()).height >= 44);
    }
    await conflictPage.getByLabel("每天最多题数").fill("8");
    await conflictPage.getByLabel("每天最多分钟").fill("20");
    current = { revision: bRevision, maxItems: 12, maxMinutes: 30 };
    failNextRead = width === 320;
    await conflictPage.getByRole("button", { name: "保存修改" }).click();
    if (width === 320) {
      await conflictPage
        .getByRole("alert")
        .filter({ hasText: "读取失败" })
        .waitFor();
      assert.equal(
        await conflictPage.getByLabel("每天最多题数").inputValue(),
        "8",
      );
      await conflictPage.getByRole("button", { name: "读取最新设置" }).click();
    }
    await conflictPage.getByText(/网站最新设置为 12 题/).waitFor();
    await conflictPage
      .getByRole("status")
      .filter({ hasText: "设置未保存" })
      .waitFor();
    assert.equal(
      await conflictPage.getByLabel("每天最多分钟").inputValue(),
      "20",
    );
    await conflictPage
      .getByRole("button", { name: "确认覆盖最新设置" })
      .click();
    await conflictPage
      .getByRole("button", { name: "保存修改" })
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
  current = { revision: null, maxItems: 10, maxMinutes: 25 };
  const unavailableContext = await browser.newContext();
  await unavailableContext.addInitScript(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (
        this === sessionStorage &&
        key.startsWith("learning:review-preferences-draft:")
      )
        throw new DOMException("Unavailable", "QuotaExceededError");
      return original.call(this, key, value);
    };
  });
  const unavailablePage = await unavailableContext.newPage();
  await unavailablePage.goto(`http://127.0.0.1:${server.address().port}`);
  await unavailablePage.locator("summary").click();
  await unavailablePage.getByLabel("每天最多题数").fill("7");
  await unavailablePage
    .getByRole("status")
    .filter({ hasText: "设置未保存" })
    .waitFor();
  await unavailablePage.evaluate(
    (next) => window.__setAccount(next),
    randomUUID(),
  );
  await unavailablePage.locator("summary").click();
  await unavailablePage.getByLabel("每天最多题数").waitFor();
  assert.equal(
    await unavailablePage.getByLabel("每天最多题数").inputValue(),
    "10",
  );
  await unavailableContext.close();
  console.log("unavailable draft storage warns before leaving: passed");
  const removalContext = await browser.newContext();
  await removalContext.addInitScript(() => {
    const original = Storage.prototype.removeItem;
    Storage.prototype.removeItem = function (key) {
      if (
        this === sessionStorage &&
        key.startsWith("learning:review-preferences-draft:")
      )
        throw new DOMException("Unavailable", "SecurityError");
      return original.call(this, key);
    };
  });
  const removalPage = await removalContext.newPage();
  await removalPage.goto(`http://127.0.0.1:${server.address().port}`);
  await removalPage.locator("summary").click();
  await removalPage.getByLabel("每天最多题数").fill("7");
  await removalPage.getByRole("button", { name: "取消" }).click();
  await removalPage
    .getByRole("alert")
    .filter({ hasText: "未能清除" })
    .waitFor();
  assert.equal(await removalPage.getByLabel("每天最多题数").inputValue(), "7");
  await removalContext.close();
  console.log("failed draft removal keeps input and reports failure: passed");
} finally {
  await browser.close();
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
