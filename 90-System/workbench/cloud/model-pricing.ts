import { IntakeError } from "../lib/intake/errors";

// Evidence is informational, never a caller-supplied authorization or price.
export const MODEL_PRICE_EVIDENCE = Object.freeze({
  version: "deepseek-price-evidence-2026-10-12",
  checkedAt: "2026-10-12T18:15:54Z",
  model: "deepseek-flash",
  modelVersion: "DeepSeek-V4.1-Flash",
  currency: "CNY",
  status: "unverified",
  reason:
    "Current official CNY rates and an exact context upper bound are not verified",
  pricingUrl: "https://api-docs.deepseek.com/zh-cn/quick_start/pricing/",
  chatUrl: "https://api-docs.deepseek.com/api/create-chat-completion/",
  visionUrl: "https://api-docs.deepseek.com/guides/vision/#token-usage",
} as const);

type VerifiedPrice = {
  version: string;
  model: "deepseek-flash";
  modelVersion: string;
  verifiedUntil: string;
  // Include the entire context, message framing and uncached input at peak
  // rates. Bytes, expected cache hits and actual output are not token bounds.
  contextUpperTokens: number;
  peakInputMicrosPerMillion: number;
  peakOutputMicrosPerMillion: number;
};
// Adding a price requires a reviewed, versioned source change. Environment
// variables, approval callbacks and synthetic quotes cannot populate this.
const VERIFIED_CNY_PRICES: readonly VerifiedPrice[] = Object.freeze([]);
export function requireVerifiedCnyUpperCost(input: {
  model: string;
  inputBytes: number;
  maxOutputTokens: number;
  images?: number;
}): { priceVersion: string; modelVersion: string; costMicros: number } {
  const price = VERIFIED_CNY_PRICES.find((p) => p.model === input.model);
  if (
    !price ||
    Date.parse(price.verifiedUntil) <= Date.now() ||
    !Number.isSafeInteger(input.inputBytes) ||
    input.inputBytes < 1 ||
    input.inputBytes > 256_000 ||
    !Number.isSafeInteger(input.maxOutputTokens) ||
    input.maxOutputTokens < 1 ||
    input.maxOutputTokens > 8192 ||
    (input.images ?? 0) !== 0
  )
    throw new IntakeError("MODEL_DISABLED", 503);
  const numerator =
    BigInt(price.contextUpperTokens) * BigInt(price.peakInputMicrosPerMillion) +
    BigInt(input.maxOutputTokens) * BigInt(price.peakOutputMicrosPerMillion);
  const cost = (numerator + BigInt(999_999)) / BigInt(1_000_000);
  if (cost < BigInt(1) || cost > BigInt(Number.MAX_SAFE_INTEGER))
    throw new IntakeError("MODEL_DISABLED", 503);
  return {
    priceVersion: price.version,
    modelVersion: price.modelVersion,
    costMicros: Number(cost),
  };
}
