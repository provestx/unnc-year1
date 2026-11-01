// Isolated browser component: no accounts, network writes or model calls.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
const root = path.resolve(import.meta.dirname, "../.."),
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "calendar-rollover-"));
const require = createRequire(path.join(root, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");
const component = process.env.ROLLOVER_BASELINE
  ? "./app/account/.baseline-today.tsx"
  : "./app/account/TodayCalendar.tsx";
await build({
  stdin: {
    resolveDir: root,
    loader: "tsx",
    contents: `import React,{useState} from 'react';import{createRoot}from'react-dom/client';import{TodayCalendar}from'${component}';function App(){const[today,setToday]=useState('2026-11-01'),[show,setShow]=useState(true),[showTask,setShowTask]=useState(false),[range,setRange]=useState({from:'2026-10-26',to:'2026-12-06'});window.otherRange=()=>setRange({from:'2026-12-07',to:'2027-01-17'});window.addTask=()=>setShowTask(true);window.nextDay=()=>setToday('2026-11-02');window.hideReview=()=>setShow(false);window.showReview=()=>setShow(true);window.outcome??=true;window.calls??=[];const item={id:'one',title:'Synthetic review',reason:'Synthetic',date:'2026-11-01',originalDate:'2026-11-01',deferred:false,deferReason:null,scheduled:false,materialVersionId:'m',sessionId:'s',answerId:'a'};const calendar={range,activity:{},coverage:'complete',reviewCoverage:'complete',reviews:show?[item]:[],provenance:{materials:[{materialVersionId:'m',title:'source'}],activeSessionIds:['s'],taskSources:[]}};const task={id:'site_11111111-1111-4111-8111-111111111111',pageId:'site_11111111-1111-4111-8111-111111111111',title:'Synthetic scheduled review',due:'2026-11-01',completed:false,archived:false,reviewLink:{materialVersionId:'m',sessionId:'s',answerId:'a',questionId:'q',setId:'x',setRevision:'1'}};return <TodayCalendar today={today} tasks={showTask?[task]:[]} onScheduleTask={async(t,d)=>{if(window.taskOutcome===false)throw Error('synthetic unknown');return {...t,due:d}}} calendar={calendar} onTask={()=>{}} onReview={()=>{}} onSchedule={async(i,d)=>{window.calls.push(d);if(window.hold)await new Promise(r=>window.resolveCall=r);return window.outcome}}/>}createRoot(document.getElementById('root')).render(<App/>);`,
  },
  outfile: path.join(temp, "app.js"),
  bundle: true,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  alias: { "@": root },
  nodePaths: [path.join(root, "node_modules")],
  loader: { ".css": "empty" },
});
const server = http.createServer((req, res) => {
  if (req.url === "/app.js") {
    res.setHeader("content-type", "text/javascript");
    return res.end(fs.readFileSync(path.join(temp, "app.js")));
  }
  res.end(
    '<!doctype html><div id="root"></div><script src="/app.js"></script>',
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const browser = await chromium.launch({
  executablePath: "/usr/bin/chromium",
  headless: true,
  args: ["--no-sandbox"],
});
after(async () => {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(temp, { recursive: true, force: true });
});
async function ready(t) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
  });
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.getByRole("button", { name: "复习", exact: true }).click();
  await page.getByText("Synthetic review", { exact: true }).waitFor();
  return page;
}
async function edit(page) {
  await page.getByText("调整日期", { exact: true }).click();
  await page.getByLabel("安排日期", { exact: true }).fill("2026-11-05");
}
const selected = (page) =>
  page.locator(".calendar-summary-heading h3").innerText();
test("confirmed save clears draft and follows tomorrow", async (t) => {
  const page = await ready(t);
  await edit(page);
  await page.getByRole("button", { name: "保存安排", exact: true }).click();
  await page.evaluate(() => window.nextDay());
  await page.waitForFunction(
    () =>
      document.querySelector(".calendar-summary-heading h3")?.textContent ===
      "今天",
  );
  assert.equal(await selected(page), "今天");
  assert.deepEqual(await page.evaluate(() => window.calls), ["2026-11-05"]);
});
test("cancelled edit and removed suggestion no longer block tomorrow", async (t) => {
  for (const mode of ["cancel", "removed"]) {
    const page = await ready(t);
    await edit(page);
    if (mode === "cancel")
      await page.getByText("调整日期", { exact: true }).click();
    else await page.evaluate(() => window.hideReview());
    await page.evaluate(() => window.nextDay());
    await page.waitForFunction(
      () =>
        document.querySelector(".calendar-summary-heading h3")?.textContent ===
        "今天",
    );
    assert.equal(await selected(page), "今天");
  }
});
test("unsaved and unconfirmed operations keep the exact draft across midnight", async (t) => {
  for (const uncertain of [false, true]) {
    const page = await ready(t);
    await edit(page);
    if (uncertain) {
      await page.evaluate(() => (window.outcome = false));
      await page.getByRole("button", { name: "保存安排", exact: true }).click();
      await page.waitForFunction(() => window.calls.length === 1);
    }
    await page.evaluate(() => window.nextDay());
    assert.equal(await selected(page), "2026-11-01");
    assert.equal(
      await page.getByLabel("安排日期", { exact: true }).inputValue(),
      "2026-11-05",
    );
    if (uncertain) {
      await page.evaluate(() => window.hideReview());
      await page.evaluate(() => window.showReview());
      await page.getByText("Synthetic review", { exact: true }).waitFor();
      await page.getByText("调整日期", { exact: true }).click();
      assert.equal(
        await page.getByLabel("安排日期", { exact: true }).inputValue(),
        "2026-11-05",
      );
      assert.equal(
        await page.getByLabel("安排日期", { exact: true }).isDisabled(),
        true,
      );
      await page.getByRole("button", { name: "保存安排", exact: true }).click();
      await page.waitForFunction(() => window.calls.length === 2);
      assert.deepEqual(await page.evaluate(() => window.calls), [
        "2026-11-05",
        "2026-11-05",
      ]);
    }
  }
});
test("explicitly selecting the old today remains on that date", async (t) => {
  const page = await ready(t);
  await page
    .getByRole("button", { name: /^2026-11-01 今天/ })
    .first()
    .click();
  await page.evaluate(() => window.nextDay());
  assert.equal(await selected(page), "2026-11-01");
});
test("existing review task only blocks rollover while its date is unconfirmed", async (t) => {
  for (const mode of ["unchanged", "saved", "unsaved", "unknown"]) {
    const page = await ready(t);
    await page.evaluate(() => window.addTask());
    await page
      .getByRole("button", { name: "调整复习日期", exact: true })
      .click();
    const input = page.getByLabel("复习日期", { exact: true });
    await input.waitFor();
    if (mode !== "unchanged") await input.fill("2026-11-05");
    if (mode === "unknown")
      await page.evaluate(() => (window.taskOutcome = false));
    if (mode === "saved" || mode === "unknown") {
      await page.getByRole("button", { name: "保存日期", exact: true }).click();
      await page
        .getByText(
          mode === "saved" ? "复习日期已保存。" : "synthetic unknown",
          { exact: true },
        )
        .waitFor();
    }
    await page.evaluate(() => window.nextDay());
    if (mode === "unsaved" || mode === "unknown") {
      assert.equal(await selected(page), "2026-11-01");
      assert.equal(await input.inputValue(), "2026-11-05");
    } else {
      await page.waitForFunction(
        () =>
          document.querySelector(".calendar-summary-heading h3")
            ?.textContent === "今天",
      );
      assert.equal(await selected(page), "今天");
    }
  }
});
test("a complete projection outside the draft date cannot discard its edit", async (t) => {
  const page = await ready(t);
  await edit(page);
  await page.evaluate(() => {
    window.otherRange();
    window.hideReview();
  });
  await page.evaluate(() => window.nextDay());
  assert.equal(await selected(page), "2026-11-01");
  await page.evaluate(() => window.showReview());
  await page.getByText("调整日期", { exact: true }).click();
  assert.equal(
    await page.getByLabel("安排日期", { exact: true }).inputValue(),
    "2026-11-05",
  );
});
test("rapid repeated saves issue one request and clear after its receipt", async (t) => {
  const page = await ready(t);
  await edit(page);
  await page.evaluate(() => {
    window.hold = true;
    const button = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "保存安排",
    );
    button.click();
    button.click();
  });
  await page.waitForFunction(
    () => window.calls.length === 1 && typeof window.resolveCall === "function",
  );
  await page.evaluate(() => {
    window.hold = false;
    window.resolveCall();
  });
  await page.evaluate(() => window.nextDay());
  await page.waitForFunction(
    () =>
      document.querySelector(".calendar-summary-heading h3")?.textContent ===
      "今天",
  );
  assert.deepEqual(await page.evaluate(() => window.calls), ["2026-11-05"]);
});
test("empty date sends nothing and remains editable", async (t) => {
  const page = await ready(t);
  await page.getByText("调整日期", { exact: true }).click();
  const date = page.getByLabel("安排日期", { exact: true });
  await date.fill("");
  await page.getByRole("button", { name: "保存安排", exact: true }).click();
  assert.deepEqual(await page.evaluate(() => window.calls), []);
  assert.equal(await date.isDisabled(), false);
  await date.fill("2026-11-05");
  await page.getByRole("button", { name: "保存安排", exact: true }).click();
  await page.waitForFunction(() => window.calls.length === 1);
  assert.deepEqual(await page.evaluate(() => window.calls), ["2026-11-05"]);
});
