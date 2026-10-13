import { test } from "node:test";
import assert from "node:assert/strict";
import {
  calculateDeepSeekCountedTokenCost,
  DEEPSEEK_CNY_CATALOGUE as catalogue,
  imageTokenUpperBound,
  OfflinePricingError,
  requireDeepSeekRequestUpperCost,
  validateDeepSeekMaxTokens,
} from "../cloud/pricing-offline/deepseek-cny.mjs";
import { calculateTokenRateCostMicros } from "../cloud/pricing-offline/arithmetic.mjs";

const now = Date.parse(catalogue.checkedAt);
const identity = {
  model: "deepseek-flash",
  currency: "CNY",
  priceVersion: catalogue.version,
};
const cost = (i, o, time = now) =>
  calculateDeepSeekCountedTokenCost(
    { ...identity, inputTokens: i, outputTokens: o },
    time,
  );
const request = {
  ...identity,
  inputMode: "text",
  max_tokens: 8192,
};
const fail = (run, code) =>
  assert.throws(run, (error) => {
    assert.ok(error instanceof OfflinePricingError);
    assert.equal(error.code, code);
    return true;
  });

test("versioned source catalogue is deeply immutable and does not certify hosted input", () => {
  const visit = (object) => {
    assert.ok(Object.isFrozen(object));
    for (const value of Object.values(object)) {
      if (value && typeof value === "object") visit(value);
    }
  };
  visit(catalogue);
  assert.equal(catalogue.context.documentedCandidateTokens, 1048576);
  assert.equal(catalogue.context.verifiedBillableInputUpperTokens, null);
  assert.equal(catalogue.requestUpperBound.status, "disabled");
  for (const source of Object.values(catalogue.sources)) {
    assert.equal(new URL(source.url).hostname, "api-docs.deepseek.com");
    assert.ok(source.locator.length > 0);
  }
  assert.throws(() => {
    catalogue.rates.inputPeakCacheMiss = 0;
  }, TypeError);
});

test("peak noncached CNY math ignores daypart and never confers request eligibility", () => {
  const result = cost(1000000, 8192);
  assert.equal(result.costMicros, 2065536);
  assert.equal(cost(1000000, 1000000).costMicros, 10000000);
  assert.equal(cost(1, 1).costMicros, 10);
  assert.equal(cost(0, 1).costMicros, 8);
  assert.equal(cost(1, 0).costMicros, 2);
  assert.equal(result.basis, "counted-tokens-only");
  assert.equal(result.requestUpperBound, false);
  assert.equal(result.liveEnabled, false);
  assert.ok(Object.isFrozen(result));
  assert.deepEqual(result, cost(1000000, 8192, now + 12 * 60 * 60 * 1000));
});

test("ceil math covers submicro fractional, exact and large intermediate products", () => {
  const calculate = (inputTokens, outputTokens, iRate, oRate) =>
    calculateTokenRateCostMicros({
      inputTokens,
      outputTokens,
      inputMicrosPerMillion: iRate,
      outputMicrosPerMillion: oRate,
    });
  assert.equal(calculate(1, 0, 1, 1), 1);
  assert.equal(calculate(999999, 0, 1, 1), 1);
  assert.equal(calculate(1000000, 0, 1, 1), 1);
  assert.equal(calculate(1000001, 0, 1, 1), 2);
  assert.equal(calculate(1, 1, 500000, 500001), 2);
  const safe = Number.MAX_SAFE_INTEGER;
  assert.equal(calculate(safe, 0, 1000000, 1), safe);
  fail(() => calculate(safe, 1, 1000000, 1000000), "COST_OVERFLOW");
  fail(() => cost(safe, 0), "COST_OVERFLOW");
});

test("malformed, unknown and zero/negative token costs are rejected", () => {
  for (const value of [
    undefined,
    null,
    "1",
    true,
    NaN,
    Infinity,
    -1,
    0.5,
    9007199254740992,
  ]) {
    fail(() => cost(value, 1), "INVALID_INPUT");
    fail(() => cost(1, value), "INVALID_INPUT");
  }
  fail(() => cost(0, 0), "INVALID_INPUT");
  for (const value of [undefined, null, 0, -1, 0.5, NaN, Infinity]) {
    fail(
      () =>
        calculateTokenRateCostMicros({
          inputTokens: 1,
          outputTokens: 1,
          inputMicrosPerMillion: value,
          outputMicrosPerMillion: 1,
        }),
      "INVALID_INPUT",
    );
  }
});

test("identity is exact: USD, aliases, unknown model/version and future quotes fail", () => {
  const input = { ...identity, inputTokens: 1, outputTokens: 1 };
  for (const model of [
    undefined,
    "deepseek-v4-pro",
    "deepseek-v4-flash",
    "DeepSeek-V4.1-Flash",
    " deepseek-flash",
  ]) {
    fail(
      () => calculateDeepSeekCountedTokenCost({ ...input, model }, now),
      "UNKNOWN_MODEL",
    );
  }
  for (const currency of [undefined, "USD", "XTS", "cny", "¥"]) {
    fail(
      () => calculateDeepSeekCountedTokenCost({ ...input, currency }, now),
      "UNKNOWN_CURRENCY",
    );
  }
  for (const priceVersion of [
    undefined,
    "forged",
    "deepseek-cny-public-docs-2026-10-14-v1",
  ]) {
    fail(
      () => calculateDeepSeekCountedTokenCost({ ...input, priceVersion }, now),
      "UNKNOWN_PRICE_VERSION",
    );
  }
});

test("review interval is half-open and invalid or reversed clocks fail closed", () => {
  const expiry = Date.parse(catalogue.reviewUntil);
  assert.equal(cost(1, 1, expiry - 1).costMicros, 10);
  fail(() => cost(1, 1, expiry), "STALE_PRICE_EVIDENCE");
  fail(() => cost(1, 1, expiry + 1), "STALE_PRICE_EVIDENCE");
  fail(() => cost(1, 1, now - 1), "CLOCK_BEFORE_EVIDENCE");
  for (const value of [null, "2026-10-13", NaN, Infinity, -1, 1.5]) {
    fail(() => cost(1, 1, value), "INVALID_INPUT");
  }
  fail(
    () => requireDeepSeekRequestUpperCost(request, expiry),
    "STALE_PRICE_EVIDENCE",
  );
});

test("explicit max_tokens is required, safe and within official completion range", () => {
  for (const value of [1, 8192, 393216]) {
    assert.equal(validateDeepSeekMaxTokens(value), value);
  }
  for (const value of [
    undefined,
    null,
    0,
    -1,
    1.5,
    "8192",
    NaN,
    Infinity,
    393217,
    9007199254740992,
  ]) {
    fail(() => validateDeepSeekMaxTokens(value), "INVALID_INPUT");
  }
});

test("static image payload cap covers each image but cannot certify whole input", () => {
  for (const format of ["jpeg", "png"]) {
    for (const imageCount of [1, 15, 600]) {
      const result = imageTokenUpperBound(
        { ...identity, format, imageCount },
        now,
      );
      assert.equal(result.imageTokensUpper, 1024 * imageCount);
      assert.equal(
        result.scope,
        "image-payload-only-excludes-text-and-framing",
      );
      assert.equal(result.requestUpperBound, false);
      assert.equal(result.liveEnabled, false);
    }
  }
  for (const imageCount of [undefined, null, 0, -1, 1.5, "1", NaN, Infinity]) {
    fail(
      () =>
        imageTokenUpperBound({ ...identity, format: "png", imageCount }, now),
      "INVALID_INPUT",
    );
  }
  for (const format of ["gif", "webp", "file_id", "png ", null]) {
    fail(
      () => imageTokenUpperBound({ ...identity, format, imageCount: 1 }, now),
      "UNSUPPORTED_MODE",
    );
  }
  fail(
    () =>
      imageTokenUpperBound(
        { ...identity, format: "png", imageCount: 601 },
        now,
      ),
    "UNSUPPORTED_MODE",
  );
});

test("text and image request bounds remain disabled for every valid max_tokens", () => {
  for (const inputMode of ["text", "image"]) {
    for (const max_tokens of [1, 8192, 393216]) {
      assert.throws(
        () =>
          requireDeepSeekRequestUpperCost(
            { ...request, inputMode, max_tokens },
            now,
          ),
        (error) => {
          assert.equal(error.code, "UNPROVEN_REQUEST_BOUND");
          assert.equal(error.details.liveEnabled, false);
          assert.equal(error.details.priceVersion, catalogue.version);
          assert.deepEqual(
            error.details.missingEvidence,
            catalogue.requestUpperBound.missingEvidence,
          );
          assert.equal(Object.hasOwn(error, "costMicros"), false);
          assert.equal(Object.hasOwn(error.details, "costMicros"), false);
          return true;
        },
      );
    }
  }
  fail(
    () =>
      requireDeepSeekRequestUpperCost({ ...request, inputMode: "files" }, now),
    "UNSUPPORTED_MODE",
  );
});

test("caller estimates, cache claims, prices and approvals cannot supply missing proof", () => {
  for (const extra of [
    { inputBytes: 1 },
    { inputTokens: 1 },
    { contextUpperTokens: 1048576 },
    { verified: true },
    { approved_live: true },
    { peakInputMicrosPerMillion: 0 },
    { currencyConfirmed: true },
    { costMicros: 1 },
    { cacheHitTokens: 1048576 },
    { imageTokens: 1024 },
  ]) {
    fail(
      () => requireDeepSeekRequestUpperCost({ ...request, ...extra }, now),
      "INVALID_INPUT",
    );
    if (!Object.hasOwn(extra, "inputTokens")) {
      fail(
        () =>
          calculateDeepSeekCountedTokenCost(
            { ...identity, inputTokens: 1, outputTokens: 1, ...extra },
            now,
          ),
        "INVALID_INPUT",
      );
    } else {
      const counted = cost(extra.inputTokens, 1);
      assert.equal(counted.requestUpperBound, false);
      assert.equal(counted.liveEnabled, false);
    }
  }
});

test("plain data fields only: missing fields, inherited fields and getters rejected", () => {
  for (const input of [
    null,
    undefined,
    [],
    new Date(),
    { ...identity },
    Object.create(request),
  ]) {
    fail(() => requireDeepSeekRequestUpperCost(input, now), "INVALID_INPUT");
  }
  const accessor = { ...request };
  Object.defineProperty(accessor, "max_tokens", {
    get() {
      throw new Error("must not execute");
    },
  });
  fail(() => requireDeepSeekRequestUpperCost(accessor, now), "INVALID_INPUT");
  fail(
    () =>
      requireDeepSeekRequestUpperCost(
        { ...request, [Symbol("bound")]: 1 },
        now,
      ),
    "INVALID_INPUT",
  );
});
