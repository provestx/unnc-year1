// Transport only: not registered by the production assembly until pricing,
// provider-aware budgets and reviewed authority have all been wired.
import { z } from "zod";
import {
  IntakeError,
  ModelNotSentError,
  ProviderHttpError,
  type ProviderErrorCategory,
} from "../lib/intake/errors";
import { parseStrictModelJson } from "./model-response";
import type { ModelExecutionOptions } from "./model-execution";
import { DEEPSEEK_REQUEST_LIMITS } from "./intake/deepseek";
import {
  recallPairsFromDomain,
  structuredRecallFormat,
} from "./learning/structured-grade-format";

const endpoint = "https://api.openai.com/v1/chat/completions";
const maxBytes = DEEPSEEK_REQUEST_LIMITS.requestBytes;
const maxResponseBytes = 256_000;
const safeProviderCategories = new Set<ProviderErrorCategory>([
  "model_not_found",
  "permission_denied",
  "unsupported_country_region_territory",
  "insufficient_quota",
  "invalid_api_key",
  "account_deactivated",
  "invalid_request_error",
]);
// Only a bounded, allowlisted category and a validated request ID survive.
// Provider messages and all other response bytes are discarded.
async function providerRejection(
  response: Response,
): Promise<{ category: ProviderErrorCategory; requestId?: string }> {
  const rawId = response.headers.get("x-request-id");
  const requestId =
    rawId && /^req_[A-Za-z0-9]{10,80}$/.test(rawId) ? rawId : undefined;
  let category: ProviderErrorCategory = "other";
  const reader = response.body?.getReader();
  if (!reader) return { category, ...(requestId ? { requestId } : {}) };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const bytes: Uint8Array[] = [];
    let length = 0;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), 1000);
    });
    while (true) {
      const part = await Promise.race([reader.read(), timeout]);
      if (part.done) break;
      length += part.value.byteLength;
      if (length > 8192) throw new Error("oversized");
      bytes.push(part.value);
    }
    const merged = new Uint8Array(length);
    let offset = 0;
    for (const chunk of bytes) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const parsed: unknown = JSON.parse(new TextDecoder().decode(merged));
    const error =
      parsed && typeof parsed === "object"
        ? (parsed as { error?: unknown }).error
        : null;
    if (error && typeof error === "object") {
      const item = error as { code?: unknown; type?: unknown };
      const candidate = [item.code, item.type].find(
        (value) =>
          typeof value === "string" &&
          safeProviderCategories.has(value as ProviderErrorCategory),
      );
      if (typeof candidate === "string")
        category = candidate as ProviderErrorCategory;
    }
  } catch {
    /* Unknown, slow or oversized responses stay unclassified. */
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    void reader.cancel().catch(() => undefined);
  }
  return { category, ...(requestId ? { requestId } : {}) };
}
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
    response_format: z.union([
      z.object({ type: z.literal("json_object") }).strict(),
      z
        .object({ type: z.literal("json_schema"), json_schema: z.unknown() })
        .strict(),
    ]),
    max_completion_tokens: z.number().int().min(1).max(8192),
    prompt_cache_options: z
      .object({ mode: z.literal("explicit") })
      .strict()
      .optional(),
    stream: z.literal(false),
    store: z.literal(false),
  })
  .strict();
const legacySource = z
  .object({
    source: text,
    originalSha256: z.string().regex(/^[a-f0-9]{64}$/),
    upstreamOcrCaptureSha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable(),
  })
  .strict();
const flatIntakeSource = z
  .object({
    source: z
      .object({ domain: z.literal("unnc-intake-model-v1") })
      .passthrough(),
    originalSha256: z.string().regex(/^[a-f0-9]{64}$/),
    upstreamOcrCaptureSha256: z.null(),
    instructions: z.string().min(1).optional(),
  })
  .strict();
const source = z.union([legacySource, flatIntakeSource]);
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
      // Structured schemas are deeper than the old JSON-object envelope; the
      // byte/node bounds and exact derived-schema check still apply.
      const parsed = request.parse(
        parseStrictModelJson(body, maxBytes, false, 24),
      );
      const content = parsed.messages[1].content;
      if (typeof content === "string") {
        const checked = source.parse(
          parseStrictModelJson(content, DEEPSEEK_REQUEST_LIMITS.inputBytes),
        );
        if (parsed.response_format.type === "json_schema") {
          if (typeof checked.source !== "string") throw new Error();
          const domain = parseStrictModelJson(
            checked.source,
            DEEPSEEK_REQUEST_LIMITS.inputBytes,
          );
          if (
            JSON.stringify(parsed.response_format) !==
            JSON.stringify(
              structuredRecallFormat(recallPairsFromDomain(domain)),
            )
          )
            throw new Error();
        }
      } else {
        if (parsed.response_format.type !== "json_object") throw new Error();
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
          const safe = await providerRejection(response);
          throw new ProviderHttpError(
            response.status,
            safe.category,
            safe.requestId,
          );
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
