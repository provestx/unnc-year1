// Only provider-reported numeric metadata is retained; prompt and answer content are never copied.
const count = (value) =>
  Number.isSafeInteger(value) && value >= 0 ? value : null;
const modelName = (value) =>
  typeof value === "string" && /^[a-z0-9][a-z0-9_.-]{0,99}$/i.test(value)
    ? value
    : null;
/** @typedef {{calls:number,reportedCalls:number,promptTokens:number|null,completionTokens:number|null,totalTokens:number|null,cacheHitTokens:number|null,cacheMissTokens:number|null,reasoningTokens:number|null}} ModelUsageSummary */

/** @returns {import('./workbench-types').ModelUsage} */
export function reportedModelUsage(body, baseUrl = "https://api.deepseek.com") {
  const usage =
    body &&
    typeof body === "object" &&
    body.usage &&
    typeof body.usage === "object"
      ? body.usage
      : {};
  let provider = "custom";
  try {
    const url = new URL(baseUrl);
    if (url.protocol === "https:" && url.hostname === "api.deepseek.com")
      provider = "deepseek";
  } catch {}
  return {
    provider: /** @type {'deepseek'|'custom'} */ (provider),
    model: modelName(body?.model),
    promptTokens: count(usage.prompt_tokens),
    completionTokens: count(usage.completion_tokens),
    totalTokens: count(usage.total_tokens),
    cacheHitTokens:
      count(usage.prompt_cache_hit_tokens) ??
      count(usage.prompt_tokens_details?.cached_tokens),
    cacheMissTokens: count(usage.prompt_cache_miss_tokens),
    reasoningTokens: count(usage.completion_tokens_details?.reasoning_tokens),
  };
}

// Missing observations stay unknown even if other successful calls report their usage.
/** @returns {ModelUsageSummary} */
export function summarizeModelUsage(observations) {
  const fields = [
    "promptTokens",
    "completionTokens",
    "totalTokens",
    "cacheHitTokens",
    "cacheMissTokens",
    "reasoningTokens",
  ];
  const items = Array.isArray(observations) ? observations : [];
  /** @type {ModelUsageSummary} */
  const result = {
    calls: items.length,
    reportedCalls: items.filter((item) => count(item?.totalTokens) !== null)
      .length,
    promptTokens: null,
    completionTokens: null,
    totalTokens: null,
    cacheHitTokens: null,
    cacheMissTokens: null,
    reasoningTokens: null,
  };
  for (const field of fields) {
    const values = items.map((item) => count(item?.[field]));
    const sum = values.reduce((total, value) => total + (value ?? 0), 0);
    result[field] =
      items.length &&
      values.every((value) => value !== null) &&
      Number.isSafeInteger(sum)
        ? sum
        : null;
  }
  return result;
}

// Review items hold one usage object per model grading; guided items hold their individual attempts.
// An item with a verdict but no usage is an older/unsupported observation, never a zero-token call.
/** @returns {ModelUsageSummary} */
export function aggregateModelUsage(items) {
  const observations = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (item?.usage) observations.push(item.usage);
    const attempts = Array.isArray(item?.subItems)
      ? item.subItems.flatMap((sub) => sub?.drillAttempts || [])
      : item?.drillAttempts || [];
    for (const attempt of attempts) observations.push(attempt?.usage || null);
    if (!item?.usage && !attempts.length && item?.verdict)
      observations.push(null);
  }
  return summarizeModelUsage(observations);
}

// Export only aggregate-safe counters. Never copy the provider envelope,
// model-supplied labels, account or request identity into diagnostics.
/** @param {import('./workbench-types').ModelUsage} usage */
export function promptCacheCounters(usage) {
  const prompt = count(usage.promptTokens);
  const hit = count(usage.cacheHitTokens);
  const miss = count(usage.cacheMissTokens);
  const valid =
    prompt !== null &&
    (hit === null || hit <= prompt) &&
    (miss === null || miss <= prompt) &&
    (hit === null || miss === null || hit + miss === prompt);
  return {
    promptTokens: prompt,
    cacheHitTokens: valid ? hit : null,
    cacheMissTokens: valid ? miss : null,
  };
}
