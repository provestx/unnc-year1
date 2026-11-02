// Actual completion component and task-detail stylesheet; synthetic HTTP only.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
const root = path.resolve(import.meta.dirname, "../.."),
  req = createRequire(path.join(root, "package.json"));
const { build } = createRequire(req.resolve("wrangler/package.json"))(
    "esbuild",
  ),
  { chromium } = req("playwright");
test("review completion is a visible keyboard-focusable button and still saves", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "completion-style-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const account = randomUUID(),
    id = "site_" + randomUUID();
  await build({
    stdin: {
      resolveDir: root,
      loader: "tsx",
      contents: `import React from 'react';import{createRoot}from'react-dom/client';import{TaskCompletion}from'./app/account/TaskCompletion';createRoot(document.getElementById('root')).render(<div className='task-detail-view'><TaskCompletion task={{id:'${id}',pageId:'${id}',title:'Synthetic',version:'v1',completed:false,archived:false}} principal={{kind:'account',accountId:'${account}',dataOwner:'${account}',capabilities:['own:tasks:write']}} csrfToken='synthetic' onSaved={()=>{}}/></div>);`,
    },
    outfile: path.join(dir, "app.js"),
    bundle: true,
    platform: "browser",
    jsx: "automatic",
    alias: { "@": root },
  });
  const css = fs.readFileSync(path.join(root, "app/globals.css"), "utf8");
  const start = css.indexOf(
      ".task-detail-view .task-completion > button:first-child {",
    ),
    end = css.indexOf(".task-detail-back {", start);
  assert(start >= 0 && end > start);
  const style = css.slice(start, end);
  const server = http.createServer(async (req, res) => {
    if (req.url === "/app.js") {
      res.setHeader("Content-Type", "text/javascript");
      return res.end(fs.readFileSync(path.join(dir, "app.js")));
    }
    if (req.url === "/api/local/v2/tasks/save") {
      const parts = [];
      for await (const p of req) parts.push(p);
      const input = JSON.parse(Buffer.concat(parts));
      const task = {
        id,
        pageId: id,
        title: "Synthetic",
        version: "v2",
        completed: true,
        archived: false,
        savedAt: new Date().toISOString(),
      };
      res.setHeader("Content-Type", "application/json");
      return res.end(
        JSON.stringify({ saved: true, operationId: input.opId, task }),
      );
    }
    res.setHeader("Content-Type", "text/html");
    return res.end(
      `<style>${style}</style><div id="root"></div><script src="/app.js"></script>`,
    );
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
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  const button = page.getByRole("button", { name: "标记完成" });
  await button.waitFor();
  const before = await button.evaluate((e) => {
    const s = getComputedStyle(e);
    return {
      height: e.getBoundingClientRect().height,
      border: s.borderTopWidth,
      cursor: s.cursor,
    };
  });
  assert(before.height >= 44);
  assert.notEqual(before.border, "0px");
  assert.equal(before.cursor, "pointer");
  await page.keyboard.press("Tab");
  assert.equal(
    await button.evaluate((e) => document.activeElement === e),
    true,
  );
  assert.notEqual(
    await button.evaluate((e) => getComputedStyle(e).outlineStyle),
    "none",
  );
  await page.keyboard.press("Enter");
  await page.getByText("已完成，已保存到网站。").waitFor();
});
