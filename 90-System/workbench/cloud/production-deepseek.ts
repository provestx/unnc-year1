import { z } from "zod";
import {
  IntakeError,
  ProviderHttpError,
  ModelNotSentError,
} from "../lib/intake/errors";
import type { ModelExecutionOptions } from "./model-execution";
import { parseStrictModelJson } from "./model-response";
import { SCAN_PLAIN_PROMPT, DEEPSEEK_REQUEST_LIMITS, screenshotContent } from "./intake/deepseek";

const endpoint = "https://api.deepseek.com/chat/completions";
const maxBytes = 256000;
const encoder = new TextEncoder();
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const imageContent = z
  .array(
    z.union([
      z.object({ type: z.literal("text"), text: z.string().min(1) }).strict(),
      z
        .object({
          type: z.literal("image_url"),
          image_url: z.object({ url: z.string() }).strict(),
        })
        .strict(),
    ]),
  )
  .min(2)
  .max(9);
const bodySchema = z
  .object({
    model: z.literal("deepseek-flash"),
    messages: z.tuple([
      z
        .object({ role: z.literal("system"), content: z.string().min(1) })
        .strict(),
      z
        .object({
          role: z.literal("user"),
          content: z.union([z.string().min(1), imageContent]),
        })
        .strict(),
    ]),
    thinking: z.object({ type: z.enum(["enabled", "disabled"]) }).strict(),
    reasoning_effort: z.literal("low").optional(),
    response_format: z.object({ type: z.literal("json_object") }).strict().optional(),
    max_tokens: z.number().int().min(1).max(8192),
    stream: z.literal(false),
  })
  .strict()
  .refine((body) =>
    body.thinking.type === "enabled"
      ? body.reasoning_effort === "low"
      : body.reasoning_effort === undefined,
  );
const textSourceSchema = z
  .object({
    source: z.string().min(1),
    originalSha256: hash,
    upstreamOcrCaptureSha256: hash.nullable(),
  })
  .strict();
const unavailable = () => new IntakeError("UNAVAILABLE", 503, true);
// Legacy grading shares protocol checks, but retains its smaller text-only limit.
export function validateTextModelRequest(body: unknown): void {
  validateEnvelope(body, false);
}

function validateEnvelope(body: unknown, plainScan: boolean) {
  const parsed = bodySchema.safeParse(body);
  if (
    !parsed.success ||
    (parsed.data.response_format === undefined) !== plainScan ||
    typeof parsed.data.messages[1].content !== "string" ||
    encoder.encode(JSON.stringify(body)).byteLength > maxBytes
  )
    throw new IntakeError("INVALID_INPUT", 400);
}

export type ProductionDeepSeekEnv = { readonly GRADER_API_KEY?: string };

// This is only the executor's HTTP port, never request/fee/identity authority.
// The executor owns the same deadline, bounded response, business validation,
// budget/ledger and independent settlement check. Preserve its quoted bytes.
export function createProductionDeepSeekTransport(
  env: ProductionDeepSeekEnv,
  options: { fetch?: typeof globalThis.fetch } = {},
): NonNullable<ModelExecutionOptions["transport"]> {
  const send = options.fetch ?? globalThis.fetch;
  if (!env || typeof send !== "function")
    throw new IntakeError("MODEL_DISABLED", 503);
  return async (body, signal, beforeSend) => {
    try {
      if (
        typeof body !== "string" ||
        encoder.encode(body).byteLength >
          DEEPSEEK_REQUEST_LIMITS.requestBytes ||
        !(signal instanceof AbortSignal)
      )
        throw new Error();
      const parsed = bodySchema.parse(
        parseStrictModelJson(body, DEEPSEEK_REQUEST_LIMITS.requestBytes),
      );
      const content = parsed.messages[1].content;
      const plain = Array.isArray(content) && parsed.messages[0].content === SCAN_PLAIN_PROMPT;
      let text: string;
      if (typeof content === "string") text = content;
      else {
        if (
          content[0].type !== "text" ||
          content.slice(1).some((p) => p.type !== "image_url")
        )
          throw new Error();
        text = content[0].text;
        screenshotContent(
          text,
          content.slice(1).map((p) => {
            if (p.type !== "image_url") throw new Error();
            const match =
              /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/.exec(
                p.image_url.url,
              );
            if (!match) throw new Error();
            return {
              mediaType: match[1] as "image/png" | "image/jpeg",
              base64: match[2],
            };
          }),
        );
      }
      // The reduced text envelope is for the shared size and schema check
      // only. The transport sends the original authenticated image body.
      validateEnvelope({
        ...parsed,
        messages: [
          parsed.messages[0],
          { ...parsed.messages[1], content: text },
        ],
      }, plain);
      textSourceSchema.parse(parseStrictModelJson(text, maxBytes));
    } catch {
      throw new ModelNotSentError("INVALID_INPUT", 400);
    }
    if (signal.aborted) throw new ModelNotSentError();
    let key: string | undefined;
    try {
      // Read the existing secret only after the executor enters actual dispatch.
      // Do not read GRADER_MODEL, GRADER_BASE_URL or any alternative provider.
      key = env.GRADER_API_KEY;
      if (typeof key !== "string" || !/^[\x21-\x7e]{1,1024}$/.test(key))
        throw new Error();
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
        // The queued provider dispatch may itself cross Beijing midnight.
        // Recheck the reserved day/month synchronously beside the actual fetch.
        beforeSend?.();
        sent = true;
        // Invocation is not proof that the provider received the request.
        console.info(
          JSON.stringify({ step: "model_execution", phase: "fetch_enter" }),
        );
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
        console.info(
          JSON.stringify({
            step: "model_execution",
            phase: "fetch_response",
            ...(Number.isInteger(response.status) &&
            response.status >= 100 &&
            response.status <= 599
              ? { status: response.status }
              : {}),
          }),
        );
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
            (!/^\d+$/.test(length) || Number(length) > maxBytes))
        ) {
          void response.body?.cancel().catch(() => undefined);
          throw unavailable();
        }
        return response;
      });
      // Also close on cancellation when an injected/server fetch ignores it.
      // A late response is cancelled above; it never enables another send.
      return await Promise.race([pending, aborted]);
    } catch (error) {
      // Never expose provider exceptions, response bodies, URLs or the secret.
      if (!sent) throw new ModelNotSentError();
      throw error instanceof ProviderHttpError ? error : unavailable();
    } finally {
      signal.removeEventListener("abort", abort);
    }
  };
}
