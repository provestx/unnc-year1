import { z } from "zod";
import { IntakeError } from "../../lib/intake/errors";
import { sha256 } from "../../lib/stage2-contracts";
import type { DocumentParser, ParsedDocument } from "./ports";
import { inspectDocument } from "../../lib/intake/parsing";

// The fetcher must be an internal authenticated service binding to the isolated
// parser, never a user-supplied URL or a public network endpoint.
export function withLargePdfParser(
  base: DocumentParser,
  fetcher: { fetch(request: Request): Promise<Response> },
): DocumentParser {
  if (!fetcher || typeof fetcher.fetch !== "function")
    throw new IntakeError("UNAVAILABLE", 503);
  return {
    parse: base.parse.bind(base),
    async parseRange(source, filename, options): Promise<ParsedDocument> {
      return parseLargePdf(source, filename, options, fetcher);
    },
  };
}

export async function readLargePdfVisualBatch(
  source: Parameters<NonNullable<DocumentParser["parseRange"]>>[0],
  filename: string,
  fetcher: { fetch(request: Request): Promise<Response> },
  signal: AbortSignal,
  first: number,
  last: number,
): Promise<ParsedDocument> {
  if (
    !Number.isSafeInteger(first) ||
    !Number.isSafeInteger(last) ||
    first < 1 ||
    last < first ||
    last - first > 1 ||
    last > 2000
  )
    throw new IntakeError("INVALID_INPUT");
  return parseLargePdf(
    source,
    filename,
    { signal, allowEmptyPdf: true },
    fetcher,
    { first, last },
  );
}

async function parseLargePdf(
  source: Parameters<NonNullable<DocumentParser["parseRange"]>>[0],
  filename: string,
  options: { signal: AbortSignal; allowEmptyPdf: boolean },
  fetcher: { fetch(request: Request): Promise<Response> },
  range?: { first: number; last: number },
): Promise<ParsedDocument> {
  if (
    !/\.pdf$/i.test(filename) ||
    !sha256.safeParse(source.serverSha256).success ||
    !Number.isSafeInteger(source.byteLength) ||
    source.byteLength < 1 ||
    source.byteLength > 100_000_000
  )
    throw new IntakeError("INVALID_INPUT");
  let offset = 0;
  const abort = new AbortController();
  const combined = AbortSignal.any([options.signal, abort.signal]);
  const input = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (combined.aborted)
        return controller.error(new IntakeError("UNAVAILABLE", 503, true));
      if (offset === source.byteLength) return controller.close();
      try {
        const length = Math.min(1024 * 1024, source.byteLength - offset);
        const bytes = await source.read(offset, length);
        if (bytes.length !== length || combined.aborted)
          throw new IntakeError("UNAVAILABLE", 503, true);
        offset += length;
        controller.enqueue(bytes);
      } catch (error) {
        controller.error(error);
      }
    },
  });
  const bridge = new FixedLengthStream(source.byteLength);
  const piping = input.pipeTo(bridge.writable, { signal: combined });
  void piping.catch(() => {});
  try {
    const request = new Request("https://large-pdf.internal/parse", {
      method: "POST",
      headers: {
        "Content-Type": "application/pdf",
        "Content-Length": String(source.byteLength),
        "X-Source-Sha256": source.serverSha256,
        ...(range
          ? {
              "X-Render-First": String(range.first),
              "X-Render-Last": String(range.last),
            }
          : {}),
      },
      body: bridge.readable,
      signal: combined,
      duplex: "half",
    } as RequestInit);
    const response = await fetcher.fetch(request);
    if (
      !response.ok ||
      !response.body ||
      !response.headers.get("content-type")?.includes("application/json")
    )
      throw new IntakeError("UNAVAILABLE", 503, true);
    await piping;
    const reader = response.body.getReader(),
      chunks: Uint8Array[] = [];
    let length = 0;
    try {
      for (;;) {
        const item = await reader.read();
        if (item.done) break;
        length += item.value.length;
        if (length > 4 * 1024 * 1024) {
          await reader.cancel();
          throw new IntakeError("INVALID_INPUT", 413);
        }
        chunks.push(item.value);
      }
    } finally {
      reader.releaseLock();
    }
    const joined = new Uint8Array(length);
    let at = 0;
    for (const chunk of chunks) {
      joined.set(chunk, at);
      at += chunk.length;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(joined),
      );
    } catch {
      throw new IntakeError("INVALID_INPUT");
    }
    const schema = z
      .object({
        format: z.literal(
          range ? "unnc-large-pdf-range-v1" : "unnc-large-pdf-v1",
        ),
        sha256,
        hasImageObjects: z.boolean().optional(),
        pages: z
          .array(
            z
              .object({
                page: z.number().int().positive(),
                text: z.string().max(1_000_000),
              })
              .strict(),
          )
          .min(1)
          .max(2000),
        visuals: z
          .array(
            z
              .object({
                page: z.number().int().positive(),
                mediaType: z.literal("image/jpeg"),
                base64: z
                  .string()
                  .min(4)
                  .max(1_333_336)
                  .regex(/^[A-Za-z0-9+/]+={0,2}$/),
              })
              .strict(),
          )
          .min(1)
          .max(8)
          .optional(),
      })
      .strict();
    const parsed = schema.safeParse(raw);
    if (
      !parsed.success ||
      parsed.data.sha256 !== source.serverSha256 ||
      parsed.data.pages.some((p, i) => p.page !== i + 1) ||
      parsed.data.pages.reduce((n, p) => n + p.text.length, 0) > 1_000_000 ||
      (!options.allowEmptyPdf && !parsed.data.pages.some((p) => p.text.trim()))
    )
      throw new IntakeError("INVALID_INPUT");
    if (
      range &&
      (range.last > parsed.data.pages.length ||
        !parsed.data.visuals ||
        parsed.data.visuals.length !== range.last - range.first + 1)
    )
      throw new IntakeError("INVALID_INPUT");
    let totalBytes = 0;
    const visuals = parsed.data.visuals?.map((image, index) => {
      if (
        (!range &&
          (parsed.data.pages.length > 8 ||
            parsed.data.pages.some((page) => page.text.trim()) ||
            parsed.data.visuals!.length !== parsed.data.pages.length)) ||
        image.page !== (range ? range.first : 1) + index ||
        image.base64.length % 4 !== 0
      )
        throw new IntakeError("INVALID_INPUT");
      let binary: string;
      try {
        binary = atob(image.base64);
      } catch {
        throw new IntakeError("INVALID_INPUT");
      }
      if (
        !binary.length ||
        binary.length > 1_000_000 ||
        (totalBytes += binary.length) > 2_000_000 ||
        btoa(binary) !== image.base64
      )
        throw new IntakeError("INVALID_INPUT");
      const bytes = Uint8Array.from(binary, (value) => value.charCodeAt(0)),
        inspected = inspectDocument(bytes, "preview.jpg");
      if (
        inspected.mediaType !== "image/jpeg" ||
        !inspected.width ||
        !inspected.height ||
        inspected.width * inspected.height > 40_000_000
      )
        throw new IntakeError("INVALID_INPUT");
      return { page: image.page, mediaType: "image/jpeg" as const, bytes };
    });
    return {
      mediaType: "application/pdf",
      sourceUnit: "page",
      pages: parsed.data.pages.map((p) => ({ ...p, unit: "page" })),
      ...(parsed.data.hasImageObjects ? { hasImageObjects: true } : {}),
      ...(visuals ? { derivedVisualPages: visuals } : {}),
      warnings: [
        "PDF 批注未提取，请对照原件。",
        ...(parsed.data.pages.some((p) => !p.text.trim())
          ? ["PDF 部分页面没有可用文字，可能是空白页或图片页，请对照原件。"]
          : []),
      ],
    };
  } finally {
    abort.abort();
    await piping.catch(() => {});
  }
}
