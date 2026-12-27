import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import { browserCmaps } from "./pdf-cmaps.mjs";

const app = path.resolve(import.meta.dirname, "../..");
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");

test("foreground large upload enters the existing queue and requires review", async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "foreground-large-"));
  let server, browser;
  try {
    await build({
      stdin: {
        contents: `import {createRoot} from 'react-dom/client';
import {IntakePanel} from './app/intake/IntakePanel.tsx';
window.__starts=[]; window.__ordinary=0;
const principal={kind:'account',accountId:'11111111-1111-4111-8111-111111111111',dataOwner:'11111111-1111-4111-8111-111111111111',username:'test',role:'user',capabilities:['own:uploads:write','own:intake:confirm'],grantRevision:'test'};
const course={courseId:'22222222-2222-4222-8222-222222222222',name:'Synthetic course',academicYear:'2026-2027',term:'semester_1',aliases:[]};
createRoot(document.getElementById('root')).render(<IntakePanel principal={principal} exactCourses={[course]} csrfToken='test' client={{upload:async()=>{window.__ordinary++; throw Error('unexpected ordinary upload')}}}/>);`,
        resolveDir: app,
        loader: "tsx",
      },
      outfile: path.join(temp, "bundle.js"),
      bundle: true,
      platform: "browser",
      format: "iife",
      jsx: "automatic",
      define: { "process.env.NODE_ENV": '"production"' },
      plugins: [
        browserCmaps,
        {
          name: "background-stub",
          setup(builder) {
            builder.onResolve(
              { filter: /use-background-intake-uploads$/ },
              () => ({ path: "background", namespace: "synthetic" }),
            );
            builder.onLoad({ filter: /.*/, namespace: "synthetic" }, () => ({
              contents: `export function useBackgroundIntakeUploads(){return {available:true, entries:[], confirmations:[], get:()=>undefined, start:(input)=>{window.__starts.push({size:input.file.size, courseId:input.courseId, generateExercises:input.generateExercises, reviewBeforeArchive:input.reviewBeforeArchive});return 'synthetic-local';}}}`,
              loader: "js",
            }));
          },
        },
      ],
    });
    server = http.createServer((req, res) => {
      if (req.url === "/bundle.js") {
        res.setHeader("content-type", "text/javascript");
        res.end(fs.readFileSync(path.join(temp, "bundle.js")));
        return;
      }
      if (req.url === "/bundle.css") {
        res.setHeader("content-type", "text/css");
        res.end(fs.readFileSync(path.join(temp, "bundle.css")));
        return;
      }
      res.end(
        '<!doctype html><div id="root"></div><script src="/bundle.js"></script>',
      );
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    browser = await chromium.launch({
      executablePath:
        process.env.CHROMIUM_EXECUTABLE ||
        process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
        "/usr/bin/chromium",
      headless: true,
      args: ["--no-sandbox"],
    });
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.locator("input[type=file]").setInputFiles({
      name: "synthetic.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.alloc(20 * 1024 * 1024 + 1),
    });
    await page.getByRole("button", { name: "上传并读取", exact: true }).click();
    await page.waitForFunction(() => window.__starts.length === 1);
    assert.deepEqual(await page.evaluate(() => window.__starts[0]), {
      size: 20 * 1024 * 1024 + 1,
      courseId: "22222222-2222-4222-8222-222222222222",
      generateExercises: true,
      reviewBeforeArchive: true,
    });
    assert.equal(await page.evaluate(() => window.__ordinary), 0);
  } finally {
    await browser?.close();
    if (server) await new Promise((resolve) => server.close(resolve));
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
