export type PricingIdentity = {
  model: string;
  currency: string;
  priceVersion: string;
};

export type CountedTokenCost = Readonly<{
  priceVersion: string;
  modelVersion: string;
  currency: "CNY";
  costMicros: number;
  basis: "counted-tokens-only";
  requestUpperBound: false;
  liveEnabled: false;
}>;

export type ImagePayloadBound = Readonly<{
  priceVersion: string;
  modelVersion: string;
  imageTokensUpper: number;
  scope: "image-payload-only-excludes-text-and-framing";
  requestUpperBound: false;
  liveEnabled: false;
}>;

export const DEEPSEEK_CNY_CATALOGUE: Readonly<{
  schemaVersion: 1;
  version: string;
  checkedAt: string;
  reviewUntil: string;
  currency: "CNY";
  model: "deepseek-flash";
  modelVersion: "DeepSeek-V4.1-Flash";
  rates: Readonly<{
    unit: "CNY-micros-per-million-tokens";
    inputPeakCacheMiss: number;
    outputPeak: number;
  }>;
  output: Readonly<{
    maxTokens: number;
    scope: "completion-including-reasoning";
  }>;
  image: Readonly<{
    maxTokensPerImage: number;
    maxImagesPerRequest: number;
    scope: "image-payload-only-excludes-text-and-framing";
    offlineFormats: readonly string[];
  }>;
  context: Readonly<{
    documentedCandidateTokens: number;
    evidenceKind: string;
    verifiedBillableInputUpperTokens: null;
    status: "hosted-billable-input-coverage-not-verified";
  }>;
  requestUpperBound: Readonly<{
    status: "disabled";
    missingEvidence: readonly string[];
  }>;
  sources: Readonly<
    Record<string, Readonly<{ url: string; locator: string; facts: string }>>
  >;
  capture: Readonly<{
    method: "public-documentation-reader";
    rawHtmlSha256: null;
    directHtmlFetch: string;
  }>;
}>;

export class OfflinePricingError extends Error {
  constructor(code: string, details?: Record<string, unknown>);
  readonly code: string;
  readonly details: Readonly<Record<string, unknown>>;
}

export function validateDeepSeekMaxTokens(value: number): number;

export function calculateDeepSeekCountedTokenCost(
  input: PricingIdentity & { inputTokens: number; outputTokens: number },
  now?: number,
): CountedTokenCost;

export function imageTokenUpperBound(
  input: PricingIdentity & { imageCount: number; format: "jpeg" | "png" },
  now?: number,
): ImagePayloadBound;

export function requireDeepSeekRequestUpperCost(
  input: PricingIdentity & {
    inputMode: "text" | "image";
    max_tokens: number;
  },
  now?: number,
): never;
