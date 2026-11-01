// Separate, one-shot synthetic-material smoke test. Importing this module has
// no side effects. The reviewed entry requires an existing reviewed authority;
// it never constructs review evidence or discovers credentials.
import { open } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";
import { bytesHash } from "../lib/intake/primitives";
import {
  assertModelProofAuthority,
  modelProofProvider,
  prepareModelRequest,
  quoteModelRequest,
  requirePreparedModelRequest,
  revalidatePreparedModelAuthority,
  reviewedLunaPricing,
  type ModelProofAuthority,
} from "../cloud/model-request-proof";
import { createProductionOpenAITransport } from "../cloud/production-openai";
import { lunaResponseContent, lunaUsage } from "../cloud/openai-luna-offline";
import {
  parseStrictModelJson,
  readModelResponse,
} from "../cloud/model-response";
import { INTAKE_SYSTEM_PROMPT } from "../cloud/intake/deepseek";

const marker = "/workspace/unncstudy-luna-smoke-2026-11-01.lock";
const priceValidUntil = Date.parse("2026-11-02T00:00:00Z");
const maxInputTokens = 20_000;
const maxOutputTokens = 512;
const maxRequestBytes = 16_000;
const samples = Object.freeze([
  "Synthetic lesson: a triangle has three sides.",
  "Synthetic question: how many sides has a triangle? Synthetic answer: three.",
  "Synthetic lesson: two plus two is four. Ask one short check question.",
]);

type Transport = ReturnType<typeof createProductionOpenAITransport>;
type BatchOptions = { authority: ModelProofAuthority };
type InternalOptions = BatchOptions & {
  markerPath: string;
  transport: Transport;
  now: () => number;
  realm: "reviewed" | "synthetic";
};

async function reserveOneShot(path: string): Promise<void> {
  if (!isAbsolute(path)) throw new Error("ABSOLUTE_MARKER_REQUIRED");
  // O_EXCL makes concurrent runs mutually exclusive. The marker is never
  // removed: a crash or uncertain send cannot make a second batch possible.
  const file = await open(path, "wx", 0o600);
  try {
    await file.writeFile("unnc-luna-one-shot-v1\n");
    await file.sync();
  } finally {
    await file.close();
  }
  const directory = await open(dirname(path), "r");
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

async function run(options: InternalOptions) {
  assertModelProofAuthority(options.authority, options.realm);
  if (
    modelProofProvider(options.authority) !== "openai" ||
    options.now() >= priceValidUntil
  )
    throw new Error("PROOF_OR_PRICE_UNAVAILABLE");
  if (options.realm === "reviewed") reviewedLunaPricing(options.authority);
  const accountId = crypto.randomUUID();
  const actor = {
    kind: "account" as const,
    accountId,
    dataOwner: accountId,
    username: "SyntheticSmoke",
    role: "user" as const,
    capabilities: ["own:uploads:write" as const],
    grantRevision: "synthetic-only",
  };
  const prepared = [];
  for (const source of samples) {
    if (
      !/^[\x20-\x7e]+$/.test(source) ||
      Buffer.byteLength(source, "utf8") > 4000
    )
      throw new Error("INVALID_SAMPLE");
    const request = await prepareModelRequest(
      options.authority,
      {
        actor,
        purpose: "intake_draft",
        operationId: crypto.randomUUID(),
        attemptId: crypto.randomUUID(),
        resource: { kind: "intake", id: crypto.randomUUID() },
        templateId: "intake-v1",
        maxOutputTokens,
        disablePromptCache: true,
        source: {
          kind: "text",
          text: source,
          originalSha256: await bytesHash(new TextEncoder().encode(source)),
        },
      },
      options.now(),
    );
    const quote = quoteModelRequest(request, options.now());
    const wire = JSON.parse(requirePreparedModelRequest(request).body);
    if (
      quote.inputUpperTokens > maxInputTokens ||
      request.inputBytes > maxRequestBytes ||
      wire.model !== "gpt-6-luna" ||
      wire.max_completion_tokens !== maxOutputTokens ||
      wire.store !== false ||
      wire.stream !== false ||
      wire.prompt_cache_options?.mode !== "explicit" ||
      wire.messages.length !== 2 ||
      wire.messages[0].role !== "system" ||
      wire.messages[0].content !== INTAKE_SYSTEM_PROMPT ||
      wire.messages[1].role !== "user" ||
      wire.messages.some(
        (message: { content: unknown }) => typeof message.content !== "string",
      ) ||
      Object.keys(wire).some(
        (key) =>
          ![
            "model",
            "messages",
            "reasoning_effort",
            "response_format",
            "max_completion_tokens",
            "store",
            "stream",
            "prompt_cache_options",
          ].includes(key),
      )
    )
      throw new Error("BOUND_OR_WIRE_REJECTED");
    prepared.push({
      request,
      quote,
      body: requirePreparedModelRequest(request).body,
    });
  }
  await reserveOneShot(options.markerPath);
  const results = [];
  for (const item of prepared) {
    // Recheck the same exact proof immediately before every dispatch.
    await revalidatePreparedModelAuthority(item.request);
    if (options.now() >= priceValidUntil) throw new Error("PRICE_EXPIRED");
    const signal = AbortSignal.timeout(60_000);
    let dispatched = false;
    try {
      const response = await options.transport(item.body, signal, () => {
        dispatched = true;
      });
      const envelope = await readModelResponse(response, signal);
      const usage = lunaUsage(envelope);
      if (
        !dispatched ||
        !usage ||
        usage.promptTokens > item.quote.inputUpperTokens ||
        usage.completionTokens > maxOutputTokens
      )
        throw new Error("UNKNOWN_USAGE");
      const output = parseStrictModelJson(
        lunaResponseContent(envelope),
        48_000,
      );
      results.push({
        output,
        inputTokens: usage.promptTokens,
        outputTokens: usage.completionTokens,
      });
    } catch {
      // Even a definite refusal is terminal for this batch. No retry or fallback.
      throw new Error(
        dispatched
          ? "BATCH_STOPPED_UNKNOWN_OR_INVALID"
          : "BATCH_STOPPED_UNSENT",
      );
    }
  }
  return Object.freeze({
    calls: results.length,
    results,
    maxCostUsd: "0.031152",
  });
}

// Live entry: fixed persistent marker, project-scoped key supplied by caller;
// no env lookup, key creation, auto-retry, or HTTP mock override is provided.
export function runReviewedLunaSmoke(
  options: BatchOptions & { env: { readonly OPENAI_API_KEY?: string } },
) {
  return run({
    ...options,
    realm: "reviewed",
    markerPath: marker,
    now: Date.now,
    transport: createProductionOpenAITransport(options.env),
  });
}

// Mock entry can use only a synthetic proof and an explicit fake fetch.
export function runSyntheticLunaSmoke(
  options: BatchOptions & {
    markerPath: string;
    now: () => number;
    fetch: typeof fetch;
  },
) {
  return run({
    ...options,
    realm: "synthetic",
    transport: createProductionOpenAITransport(
      { OPENAI_API_KEY: "SYNTHETIC_ONLY" },
      { fetch: options.fetch },
    ),
  });
}
