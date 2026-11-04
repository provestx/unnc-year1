import { z } from "zod";
import { IntakeError } from "../../lib/intake/errors";
import { sha256 } from "../../lib/stage2-contracts";
import type { DocumentParser, ParsedDocument } from "./ports";

// Private binding only. The source reader is authenticated and version-bound by
// the upload service; an arbitrary URL or client-provided hash is not trusted.
export function withLargeOfficeParser(
  base: DocumentParser,
  fetcher: { fetch(request: Request): Promise<Response> },
): DocumentParser {
  if (!fetcher || typeof fetcher.fetch !== "function")
    throw new IntakeError("UNAVAILABLE", 503);
  return {
    parse: base.parse.bind(base),
    async parseRange(source, filename, options): Promise<ParsedDocument> {
      const match = /\.(docx|pptx)$/i.exec(filename);
      if (!match) {
        if (base.parseRange) return base.parseRange(source, filename, options);
        throw new IntakeError("INVALID_INPUT");
      }
      const kind = match[1].toLowerCase() as "docx" | "pptx";
      if (
        !sha256.safeParse(source.serverSha256).success ||
        !Number.isSafeInteger(source.byteLength) ||
        source.byteLength < 1 ||
        source.byteLength > 100_000_000
      )
        throw new IntakeError("INVALID_INPUT");
      let offset = 0;
      const abort = new AbortController(),
        combined = AbortSignal.any([options.signal, abort.signal]);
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
        const request = new Request("https://large-office.internal/parse", {
          method: "POST",
          headers: {
            "Content-Type": "application/octet-stream",
            "Content-Length": String(source.byteLength),
            "X-Source-Sha256": source.serverSha256,
            "X-Source-Kind": kind,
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
            format: z.literal("unnc-large-office-v1"),
            sha256,
            kind: z.enum(["docx", "pptx"]),
            document: z
              .object({
                mediaType: z.string(),
                unitKind: z.enum(["document", "slide"]),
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
                warnings: z.array(z.string().max(4096)).max(100).optional(),
                fidelity: z.array(z.string().max(128)).max(20),
                cleanliness: z.literal("unverified"),
              })
              .strict(),
          })
          .strict();
        const parsed = schema.safeParse(raw);
        const expectedMedia =
          kind === "docx"
            ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            : "application/vnd.openxmlformats-officedocument.presentationml.presentation";
        const expectedUnit = kind === "docx" ? "document" : "slide";
        if (
          !parsed.success ||
          parsed.data.sha256 !== source.serverSha256 ||
          parsed.data.kind !== kind ||
          parsed.data.document.mediaType !== expectedMedia ||
          parsed.data.document.unitKind !== expectedUnit ||
          parsed.data.document.pages.some((p, i) => p.page !== i + 1) ||
          parsed.data.document.pages.reduce((n, p) => n + p.text.length, 0) >
            1_000_000 ||
          (!parsed.data.document.pages.some((p) => p.text.trim()) &&
            !(
              kind === "pptx" &&
              parsed.data.document.warnings?.some((w) =>
                w.startsWith("幻灯片图片未识别（第 "),
              )
            ))
        )
          throw new IntakeError("INVALID_INPUT");
        return {
          mediaType: expectedMedia,
          sourceUnit: expectedUnit,
          pages: parsed.data.document.pages.map((p) => ({
            ...p,
            unit: expectedUnit,
          })),
          ...(parsed.data.document.warnings?.length
            ? { warnings: parsed.data.document.warnings }
            : {}),
        };
      } finally {
        abort.abort();
        await piping.catch(() => {});
      }
    },
  };
}
