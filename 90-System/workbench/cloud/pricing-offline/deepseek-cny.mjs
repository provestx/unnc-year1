import { DEEPSEEK_CNY_CATALOGUE } from "./catalogue.mjs";
import {
  calculateTokenRateCostMicros,
  OfflinePricingError,
  requireExactFields,
  requireSafeInteger,
} from "./arithmetic.mjs";

export { DEEPSEEK_CNY_CATALOGUE, OfflinePricingError };

const identityFields = ["model", "currency", "priceVersion"];

function requireCatalogue(input, now) {
  const catalogue = DEEPSEEK_CNY_CATALOGUE;
  if (input.model !== catalogue.model) {
    throw new OfflinePricingError("UNKNOWN_MODEL");
  }
  if (input.currency !== catalogue.currency) {
    throw new OfflinePricingError("UNKNOWN_CURRENCY");
  }
  if (input.priceVersion !== catalogue.version) {
    throw new OfflinePricingError("UNKNOWN_PRICE_VERSION");
  }
  requireSafeInteger(now);
  if (now < Date.parse(catalogue.checkedAt)) {
    throw new OfflinePricingError("CLOCK_BEFORE_EVIDENCE");
  }
  if (now >= Date.parse(catalogue.reviewUntil)) {
    throw new OfflinePricingError("STALE_PRICE_EVIDENCE");
  }
  return catalogue;
}

export function validateDeepSeekMaxTokens(value) {
  requireSafeInteger(value, 1);
  if (value > DEEPSEEK_CNY_CATALOGUE.output.maxTokens) {
    throw new OfflinePricingError("INVALID_INPUT");
  }
  return value;
}

// This prices already-known counts. It never quotes a future API request.
export function calculateDeepSeekCountedTokenCost(input, now = Date.now()) {
  requireExactFields(input, [...identityFields, "inputTokens", "outputTokens"]);
  const catalogue = requireCatalogue(input, now);
  const costMicros = calculateTokenRateCostMicros({
    inputTokens: input.inputTokens,
    outputTokens: input.outputTokens,
    inputMicrosPerMillion: catalogue.rates.inputPeakCacheMiss,
    outputMicrosPerMillion: catalogue.rates.outputPeak,
  });
  return Object.freeze({
    priceVersion: catalogue.version,
    modelVersion: catalogue.modelVersion,
    currency: catalogue.currency,
    costMicros,
    basis: "counted-tokens-only",
    requestUpperBound: false,
    liveEnabled: false,
  });
}

// Payload cap only; imageCount and format must come from trusted parsing.
export function imageTokenUpperBound(input, now = Date.now()) {
  requireExactFields(input, [...identityFields, "imageCount", "format"]);
  const catalogue = requireCatalogue(input, now);
  const count = requireSafeInteger(input.imageCount, 1);
  if (
    count > catalogue.image.maxImagesPerRequest ||
    !catalogue.image.offlineFormats.includes(input.format)
  ) {
    throw new OfflinePricingError("UNSUPPORTED_MODE");
  }
  return Object.freeze({
    priceVersion: catalogue.version,
    modelVersion: catalogue.modelVersion,
    imageTokensUpper: count * catalogue.image.maxTokensPerImage,
    scope: catalogue.image.scope,
    requestUpperBound: false,
    liveEnabled: false,
  });
}

// No verified hosted request bound exists in this offline catalogue.
// Adding one requires reviewed source changes, never injected counts/prices.
export function requireDeepSeekRequestUpperCost(input, now = Date.now()) {
  requireExactFields(input, [...identityFields, "inputMode", "max_tokens"]);
  const catalogue = requireCatalogue(input, now);
  validateDeepSeekMaxTokens(input.max_tokens);
  if (input.inputMode !== "text" && input.inputMode !== "image") {
    throw new OfflinePricingError("UNSUPPORTED_MODE");
  }
  throw new OfflinePricingError("UNPROVEN_REQUEST_BOUND", {
    priceVersion: catalogue.version,
    modelVersion: catalogue.modelVersion,
    missingEvidence: catalogue.requestUpperBound.missingEvidence,
    liveEnabled: false,
  });
}
