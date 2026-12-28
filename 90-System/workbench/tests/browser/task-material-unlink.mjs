// Synthetic browser fixture; no production data or model requests.
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
const root = path.resolve(import.meta.dirname, "../.."),
  require = createRequire(path.join(root, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  ),
  { chromium } = require("playwright");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "task-unlink-"));
const owner = randomUUID(),
  material = randomUUID(),
  task = "site_fixture";
await build({
  stdin: {
    contents: `import React,{useState} from 'react'; import {createRoot} from 'react-dom/client'; import {TaskMaterialUnlink} from './app/task-material-unlink'; function App(){const [items,setItems]=useState([{materialVersionId:'${material}',filename:'Synthetic material',origin:'selected',courseId:null,pages:[],unavailable:false}]);window.hideMaterials=()=>setItems([]);return <TaskMaterialUnlink accountId='${owner}' csrfToken='synthetic' taskId='${task}' version='site:1' title="Task" hasReview={false} source={{state:"ready",materials:items}} onSaved={()=>setItems([])}/>};createRoot(document.querySelector('#root')).render(<App/>);`,
    resolveDir: root,
    sourcefile: "harness.tsx",
    loader: "tsx",
  },
  outfile: path.join(dir, "app.js"),
  bundle: true,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  alias: { "@": root },
});
const calls = [];
const server = http.createServer(async (req, res) => {
  if (req.url === "/app.js") {
    res.setHeader("Content-Type", "text/javascript");
    return res.end(fs.readFileSync(path.join(dir, "app.js")));
  }
  if (req.url === "/api/local/v2/tasks/save") {
    let body = "";
    for await (const chunk of req) body += chunk;
    const value = JSON.parse(body);
    calls.push(value);
    res.setHeader("Content-Type", "application/json");
    if (calls.length === 1) {
      res.writeHead(503);
      return res.end("{}");
    }
    if (calls.length === 2) {
      res.writeHead(409);
      return res.end("{}");
    }
    return res.end(
      JSON.stringify({
        saved: true,
        operationId: value.opId,
        taskId: value.pageId,
        materialVersionId: value.materialVersionId,
      }),
    );
  }
  res.setHeader("Content-Type", "text/html");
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
  await page.getByRole("button", { name: "移除关联" }).click();
  await page.getByText(/移除结果尚未确认/).waitFor();
  await page.reload();
  await page.evaluate(() => window.hideMaterials());
  await page.getByRole("button", { name: "重试确认移除" }).click();
  await page.getByText(/原操作结果仍待确认/).waitFor();
  await page.reload();
  await page.evaluate(() => window.hideMaterials());
  await page.getByRole("button", { name: "重试确认移除" }).click();
  await page.getByText(/操作已确认/).waitFor();
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[1], calls[0]);
  assert.deepEqual(calls[2], calls[0]);
  assert.equal(calls[0].kind, "unlink-material");
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
}
