import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
// Focused React/Chromium interactions; all course and upload results are synthetic.
const app = path.resolve(import.meta.dirname, "../..");
const require = createRequire(app + "/package.json");
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");
const phase = process.env.UI_INTAKE_PHASE || "after";
assert.ok(["before", "after"].includes(phase));
const dir = path.resolve(
  process.env.UI_INTAKE_EVIDENCE_DIR ||
    path.join(os.tmpdir(), "unnc-ui-intake-journey"),
);
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(
  dir + "/harness.tsx",
  `import {createRoot} from 'react-dom/client';
import {IntakePanel} from '${app}/app/intake/IntakePanel.tsx';
import {CourseCreator} from '${app}/app/intake/CourseCreator.tsx';
import {IntakeClientError} from '${app}/lib/intake/client.ts';
const principal={kind:'account',accountId:'11111111-1111-4111-8111-111111111111',dataOwner:'11111111-1111-4111-8111-111111111111',username:'synthetic_ui',role:'user',capabilities:['own:uploads:write','own:intake:confirm'],grantRevision:'test'};
const course={courseId:'22222222-2222-4222-8222-222222222222',name:'Synthetic Economics',code:'ECON',academicYear:'2026-2027',term:'semester_1',aliases:[]};
window.__uploads=[];window.__created=[];window.__queued=[];
const client={upload:async(input)=>{window.__uploads.push(input.operationId);await new Promise(resolve=>{window.__release=resolve});if(window.__uploads.length===1) throw new IntakeClientError('NETWORK_ERROR',true);return {intakeId:'33333333-3333-4333-8333-333333333333'}}};
createRoot(document.getElementById('root')).render(location.pathname==='/course'?<CourseCreator accountId={principal.accountId} csrfToken='test' onCreated={course=>window.__created.push(course)}/>:<IntakePanel principal={principal} exactCourses={[course]} csrfToken='test' queueUploads client={client} onQueued={id=>window.__queued.push(id)}/>);
`,
);
await build({
  entryPoints: [dir + "/harness.tsx"],
  outfile: dir + "/harness.js",
  bundle: true,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  nodePaths: [app + "/node_modules"],
  define: { "process.env.NODE_ENV": '"production"' },
});
const creates = [];
const server = http.createServer(async (req, res) => {
  if (req.url.startsWith("/harness.")) {
    res.setHeader(
      "Content-Type",
      req.url.endsWith(".css") ? "text/css" : "text/javascript",
    );
    res.end(fs.readFileSync(dir + req.url));
    return;
  }
  if (req.url === "/api/local/v2/courses") {
    let body = "";
    for await (const chunk of req) body += chunk;
    const data = JSON.parse(body);
    creates.push(data);
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        contractVersion: "unnc-stage2-v1",
        course: {
          courseId: "22222222-2222-4222-8222-222222222222",
          name: data.name,
          code: data.code.toUpperCase(),
          academicYear: data.academicYear,
          term: data.term,
          aliases: [],
        },
      }),
    );
    return;
  }
  res.setHeader("Content-Type", "text/html;charset=utf-8");
  res.end(
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/harness.css"><style>body{margin:0;padding:12px;font-family:system-ui;background:#f6f7fa;color:#182235}*{box-sizing:border-box}</style><div id="root"></div><script src="/harness.js"></script>',
  );
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = "http://127.0.0.1:" + server.address().port;
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
const results = [];
try {
  for (const width of [375, 390, 1280]) {
    const context = await browser.newContext({
      viewport: { width, height: 844 },
    });
    await context.route("**/*", (route) =>
      new URL(route.request().url()).origin === origin
        ? route.continue()
        : route.abort(),
    );
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(origin + "/course");
    await page
      .getByLabel("课程名称", { exact: true })
      .fill("Synthetic keyboard course");
    await page.keyboard.press("Enter");
    if (phase === "after")
      await page.waitForFunction(() => window.__created.length === 1);
    else await page.waitForTimeout(150);
    const enterCreated = await page.evaluate(() => window.__created.length);
    await page.screenshot({
      path: dir + "/" + phase + "-course-" + width + ".png",
      fullPage: true,
    });
    const font = await page
      .getByLabel("课程名称", { exact: true })
      .evaluate((el) => getComputedStyle(el).fontSize);
    if (phase === "after") assert.equal(enterCreated, 1);
    await page.goto(origin + "/upload");
    await page.locator("input[type=file]").setInputFiles({
      name: "synthetic-economics-week3.png",
      mimeType: "image/png",
      buffer: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64",
      ),
    });
    await page
      .getByLabel("课程", { exact: true })
      .selectOption("22222222-2222-4222-8222-222222222222");
    await page
      .getByRole("button", { name: /^(直接保存到课程|上传并识别|上传并加入队列)$/, exact: true })
      .click();
    await page.waitForFunction(() => window.__uploads.length === 1);
    assert.equal(await page.locator("button[form]").isDisabled(), true);
    assert.equal(await page.evaluate(() => window.__queued.length), 0);
    const uploading = await page.locator("button[form]").innerText();
    await page.screenshot({
      path: dir + "/" + phase + "-uploading-" + width + ".png",
      fullPage: true,
    });
    if (phase === "after") assert.equal(uploading, "正在上传…");
    await page.evaluate(() => window.__release());
    await page
      .getByRole("button", { name: "重试同一次上传", exact: true })
      .waitFor();
    await page.screenshot({
      path: dir + "/" + phase + "-retry-" + width + ".png",
      fullPage: true,
    });
    await page
      .getByRole("button", { name: "重试同一次上传", exact: true })
      .click();
    await page.waitForFunction(() => window.__uploads.length === 2);
    await page.evaluate(() => window.__release());
    await page.waitForFunction(() => window.__queued.length === 1);
    const uploads = await page.evaluate(() => window.__uploads);
    assert.equal(uploads[0], uploads[1]);
    assert.deepEqual(errors, []);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    );
    assert.equal(overflow, false);
    results.push({
      width,
      enterCreated,
      font,
      uploading,
      retrySameOperation: true,
      overflow,
      pageErrors: errors,
    });
    await context.close();
  }
  fs.writeFileSync(
    dir + "/" + phase + ".json",
    JSON.stringify(
      {
        phase,
        sourceHead: execFileSync("git", ["rev-parse", "HEAD"], {
          cwd: app,
          encoding: "utf8",
        }).trim(),
        sourceState: execFileSync("git", ["status", "--short"], {
          cwd: app,
          encoding: "utf8",
        }),
        evidenceLevel:
          "real React/Chromium, loopback course HTTP and synthetic upload client, no real auth/D1/model claim",
        results,
      },
      null,
      2,
    ),
  );
  console.log(JSON.stringify(results));
} finally {
  await browser.close();
  await new Promise((r) => server.close(r));
}
