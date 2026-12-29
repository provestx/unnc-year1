// Actual persistent upload card plus background list; a gated synthetic 415 tests immediate feedback.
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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "removed-upload-"));
let server, browser;
try {
  await build({
    stdin: {
      contents: `import{createRoot}from'react-dom/client';import{BackgroundIntakeUploadProvider,useBackgroundIntakeUploads}from'./hooks/use-background-intake-uploads';import{IntakePanel}from'./app/intake/IntakePanel';import{BackgroundUploadList}from'./app/intake/BackgroundUploadList';import{PracticeUploadCard}from'./components/practice-upload-card';const owner='11111111-1111-4111-8111-111111111111',course='22222222-2222-4222-8222-222222222222',principal={kind:'account',accountId:owner,dataOwner:owner,username:'Synthetic',role:'user',capabilities:['own:uploads:write','own:intake:confirm'],grantRevision:'one'};window.queueTargets=[];function Probe(){const b=useBackgroundIntakeUploads();window.background=b;return <><PracticeUploadCard floating canUpload><IntakePanel queueUploads principal={principal} csrfToken='synthetic' exactCourses={[{courseId:course,academicYear:'2026-2027',term:'semester_1',name:'Synthetic',code:'SYN',aliases:[]}]} onQueued={id=>window.queueTargets.push(id)}/></PracticeUploadCard><BackgroundUploadList onOpen={()=>{}}/></>}createRoot(document.getElementById('root')).render(<BackgroundIntakeUploadProvider accountId={owner} csrfToken='synthetic'><Probe/></BackgroundIntakeUploadProvider>);`,
      resolveDir: app,
      loader: "tsx",
    },
    outfile: dir + "/harness.js",
    bundle: true,
    platform: "browser",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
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
    executablePath: "/usr/bin/chromium",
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
  await dialog.locator("input[type=file]").setInputFiles({
    name: "bad.docx",
    mimeType:
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer: Buffer.from("SYNTHETIC"),
  });
  await dialog
    .getByRole("button", { name: "直接保存到课程", exact: true })
    .click();
  // The request is still gated: feedback and unrelated actions cannot wait for it.
  await dialog
    .getByRole("heading", { name: "正在上传", exact: true })
    .waitFor();
  await dialog
    .getByRole("status")
    .filter({ hasText: /正在准备文件|正在上传/ })
    .waitFor();
  assert.equal(
    await dialog
      .getByRole("button", { name: "继续上传资料", exact: true })
      .isEnabled(),
    true,
  );
  assert.equal(
    await dialog
      .getByRole("button", { name: "进入处理队列页面", exact: true })
      .isEnabled(),
    true,
  );
  assert.equal(await dialog.getByText(/已保存到课程|100%/).count(), 0);
  releaseUpload();
  await dialog
    .getByRole("heading", { name: "上传需要处理", exact: true })
    .waitFor();
  const local = await page.evaluate(() => window.background.entries[0].localId);
  await dialog
    .getByRole("button", { name: "关闭上传卡片", exact: true })
    .click();
  await page.getByRole("button", { name: "移除本地记录", exact: true }).click();
  await page.getByRole("button", { name: "上传资料", exact: true }).click();
  await dialog
    .getByRole("heading", { name: "本地上传记录已移除", exact: true })
    .waitFor();
  assert.equal(
    await page.evaluate((id) => !window.background.get(id), local),
    true,
  );
  assert.equal(
    await dialog
      .getByRole("button", { name: "进入处理队列页面", exact: true })
      .count(),
    0,
  );
  assert.equal(
    await dialog.getByText("正在准备上传。", { exact: true }).count(),
    0,
  );
  await dialog
    .getByRole("button", { name: "继续上传资料", exact: true })
    .click();
  await dialog.locator("input[type=file]").waitFor();
  assert.equal(posts, 1);
  assert.deepEqual(await page.evaluate(() => window.queueTargets), []);
  assert.deepEqual(errors, []);
  console.log(
    "PASS upload has immediate feedback and usable actions while pending; removed local record has no fake loading or dead target",
  );
} finally {
  await browser?.close();
  server?.closeAllConnections();
  if (server) await new Promise((r) => server.close(r));
  fs.rmSync(dir, { recursive: true, force: true });
}
