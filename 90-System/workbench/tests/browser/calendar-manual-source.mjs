// Focused calendar rendering; synthetic state only, no network writes.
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
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "calendar-manual-source-")),
  owner = randomUUID(),
  material = randomUUID();
await build({
  stdin: {
    contents: `import React,{useState} from 'react';import{createRoot}from'react-dom/client';import{TodayCalendar}from'./app/account/TodayCalendar';const task={id:'manual-linked',pageId:'manual-linked',title:'MANUAL_LINKED_TASK',due:'2026-10-30',completed:false,archived:false,version:'v1',notion:''};function App(){const[active,setActive]=useState(true);window.setActive=setActive;const provenance={ownerId:'${owner}',materials:active?[{materialVersionId:'${material}',title:'SYNTHETIC_SOURCE',courseId:null}]:[],activeSessionIds:[],taskSources:[],taskManualSources:[{taskId:'manual-linked',materialVersionIds:['${material}']}]};const calendar={range:{from:'2026-10-01',to:'2026-11-30'},activity:{},coverage:'partial',reviewCoverage:'partial',reviews:[],provenance};return <TodayCalendar today='2026-10-30' tasks={[task]} calendar={calendar} onTask={()=>{}} onReview={()=>{}} onSchedule={async()=>{}}/>}createRoot(document.querySelector('#root')).render(<App/>);`,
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
const server = http.createServer((req, res) => {
  if (req.url === "/app.js") {
    res.setHeader("Content-Type", "text/javascript");
    return res.end(fs.readFileSync(path.join(dir, "app.js")));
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
  const item = page.getByRole("button", { name: /MANUAL_LINKED_TASK/ });
  await item
    .getByText("来源：SYNTHETIC_SOURCE", { exact: true })
    .waitFor({ timeout: 5000 });
  await page.evaluate(() => window.setActive(false));
  await item
    .getByText("来源资料已不可用", { exact: true })
    .waitFor({ timeout: 5000 });
  assert.equal(await item.count(), 1);
  await page.evaluate(() => window.setActive(true));
  await item
    .getByText("来源：SYNTHETIC_SOURCE", { exact: true })
    .waitFor({ timeout: 5000 });
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
}
