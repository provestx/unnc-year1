import type { PDFDocumentProxy } from "pdfjs-dist";
import { IntakeClientError } from "./client";
import type { PdfJsAdapter } from "./parsing";
import { IntakeError } from "./errors";
import {
  MAX_NEW_UPLOAD_BYTES,
  MAX_EXISTING_UPLOAD_BYTES,
  ARCHIVED_OCR_PAGE_IMAGE_BUDGET,
  ordinaryCombinedLimit,
  stagedImageBudget,
} from "./upload-limits";

export function selectPreparedPdfImages(
  fileSize: number,
  pages: readonly { png: Blob; jpeg: Blob | null }[],
  firstPage = 1,
  allowLarge = false,
  archivedPage = false,
): File[] {
  if (!Number.isSafeInteger(firstPage) || firstPage < 1 || firstPage > 2000)
    throw new IntakeError("INVALID_INPUT");
  // Archived OCR pairs two individually uploaded pages. Even on a legacy
  // 100 MB original their combined size must fit before the second upload.
  const staged = stagedImageBudget(fileSize);
  const available = archivedPage
    ? Math.min(ARCHIVED_OCR_PAGE_IMAGE_BUDGET, Math.floor(staged / 2))
    : allowLarge && (firstPage > 1 || fileSize > 20 * 1024 * 1024)
      ? staged
      : Math.min(
          staged,
          ordinaryCombinedLimit(fileSize, "source.pdf") - fileSize,
        );
  if (
    fileSize > (allowLarge ? MAX_EXISTING_UPLOAD_BYTES : MAX_NEW_UPLOAD_BYTES)
  )
    throw new IntakeError("INVALID_INPUT", 413);
  if (!Number.isSafeInteger(fileSize) || fileSize < 1 || available < 1)
    throw new IntakeError("INVALID_INPUT", 413);
  const chosen = pages.map(({ png }) => png);
  if (chosen.some((blob) => blob.type !== "image/png" || !blob.size))
    throw new IntakeError("INVALID_INPUT");
  let total = chosen.reduce((sum, blob) => sum + blob.size, 0);
  const alternatives = pages
    .map(({ png, jpeg }, index) => ({
      index,
      jpeg,
      saving:
        jpeg?.type === "image/jpeg" && jpeg.size > 0 ? png.size - jpeg.size : 0,
    }))
    .filter((item) => item.saving > 0)
    .sort((a, b) => (archivedPage ? a.index - b.index : b.saving - a.saving));
  for (const item of alternatives) {
    if (!archivedPage && total <= available) break;
    chosen[item.index] = item.jpeg!;
    total -= item.saving;
  }
  if (total > available) throw new IntakeError("INVALID_INPUT", 413);
  return chosen.map(
    (blob, index) =>
      new File(
        [blob],
        `page-${index + firstPage}.${blob.type === "image/jpeg" ? "jpg" : "png"}`,
        { type: blob.type },
      ),
  );
}

// Retry at bounded, still-readable page dimensions only when the combined
// derived images exceed the unchanged upload byte limit.
export async function fitPreparedPdfImages(
  fileSize: number,
  render: (
    maxDimension: number,
  ) => Promise<readonly { png: Blob; jpeg: Blob | null }[]>,
  signal: AbortSignal,
  firstPage = 1,
  allowLarge = false,
  archivedPage = false,
): Promise<File[]> {
  if (
    !Number.isSafeInteger(fileSize) ||
    fileSize < 1 ||
    fileSize >
      (allowLarge ? MAX_EXISTING_UPLOAD_BYTES : MAX_NEW_UPLOAD_BYTES) ||
    (!allowLarge && fileSize > 20 * 1024 * 1024)
  )
    throw new IntakeError("INVALID_INPUT", 413);
  for (const dimension of [1440, 1152, 922]) {
    if (signal.aborted) throw new IntakeError("UNAVAILABLE", 503, true);
    const pages = await render(dimension);
    try {
      return selectPreparedPdfImages(
        fileSize,
        pages,
        firstPage,
        allowLarge,
        archivedPage,
      );
    } catch (error) {
      if (
        !(error instanceof IntakeError) ||
        error.status !== 413 ||
        dimension === 922
      )
        throw error;
    }
  }
  throw new IntakeError("INVALID_INPUT", 413);
}

export async function preparePdfUploadOrOriginal(
  file: File,
  originalOnly = false,
  prepare = preparePdfUpload,
): Promise<{
  images: File[];
  originalOnly: boolean;
  continuationPages?: number;
}> {
  if (originalOnly) return { images: [], originalOnly: true };
  try {
    if (prepare === preparePdfUpload && /\.pdf$/i.test(file.name)) {
      const prepared = await preparePdfUploadDetails(file, 1, true);
      return {
        images: prepared.images,
        originalOnly: false,
        ...(prepared.totalPages > 8 && prepared.images.length === 8
          ? { continuationPages: prepared.totalPages }
          : {}),
      };
    }
    return { images: await prepare(file), originalOnly: false };
  } catch (error) {
    if (
      error instanceof IntakeClientError &&
      ((error.code === "UNAVAILABLE" &&
        error.uploadIssue === "pdf_preparation") ||
        (error.code === "INVALID_INPUT" &&
          error.uploadIssue === "pdf_resource_limit" &&
          /\.pdf$/i.test(file.name) &&
          file.size <= 20 * 1024 * 1024))
    )
      return { images: [], originalOnly: true };
    throw error;
  }
}

export async function preparePdfUpload(file: File): Promise<File[]> {
  return (await preparePdfUploadDetails(file, 1, false)).images;
}

// Prepare one bounded page range; transport and durable batch authorization
// remain the caller's responsibility.
export async function preparePdfUploadBatch(
  file: File,
  firstPage: number,
): Promise<File[]> {
  // The upload already exists. This reads only the missing pages after the
  // caller matched the authenticated original hash and staged page count.
  return (
    await preparePdfUploadDetails(
      file,
      firstPage,
      false,
      false,
      undefined,
      true,
    )
  ).images;
}
export async function prepareArchivedPdfBatch(
  file: File,
  firstPage: number,
  signal?: AbortSignal,
): Promise<File[]> {
  return (
    await preparePdfUploadDetails(
      file,
      firstPage,
      false,
      true,
      signal,
      true,
      true,
    )
  ).images;
}
async function preparePdfUploadDetails(
  file: File,
  firstPage: number,
  probeAll: boolean,
  forceRender = false,
  signal?: AbortSignal,
  allowLarge = false,
  archivedPage = false,
): Promise<{ images: File[]; totalPages: number }> {
  if (!Number.isSafeInteger(firstPage) || firstPage < 1 || firstPage > 2000)
    throw new IntakeClientError("INVALID_INPUT");
  if (!/\.pdf$/i.test(file.name)) return { images: [], totalPages: 0 };
  try {
    let images: File[] = [];
    const renderPages = async (value: unknown, signal: AbortSignal) => {
      const pdf = value as PDFDocumentProxy;
      images = await fitPreparedPdfImages(
        file.size,
        async (dimension) => {
          const pages: { png: Blob; jpeg: Blob | null }[] = [];
          if (firstPage > pdf.numPages) throw new IntakeError("INVALID_INPUT");
          for (
            let number = firstPage;
            number <=
            Math.min(firstPage + (archivedPage ? 0 : 7), pdf.numPages);
            number++
          ) {
            if (signal.aborted) throw new Error();
            const page = await pdf.getPage(number);
            const base = page.getViewport({ scale: 1 });
            const viewport = page.getViewport({
              scale: Math.min(2, dimension / Math.max(base.width, base.height)),
            });
            const canvas = document.createElement("canvas");
            canvas.width = Math.ceil(viewport.width);
            canvas.height = Math.ceil(viewport.height);
            if (
              !canvas.width ||
              !canvas.height ||
              canvas.width * canvas.height > 40_000_000
            )
              throw new Error();
            const task = page.render({
              canvas,
              viewport,
              background: "#fff",
              annotationMode: 0,
            });
            const cancel = () => task.cancel();
            signal.addEventListener("abort", cancel, { once: true });
            try {
              await task.promise;
              const blob = await new Promise<Blob | null>((resolve) =>
                canvas.toBlob(resolve, "image/png"),
              );
              if (!blob || signal.aborted) throw new Error();
              const jpeg = await new Promise<Blob | null>((resolve) =>
                canvas.toBlob(resolve, "image/jpeg", 0.82),
              );
              if (signal.aborted) throw new Error();
              pages.push({ png: blob, jpeg });
            } finally {
              signal.removeEventListener("abort", cancel);
              canvas.width = canvas.height = 0;
            }
          }
          return pages;
        },
        signal,
        firstPage,
        allowLarge,
        archivedPage,
      );
    };
    if (allowLarge && file.size > 20 * 1024 * 1024) {
      if (file.size > MAX_EXISTING_UPLOAD_BYTES)
        throw new IntakeError("INVALID_INPUT", 413);
      // PDF.js may still allocate a buffer for its range cache in the browser;
      // the server never buffers the original or trusts these screenshots as
      // proof that the rendering was faithful.
      // @ts-expect-error PDF.js side-effect worker does not ship declarations.
      await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
      const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
      const transport = new pdfjs.PDFDataRangeTransport(file.size, null);
      const controller = new AbortController();
      let task: ReturnType<typeof pdfjs.getDocument> | undefined;
      const abortFromCaller = () => {
        controller.abort();
        void task?.destroy();
      };
      signal?.addEventListener("abort", abortFromCaller, { once: true });
      if (signal?.aborted) abortFromCaller();
      transport.requestDataRange = (begin, end) => {
        void file
          .slice(begin, end)
          .arrayBuffer()
          .then((buffer) => {
            if (!controller.signal.aborted && buffer.byteLength === end - begin)
              transport.onDataRange(begin, new Uint8Array(buffer));
            else throw new Error("incomplete range");
          })
          .catch(() => {
            controller.abort();
            void task?.destroy();
          });
      };
      const timer = setTimeout(() => {
        controller.abort();
        void task?.destroy();
      }, 120_000);
      try {
        if (controller.signal.aborted)
          throw new IntakeError("UNAVAILABLE", 503, true);
        task = pdfjs.getDocument({
          range: transport,
          rangeChunkSize: 1024 * 1024,
          disableAutoFetch: true,
          disableStream: true,
          isEvalSupported: false,
          enableXfa: false,
          useWorkerFetch: false,
          useSystemFonts: false,
          disableFontFace: true,
          stopAtErrors: true,
          maxImageSize: 40_000_000,
          verbosity: 0,
        } as Parameters<typeof pdfjs.getDocument>[0]);
        const document = await task.promise;
        if (
          !Number.isSafeInteger(document.numPages) ||
          document.numPages < 1 ||
          document.numPages > 2000
        )
          throw new IntakeError("INVALID_INPUT", 413);
        await renderPages(document, controller.signal);
        return { images, totalPages: document.numPages };
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abortFromCaller);
        controller.abort();
        await task?.destroy();
      }
    }
    const { PdfDocumentParser } = await import("./parsing");
    const parser = new PdfDocumentParser({
      signal,
      loadPdfJs: async () => {
        // @ts-expect-error pdfjs's side-effect worker has no declarations.
        await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
        return (await import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as PdfJsAdapter;
      },
      onScannedPdf: renderPages,
      onMixedPdf: renderPages,
      ...(firstPage > 1 || forceRender ? { onAnyPdf: renderPages } : {}),
      mixedPdfProbeRange: {
        start: firstPage - 1,
        end: probeAll ? 2000 : firstPage + 7,
      },
    });
    const bytes = new Uint8Array(await file.arrayBuffer());
    const totalPages =
      firstPage > 1 || forceRender
        ? await parser.renderPagesOnly(bytes, file.name, renderPages)
        : (await parser.parse(bytes, file.name)).pages.length;
    if (firstPage > totalPages) throw new IntakeError("INVALID_INPUT");
    return { images, totalPages };
  } catch (error) {
    if (error instanceof IntakeError)
      throw new IntakeClientError(
        error.code,
        error.retryable,
        null,
        error.code === "UNAVAILABLE"
          ? "pdf_preparation"
          : error.code === "INVALID_INPUT"
            ? error.status === 413
              ? "pdf_resource_limit"
              : "pdf_read"
            : undefined,
      );
    throw new IntakeClientError("UNAVAILABLE", true, null, "pdf_preparation");
  }
}
