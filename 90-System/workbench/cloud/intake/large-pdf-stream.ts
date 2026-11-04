import { z } from "zod";
import { IntakeError } from "../../lib/intake/errors";
import { bytesHash } from "../../lib/intake/primitives";
import { inspectDocument } from "../../lib/intake/parsing";
import { sha256 } from "../../lib/stage2-contracts";
import type { DocumentParser, ParsedPage } from "./ports";

type Source = Parameters<NonNullable<DocumentParser["parseRange"]>>[0];
type Visual = {
  page: number;
  sha256: string;
  byteLength: number;
  mediaType: "image/jpeg";
};

// onPage may write only to temporary, reclaimable storage. Callers may publish
// the manifest only after this function resolves; disconnects and truncation
// must leave every earlier callback uncommitted and safe to retry.
export async function streamLargePdfVisuals(
  source: Source,
  filename: string,
  fetcher: { fetch(request: Request): Promise<Response> },
  signal: AbortSignal,
  onPage: (visual: Visual, bytes: Uint8Array) => Promise<void>,
  range?: { first: number; last: number },
): Promise<{ pages: ParsedPage[]; visuals: Visual[] }> {
  if (
    !/\.pdf$/i.test(filename) ||
    !sha256.safeParse(source.serverSha256).success ||
    !Number.isSafeInteger(source.byteLength) ||
    source.byteLength < 1 ||
    source.byteLength > 100_000_000
  )
    throw new IntakeError("INVALID_INPUT");
  if (
    range &&
    (!Number.isSafeInteger(range.first) ||
      !Number.isSafeInteger(range.last) ||
      range.first < 1 ||
      range.last < range.first ||
      range.last - range.first > 31 ||
      range.last > 2000)
  )
    throw new IntakeError("INVALID_INPUT");
  const abort = new AbortController(),
    combined = AbortSignal.any([signal, abort.signal]);
  let offset = 0;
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
  const bridge = new FixedLengthStream(source.byteLength),
    piping = input.pipeTo(bridge.writable, { signal: combined });
  void piping.catch(() => {});
  try {
    const request = new Request("https://large-pdf.internal/render-all", {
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
      !response.headers.get("content-type")?.includes("application/x-ndjson")
    )
      throw new IntakeError("UNAVAILABLE", 503, true);
    await piping;
    const header = z
      .object({
        format: z.literal("unnc-large-pdf-stream-v1"),
        sha256,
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
      })
      .strict();
    const pageSchema = z
      .object({
        visual: z
          .object({
            page: z.number().int().positive(),
            mediaType: z.literal("image/jpeg"),
            base64: z
              .string()
              .min(4)
              .max(333_336)
              .regex(/^[A-Za-z0-9+/]+={0,2}$/),
          })
          .strict(),
      })
      .strict();
    const endSchema = z
      .object({
        complete: z.literal(true),
        sha256,
        pageCount: z.number().int().positive().max(2000),
      })
      .strict();
    const reader = response.body.getReader(),
      decoder = new TextDecoder("utf-8", { fatal: true });
    let pending = "",
      pages: ParsedPage[] | undefined,
      complete = false,
      totalBytes = 0;
    const visuals: Visual[] = [];
    const accept = async (line: string) => {
      let raw: unknown;
      try {
        raw = JSON.parse(line);
      } catch {
        throw new IntakeError("INVALID_INPUT");
      }
      if (!pages) {
        const parsed = header.safeParse(raw);
        if (
          !parsed.success ||
          parsed.data.sha256 !== source.serverSha256 ||
          parsed.data.pages.some((page, i) => page.page !== i + 1) ||
          parsed.data.pages.reduce((sum, page) => sum + page.text.length, 0) >
            1_000_000 ||
          (range
            ? range.last > parsed.data.pages.length
            : parsed.data.pages.length > 32)
        )
          throw new IntakeError("INVALID_INPUT");
        pages = parsed.data.pages.map((page) => ({ ...page, unit: "page" }));
        return;
      }
      if (complete) throw new IntakeError("INVALID_INPUT");
      const end = endSchema.safeParse(raw);
      if (end.success) {
        if (
          end.data.sha256 !== source.serverSha256 ||
          end.data.pageCount !== pages.length ||
          visuals.length !==
            (range ? range.last - range.first + 1 : pages.length)
        )
          throw new IntakeError("INVALID_INPUT");
        complete = true;
        return;
      }
      const parsed = pageSchema.safeParse(raw);
      if (
        !parsed.success ||
        parsed.data.visual.page !== (range?.first ?? 1) + visuals.length ||
        visuals.length >=
          (range ? range.last - range.first + 1 : pages.length) ||
        parsed.data.visual.base64.length % 4
      )
        throw new IntakeError("INVALID_INPUT");
      const encoded = parsed.data.visual.base64;
      let binary: string;
      try {
        binary = atob(encoded);
      } catch {
        throw new IntakeError("INVALID_INPUT");
      }
      if (
        !binary.length ||
        binary.length > 250_000 ||
        (totalBytes += binary.length) > 100_000_000 ||
        btoa(binary) !== encoded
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
      const visual: Visual = {
        page: parsed.data.visual.page,
        sha256: await bytesHash(bytes),
        byteLength: bytes.length,
        mediaType: "image/jpeg",
      };
      await onPage(visual, bytes);
      visuals.push(visual);
    };
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        pending += decoder.decode(chunk.value, { stream: true });
        let newline: number;
        while ((newline = pending.indexOf("\n")) >= 0) {
          const line = pending.slice(0, newline);
          pending = pending.slice(newline + 1);
          if (!line || line.length > 4 * 1024 * 1024)
            throw new IntakeError("INVALID_INPUT");
          await accept(line);
        }
        if (pending.length > 4 * 1024 * 1024)
          throw new IntakeError("INVALID_INPUT");
      }
      pending += decoder.decode();
      if (pending || !complete || !pages)
        throw new IntakeError("UNAVAILABLE", 503, true);
      return { pages, visuals };
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  } finally {
    abort.abort();
    await piping.catch(() => {});
  }
}
