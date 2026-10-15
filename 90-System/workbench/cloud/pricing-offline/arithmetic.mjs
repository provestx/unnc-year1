// Mathematical arithmetic only. Caller rates/counts are not pricing evidence.
export class OfflinePricingError extends Error {
  constructor(code, details = {}) {
    super(code);
    this.name = "OfflinePricingError";
    this.code = code;
    this.details = Object.freeze({ ...details });
  }
}

export function requireSafeInteger(value, minimum = 0) {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new OfflinePricingError("INVALID_INPUT");
  }
  return value;
}

export function requireExactFields(input, fields) {
  if (
    !input ||
    typeof input !== "object" ||
    (Object.getPrototypeOf(input) !== Object.prototype &&
      Object.getPrototypeOf(input) !== null) ||
    Reflect.ownKeys(input).some((key) => !fields.includes(key)) ||
    fields.some((key) => !Object.hasOwn(input, key)) ||
    Object.values(Object.getOwnPropertyDescriptors(input)).some(
      (descriptor) => !Object.hasOwn(descriptor, "value"),
    )
  ) {
    throw new OfflinePricingError("INVALID_INPUT");
  }
}

export function calculateTokenRateCostMicros(input) {
  requireExactFields(input, [
    "inputTokens",
    "outputTokens",
    "inputMicrosPerMillion",
    "outputMicrosPerMillion",
  ]);
  const i = BigInt(requireSafeInteger(input.inputTokens));
  const o = BigInt(requireSafeInteger(input.outputTokens));
  const inputRate = BigInt(requireSafeInteger(input.inputMicrosPerMillion, 1));
  const outputRate = BigInt(
    requireSafeInteger(input.outputMicrosPerMillion, 1),
  );
  if (i + o === BigInt(0)) throw new OfflinePricingError("INVALID_INPUT");
  const numerator = i * inputRate + o * outputRate;
  const million = BigInt(1_000_000);
  const cost = (numerator + million - BigInt(1)) / million;
  if (cost < BigInt(1) || cost > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new OfflinePricingError("COST_OVERFLOW");
  }
  return Number(cost);
}
