// Synthetic component-only browser checks: no accounts, production writes or AI.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const app = fileURLToPath(new URL("../..", import.meta.url));
const require = createRequire(app + "/package.json");
const { build } = require("esbuild");
const { chromium } = require("playwright");
const account = "11111111-1111-4111-8111-111111111111";
const entry = `
import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ViewReadCacheProvider} from './hooks/use-retained-state';
import {TaskDetailView} from './app/task-detail-view';
function App(){const [open,setOpen]=useState(false), [task,setTask]=useState('task-1');window.changeTask=setTask;return <ViewReadCacheProvider scope="fixture" accountId="${account}" sessionToken="synthetic"><button id="open" onClick={()=>setOpen(true)}>open task</button><div style={{height:3000}}/>{open&&<TaskDetailView taskId={task} data={{userRole:'user',account:{id:'${account}'},courses:[],tasks:[{id:'task-1',version:'v1'},{id:'task-2',version:'v1'}]}} onBack={()=>true}/>}</ViewReadCacheProvider>}
createRoot(document.getElementById('root')).render(<App/>);`;
const compiled = await build({
  stdin: { contents: entry, resolveDir: app, loader: "tsx" },
  bundle: true,
  write: false,
  outfile: "app.js",
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
});
const server = http.createServer((req, res) => {
  if (req.url === "/app.css") {
    res.writeHead(200, { "content-type": "text/css" });
    res.end(
      compiled.outputFiles.find((file) => file.path.endsWith(".css")).contents,
    );
  } else if (req.url === "/app.js") {
    res.writeHead(200, { "content-type": "text/javascript" });
    res.end(
      compiled.outputFiles.find((file) => file.path.endsWith(".js")).contents,
    );
  } else {
    res.writeHead(200, { "content-type": "text/html" });
    res.end(
      '<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/app.css"><div id="root"></div><script src="/app.js"></script>',
    );
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
after(async () => {
  await browser.close();
  await new Promise((r) => server.close(r));
});
const origin = `http://127.0.0.1:${server.address().port}`;
const result = {
  ownerId: account,
  task: { id: "task-1", title: "Synthetic task", completed: false },
  body: { state: "complete", blocks: [], warnings: [] },
  source: { url: null, editedAt: null },
  readOnly: true,
};

for (const interaction of ["wheel", "touchstart", "pointerdown", "keydown"]) {
  test(`late task detail preserves scroll and focus after ${interaction}`, async (t) => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
    });
    t.after(() => context.close());
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    await context.route("**/api/local/tasks/detail?*", async (route) => {
      await gate;
      await route.fulfill({ json: result });
    });
    const page = await context.newPage();
    await page.goto(origin);
    const request = page.waitForRequest("**/api/local/tasks/detail?*");
    await page.locator("#open").click();
    await request;
    await page.evaluate((name) => {
      window.scrollTo(0, name === "wheel" ? 200 : 700);
      document.querySelector("#open").focus({ preventScroll: true });
    }, interaction);
    if (interaction === "wheel") {
      await page.mouse.wheel(0, 500);
      await page.waitForFunction(() => scrollY === 700);
    }
    await page.evaluate((name) => {
      const event =
        name === "keydown"
          ? new KeyboardEvent(name, { key: "ArrowDown", bubbles: true })
          : name === "pointerdown"
            ? new PointerEvent(name, { bubbles: true })
            : name === "wheel"
              ? new WheelEvent(name, { bubbles: true })
              : new Event(name, { bubbles: true });
      if (name !== "wheel") window.dispatchEvent(event);
      window.samples = [];
      const start = performance.now();
      const sample = () => {
        window.samples.push({ y: scrollY, focus: document.activeElement?.id });
        if (performance.now() - start < 500) requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    }, interaction);
    release();
    await page.locator(".task-detail-heading h1").waitFor();
    await page.waitForTimeout(520);
    const samples = await page.evaluate(() => window.samples);
    assert.ok(samples.length >= 10);
    assert.ok(
      samples.every((s) => s.y === 700 && s.focus === "open"),
      JSON.stringify(samples),
    );
  });
}
test("without interaction task entry restores the saved position and heading focus", async (t) => {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
  });
  t.after(() => context.close());
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  await context.route("**/api/local/tasks/detail?*", async (route) => {
    await gate;
    await route.fulfill({ json: result });
  });
  const page = await context.newPage();
  await page.goto(origin);
  await page.evaluate(() =>
    history.replaceState({ workbenchScrollY: 400 }, ""),
  );
  const request = page.waitForRequest("**/api/local/tasks/detail?*");
  await page.locator("#open").click();
  await request;
  release();
  await page.waitForFunction(
    () =>
      document.activeElement ===
      document.querySelector(".task-detail-heading h1"),
  );
  assert.equal(await page.evaluate(() => scrollY), 400);
});
test("a stopped event cancels B focus and returning to A restores focus", async (t) => {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
  });
  t.after(() => context.close());
  let releaseB;
  const gateB = new Promise((resolve) => {
    releaseB = resolve;
  });
  await context.route("**/api/local/tasks/detail?*", async (route) => {
    if (new URL(route.request().url()).searchParams.get("id") === "task-2")
      await gateB;
    await route.fulfill({ json: result });
  });
  const page = await context.newPage();
  await page.goto(origin);
  await page.locator("#open").click();
  await page.waitForFunction(
    () =>
      document.activeElement ===
      document.querySelector(".task-detail-heading h1"),
  );
  const requestB = page.waitForRequest(
    (request) => new URL(request.url()).searchParams.get("id") === "task-2",
  );
  await page.evaluate(() => window.changeTask("task-2"));
  await requestB;
  await page.evaluate(() => {
    document.querySelector("#open").focus({ preventScroll: true });
    document.addEventListener("keydown", (event) => event.stopPropagation(), {
      once: true,
    });
    document
      .querySelector("#open")
      .dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
  });
  releaseB();
  await page.locator(".task-detail-heading h1").waitFor();
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(() => document.activeElement?.id), "open");
  await page.evaluate(() => window.changeTask("task-1"));
  await page.waitForFunction(
    () =>
      document.activeElement ===
      document.querySelector(".task-detail-heading h1"),
  );
});
