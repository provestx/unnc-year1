// Actual PDF reader and PDF.js, synthetic loopback PDFs only.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
const root = path.resolve(import.meta.dirname, "../..");
const req = createRequire(root + "/package.json");
const { build } = createRequire(req.resolve("wrangler/package.json"))(
  "esbuild",
);
const { chromium } = req("playwright");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-layer-"));
await build({
  stdin: {
    contents: `import {useState} from 'react';import{createRoot}from'react-dom/client';import{PdfReader}from'./app/pdf-reader';function App(){const[p,setP]=useState(1);return <PdfReader url={'/fixture.pdf'+location.search} name='Synthetic' page={p} onPageChange={setP}/>};createRoot(document.querySelector('#root')).render(<App/>);`,
    resolveDir: root,
    loader: "tsx",
  },
  bundle: true,
  outfile: dir + "/app.js",
  platform: "browser",
  jsx: "automatic",
  alias: { "@": root },
});
function pdf(rotation) {
  const stream = "BT /F1 24 Tf 40 400 Td (Selectable synthetic text) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 500] /Rotate ${rotation} /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>`,
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((obj, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  });
  const start = out.length;
  out += `xref\n0 6\n0000000000 65535 f \n`;
  offsets
    .slice(1)
    .forEach((o) => (out += `${String(o).padStart(10, "0")} 00000 n \n`));
  return out + `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`;
}
const css = fs
  .readFileSync(root + "/app/globals.css", "utf8")
  .split(".pdf-page-surface {")[1];
const server = http.createServer((request, response) => {
  const u = new URL(request.url, "http://local");
  if (u.pathname === "/app.js") {
    response.setHeader("Content-Type", "text/javascript");
    return response.end(fs.readFileSync(dir + "/app.js"));
  }
  if (u.pathname === "/pdf.worker.min.mjs") {
    response.setHeader("Content-Type", "text/javascript");
    return response.end(
      fs.readFileSync(
        root + "/node_modules/pdfjs-dist/build/pdf.worker.min.mjs",
      ),
    );
  }
  if (u.pathname === "/fixture.pdf") {
    response.setHeader("Content-Type", "application/pdf");
    return response.end(pdf(Number(u.searchParams.get("rotate") || 0)));
  }
  response.setHeader("Content-Type", "text/html");
  response.end(
    `<meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}body{margin:12px}.pdf-pages{position:relative;overflow:auto;max-height:65vh}.pdf-pages canvas{display:block}.pdf-page-surface {${css}</style><div id="root"></div><script src="/app.js"></script>`,
  );
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  executablePath: "/usr/bin/chromium",
  headless: true,
  args: ["--no-sandbox"],
});
try {
  for (const width of [390, 1280])
    for (const rotate of [0, 90, 180, 270]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.route("**/*", (route) => {
        assert.equal(new URL(route.request().url()).origin, origin);
        return route.continue();
      });
      await page.goto(origin + "/?rotate=" + rotate);
      await page.waitForFunction(
        () => !!document.querySelector(".pdf-text-layer span"),
      );
      for (let zoom = 0; zoom < 2; zoom++) {
        const result = await page.evaluate(() => {
          const c = document.querySelector("canvas").getBoundingClientRect(),
            s = document.querySelector(".pdf-text-layer span"),
            b = s.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(s);
          getSelection().removeAllRanges();
          getSelection().addRange(range);
          return {
            text: getSelection().toString(),
            inside:
              b.left >= c.left - 2 &&
              b.right <= c.right + 2 &&
              b.top >= c.top - 2 &&
              b.bottom <= c.bottom + 2,
            span: b.toJSON(),
            canvas: c.toJSON(),
          };
        });
        assert.equal(result.text, "Selectable synthetic text");
        assert.ok(result.inside, JSON.stringify({ width, rotate, result }));
        if (!zoom) {
          const before = await page
            .locator("canvas[role=img]")
            .evaluate((c) => c.width);
          await page.getByRole("button", { name: "放大", exact: true }).click();
          await page.waitForFunction(
            (before) =>
              document.querySelector("canvas").width > before &&
              !document.querySelector(".pdf-loading") &&
              !!document.querySelector(".pdf-text-layer span"),
            before,
          );
        }
      }
      assert.deepEqual(errors, []);
      await page.close();
    }
  console.log(
    "PASS PDF selection and text alignment at 390/1280px, rotations 0/90/180/270, before/after zoom; loopback only.",
  );
} finally {
  await browser.close();
  await new Promise((r) => server.close(r));
  fs.rmSync(dir, { recursive: true, force: true });
}
