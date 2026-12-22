// Isolated Chromium: prepare-leave reconciliation and submit-button pending.
// Synthetic 415 only; no Worker, D1, production files, or model calls.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
const app = path.resolve(import.meta.dirname, "../.."),
  require = createRequire(app + "/package.json"),
  { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  ),
  { chromium } = require("playwright"),
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "prepare-retry-"));
let server, browser;
try {
  await build({
    stdin: {
      contents: `import{createRoot}from'react-dom/client';import{useState}from'react';import{BackgroundIntakeUploadProvider,useBackgroundIntakeUploads}from'./hooks/use-background-intake-uploads';import{IntakePanel}from'./app/intake/IntakePanel';import{BackgroundUploadList}from'./app/intake/BackgroundUploadList';import{PracticeUploadCard}from'./components/practice-upload-card';const owner='11111111-1111-4111-8111-111111111111',course='22222222-2222-4222-8222-222222222222',principal={kind:'account',accountId:owner,dataOwner:owner,username:'Synthetic',role:'user',capabilities:['own:uploads:write','own:intake:confirm'],grantRevision:'one'};window.prepareGate=new Promise((resolve)=>{window.releasePrepare=resolve});function Shell(){const[scope,setScope]=useState(0);window.remountBackground=()=>setScope((n)=>n+1);return <BackgroundIntakeUploadProvider key={scope} accountId={owner} csrfToken='synthetic'><Probe/></BackgroundIntakeUploadProvider>}function Probe(){const b=useBackgroundIntakeUploads();window.background=b;return <><PracticeUploadCard floating canUpload><IntakePanel queueUploads principal={principal} csrfToken='synthetic' exactCourses={[{courseId:course,academicYear:'2026-2027',term:'semester_1',name:'Synthetic',code:'SYN',aliases:[]}]} onQueued={()=>{window.queueLeaves++;}}/></PracticeUploadCard><BackgroundUploadList onOpen={()=>{}}/></>}createRoot(document.getElementById('root')).render(<Shell/>);`,
      resolveDir: app,
      loader: "tsx",
    },
    outfile: dir + "/harness.js",
    bundle: true,
    platform: "browser",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [
      {
        name: "hold-pdf-prepare",
        setup(builder) {
          builder.onResolve({ filter: /pdf-upload$/ }, () => ({
            path: "pdf-upload",
            namespace: "hold-prepare",
          }));
          builder.onLoad({ filter: /.*/, namespace: "hold-prepare" }, () => ({
            contents:
              "export async function preparePdfUploadOrOriginal(){if(globalThis.prepareGate)await globalThis.prepareGate;return {images:[],originalOnly:true}} export async function preparePdfUploadBatch(){return []}",
            loader: "js",
          }));
        },
      },
    ],
  });
  let posts = 0,
    releaseUpload;
  const uploadResponse = new Promise((resolve) => {
    releaseUpload = resolve;
  });
  server = http.createServer(async (req, res) => {
    const u = new URL(req.url, "http://fixture");
    if (u.pathname === "/harness.js" || u.pathname === "/harness.css") {
      res.writeHead(200, {
        "Content-Type": u.pathname.endsWith(".js")
          ? "application/javascript"
          : "text/css",
      });
      return res.end(fs.readFileSync(dir + u.pathname));
    }
    if (u.pathname === "/api/local/v2/intake/upload") {
      posts++;
      await uploadResponse;
      if (res.destroyed) return;
      res.writeHead(415, { "Content-Type": "application/json" });
      return res.end(
        JSON.stringify({
          contractVersion: "unnc-stage2-v1",
          error: {
            code: "INVALID_INPUT",
            retryable: false,
            requestId: "synthetic-format-failure",
          },
        }),
      );
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(
      '<link rel="stylesheet" href="/harness.css"><div id="root"></div><script src="/harness.js"></script>',
    );
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const origin = "http://127.0.0.1:" + server.address().port;
  browser = await chromium.launch({
    executablePath: [
      "/usr/bin/chromium",
      "/usr/bin/google-chrome-stable",
      "/opt/google/chrome/chrome",
    ].find((bin) => fs.existsSync(bin)),
    headless: true,
    args: ["--no-sandbox"],
  });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin
      ? route.continue()
      : route.abort(),
  );
  await page.goto(origin);
  await page.getByRole("button", { name: "上传资料", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "上传资料", exact: true });
  const sample = {
    name: "notes.docx",
    mimeType:
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer: Buffer.from("SYNTHETIC"),
  };
  await dialog.locator("input[type=file]").setInputFiles(sample);
  const submit = dialog.getByRole("button", {
    name: "上传并加入队列",
    exact: true,
  });
  await submit.click();
  const busySubmit = dialog.getByRole("button", {
    name: "正在上传…",
    exact: true,
  });
  await busySubmit.waitFor();
  assert.equal(await busySubmit.isDisabled(), true);
  assert.equal(await busySubmit.getAttribute("aria-busy"), "true");
  assert.equal(
    await dialog
      .getByRole("button", { name: "上传并加入队列", exact: true })
      .count(),
    0,
  );
  assert.match(
    await dialog.getByText(/刷新或关闭标签会中断准备/).innerText(),
    /重新选择原文件/,
  );
  await dialog
    .getByRole("button", { name: "进入处理队列页面", exact: true })
    .click();
  assert.match(
    await dialog.locator(".intake-upload-status").innerText(),
    /正在准备|正在上传/,
  );
  const nextUpload = async () => {
    const before = posts;
    await dialog
      .getByRole("button", { name: "继续上传资料", exact: true })
      .click();
    await submit.waitFor();
    assert.equal(await submit.isDisabled(), true);
    assert.equal(await dialog.locator("input[type=file]").inputValue(), "");
    assert.doesNotMatch(await dialog.innerText(), /notes\.docx/);
    assert.match(await dialog.innerText(), /Synthetic/);
    assert.equal(posts, before);
  };
  await nextUpload();
  assert.equal(await page.evaluate(() => window.background.entries.length), 1);
  await page.evaluate(() => window.remountBackground());
  await page.getByText(/尚未发送|重新选择原文件继续/).waitFor();
  assert.equal(await page.getByText(/上次上传结果仍未确认/).count(), 0);
  await page
    .locator(".background-upload-reselect input[type=file]")
    .setInputFiles(sample);
  await page.getByText("正在准备文件…", { exact: true }).waitFor();
  await page.evaluate(() => {
    window.prepareGate = null;
    window.releasePrepare?.();
  });
  releaseUpload();
  await page.getByText(/格式未被接收|格式未被接受/).waitFor();
  assert.equal(await page.getByText(/上次上传结果仍未确认/).count(), 0);
  assert.ok(posts >= 1);
  // The completed handoff view must also start with an empty selection.
  await page.getByRole("button", { name: "上传资料", exact: true }).click();
  await dialog.locator("input[type=file]").setInputFiles(sample);
  await submit.click();
  await dialog.getByRole("heading", { name: "上传需要处理" }).waitFor();
  await nextUpload();
  assert.deepEqual(errors, []);
  console.log(
    "PASS prepare-leave keeps unsent records retryable; submit shows pending; retry names the 415",
  );
} finally {
  await browser?.close();
  server?.closeAllConnections();
  if (server) await new Promise((r) => server.close(r));
  fs.rmSync(dir, { recursive: true, force: true });
}
