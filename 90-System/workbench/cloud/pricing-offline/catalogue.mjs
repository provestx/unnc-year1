// Public documentation facts, reviewed in source; never a live authorization.
function deepFreeze(value) {
  for (const child of Object.values(value)) {
    if (child && typeof child === "object") deepFreeze(child);
  }
  return Object.freeze(value);
}

export const DEEPSEEK_CNY_CATALOGUE = deepFreeze({
  schemaVersion: 1,
  version: "deepseek-cny-public-docs-2026-10-13-v1",
  checkedAt: "2026-10-13T02:21:57Z",
  // Local review lifetime, not a provider promise that prices cannot change.
  reviewUntil: "2026-10-14T02:21:57Z",
  currency: "CNY",
  model: "deepseek-flash",
  modelVersion: "DeepSeek-V4.1-Flash",
  rates: {
    unit: "CNY-micros-per-million-tokens",
    inputPeakCacheMiss: 2_000_000,
    outputPeak: 8_000_000,
  },
  output: {
    maxTokens: 393_216,
    scope: "completion-including-reasoning",
  },
  image: {
    maxTokensPerImage: 1024,
    maxImagesPerRequest: 600,
    scope: "image-payload-only-excludes-text-and-framing",
    offlineFormats: ["jpeg", "png"],
  },
  context: {
    documentedCandidateTokens: 1_048_576,
    evidenceKind: "models-response-example-and-official-client-configuration",
    verifiedBillableInputUpperTokens: null,
    status: "hosted-billable-input-coverage-not-verified",
  },
  requestUpperBound: {
    status: "disabled",
    missingEvidence: [
      "CURRENT_HOSTED_MODEL_BILLABLE_INPUT_BOUND",
      "ACCOUNT_CNY_AND_SETTLEMENT_RULES",
    ],
  },
  sources: {
    pricing: {
      url: "https://api-docs.deepseek.com/zh-cn/quick_start/pricing/",
      locator: "模型细节 / peak cache-miss input and peak output; 扣费规则",
      facts: "CNY 2 per million uncached input; CNY 8 per million output",
    },
    completion: {
      url: "https://api-docs.deepseek.com/zh-cn/api/create-chat-completion/",
      locator:
        "Request.max_tokens; usage.completion_tokens_details.reasoning_tokens",
      facts:
        "Explicit integer max_tokens 1..393216; completion includes reasoning",
    },
    vision: {
      url: "https://api-docs.deepseek.com/zh-cn/guides/vision/",
      locator: "Token 用量; 限制",
      facts: "At most 1024 tokens per image; at most 600 images per request",
    },
    tokens: {
      url: "https://api-docs.deepseek.com/zh-cn/quick_start/token_usage/",
      locator: "Character ratios; offline tokenizer; image calculator",
      facts:
        "Character ratios and dimension calculator are estimates; tokenizer linked",
    },
    models: {
      url: "https://api-docs.deepseek.com/zh-cn/api/list-models/",
      locator: "context_window schema and concrete Example",
      facts: "Total input+output capacity; example Flash value 1048576",
    },
    clientConfiguration: {
      url: "https://api-docs.deepseek.com/zh-cn/quick_start/agent_integrations/codex/",
      locator: "Manual models.json setup for deepseek-flash",
      facts:
        "Official client context_window and max_context_window are 1048576",
    },
    balance: {
      url: "https://api-docs.deepseek.com/api/get-user-balance/",
      locator: "balance_infos.currency and decimal balance strings",
      facts:
        "Account currency may be CNY or USD; no settlement precision promise",
    },
  },
  capture: {
    method: "public-documentation-reader",
    rawHtmlSha256: null,
    directHtmlFetch: "proxy-403-no-raw-capture",
  },
});
