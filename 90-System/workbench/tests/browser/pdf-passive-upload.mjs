import { pdfjsCmapsPlugin } from "../../build/pdfjs-cmaps-plugin.mjs";
// Actual browser PDF.js preparation with synthetic bytes. No upload/model route.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import {
  passivePdf,
  passivePdfCases,
  passwordPdf,
  emptyPasswordPdf,
} from "../fixtures/pdf-passive-samples.mjs";
import { textPdf } from "../fixtures/stage2-dataset.mjs";
import { runtimeFixture, ALICE } from "../fixtures/stage2-runtime-fixture.mjs";
import { syntheticPdf } from "../fixtures/synthetic-large-pdf.mjs";

const app = path.resolve(import.meta.dirname, "../..");
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");
const temp = fs.mkdtempSync(
  path.join(os.tmpdir(), "unnc-passive-pdf-browser-"),
);
await build({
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
  absWorkingDir: app,
  stdin: {
    loader: "ts",
    resolveDir: app,
    contents: `
import {preparePdfUpload, preparePdfUploadBatch, preparePdfUploadOrOriginal, prepareArchivedPdfBatch} from './lib/intake/pdf-upload.ts';
import {uploadErrorMessage} from './lib/intake/upload-error.ts';
window.runPdf = async (bytes, name) => {
 try { const images = await preparePdfUpload(new File([new Uint8Array(bytes)], name));
   return {code:'OK', images:images.length, bytes:images.reduce((n,f)=>n+f.size,0)};
 } catch(error) {return {code:error.code,message:uploadErrorMessage(error)};}
};
window.runPdfPlan = async (bytes) => {
  const prepared = await preparePdfUploadOrOriginal(new File([new Uint8Array(bytes)], 'mixed.pdf'));
  return { names: prepared.images.map(file => file.name), continuationPages: prepared.continuationPages };
};
window.runPdfFile = async (file) => {
  const prepared = await preparePdfUploadOrOriginal(file);
  return { originalOnly: prepared.originalOnly, images: prepared.images.length,
    imageBytes: prepared.images.reduce((sum, image) => sum + image.size, 0) };
};
window.runPdfFileImages = async (file) => {
  const prepared = await preparePdfUploadOrOriginal(file);
  return Promise.all(prepared.images.map(async (image) => ({ type: image.type, bytes: [...new Uint8Array(await image.arrayBuffer())] })));
};
window.runPdfBatch = async (bytes, first) => {
  const images = await preparePdfUploadBatch(new File([new Uint8Array(bytes)], 'mixed.pdf'), first);
  return images.map(file => file.name);
};
// Archive preparation chooses the smaller encoding. Check the page number,
// MIME type, file signature and actual decodability for either encoding.
async function archivedNames(file,first) {
  const images = await prepareArchivedPdfBatch(file,first);
  return Promise.all(images.map(async item=>{
    const bytes=new Uint8Array(await item.slice(0,4).arrayBuffer());
    const jpeg=bytes[0]===255 && bytes[1]===216 && bytes[2]===255;
    const png=bytes[0]===137 && bytes[1]===80 && bytes[2]===78 && bytes[3]===71;
    if ((!jpeg && !png) || item.type !== (jpeg ? "image/jpeg":"image/png") ||
      !item.name.endsWith(jpeg ? ".jpg":".png")) throw Error("invalid image encoding");
    const image=await createImageBitmap(item);
    if (!image.width || !image.height) throw Error("empty page");
    image.close();
    return item.name.slice(0,-4);
  }));
}
window.runArchivedPdf = (bytes, first) => archivedNames(new File([new Uint8Array(bytes)], 'archived.pdf'),first);
window.runArchivedFile = (file) => archivedNames(file,1);
window.runOversized = () => window.runPdf(new Uint8Array(20*1024*1024+1), 'oversized.pdf');
`,
  },
  outfile: path.join(temp, "harness.js"),
  bundle: true,
  format: "esm",
  platform: "browser",
  define: { "process.env.NODE_ENV": '"production"' },
});
const server = http.createServer((request, response) => {
  if (request.url === "/harness.js") {
    response.setHeader("Content-Type", "text/javascript");
    response.end(fs.readFileSync(path.join(temp, "harness.js")));
  } else {
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end(
      '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font:16px system-ui;margin:24px;color:#173d35;background:#f5f8f6}main{max-width:880px;margin:auto;background:white;padding:24px;border:1px solid #cdded7;border-radius:16px}li{padding:10px 0;border-bottom:1px solid #dce5e0;overflow-wrap:anywhere}h1{font-size:24px}p{line-height:1.6}</style><main><h1>PDF 本地兼容性验证</h1><p>全部为合成文件；只读取文字或生成静态截图。</p><ul id="results"></ul><p id="summary"></p></main><script type="module" src="/harness.js"></script>',
    );
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
// A genuinely blank page is skipped. A textless drawing must still be rendered.
const drawing = "20 20 80 50 re f";
const drawingStream = `<< /Length ${drawing.length} >>\nstream\n${drawing}\nendstream`;
function mixedPdf() {
  const content = "BT /F1 12 Tf 20 100 Td (Synthetic text page) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << >> /Contents 7 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    drawingStream,
  ];
  let pdf = "%PDF-1.7\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf +=
    `xref\n0 ${offsets.length}\n0000000000 65535 f \n` +
    offsets
      .slice(1)
      .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
      .join("") +
    `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return [...new TextEncoder().encode(pdf)];
}
function lateMixedPdf() {
  const text = "BT /F1 12 Tf 20 100 Td (Synthetic text page) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${Array.from({ length: 9 }, (_, i) => `${i + 3} 0 R`).join(" ")}] /Count 9 >>`,
    ...Array.from(
      { length: 9 },
      (_, i) =>
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 12 0 R >> >> /Contents ${i === 8 ? 14 : 13} 0 R >>`,
    ),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    drawingStream,
  ];
  let pdf = "%PDF-1.7\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf +=
    `xref\n0 ${offsets.length}\n0000000000 65535 f \n` +
    offsets
      .slice(1)
      .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
      .join("") +
    `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return [...new TextEncoder().encode(pdf)];
}
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_EXECUTABLE ?? chromium.executablePath(),
  args: ["--no-sandbox"],
});
after(async () => {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(temp, { recursive: true, force: true });
});

test("a later PDF image range retains original page numbers", async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(origin);
    await page.waitForFunction(() => typeof window.runPdfBatch === "function");
    const names = await page.evaluate(
      (bytes) => window.runPdfBatch(bytes, 2),
      mixedPdf(),
    );
    assert.deepEqual(names, ["page-2.png"]);
    const ninth = await page.evaluate(
      (bytes) => window.runPdfBatch(bytes, 9),
      lateMixedPdf(),
    );
    assert.deepEqual(ninth, ["page-9.png"]);
    const plan = await page.evaluate(
      (bytes) => window.runPdfPlan(bytes),
      lateMixedPdf(),
    );
    assert.equal(plan.continuationPages, 9);
    assert.equal(plan.names.length, 8);
    assert.equal(plan.names[0], "page-1.png");
  } finally {
    await context.close();
  }
});

test("archived PDF explicitly renders the first page even if the browser sees text", async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(origin);
    await page.waitForFunction(
      () => typeof window.runArchivedPdf === "function",
    );
    const names = await page.evaluate(
      (bytes) => window.runArchivedPdf(bytes, 1),
      [...textPdf("Synthetic text")],
    );
    assert.deepEqual(names, ["page-1"]);
  } finally {
    await context.close();
  }
});

test("archived PDF above 20 MiB renders the original page through file ranges", async () => {
  const file = path.join(temp, "synthetic-large.pdf");
  syntheticPdf(file, 21 * 1024 * 1024);
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(origin);
    await page.waitForFunction(
      () => typeof window.runArchivedFile === "function",
    );
    await page.evaluate(() => {
      const input = document.createElement("input");
      input.type = "file";
      input.id = "large-fixture";
      document.body.append(input);
    });
    await page.locator("#large-fixture").setInputFiles(file);
    assert.deepEqual(
      await page.evaluate(() =>
        window.runArchivedFile(
          document.querySelector("#large-fixture").files[0],
        ),
      ),
      ["page-1"],
    );
  } finally {
    await context.close();
  }
});

test("real scanned PDFs generate bounded recognition images at the exact 20 MiB boundary", async (t) => {
  const exact = path.join(temp, "synthetic-scan-exact.pdf"),
    below = path.join(temp, "synthetic-scan-below.pdf"),
    text = path.join(temp, "synthetic-text-exact.pdf");
  syntheticPdf(exact, 20 * 1024 * 1024, false, true);
  syntheticPdf(below, 20 * 1024 * 1024 - 65536, false, true);
  syntheticPdf(text, 20 * 1024 * 1024);
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(origin);
    await page.waitForFunction(() => typeof window.runPdfFile === "function");
    await page.evaluate(() => {
      const input = document.createElement("input");
      input.type = "file";
      input.id = "scan-fixture";
      document.body.append(input);
    });
    await page.locator("#scan-fixture").setInputFiles(exact);
    const boundary = await page.evaluate(() =>
      window.runPdfFile(document.querySelector("#scan-fixture").files[0]),
    );
    assert.equal(boundary.originalOnly, false);
    assert.equal(boundary.images, 1);
    assert.ok(boundary.imageBytes > 0 && boundary.imageBytes <= 512 * 1024);
    const images = await page.evaluate(() =>
      window.runPdfFileImages(document.querySelector("#scan-fixture").files[0]),
    );
    let classified = 0;
    let f;
    f = await runtimeFixture(t, {
      runtime: "SQLite",
      provider: {
        provider: "deepseek",
        mode: "synthetic",
        async classify(input) {
          classified++;
          assert.equal(input.document.visualPageCount, 1);
          assert.equal(input.extractedPages[0].text, "");
          const artifacts = await f.DB.prepare(
            "SELECT private_ref FROM material_intake_artifacts WHERE intake_id=? AND private_ref LIKE 'visual/%'",
          )
            .bind(input.intakeId)
            .all();
          assert.equal(artifacts.results.length, 1);
          assert.deepEqual(
            await f.storage.get(artifacts.results[0].private_ref),
            Uint8Array.from(images[0].bytes),
          );
          const visualPages = [
            { page: 1, unit: "page", text: "SYNTHETIC_SOURCE_ONLY" },
          ];
          const draft = {
            schemaVersion: "unnc-stage2-v1",
            classification: {
              courseId: null,
              academicYear: null,
              term: null,
              officialWeek: null,
              materialType: "lecture",
              title: "Synthetic scan",
              confidence: "low",
              evidence: [
                { page: 1, unit: "page", excerpt: "SYNTHETIC_SOURCE_ONLY" },
              ],
            },
            tasks: [],
            warnings: [],
          };
          return { visualPages, draft };
        },
      },
    });
    const form = new FormData();
    form.set("contractVersion", "unnc-stage2-v1");
    form.set("operationId", crypto.randomUUID());
    form.set("filename", "synthetic-scan-exact.pdf");
    form.set(
      "file",
      new Blob([fs.readFileSync(exact)], { type: "application/pdf" }),
      "synthetic-scan-exact.pdf",
    );
    form.set(
      "image1",
      new Blob([Uint8Array.from(images[0].bytes)], { type: images[0].type }),
      "page-1.png",
    );
    const upload = await f.call(ALICE, "/intake/upload", {
      method: "POST",
      form,
    });
    assert.equal(upload.status, 200, await upload.clone().text());
    const staged = await upload.json();
    await f.flush();
    const read = await f.call(
      ALICE,
      `/intake/status?intakeId=${staged.intakeId}`,
    );
    const parsed = await read.json();
    assert.equal(parsed.state, "awaiting_confirmation");
    assert.equal(parsed.document.visualPageCount, 1);
    assert.equal(
      parsed.modelJob.state,
      "complete",
      JSON.stringify({
        modelJob: parsed.modelJob,
        failure: parsed.failure,
        classified,
      }),
    );
    assert.equal(classified, 1);
    for (const [filename, imageSize] of [
      ["synthetic-scan-exact.pdf", 512 * 1024 + 1],
      ["not-pdf.docx", 1],
    ]) {
      const rejected = new FormData();
      rejected.set("contractVersion", "unnc-stage2-v1");
      rejected.set("operationId", crypto.randomUUID());
      rejected.set("filename", filename);
      rejected.set("file", new Blob([fs.readFileSync(exact)]), filename);
      rejected.set(
        "image1",
        new Blob([new Uint8Array(imageSize)], { type: "image/png" }),
        "page.png",
      );
      const response = await f.call(ALICE, "/intake/upload", {
        method: "POST",
        form: rejected,
      });
      assert.equal(response.status, 413, filename);
    }
    await page.locator("#scan-fixture").setInputFiles(below);
    const smaller = await page.evaluate(() =>
      window.runPdfFile(document.querySelector("#scan-fixture").files[0]),
    );
    assert.equal(smaller.originalOnly, false);
    assert.equal(smaller.images, 1);
    assert.ok(smaller.imageBytes > 0 && smaller.imageBytes <= 65536);
    await page.locator("#scan-fixture").setInputFiles(text);
    assert.deepEqual(
      await page.evaluate(() =>
        window.runPdfFile(document.querySelector("#scan-fixture").files[0]),
      ),
      { originalOnly: false, images: 0, imageBytes: 0 },
    );
  } finally {
    await context.close();
  }
});

test("browser accepts passive PDF features, ignores actions and shows an accurate password error", async () => {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
  });
  // Safari compatibility regression: the standard reader exists while stream
  // async iteration does not. Exercise actual PDF.js rather than a fake page.
  await context.addInitScript(() => {
    Object.defineProperty(ReadableStream.prototype, Symbol.asyncIterator, {
      value: undefined,
      configurable: true,
    });
  });
  try {
    const page = await context.newPage();
    const external = [],
      errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/*", (route) => {
      if (new URL(route.request().url()).origin === origin)
        return route.continue();
      external.push(route.request().url());
      return route.abort();
    });
    await page.goto(origin);
    await page.waitForFunction(() => typeof window.runPdf === "function");
    const mixed = await page.evaluate(
      (bytes) => window.runPdf(bytes, "mixed.pdf"),
      mixedPdf(),
    );
    assert.equal(mixed.code, "OK");
    assert.equal(mixed.images, 2);
    await page.evaluate(() => {
      window.__pdfExecuted = false;
    });
    const cases = [
      ...passivePdfCases,
      ["scanned-action.pdf", { blank: true, script: true }],
      ["scanned-form.pdf", { blank: true, form: true }],
    ];
    for (const [name, options] of cases) {
      const result = await page.evaluate(
        async ({ bytes, name }) => window.runPdf(bytes, name),
        { bytes: [...passivePdf(options)], name },
      );
      assert.equal(result.code, "OK", JSON.stringify({ name, result }));
      assert.equal(result.images, options.blank ? 1 : 0);
      if (options.blank)
        assert.ok(result.bytes > 0 && result.bytes <= 8 * 1024 * 1024);
      await page.evaluate((name) => {
        const li = document.createElement("li");
        li.textContent = name + "：通过";
        document.querySelector("#results").append(li);
      }, name);
    }
    const locked = await page.evaluate(
      (bytes) => window.runPdf(bytes, "locked.pdf"),
      [...passwordPdf],
    );
    assert.equal(locked.code, "PDF_PASSWORD_REQUIRED");
    assert.match(locked.message, /需要密码.*尚未上传/);
    const openEncrypted = await page.evaluate(
      (bytes) => window.runPdf(bytes, "empty-password.pdf"),
      [...emptyPasswordPdf],
    );
    assert.equal(openEncrypted.code, "OK");
    assert.equal(openEncrypted.images, 1);
    assert.equal(
      (await page.evaluate(() => window.runOversized())).code,
      "INVALID_INPUT",
    );
    assert.equal(await page.evaluate(() => window.__pdfExecuted), false);
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
    await page.evaluate((message) => {
      document.querySelector("#summary").textContent =
        message + " 脚本执行：0；外部请求：0；超限输入已拒绝。";
    }, locked.message);
    const evidence =
      process.env.BROWSER_EVIDENCE_DIR ?? "/tmp/pdf-passive-browser-evidence";
    fs.mkdirSync(evidence, { recursive: true });
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.screenshot({
        path: path.join(evidence, `passive-pdf-${width}.png`),
        fullPage: true,
      });
    }
  } finally {
    await context.close();
  }
});
