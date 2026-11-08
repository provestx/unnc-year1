// Actual retained hook and AccountStatusView with local synthetic GETs only.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import { chromium } from "playwright";
const app = path.resolve(import.meta.dirname, "../.."),
  require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
test(
  "superseded status reads reconcile or pause; retained commits respect epochs, key and disposal",
  { timeout: 60000 },
  async (t) => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-read-component-"));
    t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
    await build({
      stdin: {
        contents: `
 import React,{StrictMode,useEffect}from'react';import{createRoot}from'react-dom/client';
 import{ViewReadCacheProvider,useRetainedState}from'./hooks/use-retained-state.tsx';
 import{AccountStatusView}from'./app/account/status-view.tsx';
 import{ProcessingQueue}from'./app/intake/ProcessingQueue.tsx';
 import{clearDeviceResults,deviceReadEpoch}from'./lib/device-result-cache.ts';
 const A='11111111-1111-4111-8111-111111111111';
 const principal={kind:'account',accountId:A,dataOwner:A,username:'fixture',role:'user',grantRevision:'fixture-v1',capabilities:['own:learning:read','own:learning:write','own:learning:grade','own:uploads:write','own:intake:confirm']};
 window.reads=0;window.posts=0;window.releases=[];window.queueItems=[];window.failQueue=false;
 window.fetch=(url,init)=>{if(init?.method==='POST')window.posts++;if(String(url).includes('/intake/')&&!String(url).includes('/intake/queue'))return Promise.resolve(new Response(JSON.stringify({contractVersion:'unnc-stage2-v1',items:[],nextCursor:null}),{headers:{'Content-Type':'application/json'}}));window.reads++;const queueSnapshot=structuredClone(window.queueItems);const shouldFail=String(url).includes('/intake/queue')&&window.failQueue;return new Promise(resolve=>window.releases.push(()=>resolve(new Response(JSON.stringify(String(url).includes('/intake/queue')?{contractVersion:'unnc-stage2-v1',items:queueSnapshot,nextCursor:null}:{contractVersion:'unnc-stage2-v1',history:[],remaining:{day:'2026-10-25',questions:87,practiceCostMicros:0,dailyCostMicros:0,totalCostMicros:0}}),{status:shouldFail?503:200,headers:{'Content-Type':'application/json'}}))))};
 function Probe({resource}){const[value,set,begin]=useRetainedState('materials:probe:'+resource,{n:0});useEffect(()=>{window.probe={set,begin};window.ready=true},[set,begin]);return <output id='probe'>{value.n}</output>}
 const root=createRoot(document.getElementById('root'));
 window.render=(scope='A',resource='one',show=true)=>root.render(<StrictMode><ViewReadCacheProvider scope={scope} accountId={A}>{show&&<Probe resource={resource}/>}</ViewReadCacheProvider></StrictMode>);
 window.clear=()=>clearDeviceResults();window.epoch=()=>deviceReadEpoch(A);
 if(location.pathname==='/probe')window.render();else if(location.pathname==='/queue')root.render(<ViewReadCacheProvider scope='A' accountId={A}><ProcessingQueue principal={principal} csrfToken='synthetic-only' courses={[]} onCourses={()=>{}} onPractice={()=>{}} onArchived={()=>{}} onProtectionChange={()=>{}} onBeforeWithdraw={async()=>true} onMaterialChange={()=>{}}/></ViewReadCacheProvider>);else root.render(<ViewReadCacheProvider scope='A' accountId={A}><AccountStatusView access={{owner:A,principal,mode:'synthetic'}} csrfToken='synthetic-only' onPractice={()=>{}} onHistory={()=>{}}/></ViewReadCacheProvider>);
 `,
        resolveDir: app,
        loader: "tsx",
      },
      outfile: path.join(temp, "app.js"),
      bundle: true,
      platform: "browser",
      format: "esm",
      jsx: "automatic",
      alias: { "@": app },
      nodePaths: [app + "/node_modules"],
      define: { "process.env.NODE_ENV": '"development"' },
    });
    const server = http.createServer((req, res) => {
      res.setHeader(
        "Content-Type",
        req.url === "/app.js" ? "text/javascript" : "text/html",
      );
      res.end(
        req.url === "/app.js"
          ? fs.readFileSync(path.join(temp, "app.js"))
          : '<!doctype html><meta charset="utf-8"><div id="root"></div><script type="module" src="/app.js"></script>',
      );
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
      args: ["--no-sandbox"],
    });
    t.after(() => browser.close());
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.setDefaultTimeout(8000);
    const origin = "http://127.0.0.1:" + server.address().port;
    await page.goto(origin + "/status");
    await page.waitForFunction(() => window.reads === 1);
    await page.evaluate(() => {
      window.dispatchEvent(new Event("workbench-private-write"));
      window.releases[0]();
    });
    await page.waitForFunction(() => window.reads === 2);
    await page.evaluate(() => window.releases[1]());
    await page.getByText("87 / 100", { exact: true }).waitFor();
    await page.getByText("练习题额可用", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.posts), 0);
    await page.goto(origin + "/status");
    await page.waitForFunction(() => window.reads === 1);
    for (let i = 0; i < 3; i++) {
      await page.evaluate((i) => {
        window.dispatchEvent(new Event("workbench-private-write"));
        window.releases[i]();
      }, i);
      if (i < 2) await page.waitForFunction((n) => window.reads === n, i + 2);
    }
    await page.getByRole("alert").waitFor();
    assert.equal(
      await page.locator("section").first().getAttribute("aria-busy"),
      "false",
    );
    assert.equal(await page.evaluate(() => window.reads), 3);
    assert.equal(await page.evaluate(() => window.posts), 0);
    await page
      .getByRole("button", { name: "刷新我的状态", exact: true })
      .click();
    await page.waitForFunction(() => window.reads === 4);
    await page.evaluate(() => window.releases[3]());
    await page.getByText("87 / 100", { exact: true }).waitFor();
    await page.goto(origin + "/queue");
    await page.waitForFunction(() => window.reads === 1);
    await page.evaluate(() => {
      window.dispatchEvent(new Event("workbench-private-write"));
      window.releases[0]();
    });
    await page.waitForFunction(() => window.reads === 2);
    await page.evaluate(() => window.releases[1]());
    await page.getByText("队列里还没有资料", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.posts), 0);
    await page.evaluate(() => localStorage.clear());
    await page.goto(origin + "/queue");
    await page.waitForFunction(() => window.reads === 1);
    for (let i = 0; i < 3; i++) {
      await page.evaluate((i) => {
        window.dispatchEvent(new Event("workbench-private-write"));
        window.releases[i]();
      }, i);
      if (i < 2) await page.waitForFunction((n) => window.reads === n, i + 2);
    }
    await page.getByRole("alert").first().waitFor();
    assert.equal(
      await page.getByText("队列里还没有资料", { exact: true }).count(),
      0,
    );
    assert.equal(await page.evaluate(() => window.reads), 3);
    assert.equal(await page.evaluate(() => window.posts), 0);
    // A confirmation arrives while an older queue GET is still pending. The
    // old snapshot must not win, and the event must schedule a later read.
    await page.evaluate(() => localStorage.clear());
    await page.goto(origin + "/queue");
    await page.waitForFunction(() => window.reads === 1);
    await page.evaluate(() =>
      window.dispatchEvent(
        new CustomEvent("workbench-background-confirmation-settled", {
          detail: {
            accountId: "99999999-9999-4999-8999-999999999999",
            confirmed: true,
          },
        }),
      ),
    );
    assert.equal(
      await page
        .getByText(
          "资料已确认归档，队列状态尚待更新；如果读取失败，请刷新进度。",
          { exact: true },
        )
        .count(),
      0,
    );
    await page.evaluate(() => {
      window.queueItems = [
        {
          intakeId: "22222222-2222-4222-8222-222222222222",
          filename: "Synthetic archived.pdf",
          courseId: "33333333-3333-4333-8333-333333333333",
          courseName: "Synthetic course",
          uploadedAt: "2026-11-08T00:00:00Z",
          updatedAt: "2026-11-08T00:00:00Z",
          generateExercises: false,
          state: "archived",
          stage: null,
          errorCode: null,
          materialVersionId: "44444444-4444-4444-8444-444444444444",
          reviewRequired: false,
        },
      ];
      window.dispatchEvent(
        new CustomEvent("workbench-background-confirmation-settled", {
          detail: {
            accountId: "11111111-1111-4111-8111-111111111111",
            confirmed: true,
          },
        }),
      );
      window.failQueue = true;
      window.releases[0]();
    });
    await page.waitForFunction(() => window.reads === 2);
    assert.equal(
      await page.getByText("队列里还没有资料", { exact: true }).count(),
      0,
    );
    await page.evaluate(() => window.releases[1]());
    await page.getByRole("alert").first().waitFor();
    await page
      .getByText(
        "资料已确认归档，队列状态尚待更新；如果读取失败，请刷新进度。",
        { exact: true },
      )
      .waitFor();
    await page.evaluate(() => {
      window.failQueue = false;
    });
    await page.getByRole("button", { name: "刷新进度", exact: true }).click();
    await page.waitForFunction(() => window.reads === 3);
    await page.evaluate(() => window.releases[2]());
    await page.getByText("Synthetic archived.pdf", { exact: true }).waitFor();
    assert.equal(
      await page
        .getByText(
          "资料已确认归档，队列状态尚待更新；如果读取失败，请刷新进度。",
          { exact: true },
        )
        .count(),
      0,
    );
    assert.equal(await page.evaluate(() => window.posts), 0);
    await page.goto(origin + "/probe");
    await page.waitForFunction(() => window.ready);
    const rejected = await page.evaluate(() => {
      window.old = window.probe.begin();
      window.dispatchEvent(new Event("workbench-private-write"));
      return window.old({ n: 999 });
    });
    assert.equal(rejected, false);
    assert.equal(
      await page.evaluate(() => window.probe.begin()({ n: 3 })),
      true,
    );
    await page.waitForFunction(
      () => document.getElementById("probe").textContent === "3",
    );
    await page.evaluate(() => {
      window.probe.set((v) => ({ n: v.n + 1 }));
      window.probe.set((v) => ({ n: v.n + 1 }));
    });
    await page.waitForFunction(
      () => document.getElementById("probe").textContent === "5",
    );
    assert.equal(
      await page.evaluate(() => {
        const ticket = window.probe.begin();
        window.clear();
        return ticket({ n: 888 });
      }),
      false,
    );
    await page.evaluate(() => {
      window.old = window.probe.begin();
      window.render("A", "two");
    });
    await page.waitForFunction(
      () => document.getElementById("probe").textContent === "0",
    );
    assert.equal(await page.evaluate(() => window.old({ n: 777 })), false);
    await page.evaluate(() => {
      window.old = window.probe.begin();
      window.render("B", "two");
    });
    await page.waitForFunction(
      () => document.getElementById("probe").textContent === "0",
    );
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(resolve)),
    );
    assert.equal(await page.evaluate(() => window.old({ n: 666 })), false);
    assert.deepEqual(errors, []);
  },
);
