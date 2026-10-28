// Display-only React check: synthetic persisted states; no account/provider calls.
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

test("progress uses confirmed phases, preserves unknown and draft warnings, and never starts background work", async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "unnc-progress-ui-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const outfile = path.join(temp, "harness.js");
  await build({
    stdin: {
      contents: `import {useState} from 'react';import {createRoot} from 'react-dom/client';
      import {LearningProgressStatus} from ${JSON.stringify(path.join(app, "app/learning/LearningProgressStatus.tsx"))};
      function App(){const [value,setValue]=useState({session:null});window.__setProgress=setValue;return <LearningProgressStatus {...value}/>};createRoot(document.getElementById('root')).render(<App/>);`,
      resolveDir: app,
      loader: "tsx",
    },
    outfile,
    bundle: true,
    platform: "browser",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const requests = [],
    external = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    if (req.url === "/harness.js") {
      res.setHeader("Content-Type", "text/javascript");
      return res.end(fs.readFileSync(outfile));
    }
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(
      '<meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:16px;font-family:sans-serif}*{box-sizing:border-box}</style><div id="root"></div><script src="/harness.js"></script>',
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
    headless: true,
    args: ["--no-sandbox"],
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 700 } });
  await page.route("**/*", (route) => {
    if (new URL(route.request().url()).origin !== origin) {
      external.push(route.request().url());
      return route.abort();
    }
    return route.continue();
  });
  await page.goto(origin);
  await page.waitForFunction(() => typeof window.__setProgress === "function");
  const show = async (state, delivery, extra = {}, props = {}) =>
    page.evaluate((value) => window.__setProgress(value), {
      session: {
        job: { state, delivery, operationId: "current", ...extra },
        answers: [],
      },
      ...props,
    });
  const status = page.getByRole("status", { name: "本轮批改进度" });
  await show(
    "complete",
    "returned",
    {},
    { operationId: "new", requestPending: true },
  );
  await status.getByText("正在确认批改请求", { exact: true }).waitFor();
  await status.getByText("状态详情", { exact: true }).click();
  assert.equal(
    await status.getByText("本轮反馈已保存", { exact: true }).count(),
    0,
  );
  await show("queued", "not_sent");
  await status.getByText("等待开始批改", { exact: true }).waitFor();
  await show("running", "possibly_sent");
  await status.getByText("正在等待 AI 结果", { exact: true }).waitFor();
  await show("validated", "returned", { validatedGrade: { items: [] } });
  await status.getByText("正在保存批改反馈", { exact: true }).waitFor();
  await show("unknown", "possibly_sent");
  await status.getByText("批改结果待确认", { exact: true }).waitFor();
  assert.equal(await status.getByText(/已保存的作答可以稍后回看/).count(), 0);
  await show("complete", "returned", {}, { unconfirmedInput: true });
  await status.getByText("还有作答待确认保存。", { exact: true }).waitFor();
  assert.equal(await status.getByText(/作答与反馈已确认保存/).count(), 0);
  await show("complete", "returned");
  await status
    .getByText("作答与反馈已确认保存，可从练习记录回看。", {
      exact: true,
    })
    .waitFor();
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  assert.deepEqual(
    requests.filter((url) => url.startsWith("/api/")),
    [],
  );
  assert.deepEqual(external, []);
});
