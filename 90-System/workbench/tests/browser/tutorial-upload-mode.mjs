// Isolated React upload form: synthetic identities, local failures, no model calls.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { chromium } from "playwright";
import { pdfjsCmapsPlugin } from "../../build/pdfjs-cmaps-plugin.mjs";
import { screenshotPng } from "../fixtures/stage2-dataset.mjs";

const app = path.resolve(import.meta.dirname, "../..");
const require = createRequire(app + "/package.json");
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "tutorial-upload-"));
const browser = await chromium.launch({
  executablePath: "/usr/bin/chromium",
  args: ["--no-sandbox"],
});
const server = http.createServer((request, response) => {
  if (request.url === "/entry.js" || request.url === "/entry.css") {
    response.setHeader(
      "Content-Type",
      request.url.endsWith(".js") ? "text/javascript" : "text/css",
    );
    response.end(fs.readFileSync(temp + request.url));
  } else
    response.end(
      '<!doctype html><html><head><link rel="stylesheet" href="/entry.css"></head><body><div id="root"></div><script src="/entry.js"></script></body></html>',
    );
});
const results = [];
try {
  await build({
    stdin: {
      contents: `import {useState} from 'react';import{createRoot}from'react-dom/client';import{IntakePanel}from'./app/intake/IntakePanel';import{IntakeClientError}from'./lib/intake/client';import{BackgroundIntakeUploadProvider}from'./hooks/use-background-intake-uploads';
const account='11111111-1111-4111-8111-111111111111',course='22222222-2222-4222-8222-222222222222';window.calls=[];const client={upload:async input=>{window.calls.push({operationId:input.operationId,generateExercises:input.autoProcess.generateExercises});throw new IntakeClientError('UNAVAILABLE')}};
function App(){const[tutorial,setTutorial]=useState(false);window.setTutorial=setTutorial;const form=<IntakePanel tutorialMode={tutorial} queueUploads uploadKind={location.search.includes('schedule')?'schedule':'material'} client={client} principal={{kind:'account',accountId:account,dataOwner:account,username:'provest',role:'user',capabilities:['own:uploads:write','own:intake:confirm'],grantRevision:'one'}} csrfToken='synthetic-only' exactCourses={[{courseId:course,name:'Synthetic course',code:'SYN',academicYear:'2026-2027',term:'semester_1',aliases:[]}]}/>;return location.search.includes('background')?<BackgroundIntakeUploadProvider accountId={account} csrfToken='synthetic-only'>{form}</BackgroundIntakeUploadProvider>:form}createRoot(document.getElementById('root')).render(<App/>);`,
      resolveDir: app,
      loader: "tsx",
    },
    outfile: temp + "/entry.js",
    bundle: true,
    platform: "browser",
    format: "iife",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [
      {
        name: "pdfjs-cmaps",
        setup(build) {
          const plugin = pdfjsCmapsPlugin();
          build.onResolve({ filter: /pdfjs-cmaps$/ }, () => ({
            path: "pdfjs-cmaps",
            namespace: "cmaps",
          }));
          build.onLoad({ filter: /.*/, namespace: "cmaps" }, () => ({
            contents: plugin.load(plugin.resolveId("./pdfjs-cmaps")),
          }));
        },
      },
    ],
    nodePaths: [app + "/node_modules"],
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  for (const mode of ["foreground", "background", "pending", "schedule"]) {
    const context = await browser.newContext();
    const page = await context.newPage();
    const errors = [],
      wire = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await context.route("**/*", async (route) => {
      const request = route.request();
      assert.equal(new URL(request.url()).origin, origin);
      if (!request.url().endsWith("/api/local/v2/intake/upload"))
        return route.continue();
      const form = await new Response(request.postDataBuffer(), {
        headers: request.headers(),
      }).formData();
      wire.push(form.get("generateExercises"));
      return route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          contractVersion: "unnc-stage2-v1",
          error: {
            code: "UNAVAILABLE",
            retryable: true,
            requestId: crypto.randomUUID(),
          },
        }),
      });
    });
    await page.goto(origin + "/?" + mode);
    await page.locator("input[type=file]").waitFor();
    const choice = page.getByRole("checkbox", {
      name: /识别扫描页文字与整理资料/,
    });
    const toggle = async (value) => {
      await page.evaluate((next) => window.setTutorial(next), value);
      await page.waitForTimeout(30);
    };
    if (mode !== "schedule") {
      assert.equal(await choice.isChecked(), false);
      assert.ok(
        await page
          .getByRole("button", { name: "直接保存到课程", exact: true })
          .isVisible(),
      );
      await toggle(true);
      assert.equal(
        await choice.isChecked(),
        true,
        "untouched tutorial default",
      );
      assert.equal(await choice.isDisabled(), false);
      await toggle(false);
      await choice.check();
      assert.ok(
        await page
          .getByRole("button", { name: "上传并识别", exact: true })
          .isVisible(),
      );
      await toggle(true);
      assert.equal(await choice.isChecked(), true);
      assert.equal(await choice.isDisabled(), false);
      await toggle(false);
      assert.equal(await choice.isChecked(), true);
      assert.equal(await choice.isDisabled(), false);
      await choice.uncheck();
      await toggle(true);
      assert.equal(
        await choice.isChecked(),
        false,
        "late tutorial cannot override explicit opt-out",
      );
      assert.equal(await choice.isDisabled(), false);
      await toggle(false);
      assert.equal(await choice.isChecked(), false);
    } else assert.equal(await choice.count(), 0);
    assert.deepEqual(await page.evaluate(() => window.calls), []);
    assert.deepEqual(wire, []);
    await toggle(true);
    if (mode === "background" || mode === "foreground") await choice.check();
    if (mode === "pending") assert.equal(await choice.isChecked(), false);
    await page.locator("input[type=file]").setInputFiles({
      name: "synthetic.png",
      mimeType: "image/png",
      buffer: Buffer.from(screenshotPng()),
    });
    await page
      .getByRole("button", {
        name:
          mode === "schedule"
            ? "上传并加入队列"
            : mode === "pending"
              ? "直接保存到课程"
              : "上传并识别",
        exact: true,
      })
      .click();
    if (mode === "background") {
      await page.waitForFunction(
        () =>
          document.querySelector(".intake-upload-started h3")?.textContent ===
          "上传需要处理",
      );
      assert.deepEqual(wire, ["true"]);
      await toggle(false);
      assert.deepEqual(wire, ["true"]);
    } else {
      await page
        .getByRole("button", { name: "重试同一次上传", exact: true })
        .waitFor();
      const calls = await page.evaluate(() => window.calls);
      assert.equal(
        calls[0].generateExercises,
        mode !== "pending" && mode !== "schedule",
      );
      if (mode === "pending") {
        await toggle(true);
        assert.equal(
          await choice.isChecked(),
          false,
          "uncertain existing request retains its original settings",
        );
      } else await toggle(false);
      assert.equal(
        (await page.evaluate(() => window.calls)).length,
        1,
        "mode changes never send work",
      );
      await page
        .getByRole("button", { name: "重试同一次上传", exact: true })
        .click();
      await page.waitForFunction(() => window.calls.length === 2);
      const retried = await page.evaluate(() => window.calls);
      assert.deepEqual(
        retried[1],
        retried[0],
        "retry keeps the same operation and exercise setting",
      );
    }
    assert.deepEqual(errors, []);
    results.push({ mode, passed: true });
    await context.close();
  }
  console.log(JSON.stringify({ results }));
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(temp, { recursive: true, force: true });
}
