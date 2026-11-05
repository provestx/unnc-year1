import type { Browser, BrowserContext, Route } from "playwright";
import { IntakeError } from "../../lib/intake/errors";
import { bytesHash } from "../../lib/intake/primitives";
import { inspectDocument } from "../../lib/intake/parsing";
import type { DocumentParser } from "./ports";
import {
  inspectLargeStaticPngRanges,
  inspectLargeJpegRanges,
} from "./large-range-image";

type Source = Parameters<NonNullable<DocumentParser["parseRange"]>>[0];
export type LargeRangeImageRenderer = {
  render(
    source: Source,
    filename: string,
    signal: AbortSignal,
  ): Promise<{
    bytes: Uint8Array;
    mediaType: "image/jpeg";
    sourceMediaType: "image/png" | "image/jpeg";
    sha256: string;
    derivedAnimation?: true;
  }>;
};
const origin = "https://range-image.invalid";

// Static PNG/JPEG candidate. The caller supplies a verified, owner-bound R2
// reader and a trusted isolated browser; this does not enable a public route.
export async function renderLargeStaticImageInBrowser(
  browser: Browser,
  source: Source,
  filename: string,
  signal: AbortSignal,
): Promise<{
  bytes: Uint8Array;
  mediaType: "image/jpeg";
  sourceMediaType: "image/png" | "image/jpeg";
  sha256: string;
  derivedAnimation?: true;
}> {
  if (!browser || typeof browser.newContext !== "function" || signal.aborted)
    throw new IntakeError("INVALID_INPUT");
  const original = /\.png$/i.test(filename)
    ? await inspectLargeStaticPngRanges(source, filename, signal, true)
    : await inspectLargeJpegRanges(source, filename, signal);
  const segments = original.segments ?? [{ start: 0, end: source.byteLength }];
  let context: BrowserContext | undefined,
    expired = false,
    requests = 0,
    transferred = 0;
  const abort = () => {
    expired = true;
    void context?.close().catch(() => {});
  };
  const timer = setTimeout(abort, 120_000);
  signal.addEventListener("abort", abort, { once: true });
  try {
    context = await browser.newContext({
      serviceWorkers: "block",
      acceptDownloads: false,
    });
    if (signal.aborted || expired)
      throw new IntakeError("UNAVAILABLE", 503, true);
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
                "default-src 'none'; connect-src 'self'; img-src blob:",
            },
            body: "<!doctype html><meta charset=utf-8><canvas></canvas>",
          });
        if (
          url.pathname !== "/range" ||
          [...url.searchParams.keys()].sort().join(",") !== "end,start"
        )
          return await route.abort();
        const a = url.searchParams.get("start"),
          b = url.searchParams.get("end");
        if (
          !/^(0|[1-9][0-9]*)$/.test(a ?? "") ||
          !/^[1-9][0-9]*$/.test(b ?? "")
        )
          return await route.abort();
        const start = Number(a),
          end = Number(b),
          length = end - start;
        if (
          !Number.isSafeInteger(start) ||
          !Number.isSafeInteger(end) ||
          length < 1 ||
          length > 1024 * 1024 ||
          end > source.byteLength ||
          !segments.some(
            (segment) => start >= segment.start && end <= segment.end,
          ) ||
          ++requests > 2048 ||
          (transferred += length) > source.byteLength
        )
          return await route.abort();
        const bytes = await source.read(start, length);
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
      async ({ segments, width, height, mediaType }) => {
        const chunks: ArrayBuffer[] = [];
        for (const segment of segments)
          for (
            let start = segment.start;
            start < segment.end;
            start += 1024 * 1024
          ) {
            const end = Math.min(start + 1024 * 1024, segment.end),
              response = await fetch(`/range?start=${start}&end=${end}`);
            if (!response.ok) throw Error();
            const bytes = await response.arrayBuffer();
            if (bytes.byteLength !== end - start) throw Error();
            chunks.push(bytes);
          }
        const image = await createImageBitmap(
          new Blob(chunks, { type: mediaType }),
        );
        try {
          if (image.width !== width || image.height !== height) throw Error();
          const canvas = document.querySelector("canvas")!,
            context = canvas.getContext("2d");
          if (!context) throw Error();
          for (const dimension of [1440, 1152, 922]) {
            const scale = Math.min(1, dimension / Math.max(width, height));
            canvas.width = Math.max(1, Math.ceil(width * scale));
            canvas.height = Math.max(1, Math.ceil(height * scale));
            if (canvas.width * canvas.height > 2_073_600) throw Error();
            context.fillStyle = "white";
            context.fillRect(0, 0, canvas.width, canvas.height);
            context.drawImage(image, 0, 0, canvas.width, canvas.height);
            const value = canvas.toDataURL("image/jpeg", 0.82);
            if (!value.startsWith("data:image/jpeg;base64,")) throw Error();
            const data = value.slice("data:image/jpeg;base64,".length);
            if (data.length <= Math.ceil(250_000 / 3) * 4) return data;
          }
          throw Error();
        } finally {
          image.close();
        }
      },
      {
        segments,
        width: original.width,
        height: original.height,
        mediaType: original.mediaType,
      },
    );
    if (
      signal.aborted ||
      expired ||
      typeof result !== "string" ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(result)
    )
      throw new IntakeError("INVALID_INPUT");
    const bytes = Uint8Array.from(Buffer.from(result, "base64"));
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
      bytes,
      mediaType: "image/jpeg",
      sourceMediaType: original.mediaType,
      sha256: await bytesHash(bytes),
      ...(original.derivedAnimation ? { derivedAnimation: true as const } : {}),
    };
  } catch (error) {
    if (error instanceof IntakeError) throw error;
    throw new IntakeError("UNAVAILABLE", 503, true);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    await context?.close().catch(() => {});
  }
}
