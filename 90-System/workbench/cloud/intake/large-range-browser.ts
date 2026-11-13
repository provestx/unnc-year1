import type { Browser, BrowserContext, Route } from "playwright";
import { IntakeError } from "../../lib/intake/errors";
import { boundedRangeRead } from "./range-read-pool";
import { bytesHash } from "../../lib/intake/primitives";
import { inspectDocument } from "../../lib/intake/parsing";
import type { DocumentParser } from "./ports";

type Source = Parameters<NonNullable<DocumentParser["parseRange"]>>[0];
export type LargeRangePdfEngineAssets = {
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
export type LargeRangePdfRenderer = {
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
  ): Promise<readonly LargeRangePdfPageImage[]>;
};
const origin = "https://range-render.invalid";

// Isolated candidate. The browser is supplied by trusted assembly; the caller
// must already hold an owner-bound, immutable R2 source proof. Scripts must be
// fixed, build-verified assets, never supplied by the document or client.
// This module creates no binding, credentials, public route, or model request.
export async function renderLargePdfPageInBrowser(
  browser: Browser,
  source: Source,
  assets: LargeRangePdfEngineAssets,
  pageNumber: number,
  signal: AbortSignal,
): Promise<{
  page: number;
  pageCount: number;
  bytes: Uint8Array;
  sha256: string;
  mediaType: "image/jpeg";
}> {
  if (
    !browser ||
    typeof browser.newContext !== "function" ||
    !/^[a-f0-9]{64}$/.test(source.serverSha256) ||
    !Number.isSafeInteger(source.byteLength) ||
    source.byteLength < 1 ||
    source.byteLength > 100_000_000 ||
    !Number.isSafeInteger(pageNumber) ||
    pageNumber < 1 ||
    pageNumber > 2000 ||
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
  const localAbort = new AbortController();
  const combined = AbortSignal.any([signal, localAbort.signal]);
  const abort = () => {
    expired = true;
    localAbort.abort();
    void context?.close().catch(() => {});
  };
  const timer = setTimeout(() => {
    timedOut = true;
    abort();
  }, 30_000);
  signal.addEventListener("abort", abort, { once: true });
  try {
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
                "default-src 'none'; script-src 'self'; connect-src 'self'; worker-src 'self' blob:; img-src data: blob:",
            },
            body: "<!doctype html><meta charset=utf-8><canvas></canvas>",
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
    const result = await page.evaluate(
      async ({ size, number }) => {
        const moduleUrl = "/pdf.mjs",
          pdf = await import(/* @vite-ignore */ moduleUrl);
        pdf.GlobalWorkerOptions.workerSrc = "/pdf.worker.mjs";
        const range = new pdf.PDFDataRangeTransport(size, null);
        let task: ReturnType<typeof pdf.getDocument> | undefined;
        range.requestDataRange = (start: number, end: number) => {
          void fetch(`/range?start=${start}&end=${end}`)
            .then((response) => {
              if (!response.ok) throw Error();
              return response.arrayBuffer();
            })
            .then((value) => range.onDataRange(start, new Uint8Array(value)))
            .catch(() => {
              void task?.destroy();
            });
        };
        try {
          task = pdf.getDocument({
            range,
            rangeChunkSize: 65536,
            disableAutoFetch: true,
            disableStream: true,
            isEvalSupported: false,
            enableXfa: false,
            disableFontFace: true,
            stopAtErrors: true,
            maxImageSize: 40_000_000,
            verbosity: 0,
          });
          const doc = await task!.promise;
          if (
            !Number.isSafeInteger(doc.numPages) ||
            doc.numPages < number ||
            doc.numPages > 2000
          )
            throw Error();
          const pdfPage = await doc.getPage(number),
            base = pdfPage.getViewport({ scale: 1 }),
            canvas = document.querySelector("canvas")!;
          for (const dimension of [1440, 1152, 922]) {
            const viewport = pdfPage.getViewport({
              scale: Math.min(2, dimension / Math.max(base.width, base.height)),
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
            const encoded = canvas.toDataURL("image/jpeg", 0.82);
            if (!encoded.startsWith("data:image/jpeg;base64,")) throw Error();
            const data = encoded.slice("data:image/jpeg;base64,".length);
            if (data.length <= Math.ceil(250_000 / 3) * 4)
              return { pageCount: doc.numPages, data };
          }
          throw Error();
        } finally {
          await task?.destroy();
        }
      },
      { size: source.byteLength, number: pageNumber },
    );
    if (
      signal.aborted ||
      expired ||
      !result ||
      !Number.isSafeInteger(result.pageCount) ||
      result.pageCount < pageNumber ||
      result.pageCount > 2000 ||
      typeof result.data !== "string" ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(result.data)
    )
      throw new IntakeError("INVALID_INPUT");
    const bytes = Uint8Array.from(Buffer.from(result.data, "base64"));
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
    return {
      page: pageNumber,
      pageCount: result.pageCount,
      bytes,
      sha256: await bytesHash(bytes),
      mediaType: "image/jpeg",
    };
  } catch (error) {
    if (error instanceof IntakeError) throw error;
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
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    await context?.close().catch(() => {});
  }
}
