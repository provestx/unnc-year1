import type { PDFDocumentProxy } from "pdfjs-dist";
import { IntakeClientError } from "./client";
import { PdfDocumentParser, type PdfJsAdapter } from "./parsing";
import { IntakeError } from "./errors";

export async function preparePdfUploadOrOriginal(
  file: File,
  originalOnly = false,
  prepare = preparePdfUpload,
): Promise<{ images: File[]; originalOnly: boolean }> {
  if (originalOnly) return { images: [], originalOnly: true };
  try {
    return { images: await prepare(file), originalOnly: false };
  } catch (error) {
    if (
      error instanceof IntakeClientError &&
      error.code === "UNAVAILABLE" &&
      error.uploadIssue === "pdf_preparation"
    )
      return { images: [], originalOnly: true };
    throw error;
  }
}

export async function preparePdfUpload(file: File): Promise<File[]> {
  if (!/\.pdf$/i.test(file.name)) return [];
  try {
    const images: File[] = [];
    let bytes = 0;
    await new PdfDocumentParser({
      loadPdfJs: async () => {
        // @ts-expect-error pdfjs's side-effect worker has no declarations.
        await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
        return (await import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as PdfJsAdapter;
      },
      onScannedPdf: async (value, signal) => {
        const pdf = value as PDFDocumentProxy;
        for (let number = 1; number <= Math.min(8, pdf.numPages); number++) {
          if (signal.aborted) throw new Error();
          const page = await pdf.getPage(number);
          const base = page.getViewport({ scale: 1 });
          const viewport = page.getViewport({
            scale: Math.min(2, 1440 / Math.max(base.width, base.height)),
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
            if ((bytes += blob.size) > 8 * 1024 * 1024)
              throw new IntakeError("INVALID_INPUT", 413);
            images.push(
              new File([blob], `page-${number}.png`, { type: "image/png" }),
            );
          } finally {
            signal.removeEventListener("abort", cancel);
            canvas.width = canvas.height = 0;
          }
        }
      },
    }).parse(new Uint8Array(await file.arrayBuffer()), file.name);
    return images;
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
