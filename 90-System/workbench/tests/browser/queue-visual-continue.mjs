// Real React ProcessingQueue + BackgroundIntakeUploadProvider visual continue.
// Fixture queue/progress/batch only; never upload, model, or production write.
import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";

const app = path.resolve(import.meta.dirname, "../..");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "queue-visual-continue-"));
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");
const id = {
  account: "11111111-1111-4111-8111-111111111111",
  course: "22222222-2222-4222-8222-222222222222",
  intake: "fad29163-84c4-46aa-aab3-b9a043b08f76",
  upload: "fb16a02b-1455-4299-b7a2-6676630a3502",
  revision: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
};
const filename = "thinkpython2.pdf";
const pdfBytes = Buffer.from("SYNTHETIC_PRIVATE_BYTES_NOT_PERSISTED");
const originalSha256 = createHash("sha256").update(pdfBytes).digest("hex");
const version = "unnc-stage2-v1";
const stamp = "2026-10-28T01:56:00.000Z";
const hits = [];
let stagedThrough = 8;
let reclassifyBehavior = "ok";
let progressReads = 0;
let browser, server, origin;
const status = () => ({
  contractVersion: version,
  intakeId: id.intake,
  revision: id.revision,
  state: "awaiting_confirmation",
  attempt: 0,
  receipt: null,
  draft: null,
  failure: null,
  retentionUntil: "2099-01-01T00:00:00Z",
});
const progress = () => ({
  contractVersion: version,
  intakeId: id.intake,
  revision: id.revision,
  uploadOperationId: id.upload,
  originalSha256,
  state:
    reclassifyBehavior === "unsent"
      ? "failed"
      : stagedThrough >= 9
        ? "ready"
        : "collecting",
  stagedThrough,
  parsedPages: 9,
  totalPages: 9,
  resumable: reclassifyBehavior === "unsent",
});
const pdfFile = (name = filename) => ({
  name,
  mimeType: "application/pdf",
  buffer: pdfBytes,
});
before(async () => {
  fs.writeFileSync(path.join(temp, "harness.css"), "");
  await build({
    stdin: {
      contents: `import{createRoot}from'react-dom/client';import{ProcessingQueue}from'./app/intake/ProcessingQueue';import{BackgroundIntakeUploadProvider}from'./hooks/use-background-intake-uploads';const id=${JSON.stringify(id)};const principal={kind:'account',accountId:id.account,dataOwner:id.account,username:'Synthetic',role:'user',capabilities:['own:uploads:write','own:intake:confirm'],grantRevision:'one'};createRoot(document.getElementById('root')).render(<BackgroundIntakeUploadProvider accountId={id.account} csrfToken="synthetic"><ProcessingQueue principal={principal} csrfToken="synthetic" courses={[{courseId:id.course,name:'课程244',academicYear:'2026-2027',term:'semester_1',code:'SYN',aliases:[]}]} onCourses={()=>{}} onPractice={()=>{}} onArchived={()=>{}} onProtectionChange={()=>{}} onBeforeWithdraw={async()=>true} onMaterialChange={()=>{}} targetIntakeId={id.intake}/></BackgroundIntakeUploadProvider>);`,
      loader: "tsx",
      resolveDir: app,
    },
    outfile: path.join(temp, "harness.js"),
    bundle: true,
    platform: "browser",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [
      {
        name: "synthetic-pdf-upload",
        setup(builder) {
          builder.onResolve({ filter: /pdf-upload$/ }, () => ({
            path: "pdf-upload",
            namespace: "synthetic-pdf",
          }));
          builder.onLoad({ filter: /.*/, namespace: "synthetic-pdf" }, () => ({
            contents:
              "export async function preparePdfUploadOrOriginal(){return {images:[],originalOnly:false}}export async function preparePdfUploadBatch(_file,first){return [new File([new Uint8Array([1])],'page-'+first+'.png',{type:'image/png'})]}",
            loader: "js",
          }));
        },
      },
    ],
  });
  server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture");
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    hits.push({ method: req.method, path: url.pathname });
    const json = (value, statusCode = 200) => {
      res.writeHead(statusCode, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (url.pathname.endsWith("/intake/queue"))
      return json({
        contractVersion: version,
        items: [
          {
            intakeId: id.intake,
            filename,
            courseId: id.course,
            courseName: "课程244",
            uploadedAt: stamp,
            updatedAt: stamp,
            generateExercises: true,
            state: ["unsent", "invalid"].includes(reclassifyBehavior)
              ? "failed"
              : "processing",
            errorCode:
              reclassifyBehavior === "unsent"
                ? "UNAVAILABLE"
                : reclassifyBehavior === "invalid"
                  ? "UNSAFE_OUTPUT"
                  : null,
            ...(reclassifyBehavior === "unsent"
              ? { failureDiagnostic: "model_not_sent" }
              : {}),
            stage: ["recognizing", "unsent", "invalid"].includes(
              reclassifyBehavior,
            )
              ? "recognize"
              : "parse",
            ...(["recognizing", "unsent", "invalid"].includes(
              reclassifyBehavior,
            )
              ? {
                  recognitionProgress: {
                    kind: "visual",
                    completed: 12,
                    total: 52,
                  },
                  parseProgress: { parsedPages: 104, totalPages: 104 },
                }
              : {}),
            materialVersionId: null,
            reviewRequired: true,
            ...(reclassifyBehavior === "rendering"
              ? {
                  parseProgress: { parsedPages: 104, totalPages: 104 },
                  visualProgress: { preparedPages: 38, totalPages: 104 },
                }
              : ["recognizing", "unsent", "invalid"].includes(
                    reclassifyBehavior,
                  )
                ? { visualProgress: { preparedPages: 104, totalPages: 104 } }
                : { visualProgress: { preparedPages: 8, totalPages: 9 } }),
          },
        ],
        nextCursor: null,
      });
    if (url.pathname.endsWith("/intake/visual-progress")) {
      progressReads += 1;
      if (reclassifyBehavior === "cancelled" && progressReads > 2) {
        res.writeHead(404, { "Content-Type": "application/json" });
        return res.end(
          JSON.stringify({
            contractVersion: version,
            error: {
              code: "NOT_FOUND",
              retryable: false,
              requestId: "cancel-progress",
            },
          }),
        );
      }
      return json(progress());
    }
    if (url.pathname.endsWith("/intake/visual-reclassify")) {
      if (reclassifyBehavior === "unknown") {
        res.writeHead(503);
        return res.end("{}");
      }
      const payload = JSON.parse(body.toString("utf8") || "{}");
      hits[hits.length - 1].originalSha256 = payload.originalSha256;
      if (payload.originalSha256 !== originalSha256) {
        res.writeHead(403, { "Content-Type": "application/json" });
        return res.end(
          JSON.stringify({ error: { code: "SOURCE_UNAVAILABLE" } }),
        );
      }
      if (reclassifyBehavior === "scan") {
        res.writeHead(409, { "Content-Type": "application/json" });
        return res.end(
          JSON.stringify({
            contractVersion: version,
            error: {
              code: "REVISION_CONFLICT",
              retryable: false,
              requestId: "scan-409",
            },
          }),
        );
      }
      if (reclassifyBehavior === "stale") {
        res.writeHead(409, { "Content-Type": "application/json" });
        return res.end(
          JSON.stringify({
            contractVersion: version,
            error: {
              code: "REVISION_CONFLICT",
              retryable: false,
              requestId: "stale-409",
              reason: "state-changed",
            },
          }),
        );
      }
      if (reclassifyBehavior === "cancelled") {
        res.writeHead(409, { "Content-Type": "application/json" });
        return res.end(
          JSON.stringify({
            contractVersion: version,
            error: {
              code: "REVISION_CONFLICT",
              retryable: false,
              requestId: "cancel-409",
            },
          }),
        );
      }
      stagedThrough = 9;
      return json(status());
    }
    if (url.pathname.endsWith("/intake/visual-batch")) {
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers))
        if (value)
          headers.set(key, Array.isArray(value) ? value.join(",") : value);
      const form = await new Request(origin + url.pathname, {
        method: "POST",
        headers,
        body,
      }).formData();
      hits[hits.length - 1].firstPage = String(form.get("firstPage"));
      stagedThrough = 9;
      return json(status());
    }
    if (url.pathname === "/harness.js" || url.pathname === "/harness.css") {
      res.writeHead(200, {
        "Content-Type": url.pathname.endsWith(".js")
          ? "application/javascript"
          : "text/css",
      });
      return res.end(fs.readFileSync(temp + url.pathname));
    }
    if (url.pathname.startsWith("/api/")) {
      res.writeHead(404);
      return res.end("{}");
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(
      '<link rel="stylesheet" href="/harness.css"><div id="root"></div><script src="/harness.js"></script>',
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = "http://127.0.0.1:" + server.address().port;
  browser = await chromium.launch({
    executablePath:
      process.env.CHROMIUM_PATH ??
      process.env.CHROMIUM_EXECUTABLE ??
      "/usr/bin/chromium",
    headless: true,
    args: ["--no-sandbox"],
  });
});
after(async () => {
  await browser?.close();
  server?.closeAllConnections();
  if (server) await new Promise((resolve) => server.close(resolve));
  fs.rmSync(temp, { recursive: true, force: true });
});
async function openQueue(behavior = "ok") {
  stagedThrough = 8;
  reclassifyBehavior = behavior;
  progressReads = 0;
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin
      ? route.continue()
      : route.abort(),
  );
  let start = hits.length;
  await page.goto(origin);
  const row = page.locator(`[data-guide-intake="${id.intake}"]`);
  await row.waitFor();
  if (!["invalid", "unsent", "recognizing", "rendering"].includes(behavior)) {
    await row
      .locator('input[type="file"]')
      .first()
      .waitFor({ state: "attached" });
    const preflight = apiHits(hits.slice(start)).filter((hit) =>
      hit.path.endsWith("/intake/visual-progress"),
    );
    assert.deepEqual(
      preflight.map((hit) => hit.method),
      ["GET"],
    );
    assert.ok(apiHits(hits.slice(start)).every((hit) => hit.method === "GET"));
    start = hits.length;
  }
  return {
    context,
    page,
    errors,
    row,
    since() {
      return hits.slice(start);
    },
  };
}
function apiHits(list) {
  return list.filter((hit) => hit.path.startsWith("/api/"));
}

test("a rejected visual result does not prompt for another upload or model retry", async () => {
  const v = await openQueue("invalid");
  try {
    assert.match(await v.row.innerText(), /模型返回的内容未通过检查/);
    assert.doesNotMatch(
      await v.row.innerText(),
      /继续读取|重新处理|只重做失败|继续处理剩余扫描页/,
    );
  } finally {
    await v.context.close();
  }
});

test("an unsent scan offers only the checked continuation, never a parse restart", async () => {
  const v = await openQueue("unsent");
  try {
    await v.row.getByRole("button", { name: "继续处理剩余扫描页" }).waitFor();
    assert.match(await v.row.innerText(), /已识别 12\/52 批/);
    assert.doesNotMatch(
      await v.row.innerText(),
      /继续读取|重新处理|只重做失败/,
    );
    assert.equal(
      apiHits(v.since()).some((hit) => hit.path.includes("failed-text-batch")),
      false,
    );
  } finally {
    await v.context.close();
  }
});

test("a ready scan shows committed recognition batches after reopening", async () => {
  const v = await openQueue("recognizing");
  try {
    assert.equal(
      await v.row.getByRole("progressbar").getAttribute("value"),
      "23",
    );
    assert.match(await v.row.innerText(), /已识别 12\/52 批/);
    assert.doesNotMatch(
      await v.row.innerText(),
      /正在保存页面图像|重选同一原件/,
    );
  } finally {
    await v.context.close();
  }
});

test("finished text does not mask ongoing scan preparation", async () => {
  const v = await openQueue("rendering");
  try {
    const bar = v.row.getByRole("progressbar");
    assert.equal(await bar.getAttribute("value"), "37");
    assert.match(await bar.getAttribute("aria-label"), /扫描页.*37%/);
    assert.match(await v.row.innerText(), /扫描页 38\/104/);
    assert.match(await v.row.innerText(), /原件已保存/);
    assert.doesNotMatch(
      await v.row.innerText(),
      /正在保存页面图像|重选同一原件/,
    );
    assert.equal(await v.row.locator('input[type="file"]').count(), 0);
  } finally {
    await v.context.close();
  }
});

test("matching original continues from page 9 with GET progress and zero upload", async () => {
  const v = await openQueue("scan");
  assert.equal(await v.row.locator('input[type="file"]').count(), 1);
  try {
    const input = v.row.locator('input[type="file"]').first();
    await input.waitFor({ state: "attached" });
    const batch = v.page.waitForResponse((response) =>
      response.url().includes("/intake/visual-batch"),
    );
    await input.setInputFiles(pdfFile());
    await batch;
    await v.page
      .getByRole("status")
      .filter({ hasText: "已核对原件，正在从第 9 页继续。" })
      .waitFor();
    const api = apiHits(v.since());
    assert.equal(
      api.filter((hit) => hit.path.endsWith("/intake/upload")).length,
      0,
    );
    assert.ok(
      api.some(
        (hit) =>
          hit.method === "GET" && hit.path.endsWith("/intake/visual-progress"),
      ),
    );
    const batches = api.filter((hit) =>
      hit.path.endsWith("/intake/visual-batch"),
    );
    assert.equal(batches.length, 1);
    assert.equal(batches[0].method, "POST");
    assert.equal(batches[0].firstPage, "9");
    assert.deepEqual(v.errors, []);
  } finally {
    await v.context.close();
  }
});

test("cancelling the file chooser sends no visual or upload request", async () => {
  const v = await openQueue();
  try {
    const chooser = v.page.waitForEvent("filechooser");
    await v.row
      .locator("label.background-upload-reselect")
      .filter({ hasText: "选择原文件" })
      .click();
    await (await chooser).setFiles([]);
    await v.page.waitForTimeout(400);
    assert.equal(await v.page.getByRole("alert").count(), 0);
    const api = apiHits(v.since()).filter(
      (hit) =>
        hit.path.endsWith("/intake/visual-progress") ||
        hit.path.endsWith("/intake/visual-batch") ||
        hit.path.endsWith("/intake/upload"),
    );
    assert.deepEqual(api, []);
    assert.deepEqual(v.errors, []);
  } finally {
    await v.context.close();
  }
});

test("mismatched filename shows the visible error, no pageerror, and zero continue requests", async () => {
  const v = await openQueue();
  try {
    await v.row
      .locator('input[type="file"]')
      .first()
      .setInputFiles(pdfFile("other.pdf"));
    await v.row
      .getByRole("alert")
      .filter({
        hasText: "请选择内容与「thinkpython2.pdf」一致的原文件。不会新建上传。",
      })
      .waitFor();
    const api = apiHits(v.since()).filter(
      (hit) =>
        hit.path.endsWith("/intake/visual-progress") ||
        hit.path.endsWith("/intake/visual-batch") ||
        hit.path.endsWith("/intake/upload"),
    );
    assert.deepEqual(api, []);
    assert.equal(
      v.errors.some((message) => /INVALID_INPUT|mismatch/i.test(message)),
      false,
    );
    assert.deepEqual(v.errors, []);
  } finally {
    await v.context.close();
  }
});

test("matching original reclassify posts no upload and no visual-batch", async () => {
  const v = await openQueue();
  try {
    const input = v.row.locator("input[type=file]");
    const done = v.page.waitForResponse((response) =>
      response.url().includes("/intake/visual-reclassify"),
    );
    await input.setInputFiles(pdfFile());
    await done;
    await v.page
      .getByRole("status")
      .filter({ hasText: "已核对原件，正在继续读取文字。" })
      .waitFor();
    const api = apiHits(v.since());
    assert.equal(
      api.filter((hit) => hit.path.endsWith("/intake/upload")).length,
      0,
    );
    assert.equal(
      api.filter((hit) => hit.path.endsWith("/intake/visual-batch")).length,
      0,
    );
    const posts = api.filter((hit) =>
      hit.path.endsWith("/intake/visual-reclassify"),
    );
    assert.equal(posts.length, 1);
    assert.equal(posts[0].method, "POST");
    assert.equal(posts[0].originalSha256, originalSha256);
    assert.deepEqual(v.errors, []);
  } finally {
    await v.context.close();
  }
});

test("same filename with different contents cannot restart recognition or overwrite the original", async () => {
  const v = await openQueue();
  try {
    await v.row.locator("input[type=file]").setInputFiles({
      ...pdfFile(),
      buffer: Buffer.concat([pdfBytes, Buffer.from("different")]),
    });
    await v.row
      .getByRole("alert")
      .filter({
        hasText: "请选择内容与「thinkpython2.pdf」一致的原文件。不会新建上传。",
      })
      .waitFor();
    const api = apiHits(v.since()).filter(
      (hit) =>
        hit.path.endsWith("/intake/visual-batch") ||
        hit.path.endsWith("/intake/visual-reclassify") ||
        hit.path.endsWith("/intake/upload"),
    );
    assert.deepEqual(api, []);
    assert.deepEqual(v.errors, []);
  } finally {
    await v.context.close();
  }
});

test("scan conflict verifies the original and continues only the missing page", async () => {
  const v = await openQueue("scan");
  try {
    const resumed = v.page.waitForResponse((response) =>
      response.url().includes("/intake/visual-batch"),
    );
    await v.row.locator("input[type=file]").setInputFiles(pdfFile());
    await v.page
      .getByRole("status")
      .filter({ hasText: "已核对原件，正在从第 9 页继续。" })
      .waitFor();
    await resumed;
    assert.deepEqual(
      apiHits(v.since())
        .filter((hit) => hit.path.endsWith("/intake/visual-batch"))
        .map((hit) => hit.firstPage),
      ["9"],
    );
    const api = apiHits(v.since());
    assert.equal(
      api.filter((hit) => hit.path.endsWith("/intake/upload")).length,
      0,
    );
    assert.ok(
      api.some((hit) => hit.path.endsWith("/intake/visual-reclassify")),
    );
    assert.deepEqual(v.errors, []);
  } finally {
    await v.context.close();
  }
});

test("reclassify revision conflict asks to refresh the queue", async () => {
  const v = await openQueue("stale");
  try {
    await v.row.locator("input[type=file]").setInputFiles(pdfFile());
    await v.row
      .getByRole("alert")
      .filter({
        hasText: "进度尚未确认，请刷新队列后再查看。没有新建上传。",
      })
      .waitFor();
    const api = apiHits(v.since());
    assert.equal(
      api.filter((hit) => hit.path.endsWith("/intake/upload")).length,
      0,
    );
    assert.deepEqual(v.errors, []);
  } finally {
    await v.context.close();
  }
});

test("reclassify after cancelled progress has no upload side effect", async () => {
  const v = await openQueue("cancelled");
  try {
    await v.row.locator("input[type=file]").setInputFiles(pdfFile());
    await v.row
      .getByRole("alert")
      .filter({
        hasText: "进度尚未确认，请刷新队列后再查看。没有新建上传。",
      })
      .waitFor();
    const api = apiHits(v.since());
    assert.equal(
      api.filter((hit) => hit.path.endsWith("/intake/upload")).length,
      0,
    );
    assert.equal(
      api.filter((hit) => hit.path.endsWith("/intake/visual-batch")).length,
      0,
    );
    assert.deepEqual(v.errors, []);
  } finally {
    await v.context.close();
  }
});

test("cancelling the reclassify chooser sends no visual or upload request", async () => {
  const v = await openQueue();
  try {
    const chooser = v.page.waitForEvent("filechooser");
    await v.row
      .locator("label.background-upload-reselect")
      .filter({ hasText: "选择原文件" })
      .click();
    await (await chooser).setFiles([]);
    await v.page.waitForTimeout(400);
    assert.equal(await v.page.getByRole("alert").count(), 0);
    const api = apiHits(v.since()).filter(
      (hit) =>
        hit.path.endsWith("/intake/visual-progress") ||
        hit.path.endsWith("/intake/visual-batch") ||
        hit.path.endsWith("/intake/visual-reclassify") ||
        hit.path.endsWith("/intake/upload"),
    );
    assert.deepEqual(api, []);
    assert.deepEqual(v.errors, []);
  } finally {
    await v.context.close();
  }
});

test("an unknown verification outcome cannot trigger another upload or a scan", async () => {
  const v = await openQueue("unknown");
  try {
    await v.row.locator("input[type=file]").setInputFiles(pdfFile());
    await v.row
      .getByRole("alert")
      .filter({ hasText: "进度尚未确认" })
      .waitFor();
    assert.deepEqual(
      apiHits(v.since())
        .filter((hit) => hit.method === "POST")
        .map((hit) => hit.path.split("/").at(-1)),
      ["visual-reclassify"],
    );
    assert.deepEqual(v.errors, []);
  } finally {
    await v.context.close();
  }
});
