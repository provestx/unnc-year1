// Synthetic source responses only; no production account or AI calls.
import assert from "node:assert/strict";
import http from "node:http";
import { build } from "esbuild";
import { chromium } from "playwright";
const original = "11111111-1111-4111-8111-111111111111";
const entry = `import React from 'react';import{createRoot}from'react-dom/client';import{TaskPracticeSource}from './app/task-practice-source';const s={url:null,snapshotReadAt:null,bodyReadAt:null,editedAt:null};const m={materialVersionId:'22222222-2222-4222-8222-222222222222',courseId:'33333333-3333-4333-8333-333333333333',originalId:'${original}',filename:'lecture.pdf',pages:[3,5],unavailable:false};createRoot(document.getElementById('root')).render(<><div id='linked'><TaskPracticeSource title='Practice: limits' source={{...s,materials:[m],materialsLimited:true}}/></div><div id='missing'><TaskPracticeSource title='Practice: limits' source={s}/></div><div id='revoked'><TaskPracticeSource title='Practice: limits' source={{...s,materials:[{...m,unavailable:true}]}}/></div><div id='failed'><TaskPracticeSource title='Practice: limits' source={{...s,state:'unavailable'}}/></div><div id='ordinary'><TaskPracticeSource title='Coursework' source={s}/></div><div id='review'><TaskPracticeSource title='Practice: limits' source={s} hasReview/></div></>);`;
const compiled = await build({
  stdin: { contents: entry, resolveDir: process.cwd(), loader: "tsx" },
  bundle: true,
  write: false,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  alias: { "@": process.cwd() },
});
const server = http.createServer((req, res) => {
  if (req.url === "/app.js") {
    res.setHeader("content-type", "text/javascript");
    return res.end(compiled.outputFiles[0].contents);
  }
  if (req.url.startsWith("/api/")) {
    res.statusCode = 403;
    return res.end("denied");
  }
  res.setHeader("content-type", "text/html");
  res.end('<div id="root"></div><script src="/app.js"></script>');
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const browser = await chromium.launch({
  executablePath: "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
try {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  const link = page.locator("#linked a").first();
  assert.equal(
    await link.getAttribute("href"),
    `/api/local/v2/materials/original?originalId=${original}#page=3`,
  );
  assert.match(await page.locator("#linked").innerText(), /第 3 页、第 5 页/);
  assert.match(
    await page.locator("#linked").innerText(),
    /可能还有更多资料未显示/,
  );
  assert.equal(
    (
      await page.request.get(
        new URL(await link.getAttribute("href"), page.url()).href,
      )
    ).status(),
    403,
  );
  assert.match(await page.locator("#missing").innerText(), /尚未关联/);
  assert.match(
    await page.locator("#missing a").getAttribute("href"),
    /courses/,
  );
  assert.equal(await page.locator("#revoked a").count(), 0);
  assert.match(await page.locator("#revoked").innerText(), /来源不可用/);
  assert.match(await page.locator("#failed").innerText(), /暂时无法读取/);
  assert.equal(await page.locator("#ordinary").innerText(), "");
  assert.equal(await page.locator("#review").innerText(), "");
  console.log(
    "PASS task source exact PDF page, missing link, unavailable source, denied access, ordinary and linked-review cases",
  );
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
}
