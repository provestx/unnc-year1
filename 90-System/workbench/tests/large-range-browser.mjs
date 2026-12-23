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

test("delayed browser context creation distinguishes timeout from external cancellation", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const payload = Buffer.from("synthetic fixed asset");
  const digest = createHash("sha256").update(payload).digest("hex");
  const assets = {
    pdfModule: payload,
    pdfWorker: payload,
    pdfModuleSha256: digest,
    pdfWorkerSha256: digest,
  };
  for (const external of [false, true]) {
    let begin,
      release,
      closed = false;
    const started = new Promise((resolve) => (begin = resolve));
    const pending = new Promise((resolve) => (release = resolve));
    const controller = new AbortController();
    const result = renderLargePdfPageInBrowser(
      {
        async newContext() {
          begin();
          await pending;
          return {
            async close() {
              closed = true;
            },
          };
        },
      },
      { byteLength: 1000, serverSha256: "a".repeat(64) },
      assets,
      1,
      controller.signal,
    );
    const rejected = assert.rejects(
      result,
      (error) =>
        error.code === "UNAVAILABLE" &&
        error.failureReason === (external ? undefined : "parser_timeout"),
    );
    await started;
    if (external) controller.abort();
    else t.mock.timers.tick(30_000);
    release();
    await rejected;
    assert.equal(closed, true);
  }
});

test("browser range failure cancels queued reads before releasing its slot", async () => {
  let gate,
    started = 0,
    active = 0,
    closed = false,
    releaseRunning,
    fourStarted;
  const barrier = new Promise((resolve) => {
    fourStarted = resolve;
  });
  const hold = new Promise((resolve) => {
    releaseRunning = resolve;
  });
  const payload = Buffer.from("synthetic fixed asset");
  const digest = createHash("sha256").update(payload).digest("hex");
  const browser = {
    async newContext() {
      return {
        async route(_pattern, handler) {
          gate = handler;
        },
        async close() {
          closed = true;
        },
        async newPage() {
          return {
            async goto() {
              const calls = Array.from({ length: 12 }, (_, i) =>
                gate({
                  request: () => ({
                    method: () => "GET",
                    url: () =>
                      `https://range-render.invalid/range?start=${i * 10}&end=${i * 10 + 10}`,
                  }),
                  abort: async () => {},
                  fulfill: async () => {},
                }),
              );
              await barrier;
              // The first R2 read now fails while the other three remain in flight.
              await new Promise((resolve) => setTimeout(resolve, 25));
              assert.equal(started, 4);
              assert.equal(
                active,
                3,
                "already-started reads cannot be cancelled here",
              );
              assert.equal(closed, true);
              releaseRunning();
              await Promise.all(calls);
            },
            async evaluate() {
              throw Error("render interrupted");
            },
          };
        },
      };
    },
  };
  const source = {
    byteLength: 1000,
    serverSha256: "a".repeat(64),
    async read(_offset, length) {
      const index = ++started;
      active++;
      if (started === 4) fourStarted();
      try {
        if (index === 1) {
          await barrier;
          throw Error("private storage failure");
        }
        await hold;
        return new Uint8Array(length);
      } finally {
        active--;
      }
    },
  };
  await assert.rejects(
    renderLargePdfPageInBrowser(
      browser,
      source,
      {
        pdfModule: payload,
        pdfWorker: payload,
        pdfModuleSha256: digest,
        pdfWorkerSha256: digest,
      },
      1,
      new AbortController().signal,
    ),
    (error) =>
      error.code === "UNAVAILABLE" &&
      error.failureReason === "parser_render" &&
      !error.message.includes("private"),
  );
  assert.equal(started, 4);
  assert.equal(active, 0);
});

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

test("scan renders one page ahead, but never commits beyond a failed checkpoint", async () => {
  const { renderLargePdfPagesInBrowser } = await largeRangeApi();
  const jpeg = createCanvas(16, 16).toBuffer("image/jpeg");
  const hash = createHash("sha256").update(jpeg).digest("hex");
  for (const failure of ["none", "save", "render", "cancel"]) {
    const events = [];
    const controller = new AbortController();
    const page = {
      async goto() {},
      async evaluate(_fn, args) {
        if (!args?.number) return 3;
        const n = args.number;
        assert.equal(args.compact, failure === "none");
        events.push("render" + n);
        if (n === 2 && failure === "render") throw Error("render");
        if (n === 2 && failure === "cancel") controller.abort();
        return jpeg.toString("base64");
      },
    };
    const work = renderLargePdfPagesInBrowser(
      {
        async newContext() {
          return {
            async route() {},
            async newPage() {
              return page;
            },
            async close() {},
          };
        },
      },
      { byteLength: 1000, serverSha256: hash },
      {
        pdfModule: jpeg,
        pdfWorker: jpeg,
        pdfModuleSha256: hash,
        pdfWorkerSha256: hash,
      },
      [1, 2, 3],
      controller.signal,
      async ({ page: n }) => {
        events.push("save" + n);
        await new Promise((resolve) => setImmediate(resolve));
        if (failure === "save") throw Error("write");
        events.push("done" + n);
      },
      failure === "none",
    );
    if (failure === "none") {
      assert.deepEqual(
        (await work).map((x) => x.page),
        [1, 2, 3],
      );
      assert.deepEqual(events, [
        "render1",
        "save1",
        "render2",
        "done1",
        "save2",
        "render3",
        "done2",
        "save3",
        "done3",
      ]);
    } else {
      await assert.rejects(work);
      assert.deepEqual(events, [
        "render1",
        "save1",
        "render2",
        ...(failure === "save" ? [] : ["done1"]),
      ]);
    }
  }
});

test("renderLargePdfPagesInBrowser advances startTier after a page downgrades to a smaller JPEG tier", async () => {
  const { renderLargePdfPagesInBrowser } = await largeRangeApi();
  const seenStartTiers = [];
  const tinyJpeg = createCanvas(4, 4).toBuffer("image/jpeg").toString("base64");
  const payload = Buffer.from("synthetic fixed asset");
  const digest = createHash("sha256").update(payload).digest("hex");
  const page = {
    async goto() {},
    async exposeFunction() {},
    async route() {},
    async setContent() {},
    async addScriptTag() {},
    async evaluate(_fn, arg) {
      if (arg && typeof arg === "object" && "maxPage" in arg) return 3;
      if (arg && typeof arg === "object" && "number" in arg) {
        seenStartTiers.push({ page: arg.number, startTier: arg.startTier });
        return {
          data: tinyJpeg,
          tierIndex: arg.number === 1 ? 2 : arg.startTier,
        };
      }
      return undefined;
    },
    async close() {},
  };
  const browser = {
    async newContext() {
      return {
        async route() {},
        async newPage() {
          return page;
        },
        async close() {},
      };
    },
  };
  const source = {
    byteLength: 1024,
    serverSha256: digest,
    async read() {
      return new Uint8Array(10);
    },
  };
  const out = await renderLargePdfPagesInBrowser(
    browser,
    source,
    {
      pdfModule: payload,
      pdfWorker: payload,
      pdfModuleSha256: digest,
      pdfWorkerSha256: digest,
    },
    [1, 2, 3],
    new AbortController().signal,
  );
  assert.equal(out.length, 3);
  assert.deepEqual(seenStartTiers, [
    { page: 1, startTier: 0 },
    { page: 2, startTier: 2 },
    { page: 3, startTier: 2 },
  ]);
});
