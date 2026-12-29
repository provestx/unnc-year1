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
    contents: `import {useState} from 'react';import{createRoot}from'react-dom/client';import{PdfReader}from'./app/pdf-reader';function App(){const[p,setP]=useState(1),[q,setQ]=useState(1),[url,setUrl]=useState('/fixture.pdf'+location.search);window.changePdf=setUrl;const change=(reader,n)=>{(window.pdfChanges??=[]).push({reader,page:n});(reader===1?setP:setQ)(n)};return <><button id='outside'>Outside action</button><input aria-label='Outside input'/><div contentEditable suppressContentEditableWarning><span>Outside editable</span></div><PdfReader url={url} name='Synthetic' page={p} onPageChange={n=>change(1,n)}/>{location.search.includes('dual')&&<PdfReader url={'/fixture.pdf'+location.search} name='Second' page={q} onPageChange={n=>change(2,n)}/>}</>};createRoot(document.querySelector('#root')).render(<App/>);`,
    resolveDir: root,
    loader: "tsx",
  },
  bundle: true,
  outfile: dir + "/app.js",
  platform: "browser",
  jsx: "automatic",
  alias: { "@": root },
});
function pdf(rotation, count = 1, brokenSecond = false) {
  const fontId = count * 2 + 3;
  const streams = Array.from(
    { length: count },
    (_, i) =>
      `BT /F1 24 Tf 40 400 Td (${count === 1 ? "Selectable synthetic text" : "Selectable synthetic page " + (i + 1)}) Tj ET`,
  );
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${Array.from({ length: count }, (_, i) => `${brokenSecond && i === 1 ? 9999 : i + 3} 0 R`).join(" ")}] /Count ${count} >>`,
    ...Array.from(
      { length: count },
      (_, i) =>
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 500] /Rotate ${rotation} /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${count + 3 + i} 0 R >>`,
    ),
    ...streams.map(
      (stream) =>
        `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    ),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((obj, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  });
  const start = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  offsets
    .slice(1)
    .forEach((o) => (out += `${String(o).padStart(10, "0")} 00000 n \n`));
  return (
    out +
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`
  );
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
    return response.end(
      pdf(
        Number(u.searchParams.get("rotate") || 0),
        Number(u.searchParams.get("count") || 1),
        u.searchParams.has("broken"),
      ),
    );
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
  for (const width of [390, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(origin + "/?count=3&dual=1");
    const first = page.getByRole("region", {
      name: "Synthetic 阅读区",
      exact: true,
    });
    const second = page.getByRole("region", {
      name: "Second 阅读区",
      exact: true,
    });
    const workspace = first.locator("..");
    await page.waitForFunction(
      () =>
        document.querySelectorAll(".pdf-text-layer span").length === 2 &&
        !document.querySelector(".pdf-loading"),
    );
    const changes = () => page.evaluate(() => window.pdfChanges ?? []);
    const at = async (region, n) => {
      await region
        .getByRole("img", { name: new RegExp("第 " + n + " 页$") })
        .waitFor();
      await region
        .locator(".pdf-text-layer span")
        .filter({ hasText: "Selectable synthetic page " + n })
        .waitFor();
      await page.waitForFunction(() => !document.querySelector(".pdf-loading"));
    };
    await workspace.getByLabel("搜索课件文字").fill("synthetic page 3");
    await workspace.getByRole("button", { name: "搜索", exact: true }).click();
    await workspace
      .getByText("搜索完成，找到 1 个页面。", { exact: false })
      .waitFor();
    // Both axes overflow on a zoomed page. A search-result jump must
    // reveal the beginning of the new page without resetting the zoom.
    for (let step = 0; step < 3; step++) {
      await workspace
        .getByRole("button", { name: "放大", exact: true })
        .click();
      await at(first, 1);
    }
    const zoomWidth = await first.evaluate((region) => {
      region.scrollTop = region.scrollHeight;
      region.scrollLeft = region.scrollWidth;
      return (
        region.scrollTop &&
        region.scrollLeft &&
        region.querySelector("canvas").width
      );
    });
    assert.ok(zoomWidth);
    await workspace
      .getByRole("button", { name: "第 3 页", exact: true })
      .click();
    await at(first, 3);
    assert.deepEqual(
      await first.evaluate((region) => [
        region.scrollTop,
        region.scrollLeft,
        region.querySelector("canvas").width,
      ]),
      [0, 0, zoomWidth],
    );
    await workspace.getByRole("button", { name: "取消搜索" }).click();
    assert.equal(
      await workspace
        .getByRole("button", { name: "第 3 页", exact: true })
        .count(),
      0,
    );
    await workspace.getByLabel("跳转页码").fill("1");
    await workspace.getByRole("button", { name: "跳转", exact: true }).click();
    await at(first, 1);
    await page.evaluate(() => {
      window.pdfChanges = [];
    });
    await page.locator("#outside").focus();
    for (const key of ["ArrowRight", "PageDown", "Space"])
      await page.keyboard.press(key);
    await page.getByLabel("Outside input").fill("retain outside input");
    await page.keyboard.press("ArrowRight");
    await page.locator("[contenteditable] span").focus();
    await page.keyboard.press("Space");
    assert.deepEqual(await changes(), []);
    await workspace.getByLabel("跳转页码").focus();
    await page.keyboard.press("ArrowRight");
    assert.deepEqual(await changes(), []);
    // Space on a native toolbar button must activate that button exactly once.
    await workspace
      .getByRole("button", { name: "下一页", exact: true })
      .focus();
    await page.keyboard.press("Space");
    await at(first, 2);
    assert.deepEqual(await changes(), [{ reader: 1, page: 2 }]);
    await first.focus();
    await page.keyboard.press("ArrowLeft");
    await at(first, 1);
    const before = await changes();
    for (const key of [
      "ArrowLeft",
      "PageUp",
      "Control+ArrowRight",
      "Alt+ArrowRight",
      "Meta+ArrowRight",
      "Shift+Space",
    ])
      await page.keyboard.press(key);
    assert.deepEqual(await changes(), before);
    await first.evaluate((region) => {
      const editable = document.createElement("div");
      editable.contentEditable = "true";
      editable.innerHTML = "<span>Editable inside reader</span>";
      region.append(editable);
      editable.focus();
    });
    await page.keyboard.press("Space");
    assert.deepEqual(await changes(), before);
    await first.evaluate((region) => {
      const button = document.createElement("button");
      button.innerHTML = "<span>Native reader control</span>";
      button.onclick = () =>
        (window.readerButtonClicks = (window.readerButtonClicks ?? 0) + 1);
      region.append(button);
      button.focus();
    });
    await page.keyboard.press("Space");
    assert.equal(await page.evaluate(() => window.readerButtonClicks), 1);
    assert.deepEqual(await changes(), before);
    await first.focus();
    for (const [key, n] of [
      ["ArrowRight", 2],
      ["PageDown", 3],
      ["PageUp", 2],
      ["ArrowLeft", 1],
      ["Space", 2],
    ]) {
      await page.keyboard.press(key);

      await at(first, n);
    }
    await page.keyboard.press("PageDown");
    await at(first, 3);
    const atEnd = await changes();
    for (const key of ["ArrowRight", "PageDown", "Space"])
      await page.keyboard.press(key);
    assert.deepEqual(await changes(), atEnd);
    await second.focus();
    await page.keyboard.press("Space");
    await at(second, 2);
    await at(first, 3);
    assert.deepEqual((await changes()).at(-1), { reader: 2, page: 2 });
    assert.deepEqual(errors, []);
    await page.close();
  }
  {
    const page = await browser.newPage();
    await page.route("**/auth/me", (route) => route.fulfill({ status: 401 }));
    await page.goto(origin + "/?count=3&broken=1");
    await page.getByRole("img", { name: "Synthetic 第 1 页" }).waitFor();
    await page.evaluate(() =>
      window.addEventListener(
        "workbench-auth-expired",
        () => (window.expired = true),
      ),
    );
    await page.getByLabel("搜索课件文字").fill("synthetic");
    await page.getByRole("button", { name: "搜索", exact: true }).click();
    await page.waitForFunction(() => window.expired === true, null, {
      timeout: 15000,
    });
    await page.close();
  }
  {
    const page = await browser.newPage();
    await page.goto(origin + "/?count=501");
    await page.getByRole("img", { name: "Synthetic 第 1 页" }).waitFor();
    await page.getByLabel("搜索课件文字").fill("page 501");
    await page.getByRole("button", { name: "搜索", exact: true }).click();
    await page
      .getByText("已搜索前 500 页，后续页面未搜索。", { exact: false })
      .waitFor({ timeout: 30000 });
    assert.equal(
      await page
        .getByRole("button", { name: "第 501 页", exact: true })
        .count(),
      0,
    );
    await page.getByRole("button", { name: "搜索", exact: true }).click();
    await page.getByRole("button", { name: "取消搜索" }).click();
    await page.waitForTimeout(300);
    assert.equal(
      await page
        .getByText("已搜索前 500 页，后续页面未搜索。", { exact: false })
        .count(),
      0,
    );
    await page.getByLabel("搜索课件文字").fill("page 2");
    await page.getByRole("button", { name: "搜索", exact: true }).click();
    await page.evaluate(() => window.changePdf("/fixture.pdf?count=3"));
    await page
      .getByText("搜索完成，找到 1 个页面。", { exact: false })
      .waitFor({ timeout: 30000 });
    await page.getByRole("button", { name: "第 2 页", exact: true }).waitFor();
    await page.waitForTimeout(500);
    assert.equal(
      await page.getByRole("button", { name: "第 20 页", exact: true }).count(),
      0,
    );
    await page.evaluate(() =>
      window.addEventListener(
        "workbench-auth-expired",
        () => (window.expired = true),
      ),
    );
    await page.route("**/fixture.pdf?denied=1", (route) =>
      route.fulfill({ status: 401 }),
    );
    await page.evaluate(() => window.changePdf("/fixture.pdf?denied=1"));
    await page.waitForFunction(() => window.expired === true);
    await page.close();
  }
  console.log(
    "PASS bounded search, cancellation, document switch and expired access.",
  );
  console.log(
    "PASS focused-reader keyboard pages, bounds, modifiers, inputs/contenteditable and native button Space; two-reader isolation at 390/1280px.",
  );
  console.log(
    "PASS PDF selection and text alignment at 390/1280px, rotations 0/90/180/270, before/after zoom; loopback only.",
  );
} finally {
  await browser.close();
  await new Promise((r) => server.close(r));
  fs.rmSync(dir, { recursive: true, force: true });
}
