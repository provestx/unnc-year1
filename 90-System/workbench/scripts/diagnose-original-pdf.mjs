// Read-only original-file reproduction. No source bytes enter logs or Git.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";

const app = path.resolve(import.meta.dirname, "..");
const filename = process.argv[2];
if (!filename) throw new Error("Pass the already available local PDF path");
const bytes = fs.readFileSync(filename);
const require = createRequire(path.join(app, "package.json"));
const { build } = createRequire(require.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = require("playwright");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-original-diagnosis-"));
const trace = `const __trace = value => globalThis.__pdfTrace?.push(value);
const __error = error => ({stage:'caught', name: typeof error?.name === 'string' && /^[A-Za-z_]{1,80}$/.test(error.name) ? error.name : 'Other', code: typeof error?.code === 'string' && /^[A-Z_]{1,80}$/.test(error.code) ? error.code : null, guardLine: Number.isInteger(error?.diagnosticGuard) ? error.diagnosticGuard : null});\n`;
let browser;
const server = http.createServer((request, response) => {
  if (request.url === "/original.pdf") {
    response.setHeader("Content-Type", "application/pdf");
    response.end(bytes);
  } else if (request.url === "/harness.js") {
    response.setHeader("Content-Type", "text/javascript");
    response.end(fs.readFileSync(path.join(temp, "harness.js")));
  } else if (request.url === "/") {
    response.end(
      '<!doctype html><script type="module" src="/harness.js"></script>',
    );
  } else {
    response.writeHead(404);
    response.end();
  }
});
try {
  await build({
    absWorkingDir: app,
    stdin: {
      loader: "ts",
      resolveDir: app,
      contents: `import {preparePdfUpload} from './lib/intake/pdf-upload.ts';
globalThis.__pdfTrace=[];
window.runOriginal=async()=>{
 const source=await (await fetch('/original.pdf')).arrayBuffer();
 try { const images=await preparePdfUpload(new File([source],${JSON.stringify(path.basename(filename))},{type:'application/pdf'}));
 return {ok:true,images:images.length,imageBytes:images.reduce((n,f)=>n+f.size,0),trace:globalThis.__pdfTrace};
 } catch(error) {return {ok:false,code:error.code,stage:error.stage??null,trace:globalThis.__pdfTrace};}
};`,
    },
    outfile: path.join(temp, "harness.js"),
    bundle: true,
    format: "esm",
    platform: "browser",
    plugins: [
      {
        name: "private-pdf-stage-diagnostics",
        setup(builder) {
          builder.onLoad(
            { filter: /lib\/intake\/(?:parsing|pdf-upload)\.ts$/ },
            ({ path: file }) => {
              let source = fs.readFileSync(file, "utf8");
              if (file.endsWith("/parsing.ts")) {
                const original = source;
                source = source.replace(
                  /throw (bad|tooLarge)\(\);/g,
                  (match, kind, offset) =>
                    `throw Object.assign(${kind}(),{diagnosticGuard:${original.slice(0, offset).split("\n").length}});`,
                );
                for (const [before, after] of [
                  [
                    "doc = await task.promise;",
                    '__trace({stage:"document_load"});doc = await task.promise;__trace({stage:"document_loaded",pages:doc.numPages});',
                  ],
                  [
                    "const p = await doc.getPage(page);",
                    '__trace({stage:"get_page",page});const p = await doc.getPage(page);',
                  ],
                  [
                    "const content = await p.getTextContent();",
                    '__trace({stage:"page_text",page});const content = await p.getTextContent();',
                  ],
                  [
                    "const scanned = !pages.some",
                    '__trace({stage:"text_extracted",pages:pages.length,characters:length});const scanned = !pages.some',
                  ],
                ]) {
                  if (!source.includes(before))
                    throw new Error("Parser instrumentation anchor changed");
                  source = source.replace(before, after);
                }
              } else {
                source = source.replace(
                  "const pdf = value as PDFDocumentProxy;",
                  '__trace({stage:"scanned_render"});const pdf = value as PDFDocumentProxy;',
                );
                source = source.replace(
                  "await task.promise;",
                  '__trace({stage:"page_render",page:number});await task.promise;',
                );
              }
              source = source.replaceAll(
                "catch (error) {",
                "catch (error) {__trace(__error(error));",
              );
              return { contents: trace + source, loader: "ts" };
            },
          );
        },
      },
    ],
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({
    headless: true,
    args: ["--no-sandbox"],
    executablePath:
      process.env.CHROMIUM_EXECUTABLE ??
      (process.platform === "linux"
        ? "/usr/bin/chromium"
        : chromium.executablePath()),
  });
  const page = await browser.newPage();
  let externalRequests = 0;
  await page.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === origin)
      return route.continue();
    externalRequests++;
    return route.abort();
  });
  await page.goto(origin);
  await page.waitForFunction(() => typeof window.runOriginal === "function");
  const result = await page.evaluate(() => window.runOriginal());
  console.log(
    JSON.stringify(
      {
        sha256: createHash("sha256").update(bytes).digest("hex"),
        sizeBytes: bytes.length,
        ...result,
        externalRequests,
      },
      null,
      2,
    ),
  );
} finally {
  await browser?.close();
  if (server.listening) await new Promise((resolve) => server.close(resolve));
  fs.rmSync(temp, { recursive: true, force: true });
}
