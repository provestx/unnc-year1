// Offline protocol preparation only. This module has no transport or production
// registration and does not authorize dispatch or currency conversion.
import { IntakeError } from "../lib/intake/errors";
import { parseStrictModelJson } from "./model-response";
import type { ModelUsage } from "../lib/workbench-types";

export const LUNA_MODEL = "gpt-6-luna" as const;
export const LUNA_PUBLIC_PRICE = Object.freeze({
  version: "openai-gpt-6-luna-usd-2026-11-01",
  source: "https://developers.openai.com/api/docs/models/gpt-6-luna",
  // USD micros per million tokens; 12h cache write is the peak listed rate.
  input: 100_000,
  cacheRead: 10_000,
  cacheWrite30m: 125_000,
  cacheWrite12h: 250_000,
  output: 500_000,
  longContextThreshold: 272_000,
});

// Offline USD estimate only. It does not authorize dispatch, change the CNY
// ledger or replace the reviewed complete-input bound. The caller must prove
// that inputUpperTokens covers text, images and framing for the actual request.
export function quoteLunaUsdUpper(input: {
  inputUpperTokens: number;
  outputUpperTokens: number;
}) {
  if (
    !Number.isSafeInteger(input.inputUpperTokens) ||
    input.inputUpperTokens < 1 ||
    !Number.isSafeInteger(input.outputUpperTokens) ||
    input.outputUpperTokens < 1 ||
    input.outputUpperTokens > 8192
  )
    throw new IntakeError("INVALID_INPUT", 400);
  // Worst published 12h cache write, long-context, Fast, regional premium.
  // Rates are USD micros per million tokens; include no assumed cache hit.
  const numerator =
    BigInt(input.inputUpperTokens) * BigInt(1_100_000) +
    BigInt(input.outputUpperTokens) * BigInt(1_650_000);
  const amount = (numerator + BigInt(999_999)) / BigInt(1_000_000);
  if (amount > BigInt(Number.MAX_SAFE_INTEGER))
    throw new IntakeError("INVALID_INPUT", 400);
  return Object.freeze({
    currency: "USD" as const,
    costMicros: Number(amount),
    priceVersion: LUNA_PUBLIC_PRICE.version,
    offlineOnly: true as const,
  });
}

export type ReviewedLunaPricing = Readonly<{
  priceRevision: string;
  currency?: "USD";
  fxRevision?: string;
  fxCnyMicrosPerUsdUpper?: number;
  peakUncachedInputMicrosPerMillion: number;
  peakOutputMicrosPerMillion: number;
  roundingQuantumMicros: number;
  minimumChargeMicros: number;
  fixedRequestChargeMicros: number;
}>;

// The independent reviewed evidence must cover CNY conversion, cache writes,
// output reasoning and all supported request charges. No cache discount is
// assumed, even when the provider reports a hit.
export function validLunaUsage(
  usage: ModelUsage | null,
): usage is ModelUsage & { promptTokens: number; completionTokens: number } {
  if (
    !usage ||
    usage.provider !== "openai" ||
    usage.model !== LUNA_MODEL ||
    !Number.isSafeInteger(usage.promptTokens) ||
    usage.promptTokens === null ||
    usage.promptTokens < 0 ||
    !Number.isSafeInteger(usage.completionTokens) ||
    usage.completionTokens === null ||
    usage.completionTokens < 0 ||
    usage.totalTokens !== usage.promptTokens + usage.completionTokens ||
    !Number.isSafeInteger(usage.totalTokens) ||
    (usage.cacheHitTokens !== null &&
      (!Number.isSafeInteger(usage.cacheHitTokens) ||
        usage.cacheHitTokens < 0 ||
        usage.cacheHitTokens > usage.promptTokens)) ||
    (usage.cacheWriteTokens != null &&
      (!Number.isSafeInteger(usage.cacheWriteTokens) ||
        usage.cacheWriteTokens < 0 ||
        usage.cacheWriteTokens > usage.promptTokens ||
        (usage.cacheHitTokens !== null &&
          usage.cacheWriteTokens + usage.cacheHitTokens >
            usage.promptTokens))) ||
    usage.cacheMissTokens !== null ||
    (usage.reasoningTokens !== null &&
      (!Number.isSafeInteger(usage.reasoningTokens) ||
        usage.reasoningTokens < 0 ||
        usage.reasoningTokens > usage.completionTokens))
  )
    return false;
  return true;
}
export function reviewedLunaUsageCost(usage: ModelUsage | null,p: ReviewedLunaPricing): number | null {
  if (!validLunaUsage(usage)) return null;
  const values = [
    p.peakUncachedInputMicrosPerMillion,
    p.peakOutputMicrosPerMillion,
    p.roundingQuantumMicros,
    p.minimumChargeMicros,
    p.fixedRequestChargeMicros,
  ];
  if (
    values.some((n) => !Number.isSafeInteger(n) || n < 0) ||
    !p.peakUncachedInputMicrosPerMillion ||
    !p.peakOutputMicrosPerMillion ||
    !p.roundingQuantumMicros
  )
    return null;
  const numerator =
    BigInt(usage.promptTokens) * BigInt(p.peakUncachedInputMicrosPerMillion) +
    BigInt(usage.completionTokens) * BigInt(p.peakOutputMicrosPerMillion);
  const charge =
    (numerator + BigInt(999_999)) / BigInt(1_000_000) +
    BigInt(p.fixedRequestChargeMicros);
  const q = BigInt(p.roundingQuantumMicros);
  const rounded = ((charge + q - BigInt(1)) / q) * q;
  const amount =
    rounded > BigInt(p.minimumChargeMicros)
      ? rounded
      : BigInt(p.minimumChargeMicros);
  return amount <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(amount) : null;
}

// A synthetic calculation for tests, never a reviewed CNY quote or dispatch
// permit. Worst-case cache-write and long-context rates avoid assuming hits.
export function quoteLunaSynthetic(input: {
  inputUpperTokens: number;
  outputUpperTokens: number;
  syntheticCnyMicrosPerUsd: number;
}) {
  if (
    !Number.isSafeInteger(input.inputUpperTokens) ||
    input.inputUpperTokens < 1 ||
    !Number.isSafeInteger(input.outputUpperTokens) ||
    input.outputUpperTokens < 1 ||
    input.outputUpperTokens > 8192 ||
    !Number.isSafeInteger(input.syntheticCnyMicrosPerUsd) ||
    input.syntheticCnyMicrosPerUsd < 1
  )
    throw new IntakeError("INVALID_INPUT", 400);
  const numerator =
    (BigInt(input.inputUpperTokens) *
      BigInt(LUNA_PUBLIC_PRICE.cacheWrite12h * 2) +
      BigInt(input.outputUpperTokens) *
        BigInt((LUNA_PUBLIC_PRICE.output * 3) / 2)) *
    BigInt(input.syntheticCnyMicrosPerUsd);
  const denominator = BigInt(1_000_000) * BigInt(1_000_000);
  const amount = (numerator + denominator - BigInt(1)) / denominator;
  if (amount > BigInt(Number.MAX_SAFE_INTEGER))
    throw new IntakeError("INVALID_INPUT", 400);
  return Object.freeze({
    syntheticOnly: true as const,
    currency: "CNY" as const,
    costMicros: Number(amount),
  });
}

const invalid = (): never => {
  throw new IntakeError("UNSAFE_OUTPUT", 422);
};
const record = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const count = (v: unknown): v is number =>
  Number.isSafeInteger(v) && (v as number) >= 0;

// Deliberately no automatic retries, tools, remote image URLs, or credentials.
export function prepareLunaTextRequest(input: {
  system: string;
  user: string;
  maxOutputTokens: number;
  effort: "none" | "low";
}) {
  if (
    !input.system ||
    !input.user ||
    !Number.isSafeInteger(input.maxOutputTokens) ||
    input.maxOutputTokens < 1 ||
    input.maxOutputTokens > 8192 ||
    !["none", "low"].includes(input.effort)
  )
    throw new IntakeError("INVALID_INPUT", 400);
  return {
    model: LUNA_MODEL,
    messages: [
      { role: "system", content: input.system },
      { role: "user", content: input.user },
    ],
    reasoning_effort: input.effort,
    response_format: { type: "json_object" },
    max_completion_tokens: input.maxOutputTokens,
    prompt_cache_options: { mode: "explicit" },
    stream: false,
    store: false,
  } as const;
}

// Strict business validation and authorization remain the caller's responsibility.
export function lunaResponseContent(body: unknown, intake = false) {
  if (
    !record(body) ||
    body.model !== LUNA_MODEL ||
    !Array.isArray(body.choices) ||
    body.choices.length !== 1
  )
    return invalid();
  const choice = body.choices[0];
  if (
    !record(choice) ||
    choice.index !== 0 ||
    choice.finish_reason !== "stop" ||
    !record(choice.message)
  )
    return invalid();
  const message = choice.message;
  if (
    message.role !== "assistant" ||
    message.refusal != null ||
    message.tool_calls != null ||
    typeof message.content !== "string" ||
    new TextEncoder().encode(message.content).length >
      (intake ? 128_000 : 48_000)
  )
    return invalid();
  return message.content;
}

export function parseLunaResponse(body: unknown) {
  return parseStrictModelJson(lunaResponseContent(body), 48_000);
}

// Missing or contradictory provider usage remains unknown; no invented zero.
export function lunaUsage(body: unknown) {
  if (!record(body) || body.model !== LUNA_MODEL || !record(body.usage))
    return null;
  const u = body.usage;
  if (
    !count(u.prompt_tokens) ||
    !count(u.completion_tokens) ||
    !count(u.total_tokens) ||
    !Number.isSafeInteger(u.prompt_tokens + u.completion_tokens) ||
    u.total_tokens !== u.prompt_tokens + u.completion_tokens
  )
    return null;
  const details = record(u.prompt_tokens_details)
    ? u.prompt_tokens_details
    : {};
  const completion = record(u.completion_tokens_details)
    ? u.completion_tokens_details
    : {};
  const cached = details.cached_tokens;
  const written = details.cache_write_tokens;
  const reasoning = completion.reasoning_tokens;
  if (
    [cached, written, reasoning].some(
      (v) => v !== undefined && v !== null && !count(v),
    ) ||
    (count(cached) && cached > u.prompt_tokens) ||
    (count(written) && written > u.prompt_tokens) ||
    (count(cached) && count(written) && cached + written > u.prompt_tokens) ||
    (count(reasoning) && reasoning > u.completion_tokens)
  )
    return null;
  return {
    provider: "openai" as const,
    model: LUNA_MODEL,
    promptTokens: u.prompt_tokens,
    completionTokens: u.completion_tokens,
    totalTokens: u.total_tokens,
    cacheReadTokens: count(cached) ? cached : null,
    cacheWriteTokens: count(written) ? written : null,
    reasoningTokens: count(reasoning) ? reasoning : null,
  };
}
