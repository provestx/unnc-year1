import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { WorkerMessageHandler } from "pdfjs-dist/legacy/build/pdf.worker.mjs";
import { createIntakeDocumentParser } from "./parsing.ts";

// The actual PDF.js worker implementation runs through its supported in-process
// transport. workerd has no browser Worker constructor. No canvas, rendered-page
// output, synthetic extraction or dynamic external module fallback is used.
/** @param {import('./parsing').ParserOptions} [options] */
export function createWorkerDocumentParser(options = {}) {
  globalThis.pdfjsWorker = { WorkerMessageHandler };
  return createIntakeDocumentParser({
    ...options,
    extractPdfAnnotations: true,
    loadPdfJs: async () => pdfjs,
  });
}
