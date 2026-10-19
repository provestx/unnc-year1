// Actual React/Radix dialogs with current globals compiled by the application's
// Tailwind PostCSS plugin. Synthetic props only; no account/API/model writes.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
const app = path.resolve(import.meta.dirname, "../.."),
  require = createRequire(path.join(app, "package.json")),
  { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  ),
  postcss = require("postcss"),
  tailwind = require("@tailwindcss/postcss"),
  { chromium } = require("playwright");

test("saved practice uses one centering offset with complete Tailwind CSS before and after loading", async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-dialog-layout-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const globals = await postcss([tailwind({ base: app })]).process(
    fs.readFileSync(path.join(app, "app/globals.css"), "utf8"),
    {
      from: path.join(app, "app/globals.css"),
      to: path.join(temp, "globals.css"),
    },
  );
  fs.writeFileSync(path.join(temp, "globals.css"), globals.css);
  await build({
    stdin: {
      contents: `
    import {useRef,useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {SavedPracticeDialog} from './app/learning/SavedPracticeDialog';
    import {learningArchiveBlockedMessage} from './lib/learning/domain';
    import './app/learning/learning-records.css';
    const entry={sessionId:'synthetic',state:'active',summary:{materialTitle:'Synthetic saved practice title',answeredQuestions:1,totalQuestions:1},mode:'mastery'};
    const session={state:'active',mode:'mastery',source:{questions:[{questionId:'Q1',prompt:'Synthetic question'}]},answers:[{answerId:'A1',questionId:'Q1',text:'Long saved synthetic answer. '.repeat(500),grade:null}],job:null};
    const noop=()=>{};
    function App(){const[open,setOpen]=useState(false),[loaded,setLoaded]=useState(false),[job,setJob]=useState(null),[error,setError]=useState(''),entryButton=useRef(null);window.finishLoading=()=>setLoaded(true);window.setGradeJob=setJob;window.rejectArchive=()=>setError(learningArchiveBlockedMessage);window.refreshes??=0;return <><button ref={entryButton} onClick={()=>{setLoaded(false);setOpen(true)}}>Open saved practice</button>{open&&<SavedPracticeDialog entry={entry} session={loaded?{...session,job}:null} busy={!loaded} writing={false} pending={false} error={error} recovery={null} entryButton={entryButton} onClose={()=>setOpen(false)} onContinue={noop} onDelete={()=>{throw Error('Deletion must not run')}} onRestore={noop} onRetry={()=>{window.refreshes++;setJob(null);setError('')}}/>}</>}
    createRoot(document.getElementById('root')).render(<App/>);`,
      loader: "tsx",
      resolveDir: app,
    },
    outfile: path.join(temp, "harness.js"),
    bundle: true,
    jsx: "automatic",
    platform: "browser",
    format: "iife",
    alias: { "@": app },
    nodePaths: [path.join(app, "node_modules")],
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push({ method: req.method, path: req.url });
    const file = ["/globals.css", "/harness.css", "/harness.js"].includes(
      req.url,
    )
      ? req.url
      : null;
    res.setHeader(
      "Content-Type",
      file
        ? file.endsWith("css")
          ? "text/css"
          : "text/javascript"
        : "text/html; charset=utf-8",
    );
    res.end(
      file
        ? fs.readFileSync(path.join(temp, file.slice(1)))
        : '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/globals.css"><link rel="stylesheet" href="/harness.css"><style>*,*::before,*::after{animation:none!important;transition:none!important}</style><div id="root"></div><script src="/harness.js"></script>',
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE ?? "/usr/bin/chromium",
    headless: true,
    args: ["--no-sandbox"],
  });
  t.after(() => browser.close());
  const errors = [],
    measurements = [];
  async function withinViewport(locator, label) {
    await locator.waitFor({ state: "visible" });
    const box = await locator.evaluate((element) => {
      const r = element.getBoundingClientRect(),
        style = getComputedStyle(element);
      return {
        x: r.x,
        y: r.y,
        right: r.right,
        bottom: r.bottom,
        width: innerWidth,
        height: innerHeight,
        translate: style.translate,
        transform: style.transform,
      };
    });
    assert.ok(
      box.x >= 0 &&
        box.y >= 0 &&
        box.right <= box.width + 1 &&
        box.bottom <= box.height + 1,
      `${label}: ${JSON.stringify(box)}`,
    );
    assert.ok(
      await locator.evaluate((element) => {
        const r = element.getBoundingClientRect(),
          hit = document.elementFromPoint(
            r.x + r.width / 2,
            r.y + r.height / 2,
          );
        return element === hit || element.contains(hit);
      }),
      `${label} is reachable at its visible center`,
    );
    return box;
  }
  for (const [width, height] of [
    [320, 720],
    [390, 844],
    [1280, 900],
    [1512, 982],
  ]) {
    const page = await browser.newPage({
      viewport: { width, height },
      reducedMotion: "reduce",
    });
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page
      .getByRole("button", { name: "Open saved practice", exact: true })
      .click();
    const card = page.getByRole("dialog"),
      title = card.getByRole("heading", {
        name: "Synthetic saved practice title",
        exact: true,
      }),
      close = card.getByRole("button", { name: "关闭练习卡片", exact: true });
    for (const stage of ["loading", "loaded"]) {
      if (stage === "loaded") await page.evaluate(() => window.finishLoading());
      else await card.getByRole("status").waitFor();
      const box = await withinViewport(card, `${width} ${stage} card`);
      await withinViewport(title, `${width} ${stage} title`);
      await withinViewport(close, `${width} ${stage} close`);
      assert.equal(
        box.transform,
        "none",
        "centering must not also use transform",
      );
      assert.notEqual(
        box.translate,
        "none",
        "complete centering styles must be present",
      );
      measurements.push({ width, height, stage, ...box });
      if (stage === "loading") {
        await close.click();
        await card.waitFor({ state: "hidden" });
        await page
          .getByRole("button", { name: "Open saved practice", exact: true })
          .click();
        await card.getByRole("status").waitFor();
      }
    }
    const deleteButton = page.getByRole("button", {
      name: "删除该练习",
      exact: true,
    });
    for (const job of [
      { state: "queued", delivery: "not_sent" },
      { state: "running", delivery: "possibly_sent" },
      { state: "validated", delivery: "returned" },
      { state: "unknown", delivery: "possibly_sent" },
      { state: "cancelled", delivery: "possibly_sent" },
    ]) {
      await page.evaluate(async (job) => {
        window.setGradeJob(job);
        await new Promise(requestAnimationFrame);
      }, job);
      assert.equal(await deleteButton.isDisabled(), true);
      await card
        .getByText(/批改仍在处理或结果待确认，暂不能删除此练习/)
        .waitFor();
      await card
        .getByRole("button", { name: "刷新当前练习", exact: true })
        .click();
      await page.waitForFunction(
        () =>
          !document.querySelector(".saved-practice-actions button:last-child")
            .disabled,
      );
      assert.equal(await deleteButton.isEnabled(), true);
    }
    for (const job of [
      { state: "complete", delivery: "returned" },
      { state: "failed", delivery: "not_sent" },
      { state: "failed", delivery: "returned" },
      { state: "cancelled", delivery: "not_sent" },
    ]) {
      await page.evaluate(async (job) => {
        window.setGradeJob(job);
        await new Promise(requestAnimationFrame);
      }, job);
      assert.equal(await deleteButton.isEnabled(), true);
    }
    await page.evaluate(async () => {
      window.rejectArchive();
      await new Promise(requestAnimationFrame);
    });
    assert.equal(await deleteButton.isDisabled(), true);
    await card
      .getByRole("button", { name: "刷新当前练习", exact: true })
      .click();
    assert.equal(await page.evaluate(() => window.refreshes), 6);
    await page.getByRole("button", { name: "删除该练习", exact: true }).click();
    const confirmation = page.getByRole("alertdialog");
    await withinViewport(confirmation, `${width} delete confirmation`);
    await withinViewport(
      confirmation.getByRole("heading", {
        name: "删除这份练习？",
        exact: true,
      }),
      `${width} delete title`,
    );
    await page.getByRole("button", { name: "保留练习", exact: true }).click();
    await close.click();
    await card.waitFor({ state: "hidden" });
    await page.close();
  }
  assert.deepEqual(errors, []);
  assert.ok(requests.every((req) => req.method === "GET"));
  console.log("SAVED_PRACTICE_LAYOUT " + JSON.stringify(measurements));
});
