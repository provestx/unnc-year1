// Real React provider, synthetic accounts and files; no production resources.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";

const app = path.resolve(import.meta.dirname, "../..");
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");

test("initial identity keeps the page; changing accounts clears it and closes old uploads", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "upload-provider-scope-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  await build({
    stdin: {
      contents: `import {useState} from 'react';import{createRoot}from'react-dom/client';import{BackgroundIntakeUploadProvider,useBackgroundIntakeUploads}from'./hooks/use-background-intake-uploads';const a='11111111-1111-4111-8111-111111111111',b='22222222-2222-4222-8222-222222222222';window.fetch=(url,init)=>new Promise((resolve,reject)=>{window.requestStarted=true;init.signal.addEventListener('abort',()=>{window.requestAborted=true;reject(new Error('aborted'))},{once:true})});function Child(){window.bg=useBackgroundIntakeUploads();return <input aria-label='draft'/>}function App(){const[owner,setOwner]=useState('');window.confirmOwner=()=>setOwner(a);window.switchOwner=()=>setOwner(b);return <BackgroundIntakeUploadProvider accountId={owner} csrfToken='synthetic'><Child/></BackgroundIntakeUploadProvider>}createRoot(document.getElementById('root')).render(<App/>);`,
      resolveDir: app,
      loader: "tsx",
    },
    outfile: path.join(dir, "harness.js"),
    bundle: true,
    platform: "browser",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const server = http.createServer((request, response) => {
    if (request.url === "/harness.js") {
      response.writeHead(200, { "Content-Type": "application/javascript" });
      return response.end(fs.readFileSync(path.join(dir, "harness.js")));
    }
    response.end('<div id="root"></div><script src="/harness.js"></script>');
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
    args: ["--no-sandbox"],
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.getByRole("textbox", { name: "draft" }).fill("unsaved draft");
  const element = await page
    .getByRole("textbox", { name: "draft" })
    .elementHandle();
  await page.evaluate(() => window.confirmOwner());
  await page.waitForFunction(() => window.bg?.available);
  assert.equal(await element.evaluate((node) => node.isConnected), true);
  assert.equal(
    await page.getByRole("textbox", { name: "draft" }).inputValue(),
    "unsaved draft",
  );
  await page.evaluate(() => {
    window.old = window.bg;
    window.old.start({
      file: new File(["synthetic"], "test.docx"),
      courseId: "33333333-3333-4333-8333-333333333333",
      generateExercises: false,
    });
  });
  await page.waitForFunction(() => window.requestStarted);
  await page.evaluate(() => window.switchOwner());
  await page.waitForFunction(
    () => window.requestAborted && window.bg.entries.length === 0,
  );
  assert.equal(await element.evaluate((node) => node.isConnected), false);
  assert.equal(
    await page.getByRole("textbox", { name: "draft" }).inputValue(),
    "",
  );
  assert.equal(
    await page.evaluate(() => {
      try {
        window.old.start({
          file: new File(["x"], "test.docx"),
          courseId: "33333333-3333-4333-8333-333333333333",
          generateExercises: false,
        });
        return false;
      } catch {
        return true;
      }
    }),
    true,
  );
});
