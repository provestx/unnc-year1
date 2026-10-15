import {
  calculateDeepSeekCountedTokenCost,
  DEEPSEEK_CNY_CATALOGUE,
  imageTokenUpperBound,
  requireDeepSeekRequestUpperCost,
  type CountedTokenCost,
  type ImagePayloadBound,
} from "../cloud/pricing-offline/deepseek-cny.mjs";

const identity = {
  model: "deepseek-flash",
  currency: "CNY",
  priceVersion: DEEPSEEK_CNY_CATALOGUE.version,
};

export function checkOfflineIntegrationTypes(now: number): void {
  const counted: CountedTokenCost = calculateDeepSeekCountedTokenCost(
    { ...identity, inputTokens: 1, outputTokens: 1 },
    now,
  );
  const image: ImagePayloadBound = imageTokenUpperBound(
    { ...identity, imageCount: 1, format: "png" },
    now,
  );
  const disabledCount: false = counted.requestUpperBound;
  const disabledImage: false = image.liveEnabled;
  void disabledCount;
  void disabledImage;
  // @ts-expect-error Count-only math is never typed as request authorization.
  const live: true = counted.liveEnabled;
  void live;
  // @ts-expect-error Catalogue cannot be populated with a caller input bound.
  DEEPSEEK_CNY_CATALOGUE.context.verifiedBillableInputUpperTokens = 1048576;
  requireDeepSeekRequestUpperCost(
    // @ts-expect-error Caller approval flags are outside the request interface.
    { ...identity, inputMode: "text", max_tokens: 1, verified: true },
    now,
  );
  const refused: never = requireDeepSeekRequestUpperCost(
    { ...identity, inputMode: "image", max_tokens: 1 },
    now,
  );
  void refused;
}
