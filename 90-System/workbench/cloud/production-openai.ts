// Transport only: not registered by the production assembly until pricing,
// provider-aware budgets and reviewed authority have all been wired.
import { z } from "zod";
import {
  IntakeError,
  ModelNotSentError,
  ProviderHttpError,
} from "../lib/intake/errors";
import { parseStrictModelJson } from "./model-response";
import type { ModelExecutionOptions } from "./model-execution";
import { DEEPSEEK_REQUEST_LIMITS } from "./intake/deepseek";

const endpoint = "https://api.openai.com/v1/chat/completions";
const maxBytes = DEEPSEEK_REQUEST_LIMITS.requestBytes;
const maxResponseBytes = 256_000;
const text = z.string().min(1);
const imagePart = z
  .object({
    type: z.literal("image_url"),
    image_url: z
      .object({
        url: z
          .string()
          .regex(/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/),
      })
      .strict(),
  })
  .strict();
const textPart = z.object({ type: z.literal("text"), text }).strict();
const request = z
  .object({
    model: z.literal("gpt-6-luna"),
    messages: z.tuple([
      z.object({ role: z.literal("system"), content: text }).strict(),
      z
        .object({
          role: z.literal("user"),
          content: z.union([
            text,
            z
              .array(z.union([textPart, imagePart]))
              .min(1)
              .max(9),
          ]),
        })
        .strict(),
    ]),
    reasoning_effort: z.enum(["none", "low"]),
    response_format: z.object({ type: z.literal("json_object") }).strict(),
    max_completion_tokens: z.number().int().min(1).max(8192),
    prompt_cache_options: z
      .object({ mode: z.literal("explicit") })
      .strict()
      .optional(),
    stream: z.literal(false),
    store: z.literal(false),
  })
  .strict();
const source = z
  .object({
    source: text,
    originalSha256: z.string().regex(/^[a-f0-9]{64}$/),
    upstreamOcrCaptureSha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable(),
  })
  .strict();
const unavailable = () => new IntakeError("UNAVAILABLE", 503, true);

export function createProductionOpenAITransport(
  env: { readonly OPENAI_API_KEY?: string },
  options: { fetch?: typeof globalThis.fetch } = {},
): NonNullable<ModelExecutionOptions["transport"]> {
  const send = options.fetch ?? globalThis.fetch;
  if (!env || typeof send !== "function")
    throw new IntakeError("MODEL_DISABLED", 503);
  return async (body, signal, beforeSend) => {
    try {
      if (
        typeof body !== "string" ||
        new TextEncoder().encode(body).byteLength > maxBytes ||
        !(signal instanceof AbortSignal)
      )
        throw new Error();
      const parsed = request.parse(parseStrictModelJson(body, maxBytes));
      const content = parsed.messages[1].content;
      if (typeof content === "string") {
        source.parse(
          parseStrictModelJson(content, DEEPSEEK_REQUEST_LIMITS.inputBytes),
        );
      } else {
        const first = content[0];
        const images = first.type === "text" ? content.slice(1) : content;
        if (first.type === "text")
          source.parse(
            parseStrictModelJson(
              first.text,
              DEEPSEEK_REQUEST_LIMITS.inputBytes,
            ),
          );
        if (
          !images.length ||
          images.length > DEEPSEEK_REQUEST_LIMITS.images ||
          images.some((p) => p.type !== "image_url")
        )
          throw new Error();
        let totalBytes = 0;
        for (const part of images) {
          if (part.type !== "image_url") throw new Error();
          const [prefix, data] = part.image_url.url.split(",");
          if (data.length % 4 !== 0) throw new Error();
          totalBytes +=
            (data.length / 4) * 3 -
            (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
          if (totalBytes > DEEPSEEK_REQUEST_LIMITS.imageBytes)
            throw new Error();
          const head = atob(data.slice(0, 32));
          if (
            prefix === "data:image/png;base64"
              ? !head.startsWith("\x89PNG\r\n\x1a\n")
              : !head.startsWith("\xff\xd8\xff")
          )
            throw new Error();
        }
      }
    } catch {
      throw new ModelNotSentError("INVALID_INPUT", 400);
    }
    if (signal.aborted) throw new ModelNotSentError();
    let key: string;
    try {
      const value = env.OPENAI_API_KEY;
      if (typeof value !== "string" || !/^[\x21-\x7e]{1,1024}$/.test(value))
        throw new Error();
      key = value;
    } catch {
      throw new ModelNotSentError("MODEL_DISABLED");
    }
    let sent = false;
    let abort!: () => void;
    const aborted = new Promise<never>((_resolve, reject) => {
      abort = () => reject(unavailable());
      signal.addEventListener("abort", abort, { once: true });
    });
    try {
      const pending = Promise.resolve().then(async () => {
        if (signal.aborted) throw unavailable();
        beforeSend?.();
        sent = true;
        const response = await send(endpoint, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${key}`,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body,
          signal,
          redirect: "manual",
          credentials: "omit",
          cache: "no-store",
        });
        const length = response.headers.get("content-length");
        if (!response.ok) {
          void response.body?.cancel().catch(() => undefined);
          throw new ProviderHttpError(response.status);
        }
        if (
          signal.aborted ||
          response.status !== 200 ||
          response.redirected ||
          (response.url !== "" && response.url !== endpoint) ||
          !response.body ||
          (length !== null &&
            (!/^\d+$/.test(length) || Number(length) > maxResponseBytes))
        ) {
          void response.body?.cancel().catch(() => undefined);
          throw unavailable();
        }
        return response;
      });
      return await Promise.race([pending, aborted]);
    } catch (error) {
      if (!sent) throw new ModelNotSentError();
      throw error instanceof ProviderHttpError ? error : unavailable();
    } finally {
      signal.removeEventListener("abort", abort);
    }
  };
}
