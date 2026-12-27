import { z } from "zod";
import type { TrustedPrincipal } from "../lib/stage2-contracts";
import { account, bytesHash, requestHash } from "../lib/intake/primitives";
import { IntakeError } from "../lib/intake/errors";
import type { ModelUsage } from "../lib/workbench-types";
import { UNDERSTANDING_TEMPLATE } from "./learning/understanding-template";
import { resolveVerifiedOcrSource } from "./model-execution";
import { validateTextModelRequest } from "./production-deepseek";
import { deepSeekThinkingParameters } from "./model-thinking";
import { LUNA_MODEL } from "./openai-luna-offline";
import type { ReviewedLunaPricing } from "./openai-luna-offline";
import {
  DEEPSEEK_REQUEST_LIMITS,
  deepSeekImageUpperTokens,
  validDeepSeekUsage,
  INTAKE_NO_EXERCISES_TEMPLATE_ID,
  INTAKE_NO_EXERCISES_SYSTEM_PROMPT,
  INTAKE_NO_EXERCISES_VISUAL_TEMPLATE_ID,
  INTAKE_NO_EXERCISES_VISUAL_SYSTEM_PROMPT,
  SCAN_PLAIN_ID,
  SCAN_PLAIN_PROMPT,
  SCAN_TEXT_TEMPLATE_ID,
  SCAN_TEXT_PROMPT,
  SCAN_TEXT_LEGACY_ID,
  SCAN_TEXT_LEGACY_PROMPT,
  INTAKE_VISUAL_TEMPLATE_ID,
  INTAKE_VISUAL_SYSTEM_PROMPT,
  INTAKE_RECALL_ONLY_TEMPLATE_ID,
  INTAKE_RECALL_ONLY_SYSTEM_PROMPT,
  INTAKE_RECALL_ONLY_LEGACY_TEMPLATE_ID,
  INTAKE_RECALL_ONLY_LEGACY_SYSTEM_PROMPT,
  INTAKE_LEGACY_SYSTEM_PROMPT,
  INTAKE_SYSTEM_PROMPT,
  screenshotContent,
} from "./intake/deepseek";
import { DEEPSEEK_CNY_CATALOGUE } from "./pricing-offline/catalogue.mjs";
import {
  recallPairsFromDomain,
  structuredRecallFormat,
} from "./learning/structured-grade-format";

export type ModelPurpose = "intake_draft" | "private_learning_grade" | "ocr";
export type ModelRequestEvidence = {
  // Synthetic-only until a reviewed production evidence root exists.
  provider?: "openai";
  evidenceRef: string;
  modelVersion: string;
  priceVersion: string;
  checkedAt?: string;
  expiresAt?: string;
  purposes: readonly ModelPurpose[];
  bound:
    | {
        kind: "hosted_complete_input";
        inputTokens: number;
        completeAcceptedBillableInput: true;
        evidenceSha256: string;
        imageCoverage?: {
          model: "gpt-6-luna";
          detail: "auto";
          maxImages: 8;
          maxTotalImageBytes: 8388608;
          includesImageTokens: true;
        };
      }
    | {
        kind: "complete_encoder";
        evidenceSha256: string;
        completeAcceptedBillableInput: true;
        countUpperTokens: (body: Uint8Array, purpose: ModelPurpose) => number;
      };
  settlement: {
    currency: "CNY" | "USD";
    peakUncachedInputMicrosPerMillion: number;
    peakOutputMicrosPerMillion: number;
    outputIncludesReasoning: true;
    roundingQuantumMicros: number;
    minimumChargeMicros: number;
    fixedRequestChargeMicros: number;
    noOtherChargesInSupportedScope: true;
    evidenceSha256: string;
    fxRevision?: string;
    fxCnyMicrosPerUsdUpper?: number;
  };
  maxOutputTokens: number;
};
export type ModelTemplate = {
  id: string;
  purpose: ModelPurpose;
  text: string;
};
export type ReviewedModelEvidenceRoot = {
  readonly reviewedEvidenceRoot: unique symbol;
};
export type ModelProofAuthority = { readonly authority: unique symbol };
export type PreparedModelRequest = {
  readonly requestHash: string;
  readonly bodySha256: string;
  readonly sourceSha256: string;
  readonly originalSha256: string;
  readonly inputBytes: number;
  readonly maxOutputTokens: number;
};
export type ModelRequestQuote = {
  readonly costMicros: number;
  readonly inputUpperTokens: number;
  readonly evidenceRef: string;
  readonly requestHash: string;
  readonly realm: "synthetic" | "reviewed";
};
export type ModelExecutionPermit = { readonly permit: unique symbol };
export type VerifiedOcrSource = { readonly ocrSource: unique symbol };
type Realm = "synthetic" | "reviewed";
type AuthorityFacts = {
  readonly realm: Realm;
  readonly evidence: ModelRequestEvidence;
  readonly revalidate?: () => Promise<void>;
};
type AuthorityState = AuthorityFacts & {
  templates: Map<string, ModelTemplate>;
  reviewBinding?: Readonly<{
    approvalId: string;
    sourceRevision: string;
    approvalDigest: string;
  }>;
};
export type RequestState = {
  readonly authority: AuthorityFacts;
  readonly domainBinding?: Readonly<{
    requestHash: string;
    sourceFingerprint: string;
  }>;
  actor: TrustedPrincipal;
  actorHash: string;
  operationId: string;
  attemptId: string;
  resource: { kind: "intake" | "learning_session"; id: string };
  purpose: ModelPurpose;
  plainScan?: true;
  body: string;
  prepared: PreparedModelRequest;
};
const authorities = new WeakMap<object, AuthorityState>();
const requests = new WeakMap<object, RequestState>();
const quotes = new WeakMap<object, RequestState>();
const permits = new WeakMap<
  object,
  { request: RequestState; expiresAt: number; used: boolean }
>();
// Empty by default. Only the independent server loader below registers roots;
// no enum, request JSON, environment value, price snapshot or key grants one.
const reviewedRoots = new WeakMap<object, AuthorityState>();
export function assertModelProofAuthority(
  authority: ModelProofAuthority,
  realm: "synthetic" | "reviewed",
): void {
  if (authorities.get(authority)?.realm !== realm)
    throw new IntakeError("MODEL_DISABLED", 503);
}
export function modelProofProvider(
  authority: ModelProofAuthority,
): "deepseek" | "openai" {
  const state = authorities.get(authority);
  if (!state) return fail();
  return state.evidence.provider === "openai" ? "openai" : "deepseek";
}
export async function modelProofAuthorityBinding(
  authority: ModelProofAuthority,
) {
  const state = authorities.get(authority);
  if (!state) throw new IntakeError("MODEL_DISABLED", 503);
  const evidence = state.evidence;
  return Object.freeze({
    realm: state.realm,
    ...(state.reviewBinding ? { reviewBinding: state.reviewBinding } : {}),
    evidenceRef: evidence.evidenceRef,
    evidenceDigest: await requestHash({
      ...evidence,
      bound: {
        kind: evidence.bound.kind,
        evidenceSha256: evidence.bound.evidenceSha256,
        completeAcceptedBillableInput: true,
        ...(evidence.bound.kind === "hosted_complete_input"
          ? { inputTokens: evidence.bound.inputTokens }
          : {}),
      },
    }),
    templates: Object.freeze(
      await Promise.all(
        [...state.templates.values()].map(async (template) =>
          Object.freeze({
            id: template.id,
            purpose: template.purpose,
            sha256: await bytesHash(new TextEncoder().encode(template.text)),
          }),
        ),
      ),
    ),
  });
}
const encoder = new TextEncoder();
const id = z.string().uuid();
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const positive = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const purpose = z.enum(["intake_draft", "private_learning_grade", "ocr"]);
// OpenAI documents this total context limit, including image, text and output
// tokens. Counting the entire window as input and output again is conservative.
const LUNA_CONTEXT_INPUT_UPPER = 1_050_000;
const LUNA_CONTEXT_BOUND_PROFILE = "openai-luna-context-1050000-2026-11-01";
const openAIImageCoverage = z
  .object({
    model: z.literal("gpt-6-luna"),
    detail: z.literal("auto"),
    maxImages: z.literal(8),
    maxTotalImageBytes: z.literal(8388608),
    includesImageTokens: z.literal(true),
  })
  .strict();
const evidenceSchema = z
  .object({
    provider: z.literal("openai").optional(),
    evidenceRef: z.string().regex(/^[a-z0-9_.:-]{1,120}$/i),
    modelVersion: z.string().min(1).max(120),
    priceVersion: z.string().min(1).max(120),
    checkedAt: z.string().datetime({ offset: true }),
    expiresAt: z.string().datetime({ offset: true }),
    purposes: z.array(purpose).min(1).max(3),
    bound: z.discriminatedUnion("kind", [
      z
        .object({
          kind: z.literal("hosted_complete_input"),
          inputTokens: positive,
          completeAcceptedBillableInput: z.literal(true),
          evidenceSha256: hash,
          imageCoverage: openAIImageCoverage.optional(),
        })
        .strict(),
      z
        .object({
          kind: z.literal("complete_encoder"),
          evidenceSha256: hash,
          completeAcceptedBillableInput: z.literal(true),
          countUpperTokens: z.custom<
            (body: Uint8Array, purpose: ModelPurpose) => number
          >((v) => typeof v === "function"),
        })
        .strict(),
    ]),
    settlement: z
      .object({
        currency: z.enum(["CNY", "USD"]),
        peakUncachedInputMicrosPerMillion: positive,
        peakOutputMicrosPerMillion: positive,
        outputIncludesReasoning: z.literal(true),
        roundingQuantumMicros: positive,
        minimumChargeMicros: count,
        fixedRequestChargeMicros: count,
        noOtherChargesInSupportedScope: z.literal(true),
        evidenceSha256: hash,
        fxRevision: z
          .string()
          .regex(/^[a-z0-9_.:-]{1,120}$/i)
          .optional(),
        fxCnyMicrosPerUsdUpper: positive.optional(),
      })
      .strict(),
    maxOutputTokens: positive.max(8192),
  })
  .strict();
const fail = (
  code:
    | "MODEL_DISABLED"
    | "INVALID_INPUT"
    | "IDEMPOTENCY_CONFLICT" = "MODEL_DISABLED",
): never => {
  throw new IntakeError(
    code,
    code === "MODEL_DISABLED"
      ? 503
      : code === "IDEMPOTENCY_CONFLICT"
        ? 409
        : 400,
  );
};
const exact = <T>(schema: z.ZodType<T>, value: unknown): T => {
  const result = schema.safeParse(value);
  return result.success ? result.data : fail("INVALID_INPUT");
};
export async function modelActorHash(actor: TrustedPrincipal): Promise<string> {
  account(actor);
  return requestHash({
    accountId: actor.kind === "account" ? actor.accountId : "",
    dataOwner: actor.dataOwner,
    grantRevision: actor.kind === "account" ? actor.grantRevision : "",
    role: actor.role,
    capabilities: [...actor.capabilities].sort(),
  });
}
function fresh(state: AuthorityFacts, now: number) {
  if (
    !Number.isSafeInteger(now) ||
    (state.evidence.checkedAt !== undefined &&
      now < Date.parse(state.evidence.checkedAt)) ||
    (state.evidence.expiresAt !== undefined &&
      now >= Date.parse(state.evidence.expiresAt))
  )
    fail();
}
// Synthetic facts exercise arithmetic and orchestration, never production proof.
export function createSyntheticModelProofAuthority(
  evidence: ModelRequestEvidence,
  templates: readonly ModelTemplate[],
): ModelProofAuthority {
  const checked = exact(evidenceSchema, evidence) as ModelRequestEvidence;
  const map = new Map<string, ModelTemplate>();
  for (const raw of templates) {
    const template = exact(
      z
        .object({
          id: z.string().regex(/^[a-z0-9_.:-]{1,80}$/i),
          purpose,
          text: z.string().min(1).max(32000),
        })
        .strict(),
      raw,
    );
    if (map.has(template.id) || !checked.purposes.includes(template.purpose))
      fail("INVALID_INPUT");
    map.set(template.id, Object.freeze(template));
  }
  if (
    !map.size ||
    new Set(checked.purposes).size !== checked.purposes.length ||
    Date.parse(checked.expiresAt!) <= Date.parse(checked.checkedAt!)
  )
    fail("INVALID_INPUT");
  const token = Object.freeze({}) as ModelProofAuthority;
  authorities.set(token, {
    realm: "synthetic",
    evidence: Object.freeze({
      ...checked,
      bound: Object.freeze(checked.bound),
      settlement: Object.freeze(checked.settlement),
      purposes: Object.freeze([...checked.purposes]),
    }),
    templates: map,
  });
  return token;
}
export function createReviewedModelProofAuthority(
  root?: ReviewedModelEvidenceRoot,
): ModelProofAuthority {
  const state = root && reviewedRoots.get(root);
  if (!state || state.realm !== "reviewed") return fail();
  const token = Object.freeze({}) as ModelProofAuthority;
  authorities.set(token, state);
  return token;
}

export function reviewedLunaPricing(
  authority: ModelProofAuthority,
): ReviewedLunaPricing {
  const state = authorities.get(authority);
  if (
    !state ||
    state.realm !== "reviewed" ||
    state.evidence.provider !== "openai" ||
    state.evidence.modelVersion !== LUNA_MODEL
  )
    return fail();
  const s = state.evidence.settlement;
  if (s.currency === "USD") {
    if (
      s.fxRevision ||
      s.fxCnyMicrosPerUsdUpper ||
      s.peakUncachedInputMicrosPerMillion < 1_100_000 ||
      s.peakOutputMicrosPerMillion < 1_650_000
    )
      return fail();
    return Object.freeze({
      currency: "USD" as const,
      priceRevision: state.evidence.priceVersion,
      peakUncachedInputMicrosPerMillion: s.peakUncachedInputMicrosPerMillion,
      peakOutputMicrosPerMillion: s.peakOutputMicrosPerMillion,
      roundingQuantumMicros: s.roundingQuantumMicros,
      minimumChargeMicros: s.minimumChargeMicros,
      fixedRequestChargeMicros: s.fixedRequestChargeMicros,
    });
  }
  if (!s.fxRevision || !s.fxCnyMicrosPerUsdUpper) return fail();
  const fx = BigInt(s.fxCnyMicrosPerUsdUpper);
  const ceil = (n: bigint) => (n + BigInt(999_999)) / BigInt(1_000_000);
  // Max published text cache write (12h), long-context rates, global Standard.
  if (
    BigInt(s.peakUncachedInputMicrosPerMillion) < ceil(BigInt(500_000) * fx) ||
    BigInt(s.peakOutputMicrosPerMillion) < ceil(BigInt(750_000) * fx)
  )
    return fail();
  return Object.freeze({
    priceRevision: state.evidence.priceVersion,
    fxRevision: s.fxRevision,
    fxCnyMicrosPerUsdUpper: s.fxCnyMicrosPerUsdUpper,
    peakUncachedInputMicrosPerMillion: s.peakUncachedInputMicrosPerMillion,
    peakOutputMicrosPerMillion: s.peakOutputMicrosPerMillion,
    roundingQuantumMicros: s.roundingQuantumMicros,
    minimumChargeMicros: s.minimumChargeMicros,
    fixedRequestChargeMicros: s.fixedRequestChargeMicros,
  });
}

// Code configuration supplies monetary bounds, not release permission. Request
// identity, source, whole-round budget and pre-send proofs still apply unchanged.
export async function createConfiguredModelEvidenceRoot(
  templates: readonly ModelTemplate[],
  provider: "deepseek" | "openai" = "deepseek",
): Promise<ReviewedModelEvidenceRoot> {
  const catalogue = DEEPSEEK_CNY_CATALOGUE;
  const boundDigest = await bytesHash(
    encoder.encode("utf8-byte-upper-bound-plus-512-framing-v1"),
  );
  const priceDigest = await requestHash(catalogue.rates);
  const map = new Map<string, ModelTemplate>();
  // The configured catalogue optionally adds a dedicated tutoring template.
  // Validate its exact text separately without relaxing any legacy catalogue.
  let tutoring = false;
  for (const template of templates) {
    if (template.id === UNDERSTANDING_TEMPLATE.id) {
      if (tutoring ||
        template.purpose !== UNDERSTANDING_TEMPLATE.purpose ||
        template.text !== UNDERSTANDING_TEMPLATE.text)
        return fail("INVALID_INPUT");
      tutoring = true;
      continue;
    }
    if (
      !template.id ||
      map.has(template.id) ||
      !template.text ||
      !["intake_draft", "private_learning_grade"].includes(template.purpose)
    )
      return fail("INVALID_INPUT");
    map.set(template.id, Object.freeze({ ...template }));
  }
  if (
    map.size !== 2 &&
    !(
      (map.size === 3 ||
        map.size === 4 ||
        ((map.size === 5 || map.size === 7 || map.size === 9 ||
          ((map.size === 10 ||
            ((map.size === 11 ||
              (map.size === 12 &&
                map.get(SCAN_PLAIN_ID)?.purpose === "intake_draft" &&
                map.get(SCAN_PLAIN_ID)?.text === SCAN_PLAIN_PROMPT)) &&
              map.get(SCAN_TEXT_LEGACY_ID)?.purpose === "intake_draft" &&
              map.get(SCAN_TEXT_LEGACY_ID)?.text === SCAN_TEXT_LEGACY_PROMPT)) &&
            map.get(SCAN_TEXT_TEMPLATE_ID)?.purpose === "intake_draft" &&
            map.get(SCAN_TEXT_TEMPLATE_ID)?.text === SCAN_TEXT_PROMPT)) &&
          map.get("learning-v1")?.purpose === "private_learning_grade" &&
          map.get("learning-v2")?.purpose === "private_learning_grade" &&
          (map.size === 5 ||
            (map.get("intake-v1")?.purpose === "intake_draft" &&
              map.get("intake-v1")?.text === INTAKE_LEGACY_SYSTEM_PROMPT &&
              map.get("intake-v2")?.purpose === "intake_draft" &&
              map.get("intake-v2")?.text === INTAKE_SYSTEM_PROMPT &&
              map.get(INTAKE_RECALL_ONLY_LEGACY_TEMPLATE_ID)?.purpose ===
                "intake_draft" &&
              map.get(INTAKE_RECALL_ONLY_LEGACY_TEMPLATE_ID)?.text ===
                INTAKE_RECALL_ONLY_LEGACY_SYSTEM_PROMPT &&
              (map.size < 9 ||
                (map.get(INTAKE_VISUAL_TEMPLATE_ID)?.purpose ===
                  "intake_draft" &&
                  map.get(INTAKE_VISUAL_TEMPLATE_ID)?.text ===
                    INTAKE_VISUAL_SYSTEM_PROMPT &&
                  map.get(INTAKE_NO_EXERCISES_VISUAL_TEMPLATE_ID)?.purpose ===
                    "intake_draft" &&
                  map.get(INTAKE_NO_EXERCISES_VISUAL_TEMPLATE_ID)?.text ===
                    INTAKE_NO_EXERCISES_VISUAL_SYSTEM_PROMPT)))))) &&
      map.get(INTAKE_NO_EXERCISES_TEMPLATE_ID)?.purpose === "intake_draft" &&
      map.get(INTAKE_NO_EXERCISES_TEMPLATE_ID)?.text ===
        INTAKE_NO_EXERCISES_SYSTEM_PROMPT &&
      (map.size === 3 ||
        (map.get(INTAKE_RECALL_ONLY_TEMPLATE_ID)?.purpose === "intake_draft" &&
          map.get(INTAKE_RECALL_ONLY_TEMPLATE_ID)?.text ===
            INTAKE_RECALL_ONLY_SYSTEM_PROMPT))
    )
  )
    return fail("INVALID_INPUT");
  if (tutoring) {
    if (map.size !== 12) return fail("INVALID_INPUT");
    map.set(UNDERSTANDING_TEMPLATE.id, UNDERSTANDING_TEMPLATE);
  }
  const openai = provider === "openai";
  const openaiBoundDigest = await requestHash({
    model: LUNA_MODEL,
    inputTokens: 1_050_000,
    maxImages: 8,
    maxTotalImageBytes: 8_388_608,
  });
  const openaiPriceDigest = await requestHash({
    currency: "USD",
    inputMicrosPerMillion: 1_100_000,
    outputMicrosPerMillion: 1_650_000,
  });
  const token = Object.freeze({}) as ReviewedModelEvidenceRoot;
  reviewedRoots.set(token, {
    realm: "reviewed",
    templates: map,
    evidence: Object.freeze<ModelRequestEvidence>({
      ...(openai ? { provider: "openai" as const } : {}),
      evidenceRef: openai ? "configured-openai-usd" : "platform-ai-budget",
      modelVersion: openai ? LUNA_MODEL : catalogue.modelVersion,
      priceVersion: openai ? "openai-luna-usd-20261101-v1" : catalogue.version,
      purposes: ["intake_draft", "private_learning_grade"],
      bound: openai
        ? {
            kind: "hosted_complete_input",
            inputTokens: 1_050_000,
            completeAcceptedBillableInput: true,
            evidenceSha256: openaiBoundDigest,
            imageCoverage: {
              model: LUNA_MODEL,
              detail: "auto",
              maxImages: 8,
              maxTotalImageBytes: 8_388_608,
              includesImageTokens: true,
            },
          }
        : {
            kind: "complete_encoder",
            evidenceSha256: boundDigest,
            completeAcceptedBillableInput: true,
            countUpperTokens: (body: Uint8Array) => body.length + 512,
          },
      settlement: {
        currency: openai ? "USD" : "CNY",
        peakUncachedInputMicrosPerMillion: openai
          ? 1_100_000
          : catalogue.rates.inputPeakCacheMiss,
        peakOutputMicrosPerMillion: openai
          ? 1_650_000
          : catalogue.rates.outputPeak,
        outputIncludesReasoning: true,
        roundingQuantumMicros: 1,
        minimumChargeMicros: 0,
        fixedRequestChargeMicros: 0,
        noOtherChargesInSupportedScope: true,
        evidenceSha256: openai ? openaiPriceDigest : priceDigest,
      },
      maxOutputTokens: 8192,
    }),
  });
  return token;
}

export type ModelEvidenceReadRoot = {
  read(approvalId: string): Promise<unknown>;
  readEvidence(
    kind: "input_bound" | "settlement",
    digest: string,
  ): Promise<{
    kind: "input_bound" | "settlement";
    digest: string;
    approvalId: string;
    sourceRevision: string;
    evidenceDigest: string;
  } | null>;
};
const reviewedEvidenceSchema = evidenceSchema.omit({ bound: true }).extend({
  bound: z.discriminatedUnion("kind", [
    z
      .object({
        kind: z.literal("hosted_complete_input"),
        inputTokens: positive,
        completeAcceptedBillableInput: z.literal(true),
        evidenceSha256: hash,
        imageCoverage: openAIImageCoverage.optional(),
      })
      .strict(),
    z
      .object({
        kind: z.literal("complete_encoder"),
        completeAcceptedBillableInput: z.literal(true),
        evidenceSha256: hash,
      })
      .strict(),
  ]),
});
const modelApprovalSchema = z
  .object({
    schemaVersion: z.literal("unnc-reviewed-model-evidence-v1"),
    approvalId: z.string().regex(/^[a-z0-9_.:-]{1,120}$/i),
    sourceRevision: z.string().regex(/^[a-f0-9]{40}$/),
    evidenceDigest: hash,
    evidence: reviewedEvidenceSchema,
    templates: z
      .array(
        z
          .object({
            id: z.string().regex(/^[a-z0-9_.:-]{1,80}$/i),
            purpose,
            sha256: hash,
          })
          .strict(),
      )
      .min(1)
      .max(30),
  })
  .strict();
// The root and optional complete encoder are explicit trusted server read/code
// ports. This API never discovers an account, transport, secret or approval.
export async function loadReviewedModelEvidenceRoot({
  approvalId,
  sourceRevision,
  root,
  templates,
  encoder,
  now = Date.now,
}: {
  approvalId: string;
  sourceRevision: string;
  root: ModelEvidenceReadRoot;
  templates: readonly ModelTemplate[];
  encoder?: {
    evidenceSha256: string;
    countUpperTokens(body: Uint8Array, purpose: ModelPurpose): number;
  };
  now?: () => number;
}): Promise<ReviewedModelEvidenceRoot> {
  if (
    typeof root?.read !== "function" ||
    typeof root?.readEvidence !== "function" ||
    typeof now !== "function"
  )
    return fail();
  const parsed = modelApprovalSchema.safeParse(await root.read(approvalId));
  if (!parsed.success) return fail();
  const approved = structuredClone(parsed.data);
  const approvalDigest = await requestHash(approved);
  const supplied = structuredClone(templates);
  const actualTemplates = await Promise.all(
    supplied.map(async ({ id, purpose, text }) => ({
      id,
      purpose,
      sha256: await bytesHash(encoderBytes(text)),
    })),
  );
  if (
    approved.approvalId !== approvalId ||
    approved.sourceRevision !== sourceRevision ||
    approved.evidenceDigest !== (await requestHash(approved.evidence)) ||
    (await requestHash(actualTemplates)) !==
      (await requestHash(approved.templates)) ||
    (approved.evidence.bound.kind === "complete_encoder"
      ? !encoder ||
        encoder.evidenceSha256 !== approved.evidence.bound.evidenceSha256 ||
        typeof encoder.countUpperTokens !== "function"
      : !!encoder)
  )
    return fail();
  const savedEncoder = encoder && Object.freeze({ ...encoder });
  const evidence: ModelRequestEvidence = {
    ...approved.evidence,
    bound:
      approved.evidence.bound.kind === "complete_encoder"
        ? {
            ...approved.evidence.bound,
            countUpperTokens: savedEncoder!.countUpperTokens,
          }
        : approved.evidence.bound,
  };
  const synthetic = createSyntheticModelProofAuthority(evidence, supplied);
  const state = authorities.get(synthetic)!;
  authorities.delete(synthetic);
  const revalidate = async () => {
    fresh(state, now());
    const current = modelApprovalSchema.safeParse(await root.read(approvalId));
    if (
      !current.success ||
      (await requestHash(current.data)) !== approvalDigest
    )
      return fail();
    for (const [kind, digest] of [
      ["input_bound", evidence.bound.evidenceSha256],
      ["settlement", evidence.settlement.evidenceSha256],
    ] as const) {
      const record = await root.readEvidence(kind, digest);
      if (
        !record ||
        record.kind !== kind ||
        record.digest !== digest ||
        record.approvalId !== approvalId ||
        record.sourceRevision !== sourceRevision ||
        record.evidenceDigest !== approved.evidenceDigest
      )
        return fail();
    }
    const last = modelApprovalSchema.safeParse(await root.read(approvalId));
    if (!last.success || (await requestHash(last.data)) !== approvalDigest)
      return fail();
    fresh(state, now());
  };
  await revalidate();
  const token = Object.freeze({}) as ReviewedModelEvidenceRoot;
  reviewedRoots.set(token, {
    ...state,
    realm: "reviewed",
    revalidate,
    reviewBinding: Object.freeze({
      approvalId,
      sourceRevision,
      approvalDigest,
    }),
  });
  return token;
}
const encoderBytes = (text: string) => new TextEncoder().encode(text);

export async function revalidatePreparedModelAuthority(
  request: PreparedModelRequest,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) throw new IntakeError("UNAVAILABLE", 503, true);
  const state = requirePreparedModelRequest(request);
  await state.authority.revalidate?.();
  if (signal?.aborted) throw new IntakeError("UNAVAILABLE", 503, true);
}
export type ModelRequestInput = {
  domainBinding?: { requestHash: string; sourceFingerprint: string };
  disablePromptCache?: true;
  legacyRecallReasoning?: true;
  structuredRecallPairs?: readonly { answerId: string; questionId: string }[];
  actor: TrustedPrincipal;
  purpose: ModelPurpose;
  operationId: string;
  attemptId: string;
  resource: { kind: "intake" | "learning_session"; id: string };
  templateId: string;
  maxOutputTokens: number;
  source:
    | {
        kind: "text";
        text: string;
        originalSha256: string;
        upstream?: VerifiedOcrSource;
      }
    | {
        kind: "images";
        images: readonly {
          bytes: Uint8Array;
          mediaType: "image/png" | "image/jpeg";
        }[];
        text: string;
        originalSha256: string;
      }
    | {
        kind: "image";
        mediaType: "image/png" | "image/jpeg";
        bytes: Uint8Array;
        text?: string;
        originalSha256: string;
      };
};

function modelBody(
  state: AuthorityState,
  template: ModelTemplate,
  purpose: ModelPurpose,
  maxOutputTokens: number,
  content: unknown,
  disablePromptCache?: true,
  structuredRecallPairs?: ModelRequestInput["structuredRecallPairs"],
  legacyRecallReasoning?: true,
) {
  const isOpenAI = state.evidence.provider === "openai";
  return JSON.stringify({
    model: isOpenAI ? LUNA_MODEL : "deepseek-flash",
    messages: [
      { role: "system", content: template.text },
      { role: "user", content },
    ],
    ...(isOpenAI
      ? {
          reasoning_effort:
            purpose === "intake_draft" && !legacyRecallReasoning
              ? "none"
              : "low",
        }
      : deepSeekThinkingParameters(
          purpose === "intake_draft"
            ? [
                INTAKE_RECALL_ONLY_TEMPLATE_ID,
                INTAKE_RECALL_ONLY_LEGACY_TEMPLATE_ID,
              ].includes(template.id)
              ? "recall_questions"
              : "intake_recognition"
            : purpose,
        )),
    response_format: template.id === SCAN_PLAIN_ID ? undefined : structuredRecallPairs
      ? structuredRecallFormat(structuredRecallPairs)
      : { type: "json_object" },
    ...(isOpenAI
      ? {
          max_completion_tokens: maxOutputTokens,
          store: false,
          ...(disablePromptCache
            ? { prompt_cache_options: { mode: "explicit" } }
            : {}),
        }
      : { max_tokens: maxOutputTokens }),
    stream: false,
  });
}

// Size the exact text-only provider envelope without producing an execution
// permit, a reservation, a model request or a network call.
export function previewTextModelBody(
  authority: ModelProofAuthority,
  input: {
    templateId: string;
    purpose: ModelPurpose;
    maxOutputTokens: number;
    text: string;
    originalSha256: string;
  },
  now = Date.now(),
): string {
  const state = authorities.get(authority);
  if (!state) return fail();
  fresh(state, now);
  const template = state.templates.get(input.templateId);
  if (
    !template ||
    template.purpose !== input.purpose ||
    template.id === SCAN_PLAIN_ID ||
    !state.evidence.purposes.includes(input.purpose) ||
    !Number.isSafeInteger(input.maxOutputTokens) ||
    input.maxOutputTokens < 1 ||
    input.maxOutputTokens > state.evidence.maxOutputTokens ||
    typeof input.text !== "string" ||
    !input.text.length ||
    !hash.safeParse(input.originalSha256).success
  )
    return fail("INVALID_INPUT");
  return modelBody(
    state,
    template,
    input.purpose,
    input.maxOutputTokens,
    JSON.stringify({
      source: input.text,
      originalSha256: input.originalSha256,
      upstreamOcrCaptureSha256: null,
    }),
  );
}
export async function prepareModelRequest(
  authority: ModelProofAuthority,
  input: ModelRequestInput,
  now = Date.now(),
): Promise<PreparedModelRequest> {
  const state = authorities.get(authority);
  if (!state) return fail();
  fresh(state, now);
  if (
    Object.keys(input)
      .filter(
        (key) =>
          key !== "domainBinding" &&
          key !== "disablePromptCache" &&
          key !== "legacyRecallReasoning" &&
          key !== "structuredRecallPairs",
      )
      .sort()
      .join(",") !==
    "actor,attemptId,maxOutputTokens,operationId,purpose,resource,source,templateId"
  )
    fail("INVALID_INPUT");
  if (
    input.disablePromptCache !== undefined &&
    (input.disablePromptCache !== true || state.evidence.provider !== "openai")
  )
    fail("INVALID_INPUT");
  if (
    input.structuredRecallPairs !== undefined &&
    (state.evidence.provider !== "openai" ||
      input.purpose !== "private_learning_grade" ||
      input.source.kind !== "text")
  )
    fail("INVALID_INPUT");
  if (
    input.legacyRecallReasoning !== undefined &&
    (input.legacyRecallReasoning !== true ||
      state.evidence.provider !== "openai" ||
      input.purpose !== "intake_draft" ||
      ![
        INTAKE_RECALL_ONLY_TEMPLATE_ID,
        INTAKE_RECALL_ONLY_LEGACY_TEMPLATE_ID,
      ].includes(input.templateId))
  )
    fail("INVALID_INPUT");
  if (input.structuredRecallPairs && input.source.kind === "text") {
    try {
      const derived = recallPairsFromDomain(JSON.parse(input.source.text));
      if (
        JSON.stringify(derived) !== JSON.stringify(input.structuredRecallPairs)
      )
        throw new Error();
    } catch {
      fail("INVALID_INPUT");
    }
  }
  exact(id, input.operationId);
  exact(id, input.attemptId);
  exact(
    z.object({ kind: z.enum(["intake", "learning_session"]), id }).strict(),
    input.resource,
  );
  if (
    (input.purpose === "private_learning_grade") !==
    (input.resource.kind === "learning_session")
  )
    fail("INVALID_INPUT");
  const template = state.templates.get(input.templateId);
  if (
    !template ||
    template.purpose !== input.purpose ||
    (template.id === SCAN_PLAIN_ID &&
      (input.source.kind !== "images" || input.purpose !== "intake_draft" ||
        template.text !== SCAN_PLAIN_PROMPT)) ||
    !state.evidence.purposes.includes(input.purpose) ||
    !Number.isSafeInteger(input.maxOutputTokens) ||
    input.maxOutputTokens < 1 ||
    input.maxOutputTokens > state.evidence.maxOutputTokens
  )
    return fail("INVALID_INPUT");
  const domainBinding =
    input.domainBinding &&
    exact(
      z.object({ requestHash: hash, sourceFingerprint: hash }).strict(),
      input.domainBinding,
    );
  if (domainBinding && input.purpose !== "private_learning_grade")
    return fail("INVALID_INPUT");
  const originalSha256 = exact(hash, input.source.originalSha256);
  let content: unknown,
    sourceSha256: string,
    upstreamHash: string | null = null;
  if (input.source.kind === "text") {
    if (
      input.purpose === "ocr" ||
      Object.keys(input.source).some(
        (k) => !["kind", "text", "originalSha256", "upstream"].includes(k),
      ) ||
      typeof input.source.text !== "string" ||
      !input.source.text.length
    )
      fail("INVALID_INPUT");
    if (input.source.upstream) {
      const upstream = resolveVerifiedOcrSource(input.source.upstream);
      if (
        !upstream ||
        upstream.realm !== state.realm ||
        upstream.text !== input.source.text ||
        upstream.originalSha256 !== originalSha256
      )
        fail("INVALID_INPUT");
      upstreamHash = upstream!.captureHash;
    }
    sourceSha256 = await bytesHash(encoder.encode(input.source.text));
    content = JSON.stringify({
      source: input.source.text,
      originalSha256,
      upstreamOcrCaptureSha256: upstreamHash,
    });
  } else {
    const grouped = input.source.kind === "images";
    const images =
      input.source.kind === "images" ? input.source.images : [input.source];
    if (
      (grouped
        ? input.purpose !== "intake_draft"
        : !["ocr", "intake_draft"].includes(input.purpose)) ||
      (!grouped && input.source.kind !== "image") ||
      Object.keys(input.source).some(
        (k) =>
          !(
            grouped
              ? ["kind", "images", "originalSha256", "text"]
              : ["bytes", "kind", "mediaType", "originalSha256", "text"]
          ).includes(k),
      ) ||
      (input.purpose === "intake_draft" &&
        (typeof input.source.text !== "string" || !input.source.text.length)) ||
      (input.source.text !== undefined &&
        (typeof input.source.text !== "string" ||
          encoder.encode(input.source.text).length >
            DEEPSEEK_REQUEST_LIMITS.inputBytes)) ||
      !Array.isArray(images) ||
      !images.length ||
      images.length > DEEPSEEK_REQUEST_LIMITS.images
    )
      fail("INVALID_INPUT");
    let totalBytes = 0;
    if (
      images.some(
        (image) =>
          !image ||
          !(image.bytes instanceof Uint8Array) ||
          !image.bytes.length ||
          (totalBytes += image.bytes.length) >
            DEEPSEEK_REQUEST_LIMITS.imageBytes ||
          !["image/png", "image/jpeg"].includes(image.mediaType) ||
          (grouped &&
            Object.keys(image).some(
              (key) => !["bytes", "mediaType"].includes(key),
            )),
      )
    )
      fail("INVALID_INPUT");
    const shots = images.map((image) => {
      const bytes = Uint8Array.from(image.bytes);
      const chunks: string[] = [];
      for (let offset = 0; offset < bytes.length; offset += 8192)
        chunks.push(
          String.fromCharCode(...bytes.subarray(offset, offset + 8192)),
        );
      return {
        bytes,
        mediaType: image.mediaType,
        base64: btoa(chunks.join("")),
      };
    });
    const text = JSON.stringify({
      source: input.source.text ?? "",
      originalSha256,
      upstreamOcrCaptureSha256: null,
    });
    const parts = screenshotContent("", shots);
    parts[0] = { type: "text", text };
    content = input.source.text ? parts : parts.slice(1);
    sourceSha256 = await bytesHash(
      grouped ? encoder.encode(JSON.stringify(content)) : shots[0].bytes,
    );
    if (!grouped && sourceSha256 !== originalSha256) fail("INVALID_INPUT");
  }
  const isOpenAI = state.evidence.provider === "openai";
  // USD uses the documented whole-context bound below. Legacy CNY still
  // requires its own explicit complete-image evidence.
  if (
    isOpenAI &&
    Array.isArray(content) &&
    state.evidence.settlement.currency !== "USD" &&
    (state.evidence.bound.kind !== "hosted_complete_input" ||
      !state.evidence.bound.imageCoverage)
  )
    return fail();
  const body = modelBody(
    state,
    template!,
    input.purpose,
    input.maxOutputTokens,
    content,
    input.disablePromptCache,
    input.structuredRecallPairs,
    input.legacyRecallReasoning,
  );
  const inputBytes = encoder.encode(body).length;
  if (
    inputBytes >
    (input.source.kind !== "text"
      ? DEEPSEEK_REQUEST_LIMITS.requestBytes
      : DEEPSEEK_REQUEST_LIMITS.inputBytes)
  )
    throw new IntakeError("INVALID_INPUT", 400, false, "request_bytes");
  const actorHash = await modelActorHash(input.actor);
  const bodySha256 = await bytesHash(encoder.encode(body));
  const bindingHash = await requestHash({
    bodySha256,
    inputBytes,
    actorHash,
    domainBinding: domainBinding ?? null,
    operationId: input.operationId,
    attemptId: input.attemptId,
    resource: Object.freeze({ ...input.resource }),
    purpose: input.purpose,
    sourceSha256,
    originalSha256,
    upstreamHash,
    templateId: template!.id,
    templateSha256: await bytesHash(encoder.encode(template!.text)),
    maxOutputTokens: input.maxOutputTokens,
    ...(isOpenAI
      ? {
          provider: "openai",
          model: LUNA_MODEL,
          priceVersion: state.evidence.priceVersion,
          settlement: state.evidence.settlement,
          ...(state.evidence.settlement.currency === "USD"
            ? { boundProfile: LUNA_CONTEXT_BOUND_PROFILE }
            : {}),
        }
      : {}),
  });
  const prepared = Object.freeze({
    requestHash: bindingHash,
    bodySha256,
    sourceSha256,
    originalSha256,
    inputBytes,
    maxOutputTokens: input.maxOutputTokens,
  });
  requests.set(
    prepared,
    Object.freeze({
      authority: Object.freeze({
        realm: state.realm,
        evidence: state.evidence,
        ...(state.revalidate ? { revalidate: state.revalidate } : {}),
      }),
      ...(domainBinding
        ? { domainBinding: Object.freeze({ ...domainBinding }) }
        : {}),
      actor: input.actor,
      actorHash,
      operationId: input.operationId,
      attemptId: input.attemptId,
      resource: Object.freeze({ ...input.resource }),
      purpose: input.purpose,
      ...(template!.id === SCAN_PLAIN_ID ? { plainScan: true as const } : {}),
      body,
      prepared,
    }),
  );
  return prepared;
}
export function requirePreparedModelRequest(
  request: PreparedModelRequest,
): RequestState {
  return requests.get(request) ?? fail();
}
export function quoteModelRequest(
  request: PreparedModelRequest,
  now = Date.now(),
  externalAccounting = false,
): ModelRequestQuote {
  const state = requirePreparedModelRequest(request);
  fresh(state.authority, now);
  const evidence = state.authority.evidence;
  const wire = JSON.parse(state.body);
  const imageCount = wire.messages.reduce(
    (n: number, m: { content: unknown }) =>
      n +
      (Array.isArray(m.content)
        ? m.content.filter((p) => p.type === "image_url").length
        : 0),
    0,
  );
  const hasImages = imageCount > 0;
  const countBody = hasImages
    ? encoder.encode(
        JSON.stringify({
          ...wire,
          messages: wire.messages.map((m: { content: unknown }) => ({
            ...m,
            content: Array.isArray(m.content)
              ? m.content.filter((p) => p.type !== "image_url")
              : m.content,
          })),
        }),
      )
    : encoder.encode(state.body);
  const inputTokens =
    evidence.provider === "openai" && evidence.settlement.currency === "USD"
      ? LUNA_CONTEXT_INPUT_UPPER
      : evidence.bound.kind === "hosted_complete_input"
        ? evidence.bound.inputTokens
        : evidence.bound.countUpperTokens(countBody, state.purpose) +
          deepSeekImageUpperTokens(imageCount);
  exact(positive, inputTokens);
  const costMicros = externalAccounting ? 0 : quoteTokenCost(
    evidence,
    inputTokens,
    request.maxOutputTokens,
  );
  const quote = Object.freeze({
    costMicros,
    inputUpperTokens: inputTokens,
    evidenceRef: evidence.evidenceRef,
    requestHash: request.requestHash,
    realm: state.authority.realm,
  });
  quotes.set(quote, state);
  return quote;
}
function quoteTokenCost(
  evidence: ModelRequestEvidence,
  inputTokens: number,
  outputTokens: number,
  minimumCost = 1,
) {
  const s = evidence.settlement;
  const tokenCost =
    (BigInt(inputTokens) * BigInt(s.peakUncachedInputMicrosPerMillion) +
      BigInt(outputTokens) * BigInt(s.peakOutputMicrosPerMillion) +
      BigInt(999999)) /
    BigInt(1000000);
  const beforeRound = tokenCost + BigInt(s.fixedRequestChargeMicros);
  const quantum = BigInt(s.roundingQuantumMicros);
  const rounded = ((beforeRound + quantum - BigInt(1)) / quantum) * quantum;
  const cost =
    rounded > BigInt(s.minimumChargeMicros)
      ? rounded
      : BigInt(s.minimumChargeMicros);
  if (cost < BigInt(minimumCost) || cost > BigInt(Number.MAX_SAFE_INTEGER))
    return fail();
  return Number(cost);
}
// Financial facts only: this grants no actor, transport, UUID or execution permit.
export async function quoteReviewedLegacyWire(
  root: ReviewedModelEvidenceRoot,
  raw: string,
  maxOutputTokens: number,
  now = Date.now(),
  usage?: ModelUsage,
  externalAccounting = false,
) {
  const state = reviewedRoots.get(root) ?? fail();
  await state.revalidate?.();
  fresh(state, now);
  const wire = JSON.parse(raw);
  validateTextModelRequest(wire);
  exact(positive.max(8192), maxOutputTokens);
  if (!state.evidence.purposes.includes("private_learning_grade"))
    return fail();
  wire.max_tokens = Math.min(
    wire.max_tokens,
    state.evidence.maxOutputTokens,
    maxOutputTokens,
  );
  const body = JSON.stringify(wire),
    bytes = encoder.encode(body);
  const evidence = state.evidence;
  const inputTokens =
    evidence.bound.kind === "hosted_complete_input"
      ? evidence.bound.inputTokens
      : evidence.bound.countUpperTokens(bytes, "private_learning_grade");
  exact(positive, inputTokens);
  if (
    usage &&
    (!validDeepSeekUsage(usage) ||
      usage.promptTokens! > inputTokens ||
      usage.completionTokens! > wire.max_tokens)
  )
    return fail();
  return {
    body,
    costMicros: externalAccounting ? 0 : quoteTokenCost(
      evidence,
      usage?.promptTokens ?? inputTokens,
      usage?.completionTokens ?? wire.max_tokens,
      usage ? 0 : 1,
    ),
  };
}
export function issueModelExecutionPermit(
  quote: ModelRequestQuote,
  expiresAt: string,
  now = Date.now(),
): ModelExecutionPermit {
  const state = quotes.get(quote);
  if (!state) return fail();
  fresh(state.authority, now);
  const expiry = Date.parse(expiresAt);
  if (
    !Number.isSafeInteger(expiry) ||
    expiry <= now ||
    (state.authority.evidence.expiresAt !== undefined &&
      expiry > Date.parse(state.authority.evidence.expiresAt))
  )
    return fail();
  const permit = Object.freeze({}) as ModelExecutionPermit;
  permits.set(permit, { request: state, expiresAt: expiry, used: false });
  return permit;
}
export class ModelPermitExpiredError extends IntakeError {
  constructor() {
    super("MODEL_DISABLED", 503);
  }
}
export function checkModelExecutionProof(
  request: PreparedModelRequest,
  quote: ModelRequestQuote,
  permit: ModelExecutionPermit,
  realm: Realm,
  now = Date.now(),
  consume = false,
): RequestState {
  const state = requirePreparedModelRequest(request),
    p = permits.get(permit);
  if (
    quotes.get(quote) !== state ||
    !p ||
    p.request !== state ||
    p.used ||
    state.authority.realm !== realm
  )
    return fail();
  if (p.expiresAt <= now) throw new ModelPermitExpiredError();
  fresh(state.authority, now);
  if (consume) p.used = true;
  return state;
}
// The consumed permit remains deadline-bound even after an asynchronous budget CAS.
export function recheckConsumedModelPermit(
  request: PreparedModelRequest,
  permit: ModelExecutionPermit,
  now = Date.now(),
): void {
  const state = requirePreparedModelRequest(request),
    p = permits.get(permit);
  if (!p || p.request !== state || !p.used) return fail();
  if (p.expiresAt <= now) throw new ModelPermitExpiredError();
  fresh(state.authority, now);
}
