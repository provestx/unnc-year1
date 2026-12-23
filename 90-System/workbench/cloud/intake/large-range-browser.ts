import { OcrStepError, type OcrStep } from "./ocr-diagnostics";
import type { Browser, BrowserContext, Route } from "playwright";
import { IntakeError } from "../../lib/intake/errors";
import { boundedRangeRead } from "./range-read-pool";
import { bytesHash } from "../../lib/intake/primitives";
import { inspectDocument } from "../../lib/intake/parsing";
import { initPageOcr, type PageOcrAssets } from "./page-ocr";
import type { DocumentParser } from "./ports";

type Source = Parameters<NonNullable<DocumentParser["parseRange"]>>[0];
export type LargeRangePdfEngineAssets = {
  pageOcr?: () => Promise<PageOcrAssets>;
  pdfModule: Uint8Array;
  pdfWorker: Uint8Array;
  pdfModuleSha256: string;
  pdfWorkerSha256: string;
};
export type LargeRangePdfPageImage = {
  page: number;
  pageCount: number;
  bytes: Uint8Array;
  sha256: string;
  mediaType: "image/jpeg";
};
export type PageText = { page: number; pageCount: number; text: string };
export type LargeRangePdfRenderer = {
  readText?(
    source: Source,
    pages: readonly number[],
    signal: AbortSignal,
    save: (page: PageText) => Promise<void>,
  ): Promise<void>;
  render(
    source: Source,
    page: number,
    signal: AbortSignal,
  ): Promise<LargeRangePdfPageImage>;
  renderPages?(
    source: Source,
    pages: readonly number[],
    signal: AbortSignal,
    onRendered?: (image: LargeRangePdfPageImage) => Promise<void>,
    compactOcr?: boolean,
  ): Promise<readonly LargeRangePdfPageImage[]>;
};
const origin = "https://range-render.invalid";

// Isolated candidate. The browser is supplied by trusted assembly; the caller
// must already hold an owner-bound, immutable R2 source proof. Scripts must be
// fixed, build-verified assets, never supplied by the document or client.
// This module creates no binding, credentials, public route, or model request.
export async function renderLargePdfPagesInBrowser(
  browser: Browser,
  source: Source,
  assets: LargeRangePdfEngineAssets,
  pageNumbers: readonly number[],
  signal: AbortSignal,
  onRendered?: (image: LargeRangePdfPageImage) => Promise<void>,
  compactOcr = false,
  readText?: (page: PageText) => Promise<void>,
): Promise<LargeRangePdfPageImage[]> {
  if (
    !browser ||
    typeof browser.newContext !== "function" ||
    !/^[a-f0-9]{64}$/.test(source.serverSha256) ||
    !Number.isSafeInteger(source.byteLength) ||
    source.byteLength < 1 ||
    source.byteLength > 100_000_000 ||
    !Array.isArray(pageNumbers) ||
    pageNumbers.length < 1 ||
    pageNumbers.length > 32 ||
    !pageNumbers.every(
      (pageNumber) =>
        Number.isSafeInteger(pageNumber) &&
        pageNumber >= 1 &&
        pageNumber <= 2000,
    ) ||
    signal.aborted ||
    !(assets?.pdfModule instanceof Uint8Array) ||
    !(assets.pdfWorker instanceof Uint8Array) ||
    assets.pdfModule.length < 1 ||
    assets.pdfWorker.length < 1 ||
    assets.pdfModule.length + assets.pdfWorker.length > 4 * 1024 * 1024 ||
    !/^[a-f0-9]{64}$/.test(assets.pdfModuleSha256) ||
    !/^[a-f0-9]{64}$/.test(assets.pdfWorkerSha256) ||
    (await bytesHash(assets.pdfModule)) !== assets.pdfModuleSha256 ||
    (await bytesHash(assets.pdfWorker)) !== assets.pdfWorkerSha256
  )
    throw new IntakeError("INVALID_INPUT");
  let context: BrowserContext | undefined,
    calls = 0,
    transferred = 0,
    expired = false,
    timedOut = false;
  let step: OcrStep = "assets";
  const localAbort = new AbortController();
  const combined = AbortSignal.any([signal, localAbort.signal]);
  const abort = () => {
    expired = true;
    localAbort.abort();
    void context?.close().catch(() => {});
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const resetTimer = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      abort();
    }, 30_000);
  };
  resetTimer();
  signal.addEventListener("abort", abort, { once: true });
  try {
    const engine =
      readText && assets.pageOcr ? await assets.pageOcr() : undefined;
    if (readText && !engine) throw new IntakeError("UNAVAILABLE", 503);
    step = "context";
    context = await browser.newContext({
      serviceWorkers: "block",
      acceptDownloads: false,
    });
    if (signal.aborted || expired)
      throw new IntakeError(
        "UNAVAILABLE",
        503,
        true,
        !signal.aborted && timedOut ? "parser_timeout" : undefined,
      );
    const gate = async (route: Route) => {
      try {
        const request = route.request(),
          url = new URL(request.url());
        if (
          signal.aborted ||
          expired ||
          request.method() !== "GET" ||
          url.origin !== origin ||
          url.hash
        )
          return await route.abort();
        if (url.pathname === "/" && !url.search)
          return await route.fulfill({
            status: 200,
            contentType: "text/html",
            headers: {
              "Content-Security-Policy":
                "default-src 'none'; script-src 'self'" +
                (engine ? " 'wasm-unsafe-eval'" : "") +
                "; connect-src 'self'; worker-src 'self' blob:; img-src data: blob:",
            },
            body:
              "<!doctype html><meta charset=utf-8><canvas></canvas>" +
              (engine ? '<script src="/core.js"></script>' : ""),
          });
        if (
          !url.search &&
          (url.pathname === "/pdf.mjs" || url.pathname === "/pdf.worker.mjs")
        )
          return await route.fulfill({
            status: 200,
            contentType: "text/javascript",
            body: Buffer.from(
              url.pathname === "/pdf.mjs" ? assets.pdfModule : assets.pdfWorker,
            ),
          });
        // Bound each intercepted browser response, including base64 protocol
        // overhead. Never expose a file selector or proxy an arbitrary URL.
        if (engine && engine.has(url.pathname)) {
          const data = engine.get(url.pathname)!;
          if (url.pathname === "/core.js" && !url.search)
            return await route.fulfill({
              status: 200,
              contentType: "text/javascript",
              body: Buffer.from(data),
            });
          const part = /^\?part=([0-9])$/.exec(url.search);
          if (!part || url.pathname === "/core.js") return await route.abort();
          const length = 512 * 1024;
          const start = Number(part[1]) * length;
          if (start >= data.length) return await route.abort();
          return await route.fulfill({
            status: 200,
            contentType: "application/octet-stream",
            body: Buffer.from(data.subarray(start, start + length)),
          });
        }
        if (
          url.pathname !== "/range" ||
          [...url.searchParams.keys()].sort().join(",") !== "end,start"
        )
          return await route.abort();
        const startText = url.searchParams.get("start"),
          endText = url.searchParams.get("end");
        if (
          !/^(0|[1-9][0-9]*)$/.test(startText ?? "") ||
          !/^[1-9][0-9]*$/.test(endText ?? "")
        )
          return await route.abort();
        const start = Number(startText),
          end = Number(endText),
          length = end - start;
        if (
          !Number.isSafeInteger(start) ||
          !Number.isSafeInteger(end) ||
          length < 1 ||
          length > 1024 * 1024 ||
          end > source.byteLength ||
          ++calls > 4096 ||
          (transferred += length) > 512 * 1024 * 1024
        )
          return await route.abort();
        const bytes = await boundedRangeRead(
          combined,
          async () => {
            const value = await source.read(start, length);
            if (!(value instanceof Uint8Array) || value.length !== length)
              throw new IntakeError("UNAVAILABLE", 503, true);
            return value;
          },
          abort,
        );
        if (
          signal.aborted ||
          expired ||
          !(bytes instanceof Uint8Array) ||
          bytes.length !== length
        )
          return await route.abort();
        return await route.fulfill({
          status: 200,
          contentType: "application/octet-stream",
          body: Buffer.from(bytes),
        });
      } catch {
        abort();
        await route.abort().catch(() => {});
      }
    };
    await context.route("**/*", gate);
    const page = await context.newPage();
    await page.goto(origin + "/", {
      timeout: 30_000,
      waitUntil: "domcontentloaded",
    });
    step = "document";
    const pageCount = await page.evaluate(
      async ({ size, maxPage }) => {
        const moduleUrl = "/pdf.mjs",
          pdf = await import(/* @vite-ignore */ moduleUrl);
        pdf.GlobalWorkerOptions.workerSrc = "/pdf.worker.mjs";
        const range = new pdf.PDFDataRangeTransport(size, null);
        const holder: {
          task?: ReturnType<typeof pdf.getDocument>;
        } = {};
        const RANGE_CHUNK_BYTES = 65_536;
        const MAX_RANGE_FETCH = 1024 * 1024;
        range.requestDataRange = (start: number, end: number) => {
          void (async () => {
            for (let at = start; at < end; at += MAX_RANGE_FETCH) {
              const stop = Math.min(end, at + MAX_RANGE_FETCH);
              const response = await fetch(`/range?start=${at}&end=${stop}`);
              if (!response.ok) throw Error();
              const value = await response.arrayBuffer();
              range.onDataRange(at, new Uint8Array(value));
            }
          })().catch(() => {
            void holder.task?.destroy();
          });
        };
        const task = pdf.getDocument({
          range,
          rangeChunkSize: RANGE_CHUNK_BYTES,
          disableAutoFetch: true,
          disableStream: true,
          isEvalSupported: false,
          enableXfa: false,
          disableFontFace: true,
          stopAtErrors: true,
          maxImageSize: 40_000_000,
          verbosity: 0,
        });
        holder.task = task;
        const doc = await task.promise;
        if (
          !Number.isSafeInteger(doc.numPages) ||
          doc.numPages < maxPage ||
          doc.numPages > 2000
        ) {
          await task.destroy();
          throw Error();
        }
        (
          globalThis as unknown as {
            __unncRangePdf?: { task: typeof task; doc: typeof doc };
          }
        ).__unncRangePdf = { task, doc };
        return doc.numPages as number;
      },
      { size: source.byteLength, maxPage: Math.max(...pageNumbers) },
    );
    const rendered: LargeRangePdfPageImage[] = [];
    try {
      if (readText) {
        resetTimer();
        step = "init";
        try {
          await page.evaluate(
            initPageOcr,
            Object.fromEntries(
              [...engine!].map(([path, data]) => [path, data.length]),
            ),
          );
        } catch (error) {
          throw new OcrStepError("init", error);
        }
      }
      let tierStart = 0;
      const renderPage = async (pageNumber: number) => {
        if (signal.aborted || expired)
          throw new IntakeError(
            "UNAVAILABLE",
            503,
            true,
            !signal.aborted && timedOut ? "parser_timeout" : undefined,
          );
        resetTimer();
        const data = await page.evaluate(
          async ({ number, compact, ocr, startTier }) => {
            const holder = (
              globalThis as unknown as {
                __unncRangePdf?: {
                  doc: {
                    getPage(n: number): Promise<{
                      getViewport(opts: { scale: number }): {
                        width: number;
                        height: number;
                      };
                      render(opts: {
                        canvas: HTMLCanvasElement;
                        viewport: { width: number; height: number };
                        background: string;
                        annotationMode: number;
                      }): { promise: Promise<void> };
                      cleanup?(): void;
                    }>;
                  };
                };
              }
            ).__unncRangePdf;
            if (!holder) throw Error();
            const pdfPage = await holder.doc.getPage(number);
            try {
              const base = pdfPage.getViewport({ scale: 1 }),
                canvas = document.querySelector("canvas")!;
              const tiers: readonly [number, number][] = [
                ...(ocr
                  ? ([[1440, 1]] as [number, number][])
                  : compact
                    ? ([
                        [1152, 0.72],
                        [922, 0.68],
                      ] as [number, number][])
                    : ([
                        [1440, 0.82],
                        [1152, 0.8],
                        [922, 0.76],
                      ] as [number, number][])),
                [768, 0.7],
                [640, 0.62],
              ];
              const firstTier = ocr
                ? 0
                : Math.min(Math.max(0, startTier), tiers.length - 1);
              for (
                let tierIndex = firstTier;
                tierIndex < tiers.length;
                tierIndex += 1
              ) {
                const [dimension, quality] = tiers[tierIndex];
                const viewport = pdfPage.getViewport({
                  scale: Math.min(
                    2,
                    dimension / Math.max(base.width, base.height),
                  ),
                });
                canvas.width = Math.ceil(viewport.width);
                canvas.height = Math.ceil(viewport.height);
                if (
                  !canvas.width ||
                  !canvas.height ||
                  canvas.width * canvas.height > 2_073_600
                )
                  throw Error();
                await pdfPage.render({
                  canvas,
                  viewport,
                  background: "#fff",
                  annotationMode: 0,
                }).promise;
                if (ocr) {
                  const read = (
                    globalThis as unknown as {
                      readScan: (canvas: HTMLCanvasElement) => string;
                    }
                  ).readScan;
                  return { text: read(canvas) };
                }
                const encoded = canvas.toDataURL("image/jpeg", quality);
                if (!encoded.startsWith("data:image/jpeg;base64,"))
                  throw Error();
                const encodedData = encoded.slice(
                  "data:image/jpeg;base64,".length,
                );
                if (encodedData.length <= Math.ceil(250_000 / 3) * 4)
                  return { data: encodedData, tierIndex };
              }
              throw Error();
            } finally {
              pdfPage.cleanup?.();
            }
          },
          {
            number: pageNumber,
            compact: compactOcr,
            ocr: !!readText,
            startTier: tierStart,
          },
        );
        if (readText) {
          if (
            signal.aborted ||
            expired ||
            !Number.isSafeInteger(pageCount) ||
            pageCount < pageNumber ||
            !data ||
            typeof data !== "object" ||
            !("text" in data) ||
            typeof data.text !== "string" ||
            data.text.length > 32000
          )
            throw new IntakeError("INVALID_INPUT");
          return { page: pageNumber, pageCount, text: data.text };
        }
        const encoded =
          typeof data === "string"
            ? data
            : data &&
                typeof data === "object" &&
                "data" in data &&
                typeof data.data === "string"
              ? data.data
              : null;
        if (
          data &&
          typeof data === "object" &&
          "tierIndex" in data &&
          typeof data.tierIndex === "number" &&
          Number.isSafeInteger(data.tierIndex) &&
          data.tierIndex > tierStart
        )
          tierStart = data.tierIndex;
        if (
          signal.aborted ||
          expired ||
          !Number.isSafeInteger(pageCount) ||
          pageCount < pageNumber ||
          pageCount > 2000 ||
          typeof encoded !== "string" ||
          !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)
        )
          throw new IntakeError("INVALID_INPUT");
        const bytes = Uint8Array.from(Buffer.from(encoded, "base64"));
        if (!bytes.length || bytes.length > 250_000)
          throw new IntakeError("INVALID_INPUT", 413);
        const image = inspectDocument(bytes, "preview.jpg");
        if (
          image.mediaType !== "image/jpeg" ||
          !image.width ||
          !image.height ||
          image.width * image.height > 2_073_600
        )
          throw new IntakeError("INVALID_INPUT");
        const visual: LargeRangePdfPageImage = {
          page: pageNumber,
          pageCount,
          bytes,
          sha256: await bytesHash(bytes),
          mediaType: "image/jpeg",
        };
        return visual;
      };
      if (readText) {
        for (const number of pageNumbers) {
          step = "page";
          const item = await renderPage(number);
          if (!("text" in item)) throw new IntakeError("INVALID_INPUT");
          step = "save";
          await readText(item);
        }
        return [];
      }
      const renderImage = async (number: number) => {
        const item = await renderPage(number);
        if ("text" in item) throw new IntakeError("INVALID_INPUT");
        return item;
      };
      let visual = await renderImage(pageNumbers[0]);
      for (let index = 0; index < pageNumbers.length; index++) {
        if (signal.aborted || expired)
          throw new IntakeError(
            "UNAVAILABLE",
            503,
            true,
            timedOut ? "parser_timeout" : undefined,
          );
        // Keep at most one speculative render. Only the current page may
        // write, and a later render failure must not race its checkpoint.
        const [saved, following] = await Promise.allSettled([
          onRendered?.(visual),
          index + 1 < pageNumbers.length
            ? renderImage(pageNumbers[index + 1])
            : undefined,
        ]);
        if (saved.status === "rejected") throw saved.reason;
        if (following.status === "rejected") throw following.reason;
        if (signal.aborted || expired)
          throw new IntakeError(
            "UNAVAILABLE",
            503,
            true,
            timedOut ? "parser_timeout" : undefined,
          );
        rendered.push(visual);
        if (following.value) visual = following.value;
      }
    } finally {
      await page
        .evaluate(async () => {
          const g = globalThis as unknown as {
            __unncRangePdf?: { task?: { destroy(): Promise<void> } };
          };
          const task = g.__unncRangePdf?.task;
          delete g.__unncRangePdf;
          await task?.destroy();
        })
        .catch(() => {});
    }
    return rendered;
  } catch (error) {
    if (error instanceof IntakeError) throw error;
    if (readText && !signal.aborted && !timedOut)
      throw new OcrStepError(step, error);
    throw new IntakeError(
      "UNAVAILABLE",
      503,
      true,
      signal.aborted
        ? undefined
        : timedOut
          ? "parser_timeout"
          : "parser_render",
    );
  } finally {
    localAbort.abort();
    if (timer) clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    await context?.close().catch(() => {});
  }
}

export async function renderLargePdfPageInBrowser(
  browser: Browser,
  source: Source,
  assets: LargeRangePdfEngineAssets,
  pageNumber: number,
  signal: AbortSignal,
): Promise<LargeRangePdfPageImage> {
  const [visual] = await renderLargePdfPagesInBrowser(
    browser,
    source,
    assets,
    [pageNumber],
    signal,
  );
  if (!visual) throw new IntakeError("UNAVAILABLE", 503, true, "parser_render");
  return visual;
}
