import { z } from "zod";
import { IntakeError } from "../../lib/intake/errors";
import { inspectDocument } from "../../lib/intake/parsing";
import { sha256 } from "../../lib/stage2-contracts";
import type { DocumentParser } from "./ports";

type ImageSource = {
  byteLength: number;
  serverSha256: string;
  read(offset: number, length: number): Promise<Uint8Array>;
};
type PrivateFetcher = { fetch(request: Request): Promise<Response> };
// Only use an internal container binding and an owner-authorized,
// version-verified source. Never accept a user-supplied destination or digest.
export async function readLargeImagePreview(
  source: ImageSource,
  filename: string,
  fetcher: PrivateFetcher,
  signal: AbortSignal,
) {
  const match = /\.(png|jpe?g)$/i.exec(filename);
  if (
    !match ||
    !fetcher ||
    typeof fetcher.fetch !== "function" ||
    !sha256.safeParse(source.serverSha256).success ||
    !Number.isSafeInteger(source.byteLength) ||
    source.byteLength < 1 ||
    source.byteLength > 100_000_000
  )
    throw new IntakeError("INVALID_INPUT");
  const kind = match[1].toLowerCase() === "png" ? "png" : "jpeg";
  let offset = 0;
  const abort = new AbortController(),
    combined = AbortSignal.any([signal, abort.signal]);
  const input = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (combined.aborted)
        return controller.error(new IntakeError("UNAVAILABLE", 503, true));
      if (offset === source.byteLength) return controller.close();
      try {
        const length = Math.min(1024 * 1024, source.byteLength - offset),
          bytes = await source.read(offset, length);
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
    const request = new Request("https://large-image.internal/parse", {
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
        const part = await reader.read();
        if (part.done) break;
        length += part.value.length;
        if (length > 4 * 1024 * 1024) {
          await reader.cancel();
          throw new IntakeError("INVALID_INPUT", 413);
        }
        chunks.push(part.value);
      }
    } finally {
      reader.releaseLock();
    }
    const joined = new Uint8Array(length);
    let position = 0;
    for (const chunk of chunks) {
      joined.set(chunk, position);
      position += chunk.length;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(joined),
      );
    } catch {
      throw new IntakeError("INVALID_INPUT");
    }
    const positive = z.number().int().positive();
    const schema = z
      .object({
        format: z.literal("unnc-large-image-v1"),
        sha256,
        kind: z.enum(["png", "jpeg"]),
        preview: z
          .object({
            inspection: z
              .object({
                mediaType: z.enum(["image/png", "image/jpeg"]),
                byteLength: positive,
                width: positive,
                height: positive,
                defaultImageDerived: z.literal(true).optional(),
              })
              .strict(),
            mediaType: z.literal("image/jpeg"),
            width: positive.max(1600),
            height: positive.max(1600),
            base64: z
              .string()
              .min(4)
              .max(3_866_668)
              .regex(/^[A-Za-z0-9+/]+={0,2}$/),
          })
          .strict(),
      })
      .strict();
    const parsed = schema.safeParse(raw);
    if (
      !parsed.success ||
      parsed.data.sha256 !== source.serverSha256 ||
      parsed.data.kind !== kind ||
      parsed.data.preview.inspection.mediaType !== `image/${kind}` ||
      parsed.data.preview.inspection.byteLength !== source.byteLength ||
      parsed.data.preview.inspection.width *
        parsed.data.preview.inspection.height >
        40_000_000 ||
      parsed.data.preview.base64.length % 4 !== 0
    )
      throw new IntakeError("INVALID_INPUT");
    let binary: string;
    try {
      binary = atob(parsed.data.preview.base64);
    } catch {
      throw new IntakeError("INVALID_INPUT");
    }
    if (
      !binary.length ||
      binary.length > 2_900_000 ||
      btoa(binary) !== parsed.data.preview.base64
    )
      throw new IntakeError("INVALID_INPUT");
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const inspection = inspectDocument(bytes, "preview.jpg");
    if (
      inspection.mediaType !== "image/jpeg" ||
      inspection.width !== parsed.data.preview.width ||
      inspection.height !== parsed.data.preview.height
    )
      throw new IntakeError("INVALID_INPUT");
    return {
      bytes,
      mediaType: "image/jpeg" as const,
      sourceMediaType: parsed.data.preview.inspection.mediaType,
      derivedAnimation:
        parsed.data.preview.inspection.defaultImageDerived === true,
    };
  } finally {
    abort.abort();
    await piping.catch(() => {});
  }
}
export function withLargeImageParser(
  base: DocumentParser,
  fetcher: PrivateFetcher,
): DocumentParser {
  return {
    parse: base.parse.bind(base),
    async parseRange(source, filename, options) {
      if (!/\.(?:png|jpe?g)$/i.test(filename)) {
        if (base.parseRange) return base.parseRange(source, filename, options);
        throw new IntakeError("INVALID_INPUT");
      }
      const preview = await readLargeImagePreview(
        source,
        filename,
        fetcher,
        options.signal,
      );
      return {
        mediaType: preview.sourceMediaType,
        sourceUnit: "image",
        pages: [{ page: 1, text: "", unit: "image" }],
        warnings: [
          "大图片已转换为预览用于识别，请对照原件。",
          ...(preview.derivedAnimation
            ? ["动态图像仅使用静态默认画面，请对照原件。"]
            : []),
        ],
      };
    },
  };
}
