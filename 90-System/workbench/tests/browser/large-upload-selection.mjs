import { pdfjsCmapsPlugin } from "../../build/pdfjs-cmaps-plugin.mjs";
// Real background upload store with synthetic files and local HTTP only.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import { syntheticPdf } from "../fixtures/synthetic-large-pdf.mjs";
const app = path.resolve(import.meta.dirname, "../.."),
  require = createRequire(app + "/package.json"),
  { build } = createRequire(require.resolve("wrangler/package.json"))(
    "esbuild",
  ),
  { chromium } = require("playwright"),
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "large-selection-"));
const account = "11111111-1111-4111-8111-111111111111",
  course = "22222222-2222-4222-8222-222222222222";
let server, browser;
try {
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
    stdin: {
      contents: `import{createRoot}from'react-dom/client';import{BackgroundIntakeUploadProvider,useBackgroundIntakeUploads}from'./hooks/use-background-intake-uploads';function Probe(){window.background=useBackgroundIntakeUploads();return null}createRoot(document.getElementById('root')).render(<BackgroundIntakeUploadProvider accountId='${account}' csrfToken='synthetic'><Probe/></BackgroundIntakeUploadProvider>);`,
      resolveDir: app,
      loader: "tsx",
    },
    outfile: dir + "/harness.js",
    bundle: true,
    platform: "browser",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  server = http.createServer((req, res) => {
    if (req.url === "/harness.js") {
      res.writeHead(200, { "Content-Type": "application/javascript" });
      return res.end(fs.readFileSync(dir + "/harness.js"));
    }
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end('<div id="root"></div><script src="/harness.js"></script>');
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE || "/usr/bin/chromium",
    headless: true,
    args: ["--no-sandbox"],
  });
  for (const name of [
    "source.pdf",
    "source.docx",
    "source.pptx",
    "source.png",
    "source.jpg",
    "source.jpeg",
  ]) {
    const page = await browser.newPage();
    let starts = 0;
    await page.route("**/api/local/v2/model-status", (route) =>
      route.fulfill({
        json: {
          contractVersion: "unnc-stage2-v1",
          accountId: account,
          largeUploadFormats: { pdf: true, office: true, image: true },
        },
      }),
    );
    await page.route("**/api/local/v2/intake/large-*", (route) => {
      if (new URL(route.request().url()).pathname.endsWith("large-start"))
        starts++;
      return route.fulfill({ status: 503, json: {} });
    });
    await page.goto(origin);
    await page.waitForFunction(() => window.background?.available);
    const size = /\.(png|jpe?g)$/i.test(name)
      ? 8 * 1024 * 1024 + 1
      : 20 * 1024 * 1024 + 1;
    await page.evaluate(
      ({ name, size, course }) => {
        const file = new File([new Uint8Array(size)], name);
        window.background.start({
          file,
          courseId: course,
          generateExercises: false,
        });
      },
      { name, size, course },
    );
    await page.waitForFunction(
      () =>
        window.background.entries.some(
          (entry) => entry.phase === "unknown" || entry.phase === "failed",
        ),
      null,
      { timeout: 30000 },
    );
    assert.equal(starts, 1, name);
    await page.close();
  }
  const page = await browser.newPage();
  let starts = 0;
  await page.route("**/api/local/v2/model-status", (route) =>
    route.fulfill({
      json: {
        contractVersion: "unnc-stage2-v1",
        accountId: account,
        largeUploadFormats: { pdf: false, office: false, image: false },
      },
    }),
  );
  await page.route("**/api/local/v2/intake/large-*", (route) => {
    starts++;
    return route.abort();
  });
  await page.goto(origin);
  await page.waitForFunction(() => window.background?.available);
  await page.evaluate((course) => {
    window.background.start({
      file: new File([new Uint8Array(20 * 1024 * 1024 + 1)], "closed.pdf"),
      courseId: course,
      generateExercises: false,
    });
  }, course);
  await page.waitForFunction(() =>
    window.background.entries.some((entry) => entry.phase === "failed"),
  );
  assert.equal(starts, 0);
  await page.close();
  for (const [name, size] of [
    ["boundary.docx", 20 * 1024 * 1024],
    ["boundary.png", 8 * 1024 * 1024],
  ]) {
    const boundary = await browser.newPage();
    let regular = 0,
      large = 0,
      statusChecks = 0;
    await boundary.route("**/api/local/v2/model-status", (route) => {
      statusChecks++;
      return route.abort();
    });
    await boundary.route("**/api/local/v2/intake/large-*", (route) => {
      large++;
      return route.abort();
    });
    await boundary.route("**/api/local/v2/intake/upload", (route) => {
      regular++;
      return route.fulfill({
        status: 415,
        json: {
          contractVersion: "unnc-stage2-v1",
          error: {
            code: "INVALID_INPUT",
            retryable: false,
            requestId: "synthetic",
          },
        },
      });
    });
    await boundary.goto(origin);
    await boundary.waitForFunction(() => window.background?.available);
    await boundary.evaluate(
      ({ name, size, course }) => {
        window.background.start({
          file: new File([new Uint8Array(size)], name),
          courseId: course,
          generateExercises: false,
        });
      },
      { name, size, course },
    );
    await boundary.waitForFunction(
      () => window.background.entries.some((entry) => entry.phase === "failed"),
      null,
      { timeout: 30000 },
    );
    assert.equal(regular, 1, name);
    assert.equal(large, 0, name);
    assert.equal(statusChecks, 0, name);
    await boundary.close();
  }
  const scanFile = path.join(dir, "boundary-scan.pdf");
  syntheticPdf(scanFile, 20 * 1024 * 1024, false, true);
  // An explicit archive-only upload skips images. Exercise generation
  // still attaches the bounded first image at the ordinary byte boundary.
  for (const generateExercises of [false, true]) {
    const scan = await browser.newPage();
    let scanUploads = 0,
      sentImages = false,
      largeAttempts = 0;
    await scan.route("**/api/local/v2/intake/large-*", (route) => {
      largeAttempts++;
      return route.abort();
    });
    await scan.route("**/api/local/v2/intake/upload", (route) => {
      scanUploads++;
      const bytes = route.request().postDataBuffer();
      assert.ok(
        bytes && bytes.includes(Buffer.from('filename="boundary-scan.pdf"')),
      );
      sentImages = bytes.includes(Buffer.from('name="image1"'));
      return route.fulfill({
        status: 415,
        json: {
          contractVersion: "unnc-stage2-v1",
          error: {
            code: "INVALID_INPUT",
            retryable: false,
            requestId: "synthetic",
          },
        },
      });
    });
    await scan.goto(origin);
    await scan.waitForFunction(() => window.background?.available);
    await scan.evaluate(() => {
      const input = document.createElement("input");
      input.type = "file";
      input.id = "scan";
      document.body.append(input);
    });
    await scan.locator("#scan").setInputFiles(scanFile);
    await scan.evaluate(
      ({ course, generateExercises }) =>
        window.background.start({
          file: document.querySelector("#scan").files[0],
          courseId: course,
          generateExercises,
        }),
      { course, generateExercises },
    );
    await scan.waitForFunction(
      () => window.background.entries.some((entry) => entry.phase === "failed"),
      null,
      { timeout: 30000 },
    );
    assert.equal(scanUploads, 1);
    assert.equal(sentImages, generateExercises);
    assert.equal(largeAttempts, 0);
    assert.equal(
      await scan.evaluate(() => window.background.entries[0].originalOnly),
      !generateExercises,
    );
    await scan.close();
  }
  console.log(
    "PASS large format selection reaches staged upload only when enabled",
  );
} finally {
  await browser?.close();
  server?.closeAllConnections();
  if (server) await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
}
