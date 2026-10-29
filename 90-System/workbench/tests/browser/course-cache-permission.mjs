// Synthetic browser check: unmounted course read loses authorization.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const app = fileURLToPath(new URL("../..", import.meta.url));
const require = createRequire(app + "/package.json");
const { build } = require("esbuild");
const { chromium } = require("playwright");
const owner = "11111111-1111-4111-8111-111111111111";
const source = `
import React,{useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ViewReadCacheProvider,useRetainedState} from './hooks/use-retained-state';
import {registerResultQuery,refreshResultQuery,discardResultQuery,deviceReadEpoch} from './lib/device-result-cache';
const owner=${JSON.stringify(owner)};
function Courses(){
 const [value,setValue]=useRetainedState('courses:catalog',[]);
 useEffect(()=>{
  const load=async()=>{const epoch=deviceReadEpoch(owner); await new Promise(r=>setTimeout(r,window.delay)); if(window.deny){const error=Object.assign(Error('denied'),{status:403});discardResultQuery(owner,'courses:catalog',load,epoch);throw error;}return ['Synthetic course'];};
  const off=registerResultQuery(owner,'courses:catalog',load,setValue,{supersedePending:true});
  void refreshResultQuery(owner,'courses:catalog').catch(()=>{});return off;
 },[setValue]);
 return <span data-testid="value">{value.join(',')||'empty'}</span>;
}
function App(){const [show,setShow]=useState(true);window.refresh=()=>refreshResultQuery(owner,'courses:catalog').catch(()=>{});return <ViewReadCacheProvider scope="test" accountId={owner} sessionToken="synthetic"><button onClick={()=>setShow(!show)}>toggle</button>{show&&<Courses/>}</ViewReadCacheProvider>};
createRoot(document.getElementById('root')).render(<App/>);`;
const bundle = await build({
  stdin: { contents: source, resolveDir: app, loader: "tsx" },
  bundle: true,
  write: false,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
});
const server = http.createServer((req, res) => {
  if (req.url === "/app.js") {
    res.writeHead(200, { "content-type": "text/javascript" });
    res.end(bundle.outputFiles[0].contents);
  } else {
    res.writeHead(200, { "content-type": "text/html" });
    res.end(
      '<div id="root"></div><script>window.delay=0;window.deny=false</script><script src="/app.js"></script>',
    );
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const browser = await chromium.launch({
  executablePath: "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
test("permission failure while unmounted clears retained course before delayed remount", async (t) => {
  t.after(async () => {
    await browser.close();
    await new Promise((r) => server.close(r));
  });
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.getByText("Synthetic course", { exact: true }).waitFor();
  await page.getByRole("button", { name: "toggle" }).click();
  await page.evaluate(async () => {
    window.deny = true;
    await window.refresh();
    window.delay = 1500;
  });
  await page.getByRole("button", { name: "toggle" }).click();
  assert.equal(await page.getByTestId("value").innerText(), "empty");
  assert.equal(
    await page.getByText("Synthetic course", { exact: true }).count(),
    0,
  );
});
