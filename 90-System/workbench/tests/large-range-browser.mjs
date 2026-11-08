import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { chromium } from "playwright";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { syntheticPdf } from "./fixtures/synthetic-large-pdf.mjs";
import { largeRangeApi } from "./fixtures/large-range-api.mjs";
import { boundedPdfWorker } from "../build/range-pdf-worker-patch.mjs";
const { renderLargePdfPageInBrowser } = await largeRangeApi();

test(
  "private intercepted browser renders a 100 MB synthetic scanned PDF",
  { skip: !fs.existsSync("/usr/bin/chromium") },
  async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "private-range-render-")),
      file = path.join(dir, "scan.pdf");
    let handle, browser;
    try {
      const hash = syntheticPdf(file, 100_000_000, false, true);
      handle = await fs.promises.open(file, "r");
      let readBytes = 0;
      const source = {
        byteLength: 100_000_000,
        serverSha256: hash,
        async read(offset, length) {
          assert.ok(length <= 1024 * 1024);
          readBytes += length;
          const bytes = new Uint8Array(length);
          assert.equal(
            (await handle.read(bytes, 0, length, offset)).bytesRead,
            length,
          );
          return bytes;
        },
      };
      const pdfModule = fs.readFileSync(
          "node_modules/pdfjs-dist/legacy/build/pdf.mjs",
        ),
        pdfWorker = Buffer.from(
          boundedPdfWorker(
            fs.readFileSync(
              "node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs",
              "utf8",
            ),
          ),
        );
      const digest = (bytes) =>
        createHash("sha256").update(bytes).digest("hex");
      const assets = {
        pdfModule,
        pdfWorker,
        pdfModuleSha256: digest(pdfModule),
        pdfWorkerSha256: digest(pdfWorker),
      };
      browser = await chromium.launch({
        executablePath: "/usr/bin/chromium",
        headless: true,
      });
      const result = await renderLargePdfPageInBrowser(
        browser,
        source,
        assets,
        1,
        new AbortController().signal,
      );
      assert.equal(result.pageCount, 1);
      assert.equal(result.page, 1);
      assert.equal(result.mediaType, "image/jpeg");
      assert.equal(result.sha256, digest(result.bytes));
      assert.ok(readBytes < 2_000_000);
      const img = await loadImage(result.bytes),
        canvas = createCanvas(img.width, img.height),
        ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0);
      const pixels = ctx.getImageData(0, 0, img.width, img.height).data;
      let colored = 0;
      for (let i = 0; i < pixels.length; i += 4)
        if (pixels[i] < 240 || pixels[i + 1] < 240 || pixels[i + 2] < 240)
          colored++;
      assert.ok(colored > 1000);
      await assert.rejects(
        renderLargePdfPageInBrowser(
          browser,
          source,
          { ...assets, pdfWorkerSha256: "f".repeat(64) },
          1,
          new AbortController().signal,
        ),
      );
      await assert.rejects(
        renderLargePdfPageInBrowser(
          browser,
          source,
          assets,
          2,
          new AbortController().signal,
        ),
      );
      const abort = new AbortController();
      abort.abort();
      await assert.rejects(
        renderLargePdfPageInBrowser(browser, source, assets, 1, abort.signal),
      );
    } finally {
      await browser?.close();
      await handle?.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);
