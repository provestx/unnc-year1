// Reproduce a signed-in Today mount with four open GETs and slow summaries.
import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright";

const script = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: "tsx",
    contents: `
 import React from 'react';
 import {createRoot} from 'react-dom/client';
 import {ViewReadCacheProvider,useIdleMemoryWarm} from './hooks/use-retained-state';
 import {privateGetLimiter as limiter,runLimited} from './lib/private-get-limiter';
 window.started=[];
 window.release=()=>limiter.release();
 window.active=()=>limiter.active;
 for(let i=0;i<4;i++)limiter.acquire();
 const load=signal=>runLimited(limiter,()=>new Promise((resolve,reject)=>{
   window.started.push(limiter.active);
   signal.addEventListener('abort',()=>reject(new Error('cancelled')),{once:true});
 }));
 function Warm(){
   useIdleMemoryWarm('materials:library:first','A',window.hit ? async()=>true : load,true,30000);
   useIdleMemoryWarm('learning:dashboard:A:','A',load,true,30000);
   useIdleMemoryWarm('courses:monitor:A','A',load,true,30000);
   return null;
 }
 const root=createRoot(document.getElementById('root'));
 root.render(<ViewReadCacheProvider scope='A' accountId='A' sessionToken='test' navigationKey='today:::'><Warm/></ViewReadCacheProvider>);
 window.detach=()=>root.unmount();
 `,
  },
  bundle: true,
  write: false,
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
});
test("Today takes the next free GET slot without waiting for either slow summary", async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
    args: ["--no-sandbox"],
  });
  t.after(() => browser.close());
  for (const detach of [false, true]) {
    const p = await browser.newPage();
    await p.setContent('<div id="root"></div>');
    await p.addScriptTag({ content: script.outputFiles[0].text });
    await p.waitForFunction(() => window.started.length >= 2);
    assert.deepEqual(await p.evaluate(() => window.started), [6, 6]);
    if (detach) await p.evaluate(() => window.detach());
    await p.evaluate(() => window.release());
    if (!detach) {
      await p.waitForFunction(() => window.started.length === 3, undefined, {
        timeout: 5000,
      });
      assert.deepEqual(await p.evaluate(() => window.started), [6, 6, 6]);
      await p.evaluate(() => window.detach());
    }
    await p.waitForTimeout(400);
    assert.equal(await p.evaluate(() => window.active()), 3);
    assert.equal(await p.evaluate(() => window.started.length), detach ? 2 : 3);
    await p.close();
  }

  // A cache hit finishes before acquiring any GET slot. A release-only
  // scheduler would leave the third read stranded behind the other two.
  const cached = await browser.newPage();
  await cached.setContent('<div id="root"></div>');
  await cached.evaluate(() => (window.hit = true));
  await cached.addScriptTag({ content: script.outputFiles[0].text });
  await cached.waitForFunction(() => window.started.length === 2, undefined, {
    timeout: 5000,
  });
  assert.deepEqual(await cached.evaluate(() => window.started), [5, 6]);
  await cached.close();
});
