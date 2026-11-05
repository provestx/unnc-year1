import { z } from "zod";
import {
  DISPATCH_FENCE_ID,
  DISPATCH_PERMIT_PREFIX,
  DISPATCH_LEGACY_PREFIX,
  DISPATCH_FENCE_TRIGGERS,
  dispatchLegacySchema,
  dispatchPermitSchema,
} from "./intake/dispatch-cutover";
import {
  DURABLE_SCAN_BATCH_SLOTS_KEY,
  durableScanBatchSlotsSchema,
} from "./intake/durable-batch-slots";
import {
  LEARNING_SWEEP_CURSOR_KEY,
  learningSweepCursorSchema,
} from "../lib/learning/sweep-cursor";
import {
  releaseSnapshotSchema,
  type ReleaseMaintenanceSnapshot,
} from "../lib/access/release-maintenance";
import {
  ProductionBackupError,
  productionBackupCanonicalJson as canonical,
  productionBackupDigest as digest,
  type BackupJobImage,
  type BackupJobsPort,
  type BackupMutationGate,
  type BackupResourceIdentity,
  type ProtectedArtifactRepository,
  type ProtectedArtifactMetadata,
  type BackupCryptoPort,
  type BackupObjectReference,
} from "./production-backup";
import {
  createDurableOutboxBackupPort,
  type D1ApplicationSnapshot,
  type DurableOutboxBackupLimits,
} from "./production-backup-adapters";
import { intakeStatusSchema } from "../lib/intake/status";
import {
  validateCleanManifest,
  cleanReferenceSha256,
} from "../lib/materials/cleaning";
import { materialNameReceiptSchema } from "../lib/materials/names";
import {
  isPrivateCourseCatalog,
  privateCourseScopeSchema,
  validateCourseIdentity,
} from "../lib/materials/courses";
import { parseCoursePreference } from "./materials/course-preferences";
import { reviewPreferencesSchema } from "../lib/learning/review-preferences";
import { uuid, sha256, modelJobSchema } from "../lib/stage2-contracts";
import { SYNTHETIC_CAPTURE } from "../lib/learning/synthetic-capture-scope";
import { taskKey } from "./task-details";
import type { Task } from "../lib/workbench-types";
import { validateStoredOcrRevision } from "./learning/ocr-revision";
import { ocrResultSchema } from "./learning/ocr-source";
import {
  verifyOcrVisualCheckpoint,
  ocrImageRef,
  type OcrVisualCheckpoint,
} from "./learning/ocr-visual-state";
import { requestHash } from "../lib/intake/primitives";
import {
  canRestartRestoredLargeUpload,
  validateLargeUploadState,
} from "./intake/large-upload-state";

export type ApplicationSchemaProfile =
  | "stage8-6264621"
  | "legacy-0005-6264621"
  | "daily-0012-v1"
  | "personal-0013-v1"
  | "review-0014-v1"
  | "task-material-0015-v1"
  | "email-0016-v1"
  | "invite-0017-v1"
  | "tutorial-0018-v1"
  | "registration-0019-v1"
  | "scoped-email-0020-v1"
  | "course-preferences-v1";

// Frozen local schema authority only. Actual resources/keys/ASSETS and closed
// epoch authority must be supplied independently by the production integrator.
type Table = D1ApplicationSnapshot["tables"][number];
type Row = Table["rows"][number];
export type ApplicationProjectionLimits = {
  maxRows: number;
  maxBytes: number;
  maxJobs: number;
  maxNodes: number;
  maxAssetEntries: number;
};
export type LegacyAssetManifest = {
  format: "unnc-legacy-assets-v1";
  sourceResourceId: string;
  targetResourceId: string;
  revision: string;
  entries: readonly { key: string; sha256: string; bytes: number }[];
};
export type LegacyAssetBytesPort = {
  // Actual physical scoped keys. Target key = target namespace + source key.
  identity: BackupResourceIdentity;
  version(): Promise<string>;
  list(): Promise<readonly { key: string; sha256: string; bytes: number }[]>;
  read(key: string): Promise<Uint8Array | null>;
};
export interface LegacyAssetCoveragePort {
  source: LegacyAssetBytesPort;
  target: LegacyAssetBytesPort;
  repository: ProtectedArtifactRepository;
  crypto: BackupCryptoPort;
  epoch(): Promise<ReleaseMaintenanceSnapshot>;
  // The supplied producer persists a fixed protected artifact; this module
  // independently opens it and reads all actual source/target bytes itself.
  capture(
    snapshotSha256: string,
  ): Promise<{ manifest: LegacyAssetManifest; artifactRef: string }>;
}
export type LegacyAssetCoverageEvidence = {
  sourceResourceId: string;
  sourceVersion: string;
  targetResourceId: string;
  targetVersion: string;
  snapshotSha256: string;
  manifestSha256: string;
  byteGraphSha256: string;
  closedRevision: string;
  manifestHash: string;
  deploymentRevision: string;
  sourceNamespace: BackupResourceIdentity["namespace"] | null;
  targetNamespace: BackupResourceIdentity["namespace"] | null;
  repositoryNamespace: BackupResourceIdentity["namespace"] | null;
  artifact: ProtectedArtifactMetadata & {
    ref: string;
    repositoryResourceId: string;
  };
};
const coverageBrand: unique symbol = Symbol("ApplicationBackupCoverageProof");
export type ApplicationBackupCoverageProof = { readonly [coverageBrand]: true };
const coverageProofs = new WeakMap<
  object,
  { owner: object; coverage: ApplicationBackupCoverage }
>();
export function applicationBackupCoverageProofSummary(
  proof: ApplicationBackupCoverageProof,
): ApplicationBackupCoverage {
  const saved =
    proof && typeof proof === "object" ? coverageProofs.get(proof) : undefined;
  if (!saved) throw new ProductionBackupError("INVALID_PROOF");
  return structuredClone(saved.coverage);
}
export async function legacyAssetArtifactScope(input: {
  snapshotSha256: string;
  manifest: LegacyAssetManifest;
  sourceVersion: string;
  targetVersion: string;
  epoch: ReleaseMaintenanceSnapshot;
  repositoryResourceId: string;
  artifactRef: string;
  sourceNamespace?: BackupResourceIdentity["namespace"];
  targetNamespace?: BackupResourceIdentity["namespace"];
  repositoryNamespace?: BackupResourceIdentity["namespace"];
}) {
  return {
    format: "unnc-legacy-assets-scope-v1",
    snapshotSha256: input.snapshotSha256,
    manifestSha256: await digest(bytes(input.manifest)),
    sourceVersion: input.sourceVersion,
    targetVersion: input.targetVersion,
    epoch: input.epoch,
    repositoryResourceId: input.repositoryResourceId,
    artifactRef: input.artifactRef,
    sourceNamespace: input.sourceNamespace ?? null,
    targetNamespace: input.targetNamespace ?? null,
    repositoryNamespace: input.repositoryNamespace ?? null,
  };
}

export type ApplicationBackupProjectionOptions = {
  schemaProfile: ApplicationSchemaProfile;
  dispatchFence?: true;
  // Explicitly extend the chosen frozen profile; the release integrator must
  // first add any intervening schema profile rather than bypassing its tables.
  archivedOcr?: true;
  // Unfinished multipart uploads block capture: their parts cannot be read and
  // an R2 multipart upload ID cannot be restored in another bucket.
  largeUploads?: true;
  // Candidate only: a restored target must remain closed until stale R2
  // multipart IDs have been quarantined and mirrored parts reconstructed.
  mirroredUploads?: true;
  // Candidate: incomplete uploads are restored only as restart-required and
  // require the original client file. Completed originals remain protected.
  restartIncompleteUploads?: true;
  limits: ApplicationProjectionLimits;
  legacyAssets?: LegacyAssetCoveragePort;
  // Resolve from an independently captured scoped object inventory. For a
  // pending OCR image only, null proves that the intent predates the object;
  // an unreadable or ambiguous inventory must throw rather than return null.
  resolveObjectHash?: (ref: {
    store: "originals" | "clean";
    key: string;
    rowSha256: string;
  }) => Promise<string | null>;
};
export type ApplicationBackupCoverage = {
  complete: boolean;
  schemaProfile: ApplicationSchemaProfile;
  dispatchFence?: true;
  archivedOcr?: true;
  largeUploads?: true;
  mirroredUploads?: true;
  restartIncompleteUploads?: true;
  snapshotSha256: string;
  rows: number;
  jobs: number;
  objectReferences: number;
  legacyAssets:
    | {
        state: "covered";
        manifestSha256: string;
        entries: number;
        evidence: LegacyAssetCoverageEvidence;
      }
    | { state: "not-covered" };
  grantsProductionAdmission: false;
};
const bytes = (value: unknown) => new TextEncoder().encode(canonical(value));
function fail(): never {
  throw new ProductionBackupError("CAPTURE_INCOMPLETE");
}
function limit(): never {
  throw new ProductionBackupError("CAPTURE_LIMIT");
}
function parsed<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  return result.success ? result.data : fail();
}
const exactKeys = (v: object, keys: readonly string[]) =>
  canonical(Object.keys(v).sort()) === canonical([...keys].sort());
const validKey = (key: unknown): key is string =>
  typeof key === "string" &&
  key.length > 0 &&
  key.length <= 1024 &&
  !/^[\/]|[\\\u0000-\u001f]/.test(key) &&
  !key.split("/").some((x) => x === "." || x === "..");
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return fail();
  return value as Record<string, unknown>;
}
function json(value: unknown): Record<string, unknown> {
  if (typeof value !== "string") return fail();
  try {
    return object(JSON.parse(value));
  } catch {
    return fail();
  }
}
function string(value: unknown): string {
  return typeof value === "string" && value.length ? value : fail();
}
function match(value: unknown, expected: unknown) {
  if (canonical(value) !== canonical(expected)) fail();
}
function normalizedSql(sql: string) {
  // Normalize only outside quoted SQL. Literal whitespace is semantic.
  let result = "",
    segment = "",
    quote = "";
  const flush = () => {
    result += segment
      .replace(/\bIF\s+NOT\s+EXISTS\b/gi, "")
      .replace(/\s+/g, " ");
    segment = "";
  };
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    if (quote) {
      result += c;
      if (c === quote) {
        if (sql[i + 1] === quote) result += sql[++i];
        else quote = "";
      }
    } else if (["'", '"', "`", "["].includes(c)) {
      flush();
      quote = c === "[" ? "]" : c;
      result += c;
    } else segment += c;
  }
  if (quote) fail();
  flush();
  return result.replace(/;\s*$/, "").trim();
}
const jobTables = [
  "workbench_snapshot",
  "material_intakes",
  "material_intake_artifacts",
  "material_intake_operations",
  "material_model_calls",
  "material_ocr_revisions",
  "material_ocr_artifacts",
  "private_learning_sessions",
  "private_learning_model_calls",
  "task_operations",
  "cloud_reviews",
  "recall_followups",
  "task_checks",
  "cloud_sync",
  "release_maintenance",
] as const;

const safeCount = z.number().int().nonnegative().safe();
const budgetReservationSchema = z
  .object({
    attemptId: uuid,
    intakeId: uuid.optional(),
    resource: z
      .object({ kind: z.literal("learning_session"), id: uuid })
      .strict()
      .optional(),
    ownerId: uuid.optional(),
    payloadHash: sha256.optional(),
    sourceFingerprint: sha256.optional(),
    operationId: uuid.optional(),
    budgetStage: z.enum(["acceptance", "standard"]),
    model: z.enum(["deepseek-flash", "gpt-6-luna"]),
    priceRevision: z
      .string()
      .regex(/^[a-z0-9_.:-]{1,120}$/i)
      .optional(),
    fxRevision: z
      .string()
      .regex(/^[a-z0-9_.:-]{1,120}$/i)
      .optional(),
    fxCnyMicrosPerUsdUpper: safeCount.positive().optional(),
    inputBytes: safeCount.positive(),
    maxOutputTokens: safeCount.positive(),
    requestHash: sha256,
    reservedCostMicros: safeCount.positive(),
    reservedAt: z.string().datetime({ offset: true }),
    dispatchedAt: z.string().datetime({ offset: true }).nullable(),
    settledAt: z.string().datetime({ offset: true }).nullable(),
    state: z.enum(["reserved", "unknown", "consumed", "not_sent"]),
    resultHash: sha256.nullable(),
  })
  .strict()
  .refine((r) =>
    r.model === "deepseek-flash"
      ? r.priceRevision === undefined &&
        r.fxRevision === undefined &&
        r.fxCnyMicrosPerUsdUpper === undefined
      : r.priceRevision !== undefined &&
        (r.fxRevision === undefined) ===
          (r.fxCnyMicrosPerUsdUpper === undefined),
  );
const budgetStateSchema = z
  .object({
    schemaVersion: z.literal("platform-ai-budget-v2"),
    policyHash: sha256,
    revision: safeCount,
    reservations: z.array(budgetReservationSchema).max(1000),
  })
  .strict();
const gradeJobSchema = z
  .object({
    operationId: uuid,
    attemptId: uuid,
    requestHash: sha256,
    state: z.enum([
      "queued",
      "running",
      "validated",
      "complete",
      "failed",
      "unknown",
      "cancelled",
    ]),
    answerIds: z.array(uuid).min(1).max(20),
    validatedGrade: z.unknown().optional(),
    delivery: z.enum(["not_sent", "possibly_sent", "returned"]).optional(),
  })
  .strict();
const assetManifestSchema = z
  .object({
    format: z.literal("unnc-legacy-assets-v1"),
    sourceResourceId: z.string().min(1).max(200),
    targetResourceId: z.string().min(1).max(200),
    revision: z.string().min(1).max(120),
    entries: z.array(
      z.object({ key: z.string(), sha256, bytes: safeCount }).strict(),
    ),
  })
  .strict();

const ledgerUsageSchema = z
  .object({
    provider: z.enum(["deepseek", "openai", "custom"]),
    model: z.string().max(100).nullable(),
    promptTokens: safeCount.nullable(),
    completionTokens: safeCount.nullable(),
    totalTokens: safeCount.nullable(),
    cacheHitTokens: safeCount.nullable(),
    cacheMissTokens: safeCount.nullable(),
    cacheWriteTokens: safeCount.nullable().optional(),
    reasoningTokens: safeCount.nullable(),
  })
  .strict();
const materialStartSchema = z
  .object({
    attemptId: uuid,
    intakeId: uuid,
    provider: z.enum(["deepseek", "openai"]),
    model: z.enum(["deepseek-flash", "gpt-6-luna"]),
    priceRevision: z
      .string()
      .regex(/^[a-z0-9_.:-]{1,120}$/i)
      .optional(),
    fxRevision: z
      .string()
      .regex(/^[a-z0-9_.:-]{1,120}$/i)
      .optional(),
    fxCnyMicrosPerUsdUpper: safeCount.positive().optional(),
    startedAt: z.string().datetime({ offset: true }),
    approvalId: z.string().regex(/^[a-z0-9_.:-]{1,120}$/i),
    reservedCostMicros: safeCount.positive(),
    operationId: uuid.optional(),
  })
  .strict();
const learningStartSchema = materialStartSchema
  .omit({ intakeId: true })
  .extend({
    resource: z
      .object({ kind: z.literal("learning_session"), id: uuid })
      .strict(),
    ownerId: uuid,
    payloadHash: sha256,
    sourceFingerprint: sha256,
    operationId: uuid,
  })
  .strict();
const resultFields = {
  finishedAt: z.string().datetime({ offset: true }),
  durationMs: safeCount,
  outcome: z.enum(["succeeded", "invalid_response", "failed", "timeout"]),
  code: z.string().min(1).max(120).nullable(),
  billing: z.enum(["reported", "unknown", "not_sent"]),
  usage: ledgerUsageSchema.nullable(),
  providerRequestId: z
    .string()
    .regex(/^[a-z0-9_.:-]{1,120}$/i)
    .nullable(),
};
const materialResultSchema = materialStartSchema.extend(resultFields).strict();
const learningResultSchema = learningStartSchema.extend(resultFields).strict();
function validModelIdentity(v: Record<string, unknown>) {
  const valid =
    v.provider === "deepseek"
      ? v.model === "deepseek-flash" &&
        v.priceRevision === undefined &&
        v.fxRevision === undefined &&
        v.fxCnyMicrosPerUsdUpper === undefined
      : v.provider === "openai" &&
        v.model === "gpt-6-luna" &&
        typeof v.priceRevision === "string" &&
        (v.fxRevision === undefined) ===
          (v.fxCnyMicrosPerUsdUpper === undefined);
  if (!valid) return false;
  // Existing DeepSeek backups accepted custom usage observations.
  if (v.provider === "deepseek") return true;
  if (v.usage == null) return true;
  const usage = object(v.usage);
  return usage.provider === v.provider && usage.model === v.model;
}
const captureSchema = z
  .object({
    requestHash: sha256,
    requestBodySha256: sha256,
    requestParameters: z
      .object({
        model: z.literal("deepseek-flash"),
        thinkingType: z.enum(["enabled", "disabled"]),
        reasoningEffort: z.literal("low").optional(),
      })
      .strict()
      .optional(),
    sourceSha256: sha256,
    originalSha256: sha256,
    responseSha256: sha256,
    rawResponse: z.string().max(600000),
    outputSha256: sha256,
    providerRequestId: z.string().nullable(),
    evidenceRef: z.string().min(1).max(500),
    settlementRef: z.string().nullable(),
    chargedCostMicros: safeCount.nullable(),
  })
  .strict();
const executionReceiptSchema = z
  .object({
    requestHash: sha256,
    attemptId: uuid,
    output: z.record(z.unknown()),
    capture: captureSchema,
    realm: z.enum(["synthetic", "reviewed"]),
  })
  .strict();
const returnedLearningCaptureSchema = z
  .object({
    requestHash: sha256,
    attemptId: uuid,
    requestBodySha256: sha256,
    sourceSha256: sha256,
    originalSha256: sha256,
    responseSha256: sha256,
    rawResponse: z.string().max(256000),
    providerRequestId: z
      .string()
      .regex(/^[a-z0-9_.:-]{1,120}$/i)
      .nullable(),
    usage: ledgerUsageSchema,
    settlement: z
      .object({
        currency: z.enum(["CNY", "USD"]),
        chargedCostMicros: safeCount,
        settlementRef: z.string().regex(/^[a-z0-9_.:-]{1,120}$/i),
      })
      .strict(),
  })
  .strict();

const protectedMetadataSchema = z
  .object({
    format: z.literal("unnc-protected-backup-v1"),
    ciphertextSha256: sha256,
    ciphertextBytes: safeCount,
    plaintextSha256: sha256,
    plaintextBytes: safeCount,
    aadSha256: sha256,
  })
  .strict();

export function createApplicationBackupProjection(
  options: ApplicationBackupProjectionOptions,
) {
  if (
    ![
      "stage8-6264621",
      "legacy-0005-6264621",
      "daily-0012-v1",
      "personal-0013-v1",
      "review-0014-v1",
      "task-material-0015-v1",
      "email-0016-v1",
      "invite-0017-v1",
      "tutorial-0018-v1",
      "registration-0019-v1",
      "scoped-email-0020-v1",
      "course-preferences-v1",
    ].includes(options?.schemaProfile) ||
    (options.dispatchFence !== undefined && options.dispatchFence !== true) ||
    (options.dispatchFence &&
      options.schemaProfile !== "course-preferences-v1" &&
      options.schemaProfile !== "daily-0012-v1" &&
      options.schemaProfile !== "email-0016-v1") ||
    (options.archivedOcr !== undefined && options.archivedOcr !== true) ||
    (options.largeUploads !== undefined && options.largeUploads !== true) ||
    (options.mirroredUploads !== undefined &&
      (options.mirroredUploads !== true || options.largeUploads !== true)) ||
    (options.restartIncompleteUploads !== undefined &&
      (options.restartIncompleteUploads !== true ||
        options.largeUploads !== true ||
        options.mirroredUploads === true)) ||
    (options.largeUploads === true &&
      (options.archivedOcr !== true ||
        options.schemaProfile !== "course-preferences-v1")) ||
    !options.limits ||
    Object.values(options.limits).some(
      (v) => !Number.isSafeInteger(v) || v < 1,
    ) ||
    !exactKeys(options.limits, [
      "maxRows",
      "maxBytes",
      "maxJobs",
      "maxNodes",
      "maxAssetEntries",
    ]) ||
    (options.legacyAssets &&
      ![
        options.legacyAssets.capture,
        options.legacyAssets.epoch,
        options.legacyAssets.repository?.read,
        options.legacyAssets.crypto?.open,
        options.legacyAssets.source?.list,
        options.legacyAssets.source?.read,
        options.legacyAssets.source?.version,
        options.legacyAssets.target?.list,
        options.legacyAssets.target?.read,
        options.legacyAssets.target?.version,
      ].every((f) => typeof f === "function")) ||
    (options.resolveObjectHash &&
      typeof options.resolveObjectHash !== "function")
  )
    throw new ProductionBackupError("INVALID_PORT");
  const limits = { ...options.limits };
  const schemaProfile =
    options.schemaProfile === "course-preferences-v1"
      ? "scoped-email-0020-v1"
      : options.schemaProfile;
  const baseColumns =
    options.schemaProfile === "course-preferences-v1"
      ? coursePreferenceColumns
      : schemaProfile === "scoped-email-0020-v1"
        ? scopedEmailColumns
        : schemaProfile === "registration-0019-v1"
          ? registrationColumns
          : schemaProfile === "tutorial-0018-v1"
            ? tutorialColumns
            : schemaProfile === "invite-0017-v1"
              ? inviteColumns
              : schemaProfile === "email-0016-v1"
                ? emailColumns
                : schemaProfile === "task-material-0015-v1"
                  ? taskMaterialColumns
                  : schemaProfile === "review-0014-v1"
                    ? reviewColumns
                    : schemaProfile === "personal-0013-v1"
                      ? personalColumns
                      : schemaProfile === "daily-0012-v1"
                        ? dailyColumns
                        : schemaProfile === "stage8-6264621"
                          ? frozenColumns
                          : Object.fromEntries(
                              legacyTableNames.map((n) => [
                                n,
                                frozenColumns[n],
                              ]),
                            );
  const baseSchema =
    options.schemaProfile === "course-preferences-v1"
      ? coursePreferenceSchema
      : schemaProfile === "scoped-email-0020-v1"
        ? scopedEmailSchema
        : schemaProfile === "registration-0019-v1"
          ? registrationSchema
          : schemaProfile === "tutorial-0018-v1"
            ? tutorialSchema
            : schemaProfile === "invite-0017-v1"
              ? inviteSchema
              : schemaProfile === "email-0016-v1"
                ? emailSchema
                : schemaProfile === "task-material-0015-v1"
                  ? taskMaterialSchema
                  : schemaProfile === "review-0014-v1"
                    ? reviewSchema
                    : schemaProfile === "personal-0013-v1"
                      ? personalSchema
                      : schemaProfile === "daily-0012-v1"
                        ? dailySchema
                        : schemaProfile === "stage8-6264621"
                          ? frozenSchema
                          : Object.fromEntries(
                              legacySchemaNames.map((n) => [
                                n,
                                frozenSchema[n],
                              ]),
                            );
  if (
    options.archivedOcr &&
    ![
      "material_intakes",
      "material_originals",
      "material_upload_receipts",
      "material_versions",
    ].every((name) => Object.hasOwn(baseColumns, name))
  )
    throw new ProductionBackupError("INVALID_PORT");
  const profileColumns = {
    ...baseColumns,
    ...(options.archivedOcr ? archivedOcrColumns : {}),
    ...(options.largeUploads ? largeUploadColumns : {}),
  };
  const profileSchema = {
    ...baseSchema,
    ...(options.archivedOcr ? archivedOcrSchema : {}),
    ...(options.largeUploads ? largeUploadSchema : {}),
    ...(options.dispatchFence
      ? Object.fromEntries(
          Object.keys(DISPATCH_FENCE_TRIGGERS).map((name) => [
            name,
            {
              type: "trigger",
              tableName:
                name === "model_dispatch_permit_precedes_attempt"
                  ? "workbench_snapshot"
                  : "ai_daily_usage",
              sha256: "",
            },
          ]),
        )
      : {}),
  };
  const profileJobTables = jobTables.filter((n) =>
    Object.hasOwn(profileColumns, n),
  );
  const identity = (raw: BackupResourceIdentity): BackupResourceIdentity => {
    if (
      !raw ||
      typeof raw.resourceId !== "string" ||
      !raw.resourceId ||
      raw.resourceId.length > 200 ||
      !raw.handle ||
      typeof raw.handle !== "object"
    )
      throw new ProductionBackupError("INVALID_PORT");
    if (
      raw.namespace &&
      (!exactKeys(raw.namespace, ["prefix", "evidenceRef"]) ||
        !validKey(raw.namespace.prefix) ||
        !raw.namespace.prefix.endsWith("/") ||
        typeof raw.namespace.evidenceRef !== "string" ||
        !raw.namespace.evidenceRef ||
        raw.namespace.evidenceRef.length > 500)
    )
      throw new ProductionBackupError("INVALID_PORT");
    return {
      resourceId: raw.resourceId,
      handle: raw.handle,
      ...(raw.namespace ? { namespace: { ...raw.namespace } } : {}),
    };
  };
  const bindReader = (p: LegacyAssetBytesPort): LegacyAssetBytesPort => ({
    identity: identity(p.identity),
    version: p.version.bind(p),
    list: p.list.bind(p),
    read: p.read.bind(p),
  });
  const inputAssets = options.legacyAssets;
  if (inputAssets && inputAssets.crypto.format !== "aes-256-gcm-v1")
    throw new ProductionBackupError("INVALID_PORT");
  const assets: LegacyAssetCoveragePort | undefined = inputAssets
    ? {
        source: bindReader(inputAssets.source),
        target: bindReader(inputAssets.target),
        epoch: inputAssets.epoch.bind(inputAssets),
        capture: inputAssets.capture.bind(inputAssets),
        repository: {
          ...inputAssets.repository,
          identity: identity(inputAssets.repository.identity),
          read: inputAssets.repository.read.bind(inputAssets.repository),
        },
        crypto: {
          ...inputAssets.crypto,
          open: inputAssets.crypto.open.bind(inputAssets.crypto),
        },
      }
    : undefined;
  if (
    assets &&
    (assets.source.identity?.resourceId ===
      assets.target.identity?.resourceId ||
      assets.source.identity?.handle === assets.target.identity?.handle ||
      assets.repository.identity?.resourceId ===
        assets.target.identity?.resourceId ||
      assets.repository.identity?.handle === assets.target.identity?.handle ||
      !assets.source.identity?.handle ||
      !assets.target.identity?.handle ||
      !assets.repository.identity?.handle)
  )
    throw new ProductionBackupError("RESOURCE_ALIAS");
  if (
    assets &&
    (assets.source.identity.resourceId ===
      assets.repository.identity.resourceId ||
      assets.source.identity.handle === assets.repository.identity.handle)
  ) {
    const sourcePrefix = assets.source.identity.namespace?.prefix,
      repositoryPrefix = assets.repository.identity.namespace?.prefix;
    if (
      !sourcePrefix ||
      !repositoryPrefix ||
      sourcePrefix.startsWith(repositoryPrefix) ||
      repositoryPrefix.startsWith(sourcePrefix)
    )
      throw new ProductionBackupError("RESOURCE_ALIAS");
  }
  const owner = Object.freeze({});
  const resolveHash = options.resolveObjectHash;

  function checkTable(table: {
    name: string;
    columns: readonly string[];
    rows: readonly Row[];
  }) {
    const expected =
      profileColumns[table.name] ??
      (Object.hasOwn(optionalCourseColumns, table.name) &&
      Object.hasOwn(profileColumns, "course_catalog")
        ? optionalCourseColumns[table.name]
        : undefined) ??
      (table.name === "workbench_migration_journal"
        ? journalColumns
        : table.name === "task_manual_material_unlinks" &&
            Object.hasOwn(profileColumns, "task_manual_material_links")
          ? manualUnlinkColumns
          : undefined);
    if (
      !expected ||
      canonical(table.columns) !== canonical(expected) ||
      !Array.isArray(table.rows)
    )
      fail();
    if (table.rows.length > limits.maxRows) limit();
    for (const row of table.rows) if (!exactKeys(row, expected)) fail();
    if (bytes(table).byteLength > limits.maxBytes) limit();
  }
  async function checkSnapshot(snapshot: D1ApplicationSnapshot) {
    if (
      !snapshot ||
      snapshot.foreignKeyViolations !== 0 ||
      !Array.isArray(snapshot.tables) ||
      !Array.isArray(snapshot.schema)
    )
      fail();
    const journalPresent = snapshot.tables.some(
      (t) => t.name === "workbench_migration_journal",
    );
    const unlinkPresent = snapshot.tables.some(
      (t) => t.name === "task_manual_material_unlinks",
    );
    const courseTables = Object.keys(optionalCourseColumns);
    const courseCount = snapshot.tables.filter((t) =>
      courseTables.includes(t.name),
    );
    if (
      courseCount.length &&
      (courseCount.length !== 2 ||
        new Set(courseCount.map((t) => t.name)).size !== 2 ||
        !Object.hasOwn(profileColumns, "course_catalog"))
    )
      fail();
    if (
      (unlinkPresent &&
        !Object.hasOwn(profileColumns, "task_manual_material_links")) ||
      snapshot.tables.filter((t) => t.name === "task_manual_material_unlinks")
        .length > 1
    )
      fail();
    const names = snapshot.tables
      .map((t) => t.name)
      .filter(
        (n) =>
          n !== "workbench_migration_journal" &&
          n !== "task_manual_material_unlinks" &&
          (!courseTables.includes(n) || Object.hasOwn(profileColumns, n)),
      )
      .sort();
    if (canonical(names) !== canonical(Object.keys(profileColumns).sort()))
      fail();
    let count = 0;
    for (const table of snapshot.tables) {
      checkTable(table);
      count += table.rows.length;
    }
    if (count > limits.maxRows || bytes(snapshot).byteLength > limits.maxBytes)
      limit();
    const lifecycleIndexes = snapshot.schema.filter((item) =>
      Object.hasOwn(optionalLifecycleIndexSchema, item.name),
    );
    if (
      new Set(lifecycleIndexes.map((item) => item.name)).size !==
        lifecycleIndexes.length ||
      lifecycleIndexes.some(
        (item) =>
          !Object.hasOwn(
            profileSchema,
            optionalLifecycleIndexSchema[item.name].tableName,
          ),
      )
    )
      fail();
    if (
      canonical(
        snapshot.schema
          .map((s) => s.name)
          .filter(
            (n) =>
              !Object.hasOwn(optionalJournalSchema, n) &&
              !Object.hasOwn(optionalLifecycleIndexSchema, n) &&
              (!courseTables.includes(n) || Object.hasOwn(profileSchema, n)) &&
              n !== "task_manual_material_unlinks",
          )
          .sort(),
      ) !== canonical(Object.keys(profileSchema).sort())
    )
      fail();
    for (const item of snapshot.schema) {
      const expected =
        profileSchema[item.name] ??
        optionalJournalSchema[item.name] ??
        optionalLifecycleIndexSchema[item.name] ??
        (courseCount.length && courseTables.includes(item.name)
          ? optionalCourseSchema[item.name]
          : undefined) ??
        (unlinkPresent && item.name === "task_manual_material_unlinks"
          ? manualUnlinkSchema
          : undefined);
      const sqlHash = await digest(
        new TextEncoder().encode(normalizedSql(item.sql)),
      );
      // 0015 was installed with this exact SQLite catalog spelling. It is
      // separately pinned; no general SQL or identifier normalization applies.
      const knownProduction0015 =
        (schemaProfile === "invite-0017-v1" ||
          schemaProfile === "tutorial-0018-v1" ||
          schemaProfile === "registration-0019-v1" ||
          schemaProfile === "scoped-email-0020-v1") &&
        item.name === "task_manual_material_links" &&
        sqlHash ===
          "74e10bab512de1766a516f6fb4a155bb2649761d909c7fcbbcf1f10b8a347e62";
      const cutoverSql = options.dispatchFence
        ? DISPATCH_FENCE_TRIGGERS[
            item.name as keyof typeof DISPATCH_FENCE_TRIGGERS
          ]
        : undefined;
      const expectedHash = cutoverSql
        ? await digest(new TextEncoder().encode(normalizedSql(cutoverSql)))
        : expected?.sha256;
      if (
        !expected ||
        expected.type !== item.type ||
        expected.tableName !== item.tableName ||
        (sqlHash !== expectedHash && !knownProduction0015)
      )
        fail();
    }
    if (
      snapshot.schema.filter(
        (item) => item.name === "task_manual_material_unlinks",
      ).length !== (unlinkPresent ? 1 : 0)
    )
      fail();
    if (
      snapshot.schema.filter((item) => courseTables.includes(item.name))
        .length !== courseCount.length
    )
      fail();
    if (courseCount.length) checkOptionalCoursePreferenceRows(snapshot);
    if (
      canonical(
        snapshot.schema
          .filter((x) => Object.hasOwn(optionalJournalSchema, x.name))
          .map((x) => x.name)
          .sort(),
      ) !==
      canonical(journalPresent ? Object.keys(optionalJournalSchema).sort() : [])
    )
      fail();
    return count;
  }

  async function references(table: string, row: Row) {
    const refs = new Map<string, BackupObjectReference>();
    const assetKeys = new Set<string>();
    const rowSha256 = await digest(bytes(row));
    function add(store: "originals" | "clean", key: unknown, hash: unknown) {
      if (!validKey(key) || !sha256.safeParse(hash).success) fail();
      const ref = { store, key, sha256: hash as string },
        id = `${store}\0${key}`;
      if (refs.has(id) && refs.get(id)!.sha256 !== hash) fail();
      refs.set(id, ref);
    }
    function assetUrl(raw: unknown) {
      const value = string(raw);
      // A manifest key is private deployment scope, never a remote request URL.
      let key = value;
      if (value.startsWith("/api/local/file?")) {
        const url = new URL(value, "https://synthetic.invalid");
        key = url.searchParams.get("path") ?? "";
      } else if (value.startsWith("/")) key = value.slice(1);
      if (
        !validKey(key) ||
        !/^__private\/files\/[a-f0-9]{64}(?:\.[a-z0-9]+)?$/.test(key)
      )
        fail();
      assetKeys.add(key);
    }
    let nodes = 0;
    const visit = (raw: unknown, depth: number) => {
      if (++nodes > limits.maxNodes || depth > 32) limit();
      if (Array.isArray(raw)) {
        for (const v of raw) visit(v, depth + 1);
        return;
      }
      if (!raw || typeof raw !== "object") return;
      const value = object(raw);
      if (Object.hasOwn(value, "privateStorageKey")) {
        const owner = string(value.ownerId),
          id = string(value.originalId);
        if (
          !uuid.safeParse(owner).success ||
          !uuid.safeParse(id).success ||
          (value.privateStorageKey !== `original/${owner}/${id}` &&
            !(
              options.largeUploads &&
              value.privateStorageKey === `original/large/${owner}/${id}`
            )) ||
          !exactKeys(value, [
            "originalId",
            "ownerId",
            "serverSha256",
            "privateStorageKey",
          ])
        )
          fail();
        add("originals", value.privateStorageKey, value.serverSha256);
      }
      if (Object.hasOwn(value, "cleanRef") && value.cleanRef !== null) {
        if (
          value.state !== "verified" ||
          !exactKeys(value, ["page", "state", "cleanRef", "reason"]) ||
          value.reason !== null
        )
          fail();
        const m =
          /^clean\/([a-f0-9-]{36})\/([^/]+)\/([1-9][0-9]*)\/([a-f0-9]{64})$/.exec(
            string(value.cleanRef),
          );
        if (
          !m ||
          Number(m[3]) !== value.page ||
          !uuid.safeParse(m[1]).success ||
          cleanReferenceSha256(
            value.cleanRef as string,
            m[1],
            decodeURIComponent(m[2]),
            Number(m[3]),
          ) !== m[4]
        )
          fail();
        add("clean", value.cleanRef, m[4]);
      }
      for (const [key, valueOf] of Object.entries(value)) {
        if (key === "fileAssets") {
          for (const entry of Object.values(object(valueOf)))
            assetUrl(object(entry).url);
        } else if (key === "previewAssets") {
          for (const entry of Object.values(object(valueOf)))
            assetUrl(object(entry).url);
        } else if (
          /(?:storage|object|original|clean).*(?:key|ref|url)$/i.test(key) &&
          !["privateStorageKey", "cleanRef"].includes(key) &&
          valueOf !== null
        )
          fail();
        if (
          /(?:job|outbox|queue|pendingWork|inflightWork)/i.test(key) &&
          !(
            (table.startsWith("material_intake") &&
              key === "modelJob" &&
              modelJobSchema.safeParse(valueOf).success) ||
            (table.startsWith("private_learning_") &&
              key === "job" &&
              (valueOf === null ||
                gradeJobSchema.safeParse(valueOf).success)) ||
            (key === "queueRemaining" &&
              safeCount.safeParse(valueOf).success) ||
            (key === "lastQueueDrainedAt" &&
              (valueOf === null || typeof valueOf === "string"))
          )
        )
          fail();
        visit(valueOf, depth + 1);
      }
    };
    for (const key of [
      "payload",
      "receipt",
      "evidence",
      "evidence_json",
      "base",
      "patch",
      "conflict",
      "result",
      "questions",
    ]) {
      if (typeof row[key] === "string") {
        let value: unknown;
        try {
          value = JSON.parse(row[key]);
        } catch {
          fail();
        }
        visit(value, 0);
      }
    }
    if (table === "material_versions") {
      const p = json(row.payload),
        v = object(p.version);
      match(
        [
          v.materialVersionId,
          v.materialId,
          v.courseId,
          v.serverSha256,
          v.revision,
        ],
        [
          row.version_id,
          row.material_id,
          row.course_id,
          row.server_hash,
          row.revision,
        ],
      );
      try {
        validateCleanManifest(p.manifest, {
          materialVersionId: string(v.materialVersionId),
          revision: string(v.revision),
          pageCount: Number(v.pageCount),
        });
      } catch {
        fail();
      }
    }
    if (
      table === "cloud_sessions" &&
      !["draft", "awaiting-review"].includes(string(row.status))
    )
      fail();
    if (table === "material_originals") {
      const p = json(row.payload),
        o = object(p.original);
      match(
        [o.originalId, o.ownerId, p.intakeId, p.revision],
        [row.original_id, row.owner_id, row.intake_id, row.revision],
      );
    }
    if (table === "material_intake_artifacts") {
      if (
        ![
          "pending",
          "temporary",
          "formal",
          "cleanup_pending",
          "reclaimed",
        ].includes(string(row.state))
      )
        fail();
      const key = string(row.private_ref);
      if (row.state !== "reclaimed") {
        const clean =
          /^clean\/([a-f0-9-]{36})\/([^/]+)\/([1-9][0-9]*)\/([a-f0-9]{64})$/.exec(
            key,
          );
        if (clean) add("clean", key, clean[4]);
        else {
          const visual =
            /^visual\/([a-f0-9-]{36})\/([a-f0-9-]{36})\/(?:([1-8])|continuation\/([1-9][0-9]{0,3})-([a-f0-9]{64}))$/.exec(
              key,
            );
          if (
            visual &&
            (visual[1] !== row.owner_id ||
              (row.intake_id !== null && visual[2] !== row.intake_id) ||
              (visual[4] &&
                (Number(visual[4]) < (options.largeUploads ? 1 : 9) ||
                  Number(visual[4]) > 2000)))
          )
            fail();
          if (
            (!visual &&
              !/^original\/[a-f0-9-]{36}\/[a-f0-9-]{36}$/.test(key) &&
              !(
                options.largeUploads &&
                /^original\/large\/[a-f0-9-]{36}\/[a-f0-9-]{36}$/.test(key)
              )) ||
            !resolveHash
          )
            fail();
          const resolved = await resolveHash!({
            store: "originals",
            key,
            rowSha256,
          });
          if (visual?.[5] && resolved !== visual[5]) fail();
          add("originals", key, resolved);
        }
      }
    }
    if (table === "material_ocr_revisions") {
      let revision: ReturnType<typeof validateStoredOcrRevision>;
      try {
        revision = validateStoredOcrRevision(json(row.payload));
      } catch {
        return fail();
      }
      match(
        [
          revision.revisionId,
          revision.ownerId,
          revision.originalId,
          revision.originalSha256,
        ],
        [row.revision_id, row.owner_id, row.original_id, row.original_sha256],
      );
      let originalKey = `original/${revision.ownerId}/${revision.originalId}`;
      if (options.largeUploads && resolveHash) {
        const isolatedKey = `original/large/${revision.ownerId}/${revision.originalId}`;
        const [legacyHash, isolatedHash] = await Promise.all([
          resolveHash({ store: "originals", key: originalKey, rowSha256 }),
          resolveHash({ store: "originals", key: isolatedKey, rowSha256 }),
        ]);
        if (legacyHash !== null && isolatedHash !== null) fail();
        if (isolatedHash !== null) originalKey = isolatedKey;
        if ((isolatedHash ?? legacyHash) !== revision.originalSha256) fail();
      }
      add("originals", originalKey, revision.originalSha256);
      const checkpoint = revision.checkpoint as OcrVisualCheckpoint | null;
      if (checkpoint) {
        if (!(await verifyOcrVisualCheckpoint(revision, checkpoint))) fail();
        for (const image of checkpoint.images)
          add("originals", image.privateRef, image.sha256);
      }
    }
    if (table === "material_ocr_artifacts") {
      const owner = string(row.owner_id),
        revision = string(row.revision_id),
        page = Number(row.page),
        hash = string(row.sha256),
        key = string(row.private_ref);
      if (
        !uuid.safeParse(owner).success ||
        !uuid.safeParse(revision).success ||
        !sha256.safeParse(hash).success ||
        !Number.isSafeInteger(page) ||
        page < 1 ||
        page > 2000 ||
        !Number.isSafeInteger(row.byte_length) ||
        Number(row.byte_length) < 1 ||
        Number(row.byte_length) > 8 * 1024 * 1024 ||
        !z.string().datetime({ offset: true }).safeParse(row.created_at)
          .success ||
        !["image/png", "image/jpeg"].includes(string(row.media_type)) ||
        !["pending", "staged"].includes(string(row.state)) ||
        key !== `visual/${owner}/ocr/${revision}/${page}-${hash}`
      )
        fail();
      if (row.state === "pending") {
        // Null must mean absent in the independently captured scoped inventory;
        // an unavailable or unverifiable inventory must throw instead.
        if (!resolveHash) fail();
        const observed = await resolveHash!({
          store: "originals",
          key,
          rowSha256,
        });
        if (observed !== null && observed !== hash) fail();
        if (observed !== null) add("originals", key, observed);
      } else add("originals", key, hash);
    }
    if (table === "material_large_upload_operations") {
      let upload: ReturnType<typeof validateLargeUploadState>;
      try {
        upload = validateLargeUploadState(json(row.payload));
      } catch {
        return fail();
      }
      if (upload.state === "complete")
        add(
          "originals",
          `upload-staging/${upload.ownerId}/${upload.operationId}/${upload.attemptId}`,
          upload.originalSha256,
        );
      if (
        options.mirroredUploads &&
        ["uploading", "writing", "completing", "verifying", "unknown"].includes(
          upload.state,
        )
      )
        for (const part of [
          ...upload.parts,
          ...(upload.pending ? [upload.pending] : []),
        ])
          add(
            "originals",
            `upload-parts/${upload.ownerId}/${upload.operationId}/${upload.attemptId}/${part.partNumber}`,
            part.sha256,
          );
    }
    return { refs: [...refs.values()], assetKeys: [...assetKeys], rowSha256 };
  }

  async function projectJobs(
    table: string,
    row: Row,
  ): Promise<BackupJobImage[]> {
    const { refs, rowSha256 } = await references(table, row);
    const descriptors: {
      kind: string;
      state: "pending" | "in-flight";
      attempt?: number;
      operationId?: unknown;
      requestHash?: unknown;
    }[] = [];
    const add = (
      kind: string,
      state: "pending" | "in-flight",
      attempt = 0,
      operationId: unknown = null,
      requestHash: unknown = null,
    ) => descriptors.push({ kind, state, attempt, operationId, requestHash });
    let primary: unknown;
    switch (table) {
      case "workbench_snapshot": {
        primary = row.id;
        const id = string(row.id),
          p = json(row.payload);
        if (id === "personal") break;
        if (id === DISPATCH_FENCE_ID) {
          if (
            !options.dispatchFence ||
            !z
              .object({ version: z.literal(1) })
              .strict()
              .safeParse(p).success
          )
            fail();
          break;
        }
        if (id.startsWith(DISPATCH_PERMIT_PREFIX)) {
          const permit = dispatchPermitSchema.safeParse(p);
          if (
            !options.dispatchFence ||
            !permit.success ||
            id !== `${DISPATCH_PERMIT_PREFIX}${permit.data.attemptId}`
          )
            fail();
          break;
        }
        if (id.startsWith(DISPATCH_LEGACY_PREFIX)) {
          const legacy = dispatchLegacySchema.safeParse(p);
          if (
            !options.dispatchFence ||
            !legacy.success ||
            id !== `${DISPATCH_LEGACY_PREFIX}${legacy.data.attemptId}`
          )
            fail();
          break;
        }
        if (
          id === "automatic-upload-runner:v1" ||
          id === "automatic-upload-runner:v1:slot:1"
        ) {
          const runner = z
            .object({
              schemaVersion: z.literal("automatic-upload-runner-v1"),
              token: uuid,
              until: z.string().datetime({ offset: true }),
              parentToken: uuid.optional(),
            })
            .strict()
            .safeParse(p);
          if (
            !runner.success ||
            (id === "automatic-upload-runner:v1" && runner.data.parentToken) ||
            (id === "automatic-upload-runner:v1:slot:1" &&
              !runner.data.parentToken)
          )
            fail();
          // A lease is evidence of work that may still be in flight; an
          // expired timestamp alone is not proof that the worker stopped.
          add("automatic-upload-runner", "in-flight", 0, runner.data.token);
          break;
        }
        if (id === LEARNING_SWEEP_CURSOR_KEY) {
          if (!learningSweepCursorSchema.safeParse(p).success) fail();
          break;
        }
        if (id.startsWith("private-course:")) {
          const scope = privateCourseScopeSchema.safeParse(p);
          if (!scope.success || id !== `private-course:${scope.data.courseId}`)
            fail();
          break;
        }
        if (id.startsWith("site-tasks:")) {
          if (
            !exactKeys(p, [
              "version",
              "ownerId",
              "tasks",
              "legacyPending",
              "updatedAt",
            ]) ||
            p.version !== 1 ||
            id !== `site-tasks:${p.ownerId}` ||
            !Array.isArray(p.tasks) ||
            !safeCount.safeParse(p.legacyPending).success ||
            !(p.updatedAt === null || typeof p.updatedAt === "string")
          )
            fail();
          break;
        }
        if (id.startsWith("site-task-op:")) {
          if (
            !exactKeys(p, [
              "version",
              "ownerId",
              "saved",
              "task",
              "operationId",
              "requestHash",
            ]) ||
            p.version !== 1 ||
            p.saved !== true ||
            id !== `site-task-op:${p.ownerId}:${p.operationId}` ||
            !uuid.safeParse(p.operationId).success ||
            !sha256.safeParse(p.requestHash).success
          )
            fail();
          object(p.task);
          break;
        }
        if (id.startsWith("site-task-material-unlink-op:")) {
          if (
            !Object.hasOwn(profileColumns, "task_manual_material_links") ||
            !exactKeys(p, [
              "version",
              "ownerId",
              "operationId",
              "requestHash",
              "saved",
              "taskId",
              "materialVersionId",
            ]) ||
            p.version !== 1 ||
            p.saved !== true ||
            !uuid.safeParse(p.ownerId).success ||
            !uuid.safeParse(p.operationId).success ||
            !uuid.safeParse(p.materialVersionId).success ||
            !sha256.safeParse(p.requestHash).success ||
            !z
              .string()
              .min(1)
              .max(120)
              .regex(/^[A-Za-z0-9_-]+$/)
              .safeParse(p.taskId).success ||
            id !== `site-task-material-unlink-op:${p.ownerId}:${p.operationId}`
          )
            fail();
          break;
        }
        if (id.startsWith("site-task-material-op:")) {
          if (
            ![
              "task-material-0015-v1",
              "email-0016-v1",
              "invite-0017-v1",
              "tutorial-0018-v1",
              "registration-0019-v1",
              "scoped-email-0020-v1",
            ].includes(schemaProfile) ||
            !exactKeys(p, [
              "version",
              "ownerId",
              "operationId",
              "requestHash",
              "saved",
              "taskId",
              "materialVersionId",
            ]) ||
            p.version !== 1 ||
            p.saved !== true ||
            !uuid.safeParse(p.ownerId).success ||
            !uuid.safeParse(p.operationId).success ||
            !uuid.safeParse(p.materialVersionId).success ||
            !sha256.safeParse(p.requestHash).success ||
            !z
              .string()
              .min(1)
              .max(120)
              .regex(/^[A-Za-z0-9_-]+$/)
              .safeParse(p.taskId).success ||
            id !== `site-task-material-op:${p.ownerId}:${p.operationId}`
          )
            fail();
          break;
        }
        const execution =
          /^stage2-budget:execution\.([a-f0-9-]{36}|)\.([a-f0-9-]{36})$/.exec(
            id,
          );
        if (execution) {
          const syntheticCapture = p.syntheticCapture;
          if (syntheticCapture !== undefined) {
            const parsedCapture = z
              .object({
                version: z.literal(1),
                sessionId: z.literal(SYNTHETIC_CAPTURE.sessionId),
                operationId: uuid,
                sourceFingerprint: z.literal(
                  SYNTHETIC_CAPTURE.sourceFingerprint,
                ),
                reason: z.string().regex(/^json_[a-z_]{1,40}$/),
                model: z.literal("deepseek-flash"),
                responseFormat: z.literal("json_object"),
                thinking: z.literal("enabled"),
                reasoningEffort: z.literal("low"),
                maxTokens: z.union([z.literal(6144), z.literal(8192)]),
                finishReason: z.literal("stop"),
                content: z.string().max(32768),
              })
              .strict()
              .safeParse(syntheticCapture);
            if (
              !parsedCapture.success ||
              execution[1] !== SYNTHETIC_CAPTURE.ownerId ||
              !SYNTHETIC_CAPTURE.operationIds.includes(execution[2]) ||
              parsedCapture.data.operationId !== execution[2] ||
              new TextEncoder().encode(parsedCapture.data.content).byteLength >
                32768 ||
              p.state !== "unknown" ||
              p.failurePhase !== "response_validation" ||
              object(p.failureDiagnostic).validationStage !== "inner_json" ||
              object(p.failureDiagnostic).reason !==
                parsedCapture.data.reason ||
              object(p.result).billing !== "reported" ||
              p.receipt !== undefined
            )
              fail();
          }
          if (
            !uuid.safeParse(execution[2]).success ||
            (execution[1] && !uuid.safeParse(execution[1]).success) ||
            ![
              "claimed",
              "reserved",
              "dispatch_intent",
              "returned",
              "captured",
              "complete",
              "unknown",
            ].includes(string(p.state)) ||
            !sha256.safeParse(p.requestHash).success ||
            !sha256.safeParse(p.actorHash).success ||
            !uuid.safeParse(p.attemptId).success ||
            Object.keys(p).some(
              (k) =>
                ![
                  "requestHash",
                  "actorHash",
                  "attemptId",
                  "state",
                  "start",
                  "result",
                  "receipt",
                  ...(p.returnedLearningCapture !== undefined
                    ? [
                        "returnedLearningCapture",
                        "failurePhase",
                        "failureDiagnostic",
                      ]
                    : []),
                  ...(syntheticCapture !== undefined
                    ? ["failurePhase", "failureDiagnostic", "syntheticCapture"]
                    : []),
                ].includes(k),
            )
          )
            fail();
          if (p.start) {
            const start = object(p.start);
            match(
              [start.attemptId, start.operationId],
              [p.attemptId, execution[2]],
            );
          }
          if (p.returnedLearningCapture !== undefined) {
            const parsed = returnedLearningCaptureSchema.safeParse(
              p.returnedLearningCapture,
            );
            const start = learningStartSchema.safeParse(p.start);
            if (
              !parsed.success ||
              !start.success ||
              !execution[1] ||
              start.data.ownerId !== execution[1] ||
              !["returned", "unknown"].includes(string(p.state)) ||
              p.receipt !== undefined
            )
              fail();
            const capture = parsed.data;
            match(
              [
                capture.requestHash,
                capture.attemptId,
                start.data.operationId,
                start.data.attemptId,
                capture.originalSha256,
              ],
              [
                p.requestHash,
                p.attemptId,
                execution[2],
                p.attemptId,
                start.data.sourceFingerprint,
              ],
            );
            if (
              (await digest(new TextEncoder().encode(capture.rawResponse))) !==
              capture.responseSha256
            )
              fail();
          } else if (p.state === "returned") fail();
          if (["complete", "captured"].includes(string(p.state))) {
            const start = object(p.start),
              result = object(p.result);
            if (
              !(
                Object.hasOwn(start, "intakeId")
                  ? materialStartSchema
                  : learningStartSchema
              ).safeParse(start).success ||
              !(
                Object.hasOwn(start, "intakeId")
                  ? materialResultSchema
                  : learningResultSchema
              ).safeParse(result).success ||
              result.billing !== "reported" ||
              !validModelIdentity(start) ||
              !validModelIdentity(result)
            )
              fail();
            for (const key of Object.keys(start))
              match(result[key], start[key]);
            const parsedReceipt = executionReceiptSchema.safeParse(p.receipt);
            if (!parsedReceipt.success) fail();
            const receipt = parsedReceipt.data;
            match(
              [
                receipt.requestHash,
                receipt.attemptId,
                receipt.capture.requestHash,
              ],
              [p.requestHash, p.attemptId, p.requestHash],
            );
            if (
              (await digest(bytes(receipt.output))) !==
                receipt.capture.outputSha256 ||
              (await digest(
                new TextEncoder().encode(receipt.capture.rawResponse),
              )) !== receipt.capture.responseSha256
            )
              fail();
          }
          if (p.state !== "complete")
            add(
              `execution:${p.attemptId}`,
              "in-flight",
              0,
              execution[2],
              p.requestHash,
            );
          break;
        }
        if (id === `stage2-budget:${DURABLE_SCAN_BATCH_SLOTS_KEY}`) {
          const parsed = durableScanBatchSlotsSchema.safeParse(p);
          if (!parsed.success) fail();
          for (const slot of parsed.data.slots)
            if (slot && (slot.state === "held" || slot.state === "unknown"))
              add("scan-batch-slot", "in-flight", 0, slot.operationId);
          break;
        }
        if (id.startsWith("stage2-budget:")) {
          const parsed = budgetStateSchema.safeParse(p);
          if (
            !parsed.success ||
            !/^stage2-budget:[a-z0-9_.:-]{1,120}$/i.test(id)
          )
            fail();
          if (
            new Set(parsed.data.reservations.map((r) => r.attemptId)).size !==
            parsed.data.reservations.length
          )
            fail();
          for (const r of parsed.data.reservations)
            if (["reserved", "unknown"].includes(r.state))
              add(
                `budget:${r.attemptId}`,
                r.state === "reserved" && r.dispatchedAt === null
                  ? "pending"
                  : "in-flight",
                0,
                r.operationId,
                r.requestHash,
              );
          break;
        }
        fail();
      }

      case "material_intakes": {
        primary = row.intake_id;
        const p = json(row.payload),
          s = intakeStatusSchema.safeParse(p.status);
        if (!s.success) fail();
        match(
          [
            s.data.intakeId,
            p.ownerId,
            s.data.state,
            s.data.revision,
            s.data.attempt,
            s.data.retentionUntil,
          ],
          [
            row.intake_id,
            row.owner_id,
            row.state,
            row.revision,
            row.attempt,
            row.retention_until,
          ],
        );
        if (["staged", "validating", "parsing"].includes(s.data.state))
          add(
            "parse",
            s.data.state === "staged" ? "pending" : "in-flight",
            s.data.attempt,
          );
        if (s.data.state === "reclaim_pending")
          add("reclaim", "in-flight", s.data.attempt);
        if (s.data.modelJob) {
          const j = modelJobSchema.parse(s.data.modelJob);
          if (["queued", "running", "unknown"].includes(j.state))
            add(
              "model",
              j.state === "queued" ? "pending" : "in-flight",
              j.attempt,
            );
        }
        break;
      }
      case "material_intake_artifacts":
        primary = row.artifact_id;
        if (["pending", "cleanup_pending"].includes(string(row.state)))
          add("artifact", row.state === "pending" ? "in-flight" : "pending");
        break;
      case "material_ocr_revisions": {
        primary = row.revision_id;
        const value = json(row.payload);
        if (value.state !== row.state || value.rowRevision !== row.row_revision)
          fail();
        if (
          ["preparing", "queued", "running", "unknown"].includes(
            string(row.state),
          )
        )
          add(
            "ocr-revision",
            row.state === "preparing" || row.state === "queued"
              ? "pending"
              : "in-flight",
          );
        break;
      }
      case "material_ocr_artifacts":
        primary = [row.revision_id, row.page];
        if (row.state === "pending") add("ocr-artifact", "in-flight");
        break;
      case "material_intake_operations":
        primary = [row.actor_id, row.route, row.operation_id];
        if (!["pending", "complete"].includes(string(row.state))) fail();
        if (row.state === "pending")
          add("operation", "in-flight", 0, row.operation_id, row.request_hash);
        break;
      case "material_model_calls": {
        primary = row.attempt_id;
        const p = json(row.payload);
        match([p.attemptId, p.intakeId], [row.attempt_id, row.intake_id]);
        if (
          !(
            row.state === "complete"
              ? materialResultSchema
              : materialStartSchema
          ).safeParse(p).success ||
          !validModelIdentity(p)
        )
          fail();
        if (!["pending", "complete", "unknown"].includes(string(row.state)))
          fail();
        if (row.state !== "complete" || p.billing === "unknown")
          add("model", "in-flight");
        break;
      }
      case "private_learning_sessions": {
        primary = [row.owner_id, row.session_id];
        const p = json(row.payload);
        match(
          [
            p.ownerId,
            p.sessionId,
            p.revision,
            p.state,
            p.createdAt,
            p.updatedAt,
          ],
          [
            row.owner_id,
            row.session_id,
            row.revision,
            row.state,
            row.created_at,
            row.updated_at,
          ],
        );
        if (
          !["active", "archived"].includes(string(row.state)) ||
          !Object.hasOwn(p, "job")
        )
          fail();
        if (p.job !== null) {
          const parsedJob = gradeJobSchema.safeParse(p.job);
          if (!parsedJob.success) fail();
          const j = parsedJob.data;
          if (
            ![
              "queued",
              "running",
              "validated",
              "complete",
              "failed",
              "unknown",
              "cancelled",
            ].includes(string(j.state))
          )
            fail();
          if (
            ["queued", "running", "validated", "unknown"].includes(
              string(j.state),
            )
          )
            add(
              "grade",
              j.state === "queued" ? "pending" : "in-flight",
              0,
              j.operationId,
              j.requestHash,
            );
        }
        break;
      }
      case "private_learning_model_calls": {
        primary = row.attempt_id;
        const p = json(row.payload),
          start = object(p.start),
          resource = object(start.resource);
        if (
          !learningStartSchema.safeParse(start).success ||
          !validModelIdentity(start) ||
          p.version !== 1 ||
          resource.kind !== "learning_session" ||
          Object.keys(p).some(
            (k) =>
              !["version", "start", "binding", "result", "resultHash"].includes(
                k,
              ),
          )
        )
          fail();
        match(
          [start.attemptId, start.ownerId, resource.id],
          [row.attempt_id, row.owner_id, row.session_id],
        );
        if (!["pending", "complete", "unknown"].includes(string(row.state)))
          fail();
        if (
          (row.state === "pending") !== (p.result === undefined) ||
          (p.result === undefined) !== (p.resultHash === undefined)
        )
          fail();
        if (p.result !== undefined) {
          const result = object(p.result);
          if (
            !learningResultSchema.safeParse(result).success ||
            !validModelIdentity(result)
          )
            fail();
          for (const key of Object.keys(start)) match(result[key], start[key]);
          if (
            (row.state === "unknown") !== (result.billing === "unknown") ||
            p.resultHash !== (await digest(bytes(result)))
          )
            fail();
        }
        if (row.state !== "complete")
          add("model", "in-flight", 0, start.operationId, start.payloadHash);
        break;
      }
      case "task_operations":
        primary = row.op_id;
        if (
          !["pending", "uncertain", "failed", "conflict", "confirmed"].includes(
            string(row.status),
          ) ||
          !["create", "update"].includes(string(row.kind))
        )
          fail();
        if (row.status !== "confirmed")
          add(
            "legacy-task",
            row.status === "pending" ? "pending" : "in-flight",
            Number(row.attempts),
            row.op_id,
            row.request_hash,
          );
        break;
      case "cloud_reviews":
        primary = row.session_id;
        if (!["grading", "graded", "failed"].includes(string(row.status)))
          fail();
        if (["grading", "failed"].includes(string(row.status)))
          add("legacy-grade", "in-flight");
        else if (row.status === "graded" && row.imported_at === null)
          add("legacy-import", "pending");
        break;
      case "recall_followups":
        primary = row.basis_key;
        if (!["generating", "ready", "failed"].includes(string(row.status)))
          fail();
        if (["generating", "failed"].includes(string(row.status)))
          add("legacy-followup", "in-flight");
        break;
      case "task_checks":
        primary = row.page_id;
        if (row.synced_at === null) add("legacy-check", "pending");
        break;
      case "cloud_sync":
        primary = row.id;
        if (
          typeof row.fired_at !== "string" ||
          (row.finished_at !== null && typeof row.finished_at !== "string")
        )
          fail();
        if (
          row.fired_at &&
          (!row.finished_at || row.finished_at < row.fired_at)
        )
          add("legacy-sync", "in-flight");
        break;
      case "release_maintenance":
        primary = row.singleton;
        if (!["confirmed", "unknown"].includes(string(row.receipt_state)))
          fail();
        if (row.receipt_state === "unknown")
          add(
            "epoch-receipt",
            "in-flight",
            0,
            row.operation_id,
            row.request_hash,
          );
        break;
    }
    return Promise.all(
      descriptors.map(async (d) => ({
        id: `${table}:${await digest(bytes([primary, d.kind]))}`,
        state: d.state,
        attempt: d.attempt ?? 0,
        operationId:
          d.operationId == null || d.requestHash == null
            ? null
            : uuid.safeParse(d.operationId).success
              ? (d.operationId as string)
              : fail(),
        requestHash:
          d.operationId == null || d.requestHash == null
            ? null
            : sha256.safeParse(d.requestHash).success
              ? (d.requestHash as string)
              : fail(),
        // Preserve the ENTIRE durable source row, including unknown billing,
        // conflict/manual-resolution flags and original work enum; never execute.
        payloadBytes: bytes({ version: 1, table, kind: d.kind, row }),
        rowReferences: [{ table, sha256: rowSha256 }],
        objectReferences: refs,
      })),
    );
  }
  async function jobProjector(snapshot: {
    table: string;
    columns: readonly string[];
    rows: readonly Row[];
  }) {
    if (!(profileJobTables as readonly string[]).includes(snapshot.table))
      fail();
    checkTable({
      name: snapshot.table,
      columns: snapshot.columns,
      rows: snapshot.rows,
    });
    const jobs = (
      await Promise.all(
        snapshot.rows.map((row) => projectJobs(snapshot.table, row)),
      )
    ).flat();
    if (
      jobs.length > limits.maxJobs ||
      jobs.reduce((n, j) => n + j.payloadBytes.byteLength, 0) > limits.maxBytes
    )
      limit();
    return jobs;
  }
  async function verifyAssets(
    snapshotSha256: string,
    assetKeys: ReadonlySet<string>,
  ): Promise<ApplicationBackupCoverage["legacyAssets"]> {
    try {
      if (!assets) return { state: "not-covered" };
      const expected = parsed(releaseSnapshotSchema, await assets.epoch());
      if (expected.state !== "closed" || expected.manifestHash === null) fail();
      const checked = async <T>(read: () => Promise<T>) => {
        match(parsed(releaseSnapshotSchema, await assets.epoch()), expected);
        const result = await read();
        match(parsed(releaseSnapshotSchema, await assets.epoch()), expected);
        return result;
      };
      const sourceVersion = string(
          await checked(() => assets.source.version()),
        ),
        targetVersion = string(await checked(() => assets.target.version()));
      const captured = await checked(() => assets.capture(snapshotSha256)),
        manifest = parsed(
          assetManifestSchema,
          structuredClone(captured.manifest),
        );
      if (sourceVersion.length > 120 || targetVersion.length > 120) fail();
      if (
        manifest.entries.length > limits.maxAssetEntries ||
        bytes(manifest).byteLength > limits.maxBytes
      )
        limit();
      if (
        manifest.sourceResourceId !== assets.source.identity.resourceId ||
        manifest.targetResourceId !== assets.target.identity.resourceId ||
        manifest.revision !== sourceVersion ||
        !validKey(captured.artifactRef) ||
        (assets.repository.identity.namespace &&
          !captured.artifactRef.startsWith(
            assets.repository.identity.namespace.prefix,
          ))
      )
        fail();
      const keys = new Set<string>();
      for (const entry of manifest.entries) {
        if (
          !validKey(entry.key) ||
          keys.has(entry.key) ||
          (assets.source.identity.namespace &&
            !entry.key.startsWith(assets.source.identity.namespace.prefix))
        )
          fail();
        keys.add(entry.key);
      }
      for (const key of assetKeys) {
        const entry = manifest.entries.find((e) => e.key === key);
        if (
          !entry ||
          entry.sha256 !== /^__private\/files\/([a-f0-9]{64})/.exec(key)?.[1]
        )
          fail();
      }
      const scope = await legacyAssetArtifactScope({
          snapshotSha256,
          manifest,
          sourceVersion,
          targetVersion,
          epoch: expected,
          repositoryResourceId: assets.repository.identity.resourceId,
          artifactRef: captured.artifactRef,
          sourceNamespace: assets.source.identity.namespace,
          targetNamespace: assets.target.identity.namespace,
          repositoryNamespace: assets.repository.identity.namespace,
        }),
        aad = bytes(scope);
      const rawRecord = await checked(() =>
        assets.repository.read(captured.artifactRef),
      );
      if (!rawRecord || !(rawRecord.ciphertext instanceof Uint8Array)) fail();
      const record = {
        ciphertext: Uint8Array.from(rawRecord.ciphertext),
        metadata: structuredClone(rawRecord.metadata),
      };
      const metadata = parsed(protectedMetadataSchema, record.metadata);
      if (
        record.ciphertext.byteLength > limits.maxBytes ||
        metadata.plaintextBytes > limits.maxBytes
      )
        limit();
      if (
        record.ciphertext.byteLength !== metadata.ciphertextBytes ||
        (await digest(record.ciphertext)) !== metadata.ciphertextSha256 ||
        (await digest(aad)) !== metadata.aadSha256
      )
        fail();
      const rawPlaintext = await checked(() =>
        assets.crypto.open(
          Uint8Array.from(record.ciphertext),
          Uint8Array.from(aad),
        ),
      );
      if (
        !(rawPlaintext instanceof Uint8Array) ||
        rawPlaintext.byteLength > limits.maxBytes
      )
        limit();
      const plaintext = Uint8Array.from(rawPlaintext);
      if (
        plaintext.byteLength !== metadata.plaintextBytes ||
        (await digest(plaintext)) !== metadata.plaintextSha256
      )
        fail();
      let graph: Record<string, unknown>;
      try {
        graph = json(
          new TextDecoder("utf-8", { fatal: true }).decode(plaintext),
        );
      } catch {
        fail();
      }
      if (
        !exactKeys(graph, ["format", "scope", "manifest", "objects"]) ||
        graph.format !== "unnc-legacy-assets-protected-v1"
      )
        fail();
      match(graph.scope, scope);
      match(graph.manifest, manifest);
      if (
        !Array.isArray(graph.objects) ||
        graph.objects.length !== manifest.entries.length
      )
        fail();
      const restored = new Map<string, Uint8Array>();
      for (const raw of graph.objects) {
        const entry = object(raw);
        if (
          !exactKeys(entry, ["key", "bytes"]) ||
          !validKey(entry.key) ||
          !Array.isArray(entry.bytes) ||
          restored.has(entry.key) ||
          entry.bytes.length > limits.maxBytes ||
          entry.bytes.some((b) => !Number.isInteger(b) || b < 0 || b > 255)
        )
          fail();
        restored.set(entry.key, Uint8Array.from(entry.bytes));
      }
      const normalized = (
        entries: readonly { key: string; sha256: string; bytes: number }[],
      ) => canonical([...entries].sort((a, b) => a.key.localeCompare(b.key)));
      const verifyList = async (port: LegacyAssetBytesPort) => {
        const listed = await checked(() => port.list());
        const prefix =
          port === assets.target ? (port.identity.namespace?.prefix ?? "") : "";
        const expectedEntries = manifest.entries.map((entry) => ({
          ...entry,
          key: prefix + entry.key,
        }));
        if (
          !Array.isArray(listed) ||
          listed.length > limits.maxAssetEntries ||
          normalized(listed) !== normalized(expectedEntries)
        )
          fail();
      };
      for (const port of [assets.source, assets.target]) {
        await verifyList(port);
        const prefix =
          port === assets.target ? (port.identity.namespace?.prefix ?? "") : "";
        for (const entry of manifest.entries) {
          const stored = restored.get(entry.key);
          if (
            !stored ||
            stored.byteLength !== entry.bytes ||
            (await digest(stored)) !== entry.sha256
          )
            fail();
          const rawActual = await checked(() => port.read(prefix + entry.key));
          const actual =
            rawActual instanceof Uint8Array ? Uint8Array.from(rawActual) : null;
          if (
            !(actual instanceof Uint8Array) ||
            actual.byteLength !== entry.bytes ||
            (await digest(actual)) !== entry.sha256
          )
            fail();
        }
      }
      const rawAgain = await checked(() =>
        assets.repository.read(captured.artifactRef),
      );
      const again =
        rawAgain && rawAgain.ciphertext instanceof Uint8Array
          ? {
              ciphertext: Uint8Array.from(rawAgain.ciphertext),
              metadata: structuredClone(rawAgain.metadata),
            }
          : null;
      if (
        !again ||
        (await digest(again.ciphertext)) !== metadata.ciphertextSha256
      )
        fail();
      match(again.metadata, metadata);
      // A version label is not necessarily a bucket generation. Recheck the
      // complete physical inventories after all byte/artifact readbacks.
      await verifyList(assets.source);
      await verifyList(assets.target);
      match(await checked(() => assets.source.version()), sourceVersion);
      match(await checked(() => assets.target.version()), targetVersion);
      const manifestSha256 = await digest(bytes(manifest));
      const evidence: LegacyAssetCoverageEvidence = {
        sourceResourceId: manifest.sourceResourceId,
        sourceVersion,
        targetResourceId: manifest.targetResourceId,
        targetVersion,
        snapshotSha256,
        manifestSha256,
        byteGraphSha256: metadata.plaintextSha256,
        closedRevision: expected.revision,
        manifestHash: expected.manifestHash,
        deploymentRevision: expected.deploymentRevision,
        sourceNamespace: assets.source.identity.namespace ?? null,
        targetNamespace: assets.target.identity.namespace ?? null,
        repositoryNamespace: assets.repository.identity.namespace ?? null,
        artifact: {
          ...metadata,
          ref: captured.artifactRef,
          repositoryResourceId: assets.repository.identity.resourceId,
        },
      };
      return { state: "covered", manifestSha256, entries: keys.size, evidence };
    } catch (error) {
      if (error instanceof ProductionBackupError) throw error;
      return fail();
    }
  }

  async function inspectCoverage(
    raw: D1ApplicationSnapshot,
  ): Promise<ApplicationBackupCoverage> {
    const snapshot = structuredClone(raw),
      rows = await checkSnapshot(snapshot);
    if (options.archivedOcr) await checkArchivedOcrRows(snapshot);
    if (options.largeUploads)
      checkLargeUploadRows(
        snapshot,
        options.mirroredUploads === true,
        options.restartIncompleteUploads === true,
      );
    if (
      [
        "personal-0013-v1",
        "review-0014-v1",
        "task-material-0015-v1",
        "email-0016-v1",
        "invite-0017-v1",
        "tutorial-0018-v1",
        "registration-0019-v1",
        "scoped-email-0020-v1",
      ].includes(schemaProfile)
    )
      checkPersonalRows(snapshot);
    if (
      [
        "review-0014-v1",
        "task-material-0015-v1",
        "email-0016-v1",
        "invite-0017-v1",
        "tutorial-0018-v1",
        "registration-0019-v1",
        "scoped-email-0020-v1",
      ].includes(schemaProfile)
    )
      checkReviewRows(snapshot);
    if (
      [
        "task-material-0015-v1",
        "email-0016-v1",
        "invite-0017-v1",
        "tutorial-0018-v1",
        "registration-0019-v1",
        "scoped-email-0020-v1",
      ].includes(schemaProfile)
    )
      checkTaskMaterialRows(snapshot);
    if (
      [
        "email-0016-v1",
        "invite-0017-v1",
        "tutorial-0018-v1",
        "registration-0019-v1",
        "scoped-email-0020-v1",
      ].includes(schemaProfile)
    )
      checkEmailRows(snapshot);
    if (
      [
        "invite-0017-v1",
        "tutorial-0018-v1",
        "registration-0019-v1",
        "scoped-email-0020-v1",
      ].includes(schemaProfile)
    )
      checkInviteVerificationRows(snapshot);
    if (
      schemaProfile === "tutorial-0018-v1" ||
      schemaProfile === "registration-0019-v1" ||
      schemaProfile === "scoped-email-0020-v1"
    )
      checkTutorialCompletionRows(snapshot);
    if (
      schemaProfile === "registration-0019-v1" ||
      schemaProfile === "scoped-email-0020-v1"
    )
      checkRegistrationRows(snapshot);
    if (schemaProfile === "scoped-email-0020-v1")
      checkScopedEmailRows(snapshot);
    if (options.schemaProfile === "course-preferences-v1")
      checkCoursePreferenceRows(snapshot);
    if (
      options.dispatchFence &&
      snapshot.tables
        .find((table) => table.name === "workbench_snapshot")
        ?.rows.filter((row) => row.id === DISPATCH_FENCE_ID).length !== 1
    )
      fail();
    const permitRows =
      snapshot.tables
        .find((table) => table.name === "workbench_snapshot")
        ?.rows.filter(
          (row) =>
            typeof row.id === "string" &&
            row.id.startsWith(DISPATCH_PERMIT_PREFIX),
        ) ?? [];
    if (permitRows.length) {
      const fence = snapshot.tables
        .find((table) => table.name === "workbench_snapshot")
        ?.rows.find((row) => row.id === DISPATCH_FENCE_ID);
      const daily = snapshot.tables.find(
        (table) => table.name === "ai_daily_usage",
      );
      if (!fence || !daily) fail();
      for (const row of permitRows) {
        const permit = dispatchPermitSchema.safeParse(json(row.payload));
        if (
          !permit.success ||
          !daily.rows.some(
            (usage) =>
              usage.attempt_id === permit.data.attemptId &&
              usage.principal_key === permit.data.principalKey &&
              usage.request_hash === permit.data.requestHash,
          )
        )
          fail();
      }
    }
    const legacyRows =
      snapshot.tables
        .find((table) => table.name === "workbench_snapshot")
        ?.rows.filter(
          (row) =>
            typeof row.id === "string" &&
            row.id.startsWith(DISPATCH_LEGACY_PREFIX),
        ) ?? [];
    if (legacyRows.length) {
      const fence = snapshot.tables
        .find((table) => table.name === "workbench_snapshot")
        ?.rows.find((row) => row.id === DISPATCH_FENCE_ID);
      const daily = snapshot.tables.find(
        (table) => table.name === "ai_daily_usage",
      );
      if (!fence || !daily) fail();
      for (const row of legacyRows) {
        const legacy = dispatchLegacySchema.safeParse(json(row.payload));
        if (
          !legacy.success ||
          !daily.rows.some(
            (usage) =>
              usage.attempt_id === legacy.data.attemptId &&
              usage.principal_key === legacy.data.principalKey &&
              usage.request_hash === legacy.data.requestHash,
          )
        )
          fail();
      }
    }
    const refs = new Map<string, BackupObjectReference>(),
      assetKeys = new Set<string>();
    let jobs = 0;
    for (const table of snapshot.tables)
      for (const row of table.rows) {
        const projection = await references(table.name, row);
        for (const ref of projection.refs) {
          const key = `${ref.store}\0${ref.key}`;
          if (refs.has(key) && refs.get(key)!.sha256 !== ref.sha256) fail();
          refs.set(key, ref);
        }
        for (const key of projection.assetKeys) assetKeys.add(key);
        if ((profileJobTables as readonly string[]).includes(table.name))
          jobs += (await projectJobs(table.name, row)).length;
      }
    if (jobs > limits.maxJobs) limit();
    const snapshotSha256 = await digest(bytes(snapshot));
    const legacyAssets = await verifyAssets(snapshotSha256, assetKeys);
    return {
      complete: legacyAssets.state === "covered",
      schemaProfile: options.schemaProfile,
      ...(options.dispatchFence ? { dispatchFence: true as const } : {}),
      ...(options.archivedOcr ? { archivedOcr: true as const } : {}),
      ...(options.largeUploads ? { largeUploads: true as const } : {}),
      ...(options.mirroredUploads ? { mirroredUploads: true as const } : {}),
      ...(options.restartIncompleteUploads
        ? { restartIncompleteUploads: true as const }
        : {}),
      snapshotSha256,
      rows,
      jobs,
      objectReferences: refs.size,
      legacyAssets,
      grantsProductionAdmission: false,
    };
  }
  async function referenceProjector(snapshot: D1ApplicationSnapshot) {
    const copy = structuredClone(snapshot),
      coverage = await inspectCoverage(copy);
    if (!coverage.complete) fail();
    const objects = new Map<string, BackupObjectReference>(),
      jobs: string[] = [];
    for (const table of copy.tables)
      for (const row of table.rows) {
        for (const ref of (await references(table.name, row)).refs)
          objects.set(`${ref.store}\0${ref.key}`, ref);
        if ((profileJobTables as readonly string[]).includes(table.name))
          jobs.push(...(await projectJobs(table.name, row)).map((j) => j.id));
      }
    return { objectReferences: [...objects.values()], jobReferences: jobs };
  }
  // Diagnostic only: describes references but neither verifies object bytes
  // nor grants backup, restore or production admission.
  async function inspectRecoveryReferences(raw: D1ApplicationSnapshot) {
    const copy = structuredClone(raw),
      coverage = await inspectCoverage(copy);
    const objects = new Map<string, BackupObjectReference>(),
      legacy = new Set<string>();
    for (const table of copy.tables)
      for (const row of table.rows) {
        const projected = await references(table.name, row);
        for (const ref of projected.refs) {
          const key = `${ref.store}\0${ref.key}`,
            existing = objects.get(key);
          if (existing && existing.sha256 !== ref.sha256) fail();
          objects.set(key, ref);
        }
        for (const key of projected.assetKeys) legacy.add(key);
      }
    return {
      coverage,
      objectReferences: [...objects.values()].sort((a, b) =>
        `${a.store}\0${a.key}`.localeCompare(`${b.store}\0${b.key}`),
      ),
      legacyAssetKeys: [...legacy].sort(),
      grantsProductionAdmission: false as const,
    };
  }
  function createDurableJobsPort(config: {
    db: D1Database;
    resourceId: string;
    limits: DurableOutboxBackupLimits;
  }): BackupJobsPort {
    const ports = profileJobTables.map((table) =>
      createDurableOutboxBackupPort({ ...config, table, jobProjector }),
    );
    return Object.freeze({
      mode: "durable-outbox" as const,
      identity: ports[0].identity,
      async capture(gate?: BackupMutationGate) {
        const jobs: BackupJobImage[] = [];
        for (const port of ports) jobs.push(...(await port.capture(gate)));
        if (
          jobs.length > limits.maxJobs ||
          jobs.reduce((n, j) => n + j.payloadBytes.byteLength, 0) >
            limits.maxBytes
        )
          limit();
        return jobs;
      },
      async restore(jobs: readonly BackupJobImage[], gate: BackupMutationGate) {
        if (!gate || typeof gate.run !== "function")
          throw new ProductionBackupError("INVALID_PORT");
        const restored: BackupJobImage[] = [];
        for (const port of ports) restored.push(...(await port.capture(gate)));
        const comparable = (items: readonly BackupJobImage[]) =>
          canonical(
            [...items]
              .sort((a, b) => a.id.localeCompare(b.id))
              .map((j) => ({ ...j, payloadBytes: [...j.payloadBytes] })),
          );
        if (comparable(jobs) !== comparable(restored))
          throw new ProductionBackupError("RESTORE_MISMATCH");
      },
    });
  }
  async function captureCoverageProof(
    snapshot: D1ApplicationSnapshot,
  ): Promise<ApplicationBackupCoverageProof> {
    const coverage = await inspectCoverage(snapshot);
    if (!coverage.complete) fail();
    const proof = Object.freeze({}) as ApplicationBackupCoverageProof;
    coverageProofs.set(proof, { owner, coverage });
    return proof;
  }
  async function verifyCoverageProof(
    proof: ApplicationBackupCoverageProof,
    snapshot: D1ApplicationSnapshot,
  ) {
    const saved =
      proof && typeof proof === "object"
        ? coverageProofs.get(proof)
        : undefined;
    if (!saved || saved.owner !== owner)
      throw new ProductionBackupError("INVALID_PROOF");
    const current = await inspectCoverage(snapshot);
    match(current, saved.coverage);
    return structuredClone(current);
  }
  return Object.freeze({
    referenceProjector,
    inspectRecoveryReferences,
    jobProjector,
    createDurableJobsPort,
    inspectCoverage,
    captureCoverageProof,
    verifyCoverageProof,
  });
}

const frozenColumns: Record<string, readonly string[]> = {
  account_access_operations: [
    "actor_id",
    "route",
    "operation_id",
    "request_hash",
    "receipt",
    "created_at",
  ],
  account_admin_audit: [
    "event_id",
    "request_id",
    "action",
    "phase",
    "actor_id",
    "grant_revision",
    "target_owner",
    "target_kind",
    "target_id",
    "target_revision",
    "page",
    "purpose",
    "reason",
    "created_at",
  ],
  account_capability_grants: [
    "user_id",
    "capability",
    "revision",
    "revoked_at",
  ],
  account_grant_state: ["user_id", "revision"],
  account_legacy_owner_map: [
    "legacy_scope",
    "account_id",
    "evidence_ref",
    "revision",
    "writer_source",
    "valid_from",
    "valid_until",
  ],
  account_lifecycle: ["user_id", "state", "revision", "updated_at"],
  account_profiles: ["user_id", "display_username"],
  account_task_content: [
    "owner_id",
    "task_key",
    "read_at",
    "edited_at",
    "payload",
  ],
  auth_form_tokens: ["token_hash", "expires_at"],
  auth_password_reset_tokens: [
    "token_hash",
    "user_id",
    "created_at",
    "expires_at",
  ],
  auth_rate_limits: ["id", "window_start", "attempts"],
  auth_revoked_legacy: ["token_hash", "expires_at"],
  auth_sessions: [
    "token_hash",
    "user_id",
    "role",
    "created_at",
    "last_seen_at",
    "expires_at",
  ],
  auth_users: [
    "id",
    "username",
    "password_hash",
    "role",
    "created_at",
    "student_email",
  ],
  cloud_reviews: [
    "session_id",
    "status",
    "started_at",
    "graded_at",
    "imported_at",
    "model",
    "result",
    "error",
  ],
  cloud_sessions: [
    "id",
    "owner",
    "created_at",
    "updated_at",
    "status",
    "payload",
  ],
  cloud_sync: ["id", "fired_at", "session_url", "finished_at"],
  course_aliases: ["source", "alias", "academic_year", "term", "course_id"],
  course_catalog: ["course_id", "payload"],
  legacy_owner_audit: [
    "event_id",
    "request_id",
    "action",
    "phase",
    "actor_subject",
    "binding_revision",
    "target_owner",
    "target_kind",
    "target_id",
    "target_revision",
    "page",
    "purpose",
    "reason",
    "created_at",
  ],
  legacy_owner_operations: [
    "actor_subject",
    "route",
    "operation_id",
    "request_hash",
    "binding_revision",
    "receipt",
    "created_at",
  ],
  legacy_owner_sessions: ["token_hash", "binding_revision", "created_at"],
  login_attempts: ["id", "window_start", "attempts"],
  material_contributors: [
    "version_id",
    "account_id",
    "receipt_id",
    "committed_at",
    "display_name",
  ],
  material_initial_questions: ["version_id", "revision", "payload"],
  material_intake_artifacts: [
    "artifact_id",
    "intake_id",
    "owner_id",
    "private_ref",
    "retention_until",
    "state",
    "formal_ref",
  ],
  material_intake_operations: [
    "actor_id",
    "route",
    "operation_id",
    "request_hash",
    "state",
    "receipt",
    "intake_id",
  ],
  material_intakes: [
    "intake_id",
    "owner_id",
    "state",
    "revision",
    "attempt",
    "retention_until",
    "payload",
    "confirm_gate",
  ],
  material_legacy_ids: [
    "source",
    "owner_id",
    "legacy_id",
    "target_kind",
    "target_id",
    "evidence_ref",
  ],
  material_lifecycle: [
    "owner_id",
    "version_id",
    "revision",
    "state",
    "withdrawn_at",
    "retention_until",
    "payload",
  ],
  material_lifecycle_operations: [
    "owner_id",
    "operation_id",
    "route",
    "request_hash",
    "version_id",
    "revision",
    "receipt",
    "evidence",
  ],
  material_model_calls: ["attempt_id", "intake_id", "state", "payload"],
  material_originals: [
    "original_id",
    "owner_id",
    "intake_id",
    "revision",
    "payload",
  ],
  material_question_proofs: [
    "proof_id",
    "version_id",
    "manifest_revision",
    "set_revision",
    "revision",
    "state",
    "payload",
  ],
  material_task_links: [
    "owner_id",
    "task_id",
    "material_version_id",
    "draft_task_id",
    "evidence_json",
  ],
  material_upload_receipts: [
    "receipt_id",
    "owner_id",
    "intake_id",
    "original_id",
    "version_id",
    "committed_at",
    "revoked_at",
    "payload",
  ],
  material_versions: [
    "version_id",
    "material_id",
    "course_id",
    "server_hash",
    "revision",
    "payload",
  ],
  platform_legacy_owner: [
    "singleton",
    "subject",
    "revision",
    "alias_enabled",
    "former_account_id",
    "destiny_account_id",
    "evidence_ref",
  ],
  platform_owner: ["singleton", "user_id", "revision"],
  practice_archives: [
    "session_id",
    "archived_at",
    "restored_at",
    "version",
    "op_id",
  ],
  private_learning_mastery: [
    "owner_id",
    "mastery_key",
    "revision",
    "session_id",
    "payload",
  ],
  private_learning_model_calls: [
    "attempt_id",
    "owner_id",
    "session_id",
    "state",
    "payload",
  ],
  private_learning_operations: [
    "owner_id",
    "route",
    "operation_id",
    "request_hash",
    "session_id",
    "revision",
    "receipt",
    "evidence",
  ],
  private_learning_sessions: [
    "owner_id",
    "session_id",
    "revision",
    "state",
    "created_at",
    "updated_at",
    "payload",
  ],
  recall_followups: [
    "basis_key",
    "question_id",
    "status",
    "started_at",
    "questions",
  ],
  release_backup_evidence: [
    "evidence_id",
    "manifest_hash",
    "backup_digest",
    "schema_hash",
    "metadata_hash",
    "coverage_hash",
    "rehearsal_hash",
    "provider_id",
    "source_ref",
    "scope",
    "payload",
    "created_at",
  ],
  release_maintenance: [
    "singleton",
    "state",
    "revision",
    "manifest_hash",
    "deployment_revision",
    "receipt_state",
    "operation_id",
    "request_hash",
    "receipt",
  ],
  release_maintenance_operations: [
    "operation_id",
    "action",
    "request_hash",
    "expected_revision",
    "new_revision",
    "manifest_hash",
    "deployment_revision",
    "receipt",
    "created_at",
  ],
  study_writer_lease: ["id", "owner", "expires_at"],
  task_cache: ["page_id", "version", "observed_at", "content_hash", "payload"],
  task_checks: [
    "page_id",
    "task_id",
    "title",
    "notion",
    "checked_at",
    "synced_at",
  ],
  task_operations: [
    "op_id",
    "entity_id",
    "kind",
    "base_version",
    "base",
    "patch",
    "request_hash",
    "status",
    "created_at",
    "updated_at",
    "next_attempt_at",
    "attempts",
    "error",
    "conflict",
    "result_page_id",
  ],
  task_sync_state: ["id", "payload"],
  task_versions: ["page_id", "version", "payload"],
  user_files: ["user_id", "path", "content_base64", "content_type"],
  user_workbench_snapshots: ["user_id", "payload"],
  workbench_snapshot: ["id", "payload"],
};
const frozenSchema: Record<
  string,
  { type: string; tableName: string; sha256: string }
> = {
  account_access_operations: {
    type: "table",
    tableName: "account_access_operations",
    sha256: "f9ea6e6b488e4d2d762258957958a79b79182234f8d4ce6f5b6ead34a132116e",
  },
  account_admin_audit: {
    type: "table",
    tableName: "account_admin_audit",
    sha256: "4558e0fcbe769db9e26988a44edba69f02d97d83e743a79822f1acd8bb62ab79",
  },
  account_admin_audit_request: {
    type: "index",
    tableName: "account_admin_audit",
    sha256: "d4c47925b77ce814658566d310457091b6634f6221620c3df838cb105cec8021",
  },
  account_capability_grants: {
    type: "table",
    tableName: "account_capability_grants",
    sha256: "64d25044c3795e51ed4b4e533c12e359833641f603db2ef44a5298e80a3fd013",
  },
  account_grant_state: {
    type: "table",
    tableName: "account_grant_state",
    sha256: "c8df631afb3a40cd073305ed290a20d656cfaa55306bdd71dc5f2f0d6a9ed183",
  },
  account_legacy_owner_map: {
    type: "table",
    tableName: "account_legacy_owner_map",
    sha256: "ffb091e008e6146b728a18bf526bad75ce939d3cdb40170d8bf82fcfe91e73c7",
  },
  account_lifecycle: {
    type: "table",
    tableName: "account_lifecycle",
    sha256: "702ed0e0a26171d11dfc1092223321a53946b43811f169919dbfb11c35eb5262",
  },
  account_profiles: {
    type: "table",
    tableName: "account_profiles",
    sha256: "eb90ea0b0f3427a101f17b2d44af89e58837289dc5ac47e571ef8ea1234d6fb6",
  },
  account_task_content: {
    type: "table",
    tableName: "account_task_content",
    sha256: "3d407dd290b0b378c83fb1ced9bfabc3e9d05f3eaaef1cafd9f0db69d90b47e6",
  },
  auth_form_tokens: {
    type: "table",
    tableName: "auth_form_tokens",
    sha256: "9d3bc05f34a68a4aed9125b16c2b8ae87f1bc89b1c97854070b34f163c18f01f",
  },
  auth_password_reset_tokens: {
    type: "table",
    tableName: "auth_password_reset_tokens",
    sha256: "dc224e546bb6468a29462fae175a4669cb599f7b638c0b87e4ee5809d5a88051",
  },
  auth_password_reset_tokens_user: {
    type: "index",
    tableName: "auth_password_reset_tokens",
    sha256: "dfb7bdb4fe8724e6be117e963c5370406a0f4c277fe1d9e944949cfd8f310491",
  },
  auth_rate_limits: {
    type: "table",
    tableName: "auth_rate_limits",
    sha256: "ec82e0abcc6b45c64e4bf15833a3c2dfd5a274f75af08b2f76516c6343fc4903",
  },
  auth_revoked_legacy: {
    type: "table",
    tableName: "auth_revoked_legacy",
    sha256: "e51337b74c021054808eea3c816ab2dab1a40d3bd50e807a68defa6e1c536494",
  },
  auth_sessions: {
    type: "table",
    tableName: "auth_sessions",
    sha256: "515ce9c484d44d7de0c376772e900230c11f5a7ccdb5a53911e39382f4418175",
  },
  auth_sessions_user: {
    type: "index",
    tableName: "auth_sessions",
    sha256: "828391c6035646e1fec67e941d9387f2d46bfbd26ac8ae51c20c0b4ac332f631",
  },
  auth_users: {
    type: "table",
    tableName: "auth_users",
    sha256: "7ebb8008abf87eaef6610952565f41f0ff61f03419e8e4d3b2b8773f407f81ca",
  },
  cloud_reviews: {
    type: "table",
    tableName: "cloud_reviews",
    sha256: "60ced5041592912e113339cab74940b847f43e5c0bd7c6b04a587eed48516868",
  },
  cloud_sessions: {
    type: "table",
    tableName: "cloud_sessions",
    sha256: "b0b0c442d8a1e1dab7f8ae15ac2167b3c8c9fc01c53468f3035150e7eaf2f387",
  },
  cloud_sessions_history: {
    type: "index",
    tableName: "cloud_sessions",
    sha256: "adbe944e998bec0cac24d7cd1eaa7183617f7cca76ea85ae55b016d4159d65fc",
  },
  cloud_sessions_owner: {
    type: "index",
    tableName: "cloud_sessions",
    sha256: "9aa50cc7bdc63d8d233dc919b0dd9e1f479c332df0d724373ec784edd83363f4",
  },
  cloud_sync: {
    type: "table",
    tableName: "cloud_sync",
    sha256: "ef114ff80896578716f7d8c6a322988b0ac7cb24f53021cfc2baf37b61ef4086",
  },
  course_aliases: {
    type: "table",
    tableName: "course_aliases",
    sha256: "8529614bd614d49a54ce65fb69bed3edaf7a98be59db8293099fdb01e59f1215",
  },
  course_catalog: {
    type: "table",
    tableName: "course_catalog",
    sha256: "9441dfeac897606c65acd0d316b7c4bd2e0bdf5884530929cd719c3cfe795f33",
  },
  legacy_owner_activation_revision: {
    type: "index",
    tableName: "legacy_owner_operations",
    sha256: "cbd9a281424ea32080dfa3986b7b6d404831a03d2a6acf462d97f046ce3b45d6",
  },
  legacy_owner_audit: {
    type: "table",
    tableName: "legacy_owner_audit",
    sha256: "b1cd031cb2b68e6b2f49665e8927b1c35764f5739792df52e059531674775f27",
  },
  legacy_owner_audit_immutable_delete: {
    type: "trigger",
    tableName: "legacy_owner_audit",
    sha256: "4c2e1f8906a6e3726dbbb06c3b165fea1fe8489f13a06eb97d45e021b38ab31d",
  },
  legacy_owner_audit_immutable_replace: {
    type: "trigger",
    tableName: "legacy_owner_audit",
    sha256: "da528ec4a6e7f8f756a1f0d47db27478889b3161b3e0bf0738b435c7fbb790dc",
  },
  legacy_owner_audit_immutable_update: {
    type: "trigger",
    tableName: "legacy_owner_audit",
    sha256: "25b386dbeeb77d2f482dec7fb77d3a9168b40581efd1094ecc2e52e81e2b3ef2",
  },
  legacy_owner_audit_request: {
    type: "index",
    tableName: "legacy_owner_audit",
    sha256: "6263c0ed92d0e42069c419503c815f915e4a1764230a8b0d256e557c0d637a4a",
  },
  legacy_owner_insert: {
    type: "trigger",
    tableName: "platform_legacy_owner",
    sha256: "e0c8fcdb292c79683636f648095cb2a49e68146a873fd82e450d7b4960a6c36f",
  },
  legacy_owner_operations: {
    type: "table",
    tableName: "legacy_owner_operations",
    sha256: "902c405f0a3e6e42f210f61d07e66c27aafbc222e30dedfecce433efadd448a8",
  },
  legacy_owner_operations_immutable_delete: {
    type: "trigger",
    tableName: "legacy_owner_operations",
    sha256: "d06513c2175c0d312afa86bac24c4e6fc3bcb8fe0364ff79e00f4b6550a894db",
  },
  legacy_owner_operations_immutable_replace: {
    type: "trigger",
    tableName: "legacy_owner_operations",
    sha256: "bb4f4d613976bd446e846e285a79476f5ccfe5973daa24cfda4832555103766d",
  },
  legacy_owner_operations_immutable_update: {
    type: "trigger",
    tableName: "legacy_owner_operations",
    sha256: "1a173124e4c65253e9c3dbb843e57abcc237abedf1f163777f7d6d02cd7e5335",
  },
  legacy_owner_sessions: {
    type: "table",
    tableName: "legacy_owner_sessions",
    sha256: "e2f3afb7e324093a8d83270581471460e7ddd7771702c5a844c24ddc5865d84d",
  },
  legacy_owner_update: {
    type: "trigger",
    tableName: "platform_legacy_owner",
    sha256: "0bb6cb1f77879e3a782ffd1c292c6d8bf7bdf486e450d0df252838453f4d6227",
  },
  login_attempts: {
    type: "table",
    tableName: "login_attempts",
    sha256: "647e2ebc05e6667d51adad7bf6f4a8e9755c6d7ff1b566462cdfe22c349b0e57",
  },
  material_artifacts_intake: {
    type: "index",
    tableName: "material_intake_artifacts",
    sha256: "cf83fb44c8cc379017190e62ff681477504ac301d83ce798866fe181955a7ea6",
  },
  material_artifacts_retention: {
    type: "index",
    tableName: "material_intake_artifacts",
    sha256: "2f9eba1f7129c531105f8e96691d53e1b3685251da4e49900a4f88299950f44d",
  },
  material_contributors: {
    type: "table",
    tableName: "material_contributors",
    sha256: "93ad46b6db59ad0a8f9ec021737f9d2541d0b7f96093cb4490f3e7dbebeb70a6",
  },
  material_initial_questions: {
    type: "table",
    tableName: "material_initial_questions",
    sha256: "24d1ff0912c34ccc7109933d13185337bce9bd80ea9cb8d09342ab8084ea1822",
  },
  material_intake_artifacts: {
    type: "table",
    tableName: "material_intake_artifacts",
    sha256: "d39ec43c0c5a74d1b3d9d4f386b13e9594b63f1aba4f4fd3272d4a7215f161a7",
  },
  material_intake_operations: {
    type: "table",
    tableName: "material_intake_operations",
    sha256: "d46a9bdcf2fca319f76db50bc1dd877f723c633384e8e4f9ac2b576b36ed7c99",
  },
  material_intakes: {
    type: "table",
    tableName: "material_intakes",
    sha256: "2af0e618fc4fb19474b4b6540324d5b5eb58e64e7b7f1e583f1fe9220a1ff7c4",
  },
  material_intakes_owner: {
    type: "index",
    tableName: "material_intakes",
    sha256: "a7e23dd87dde4568de693f2fa899888a21c37317fd08740082d9383173d1e559",
  },
  material_intakes_retention: {
    type: "index",
    tableName: "material_intakes",
    sha256: "5b0e3b591de2312c09779fb2e6a644df5f98749e649a98daaddfbf77021eeb8b",
  },
  material_legacy_ids: {
    type: "table",
    tableName: "material_legacy_ids",
    sha256: "20b855b0d78457421dc51b561c78e33ffb23f6364f6c8781d4552896764f087a",
  },
  material_lifecycle: {
    type: "table",
    tableName: "material_lifecycle",
    sha256: "cb7f9669096d78139c114a8c2a5aa29b8075fd8f2ca2ffa53511184c8c0dfa27",
  },
  material_lifecycle_operations: {
    type: "table",
    tableName: "material_lifecycle_operations",
    sha256: "ac449965b7fa6fcee8c245d29a545944373e0d681d2b3fc34eb99489c3a03736",
  },
  material_lifecycle_operations_version: {
    type: "index",
    tableName: "material_lifecycle_operations",
    sha256: "a99396350db5962f0001a75e9d6eeea84f72fcecf692fa83809fabb7777ed2dc",
  },
  material_lifecycle_owner_state: {
    type: "index",
    tableName: "material_lifecycle",
    sha256: "6f235895f890deb930a3ca3c66d2b3a0c8370f67f43ac52d65f49717a3b7d6e7",
  },
  material_model_calls: {
    type: "table",
    tableName: "material_model_calls",
    sha256: "ad92080ad420464ef5ea6b5cb5524bed861b7ac3a75661af63f801984d581dd7",
  },
  material_operations_intake: {
    type: "index",
    tableName: "material_intake_operations",
    sha256: "b85c463fc9b0cdb2c20b79b5cc8b3b9b144a5dde1c5a1f2b92c30bc0f7e70ef1",
  },
  material_originals: {
    type: "table",
    tableName: "material_originals",
    sha256: "ec5ac4801b31777ce4457b7165b9e06479e73c52b8bc6c639fb723770069f085",
  },
  material_question_proofs: {
    type: "table",
    tableName: "material_question_proofs",
    sha256: "25081f90ae0998f797c4e23feaf0ca43c592f64cc6c541f5cdcb6f37b4a5e6e0",
  },
  material_receipts_version_scope: {
    type: "index",
    tableName: "material_upload_receipts",
    sha256: "3226c0af7922312e76549e3697c2028fa5b79b0898e6c28db94b93e739683cfe",
  },
  material_task_links: {
    type: "table",
    tableName: "material_task_links",
    sha256: "8ebb257f4fffc01d48a465ca3bbac6f500dce6dd9a3695ec8f39ef69f5d95dda",
  },
  material_upload_eligibility: {
    type: "index",
    tableName: "material_upload_receipts",
    sha256: "83e8d25710737b2c8d7ddf1267cb231f0dd5b8c7637e69224377235e5d49c545",
  },
  material_upload_original: {
    type: "index",
    tableName: "material_upload_receipts",
    sha256: "b70fe4ea38686dd491a0e752da508dcf4a78827fcb578226321a480048274025",
  },
  material_upload_receipts: {
    type: "table",
    tableName: "material_upload_receipts",
    sha256: "ee517f331c477d07f8cd930f90ba32ee42b8b0e63fd4e5b2f7d07f0b1c58b418",
  },
  material_versions: {
    type: "table",
    tableName: "material_versions",
    sha256: "0e22acd4881984b14bd381b26f49636809eb71293172048a5818e66c032da9bd",
  },
  native_owner_insert: {
    type: "trigger",
    tableName: "platform_owner",
    sha256: "e3472c5bcda5174f5dae07181f344011bd1373ac35d01c7c33d5ba3a758662b7",
  },
  native_owner_update: {
    type: "trigger",
    tableName: "platform_owner",
    sha256: "b113dd4ce7780a6ada19092fd09122fc83ab95bdab8fa637687d70ad76c99198",
  },
  owner_rollback_restore_once: {
    type: "index",
    tableName: "legacy_owner_operations",
    sha256: "32a159d5cac8876820579955644d0ef0729c9daffd0b83c3fb396dbe00e98199",
  },
  owner_rollback_revoke_once: {
    type: "index",
    tableName: "legacy_owner_operations",
    sha256: "f413a2a6eddc2a9c124c18cc6cf849e495135e3f21713bb9c3f1e22225777958",
  },
  platform_legacy_owner: {
    type: "table",
    tableName: "platform_legacy_owner",
    sha256: "365a744c2ab34ccd7ad06ace4952b14e90c3f07bd6035a1e451d47600233cb88",
  },
  platform_owner: {
    type: "table",
    tableName: "platform_owner",
    sha256: "5a755eba8ce7a26656d3178e42f725f37c3c0fea6a783f46ea0b8b2e7a161a43",
  },
  practice_archives: {
    type: "table",
    tableName: "practice_archives",
    sha256: "3b7fe74409cb18d01fbcb865fd0cbcbdae58161c04b898e7391792033461fdd4",
  },
  private_learning_history: {
    type: "index",
    tableName: "private_learning_sessions",
    sha256: "f6ffe3b89e0078d1517a85e657f506bf80a9b5c1844bd7ce727f9cfad06d0f29",
  },
  private_learning_mastery: {
    type: "table",
    tableName: "private_learning_mastery",
    sha256: "219dafbb33fcfb0f8c4d6c43bed23f6ab0807be2d2673121c52142663d4827d5",
  },
  private_learning_model_calls: {
    type: "table",
    tableName: "private_learning_model_calls",
    sha256: "585336a727b8d03594aab19ac1b79b3a2cd193f66b7bfefaf307b0571f52a163",
  },
  private_learning_operations: {
    type: "table",
    tableName: "private_learning_operations",
    sha256: "a740e937c8cf59e2b8d44f2743f533b174a56e272b758b49b3c2c392be03ebfa",
  },
  private_learning_operations_immutable_delete: {
    type: "trigger",
    tableName: "private_learning_operations",
    sha256: "bab9c667a2b6ea164a4d668edd9065af33842c430f0289e282b9ebaa5965b6e5",
  },
  private_learning_operations_immutable_replace: {
    type: "trigger",
    tableName: "private_learning_operations",
    sha256: "3708c1fe617edfe6c903530fbb4938e43fa1030df3641df01cf8adef764d9e0e",
  },
  private_learning_operations_immutable_update: {
    type: "trigger",
    tableName: "private_learning_operations",
    sha256: "3e5a208eb82efb078e1472655324f9230d153373b92e4bd772cce5f0e07ab033",
  },
  private_learning_sessions: {
    type: "table",
    tableName: "private_learning_sessions",
    sha256: "9813fc4bbff94dc3dddb862389c4039e79afc84303a2188925fa5fefb2ff80e7",
  },
  recall_followups: {
    type: "table",
    tableName: "recall_followups",
    sha256: "0bc38085f6a1808f75a09890bc7f73a49b58462817335ca37f2dc4dc51c48246",
  },
  release_backup_evidence: {
    type: "table",
    tableName: "release_backup_evidence",
    sha256: "b8243b105b513b334b5cc128d4a1ff444f3e7fc3d308a74665eb5819d31ebf9f",
  },
  release_backups_immutable_delete: {
    type: "trigger",
    tableName: "release_backup_evidence",
    sha256: "a60ea3fcbb1db44d3428906f09b91683c0418ab2a9d607be848a08cd84d17390",
  },
  release_backups_immutable_replace: {
    type: "trigger",
    tableName: "release_backup_evidence",
    sha256: "6b7904da8b22e18d31755b1af5c7896104f10e13b98a1bdae5f4becd9515df87",
  },
  release_backups_immutable_update: {
    type: "trigger",
    tableName: "release_backup_evidence",
    sha256: "d564be9f60265657723b97bbb88a69fb7b9c6f8c33cfcc340c255d2a780d8952",
  },
  release_maintenance: {
    type: "table",
    tableName: "release_maintenance",
    sha256: "ec56c155c00bacb1569930ad2e43d1e5dfc8bc67f640bef96f4c185c6855247e",
  },
  release_maintenance_operations: {
    type: "table",
    tableName: "release_maintenance_operations",
    sha256: "200882984ab7e4876111582886af3d6fda16b7dee5f32bd39121d2297a24a2ad",
  },
  release_open_retired_binding: {
    type: "trigger",
    tableName: "release_maintenance",
    sha256: "2bbb3295d26d5a77f5dd7b102bf082062dfb8a44a687da2f72bbef95611afb1d",
  },
  release_operations_immutable_delete: {
    type: "trigger",
    tableName: "release_maintenance_operations",
    sha256: "7d8b3fbdedfc1f9b7176ed5345846f4762c069f255d2fb112f941e74103001a3",
  },
  release_operations_immutable_replace: {
    type: "trigger",
    tableName: "release_maintenance_operations",
    sha256: "dbeed0f0c07a123955cec9c4854b887bd9eeb02348dcb5589fdd4e0ba644d474",
  },
  release_operations_immutable_update: {
    type: "trigger",
    tableName: "release_maintenance_operations",
    sha256: "559bc16a082ea2919d0b3b05b690f035013a0f05d5986d1b9e24dc67a5b13ec8",
  },
  retired_owner_enrollment_insert: {
    type: "trigger",
    tableName: "legacy_owner_sessions",
    sha256: "231469c391f0c77f752294ef5526035735e8b37e6b10111ad8d0da9ed4aeed97",
  },
  retired_owner_enrollment_update: {
    type: "trigger",
    tableName: "legacy_owner_sessions",
    sha256: "e83748b86cacb37c9a9e47a241eb299f5c8c630f6287a6bfd76160559f270acf",
  },
  study_writer_lease: {
    type: "table",
    tableName: "study_writer_lease",
    sha256: "8cf9e6f03b0cbc366d5b8c77e556d8576617f28bdaba0984a5fa9783eb8fca38",
  },
  task_cache: {
    type: "table",
    tableName: "task_cache",
    sha256: "2cc5874db086083b806a196dc894bdf3a7e31e470e19a795e6b8145a854f5249",
  },
  task_checks: {
    type: "table",
    tableName: "task_checks",
    sha256: "c5cd98065c76a069abecf77852dba6de511000eb47937fc9ce4ada6fe4def93e",
  },
  task_operations: {
    type: "table",
    tableName: "task_operations",
    sha256: "55980c0baf6a832fb53e9861ad4dc34a87743ba17420e3cfaf6aee2e26c12c0d",
  },
  task_operations_active: {
    type: "index",
    tableName: "task_operations",
    sha256: "8fb577a89262516c32de35d4b483d8971720712f83c05d39528f6c77fd846ea0",
  },
  task_operations_entity: {
    type: "index",
    tableName: "task_operations",
    sha256: "6e929942e5aed70611319b097bbd22ffbfa596b94bf36a7d6d0ee29f42d7d2a3",
  },
  task_operations_queue: {
    type: "index",
    tableName: "task_operations",
    sha256: "163941d1cebaa52b79bab46d1b1138e36963d461373365a9be02961ebc09114d",
  },
  task_sync_state: {
    type: "table",
    tableName: "task_sync_state",
    sha256: "1505568ae7c2a7601116017eb221fb3b673e9e28722d6fb10d7a3856945e5adc",
  },
  task_versions: {
    type: "table",
    tableName: "task_versions",
    sha256: "dccef50b1913a2dad9d0e71e623e2bd0d5cc54112ae4fbc77aa790bab5fa3ac5",
  },
  user_files: {
    type: "table",
    tableName: "user_files",
    sha256: "7f384556135ae5047d87f3ef24d27c424823ac89ddb39c4e901863a6f37ccd5f",
  },
  user_workbench_snapshots: {
    type: "table",
    tableName: "user_workbench_snapshots",
    sha256: "f077f965b64f521e2615cd339502526b87c4c7bcc9a3885e4e8546a1aa67473b",
  },
  workbench_snapshot: {
    type: "table",
    tableName: "workbench_snapshot",
    sha256: "89a730c3802b211e03b93c60c5b9f3e634829867c4068a9b7142da715ce491c5",
  },
};

const optionalCourseColumns: Record<string, readonly string[]> = {
  private_course_preferences: ["owner_id", "course_id", "revision", "payload"],
  private_course_preference_receipts: [
    "owner_id",
    "operation_id",
    "course_id",
    "request_hash",
    "result_payload",
  ],
};
const optionalCourseSchema: Record<
  string,
  { type: string; tableName: string; sha256: string }
> = {
  private_course_preferences: {
    type: "table",
    tableName: "private_course_preferences",
    sha256: "d4394313f8634076e7317fa3cf5fe3bdff9dcf9876956d0b63d5cab582ea250b",
  },
  private_course_preference_receipts: {
    type: "table",
    tableName: "private_course_preference_receipts",
    sha256: "2818e374925a2e12be66ac2acb8205b6b4fa6174ba2774add2c7da961b7e6267",
  },
};
function checkOptionalCoursePreferenceRows(snapshot: D1ApplicationSnapshot) {
  const rows = (name: string) =>
    snapshot.tables.find((table) => table.name === name)?.rows ?? [];
  const users = rows("auth_users"),
    courses = rows("course_catalog"),
    scopes = rows("workbench_snapshot");
  for (const row of [
    ...rows("private_course_preferences"),
    ...rows("private_course_preference_receipts"),
  ]) {
    if (
      !uuid.safeParse(row.owner_id).success ||
      !uuid.safeParse(row.course_id).success ||
      !users.some((user) => user.id === row.owner_id) ||
      !courses.some((course) => course.course_id === row.course_id)
    )
      fail();
    const scope = scopes.find(
      (entry) => entry.id === `private-course:${row.course_id}`,
    );
    if (!scope) fail();
    try {
      const value = privateCourseScopeSchema.parse(json(scope.payload));
      const catalog = courses.find(
        (course) => course.course_id === row.course_id,
      );
      if (
        value.ownerId !== row.owner_id ||
        value.courseId !== row.course_id ||
        !catalog ||
        !isPrivateCourseCatalog(validateCourseIdentity(json(catalog.payload)))
      )
        fail();
      if (Object.hasOwn(row, "result_payload")) {
        if (
          !uuid.safeParse(row.operation_id).success ||
          !sha256.safeParse(row.request_hash).success
        )
          fail();
        parseCoursePreference(
          string(row.result_payload),
          string(row.course_id),
        );
      } else {
        parseCoursePreference(
          string(row.payload),
          string(row.course_id),
          string(row.revision),
        );
      }
    } catch {
      fail();
    }
  }
}
const manualUnlinkColumns = [
  "owner_id",
  "task_id",
  "material_version_id",
  "state",
  "updated_at",
  "operation_id",
];
const manualUnlinkSchema = {
  type: "table",
  tableName: "task_manual_material_unlinks",
  sha256: "1525db01c1a931afdfdc170aee1998b16c2a1b653044275c061235dd480b176f",
};
const journalColumns = [
  "migration_id",
  "sql_hash",
  "approval_hash",
  "operation_hash",
  "before_schema_hash",
  "after_schema_hash",
  "closed_revision",
  "receipt",
];
// Exact reviewed optional index: backups remain strict for every other schema
// change while supporting both sides of this additive migration.
const optionalLifecycleIndexSchema: Record<
  string,
  { type: string; tableName: string; sha256: string }
> = {
  material_lifecycle_trash_cursor: {
    type: "index",
    tableName: "material_lifecycle",
    sha256: "b972a18da4f8bcfb5a04c9c1a3a170504a31cd3684610b4f21026c1fdd45186c",
  },
  private_learning_ops_owner_session_route: {
    type: "index",
    tableName: "private_learning_operations",
    sha256: "8716fa50f5f478c1eff08d5bcf03b027f9ca4132531a460d6cfe8bd3bac3e876",
  },
};
const optionalJournalSchema: Record<
  string,
  { type: string; tableName: string; sha256: string }
> = {
  workbench_migration_journal: {
    type: "table",
    tableName: "workbench_migration_journal",
    sha256: "6bc2df39f8c6d405d9b594f26fc680cf5f27adcac77afd20c99b5b5e145ea133",
  },
  workbench_migration_journal_update_immutable: {
    type: "trigger",
    tableName: "workbench_migration_journal",
    sha256: "294b6c840d7a7849a83890c11872df9a96f0ddd64304e21091fa8ab847f43712",
  },
  workbench_migration_journal_delete_immutable: {
    type: "trigger",
    tableName: "workbench_migration_journal",
    sha256: "d2a26e9ead40805395e79a5cd741dbcf6a32765ddc2b1a93557a4b2b758c5e79",
  },
  workbench_migration_journal_insert_immutable: {
    type: "trigger",
    tableName: "workbench_migration_journal",
    sha256: "10b77b23a313dd67d15f47e37baf198dbffee284839cedd27c37a9bf2d0181b1",
  },
};

const legacyTableNames = [
  "account_task_content",
  "auth_form_tokens",
  "auth_password_reset_tokens",
  "auth_rate_limits",
  "auth_revoked_legacy",
  "auth_sessions",
  "auth_users",
  "cloud_reviews",
  "cloud_sessions",
  "cloud_sync",
  "login_attempts",
  "practice_archives",
  "recall_followups",
  "study_writer_lease",
  "task_cache",
  "task_checks",
  "task_operations",
  "task_sync_state",
  "task_versions",
  "user_files",
  "user_workbench_snapshots",
  "workbench_snapshot",
];
const legacySchemaNames = [
  "account_task_content",
  "auth_form_tokens",
  "auth_password_reset_tokens",
  "auth_password_reset_tokens_user",
  "auth_rate_limits",
  "auth_revoked_legacy",
  "auth_sessions",
  "auth_sessions_user",
  "auth_users",
  "cloud_reviews",
  "cloud_sessions",
  "cloud_sessions_history",
  "cloud_sessions_owner",
  "cloud_sync",
  "login_attempts",
  "practice_archives",
  "recall_followups",
  "study_writer_lease",
  "task_cache",
  "task_checks",
  "task_operations",
  "task_operations_active",
  "task_operations_entity",
  "task_operations_queue",
  "task_sync_state",
  "task_versions",
  "user_files",
  "user_workbench_snapshots",
  "workbench_snapshot",
];

// Successor profiles extend the frozen profile; old maps remain unchanged.
const dailyColumns: typeof frozenColumns = {
  ...frozenColumns,
  ai_daily_usage: [
    "attempt_id",
    "day",
    "principal_key",
    "purpose",
    "request_hash",
    "questions",
    "reserved_cost_micros",
    "charged_cost_micros",
    "state",
    "budget_binding",
    "reserved_at",
    "sent_at",
    "settled_at",
    "result_hash",
  ],
};
const dailySchema: typeof frozenSchema = {
  ...frozenSchema,
  ai_daily_usage: {
    type: "table",
    tableName: "ai_daily_usage",
    sha256: "20c3437d72ba818c084faf8c265dcdf76398b3ce05df3aadae634549705084c1",
  },
  ai_daily_usage_day_subject: {
    type: "index",
    tableName: "ai_daily_usage",
    sha256: "661a0ee7b2efb345f12e19f01d50f8ee119dd9c008156ebf315accfef2c1b0f3",
  },
};
const personalColumns: typeof frozenColumns = {
  ...dailyColumns,
  material_personal_schema: ["version"],
  material_display_names: [
    "owner_id",
    "version_id",
    "display_name",
    "revision",
    "updated_at",
  ],
  material_name_operations: [
    "owner_id",
    "operation_id",
    "request_hash",
    "receipt",
  ],
};
const personalSchema: typeof frozenSchema = {
  ...dailySchema,
  material_versions: {
    type: "table",
    tableName: "material_versions",
    sha256: "09a7f92275250d72d5b5388d2fa94a63345510446e267c8d426028f11cdc2194",
  },
  material_personal_schema: {
    type: "table",
    tableName: "material_personal_schema",
    sha256: "154504bc00f57efbd4bef4d48b2b855c467f83ec770c05fcedeee8b1dbe8f8a5",
  },
  material_display_names: {
    type: "table",
    tableName: "material_display_names",
    sha256: "931a8be90a9c075bb7870a357455150372280e7a7d860137f892f26c41fcb1f2",
  },
  material_name_operations: {
    type: "table",
    tableName: "material_name_operations",
    sha256: "be50a8c99a81cf4dd3ef3c3edc754082c13d141ce26b7c1e34178c7f436a320b",
  },
};

// The migration is an explicit successor, not an expansion of older profiles.
const reviewColumns: typeof frozenColumns = {
  ...personalColumns,
  private_learning_review_preferences: [
    "owner_id",
    "revision",
    "max_items",
    "max_minutes",
    "updated_at",
  ],
  private_learning_review_preference_ops: [
    "owner_id",
    "operation_id",
    "request_hash",
    "receipt",
  ],
};
const reviewSchema: typeof frozenSchema = {
  ...personalSchema,
  private_learning_review_preferences: {
    type: "table",
    tableName: "private_learning_review_preferences",
    sha256: "370ec541cd5cbbd3889d3b6e27f02b538b82e0fe160daad3dbf539ef50e15d2f",
  },
  private_learning_review_preference_ops: {
    type: "table",
    tableName: "private_learning_review_preference_ops",
    sha256: "c2caa4bed25c5b9d42b393c2164d10e9f317680b69f8612636f704a30512228f",
  },
  private_learning_review_preference_ops_no_delete: {
    type: "trigger",
    tableName: "private_learning_review_preference_ops",
    sha256: "c08b84078f161aa14d6acaf13927422ca458153887a9c9ea7247245346350806",
  },
  private_learning_review_preference_ops_no_replace: {
    type: "trigger",
    tableName: "private_learning_review_preference_ops",
    sha256: "43b3e88c5b0b5dab3ac1af38cf8fa2f1cc62bdc4fcc03b160c63c7d5626e76ac",
  },
  private_learning_review_preference_ops_no_update: {
    type: "trigger",
    tableName: "private_learning_review_preference_ops",
    sha256: "908626848dd4e31a6021cdaf7af9824581c77934fcd645c2fb9412ef81dea0e4",
  },
};

// Keep earlier profiles frozen: this profile accepts exactly the 0015 schema.
const taskMaterialColumns: typeof frozenColumns = {
  ...reviewColumns,
  task_manual_material_links: [
    "owner_id",
    "task_id",
    "material_version_id",
    "created_at",
  ],
};
const taskMaterialSchema: typeof frozenSchema = {
  ...reviewSchema,
  task_manual_material_links: {
    type: "table",
    tableName: "task_manual_material_links",
    sha256: "6f0895379942e4b6ddddb775ad18d24e5b9e8de0b9a46f09902c997ce8e44e11",
  },
};

// Separate, exact 0016 capture profile. It does not authorize a restore or
// make the old snapshot an identity authority.
const emailColumns: typeof frozenColumns = {
  ...taskMaterialColumns,
  verified_account_emails: ["user_id", "email", "revision", "verified_at"],
  registration_email_invites: [
    "id",
    "token_hash",
    "email",
    "created_by",
    "created_at",
    "expires_at",
    "revoked_at",
    "revocation_id",
    "claimed_by",
    "claimed_at",
    "verified_at",
  ],
  registration_email_invite_events: [
    "id",
    "invite_id",
    "actor_id",
    "action",
    "created_at",
  ],
  email_verification_challenges: [
    "id",
    "user_id",
    "purpose",
    "email",
    "email_revision",
    "previous_revision",
    "session_hash",
    "password_snapshot",
    "code_digest",
    "created_at",
    "expires_at",
    "attempts",
  ],
};
const emailSchema: typeof frozenSchema = {
  ...taskMaterialSchema,
  verified_account_emails: {
    type: "table",
    tableName: "verified_account_emails",
    sha256: "f6c617641a41b949dfbc7816f19568375ddd232f16a63c029d10de3d5b2bb9a0",
  },
  registration_email_invites: {
    type: "table",
    tableName: "registration_email_invites",
    sha256: "fd6f6bd5a615fc4bbd47e6cfd9f045563d59585c5dbfaa2a5930eedff833ce1c",
  },
  registration_email_invite_events: {
    type: "table",
    tableName: "registration_email_invite_events",
    sha256: "c4fed26d22150fc95f88e83f44bb6f63227ef2d2e653149454c3319e9599bc15",
  },
  email_verification_challenges: {
    type: "table",
    tableName: "email_verification_challenges",
    sha256: "7090829b0666829e0aa07b2a042e15005bad85de4527808d52774c5f1ac0d2dc",
  },
  registration_invite_events_immutable_delete: {
    type: "trigger",
    tableName: "registration_email_invite_events",
    sha256: "735b059b2b1dd0f194041049ebe60cd5e8c64d06b15eb459cb54bda8b8c88863",
  },
  registration_invite_events_immutable_update: {
    type: "trigger",
    tableName: "registration_email_invite_events",
    sha256: "bc8131fbd548885fc50270f54d2bee5542e843de7198d4313fa54397cb24a149",
  },
  email_codes_password_changed: {
    type: "trigger",
    tableName: "auth_users",
    sha256: "928265b4632b02d545f0bbb0dbc278dc69e625422e6a5591287a2a3ded338b51",
  },
  email_codes_grant_delete: {
    type: "trigger",
    tableName: "account_capability_grants",
    sha256: "2565529a26e4c02b8f77f7477b82e342fa222eac2f880d42d1e2d8c9ed856f28",
  },
  email_codes_grant_insert: {
    type: "trigger",
    tableName: "account_capability_grants",
    sha256: "e24394affaac3e4fadf274939293c7a2ba28c090611e051db86e7b6d5ad062c6",
  },
  email_codes_grant_update: {
    type: "trigger",
    tableName: "account_capability_grants",
    sha256: "f92f576d8d28ce75860987260099fc2ce7df265c94ca02e294a83fa2a5acef2f",
  },
  email_codes_legacy_delete: {
    type: "trigger",
    tableName: "account_legacy_owner_map",
    sha256: "d7f0f408e0bf0e77327777bcd550af3c73ebac75665ed9463bf58bd26fa358a0",
  },
  email_codes_legacy_insert: {
    type: "trigger",
    tableName: "account_legacy_owner_map",
    sha256: "37747f59ae110d36b01445f43383e845a6c608da3ba62aaec79b1ffcb10b46b8",
  },
  email_codes_legacy_update: {
    type: "trigger",
    tableName: "account_legacy_owner_map",
    sha256: "e5c4b3c5c6a726ad41d9302ed33159e18f13dc4fa17b59d040f8067828f79e6d",
  },
  email_codes_owner_delete: {
    type: "trigger",
    tableName: "platform_owner",
    sha256: "436f1bc382d1a3640077eba835e7dc902dacc8f3861ac034f5d4895cc5fd7a34",
  },
  email_codes_owner_insert: {
    type: "trigger",
    tableName: "platform_owner",
    sha256: "b376256fd331ca808a5584d61f7d82579ff1b37a73eb14f7dc6441f22af4ee74",
  },
  email_codes_owner_update: {
    type: "trigger",
    tableName: "platform_owner",
    sha256: "c4c7b57a83db3dc7a06abbb08c3a30202b0d98facff07ab7f6807f632e3b25bc",
  },
};

// Fixed successor; previous profiles stay immutable.
const inviteColumns: typeof frozenColumns = {
  ...emailColumns,
  registration_email_invites: [
    ...emailColumns.registration_email_invites,
    "verification_challenge_id",
    "verification_code_digest",
    "verification_issued_at",
    "verification_expires_at",
    "verification_attempts",
    "verification_proof_digest",
    "verification_proof_expires_at",
  ],
};
const inviteSchema: typeof frozenSchema = {
  ...emailSchema,
  registration_email_invites: {
    type: "table",
    tableName: "registration_email_invites",
    sha256: "566d7b445dfeda022d17397fe9408677ae61aedb2479e50fc63c3251a7988072",
  },
};
const tutorialColumns: typeof frozenColumns = {
  ...inviteColumns,
  private_learning_tutorial_completion: [
    "owner_id",
    "session_id",
    "completed_at",
  ],
};
const tutorialSchema: typeof frozenSchema = {
  ...inviteSchema,
  private_learning_tutorial_completion: {
    type: "table",
    tableName: "private_learning_tutorial_completion",
    sha256: "3d09edd7ae01ba8e619fffc8e95dc7b0ebfe3891c691552e1f33b9a3b069e6a2",
  },
};
const registrationColumns: typeof frozenColumns = {
  ...tutorialColumns,
  registration_email_challenges: [
    "id",
    "email",
    "challenge_id",
    "code_digest",
    "issued_at",
    "expires_at",
    "attempts",
    "claimed_user",
    "proof_digest",
    "proof_expires_at",
  ],
};
const registrationSchema: typeof frozenSchema = {
  ...tutorialSchema,
  registration_email_challenges: {
    type: "table",
    tableName: "registration_email_challenges",
    sha256: "4696360ed0912aee92a6f1968c8fd07cb89efd2ce26a52f25271f3d5ce2a9db2",
  },
};
function checkRegistrationRows(snapshot: D1ApplicationSnapshot) {
  const rows = snapshot.tables.find(
    (table) => table.name === "registration_email_challenges",
  )!.rows;
  const emails = new Set<string>();
  for (const row of rows) {
    const email = typeof row.email === "string" ? row.email.toLowerCase() : "";
    if (
      !uuid.safeParse(row.id).success ||
      !uuid.safeParse(row.challenge_id).success ||
      !sha256.safeParse(row.code_digest).success ||
      !/^[^\s@]+@nottingham\.edu\.cn$/.test(email) ||
      emails.has(email) ||
      !Number.isSafeInteger(row.issued_at) ||
      !Number.isSafeInteger(row.expires_at) ||
      Number(row.expires_at) <= Number(row.issued_at) ||
      Number(row.expires_at) > Number(row.issued_at) + 600000 ||
      !Number.isInteger(row.attempts) ||
      Number(row.attempts) < 0 ||
      Number(row.attempts) > 5 ||
      row.claimed_user !== null ||
      (row.proof_digest === null
        ? row.proof_expires_at !== null
        : !sha256.safeParse(row.proof_digest).success ||
          !Number.isSafeInteger(row.proof_expires_at))
    )
      fail();
    emails.add(email);
  }
}
const scopedEmailColumns: typeof frozenColumns = {
  ...registrationColumns,
  trusted_shared_email_accounts: ["user_id", "slot"],
};
const scopedEmailSchema: typeof frozenSchema = {
  ...registrationSchema,
  trusted_shared_email_accounts: {
    type: "table",
    tableName: "trusted_shared_email_accounts",
    sha256: "a274c59cf65731c71d34ab7f16e5407d3ac3a6ca3aab9e09752c7b2913e3dd27",
  },
  verified_account_emails: {
    type: "table",
    tableName: "verified_account_emails",
    sha256: "ec307f76bfbf4b385beddf78c2177928e55aa3e0e7ab9e52b7ab8832888292d0",
  },
  verified_email_unique_other: {
    type: "index",
    tableName: "verified_account_emails",
    sha256: "8328155e5871f0e80b26c2c335345c976108e9e93a2ed17beabdde3abf316a11",
  },
  verified_email_shared_insert: {
    type: "trigger",
    tableName: "verified_account_emails",
    sha256: "08aa050ff94251ce745ec8e235591a475f012a8489e01b1e2557493506902d53",
  },
  verified_email_shared_update: {
    type: "trigger",
    tableName: "verified_account_emails",
    sha256: "ef262c38799c5260307055091d541268ea03284c5d40bf6e59a927f6d765dfac",
  },
  trusted_shared_email_no_insert: {
    type: "trigger",
    tableName: "trusted_shared_email_accounts",
    sha256: "6aff4c32e2d1f7058487987eb46faf5f32a8d3ec1f55b0f5939ebfa64bea3c1b",
  },
  trusted_shared_email_no_update: {
    type: "trigger",
    tableName: "trusted_shared_email_accounts",
    sha256: "d42473192d2043484ae8415d32750b332f74dd2a23f479392a02b5a1e2efc6ff",
  },
};
// These exact draft definitions are additive to the selected frozen profile.
// The final numbered migration and intervening release profile are owned by
// the integrator; this extension never silently accepts unknown schema objects.
const archivedOcrColumns: typeof frozenColumns = {
  material_ocr_revisions: [
    "revision_id",
    "owner_id",
    "version_id",
    "receipt_id",
    "intake_id",
    "original_id",
    "original_sha256",
    "operation_id",
    "source_hash",
    "state",
    "row_revision",
    "payload",
  ],
  material_ocr_artifacts: [
    "revision_id",
    "owner_id",
    "page",
    "sha256",
    "byte_length",
    "media_type",
    "private_ref",
    "state",
    "created_at",
  ],
};
const archivedOcrSchema: typeof frozenSchema = {
  material_ocr_revisions: {
    type: "table",
    tableName: "material_ocr_revisions",
    sha256: "e9d1cb273cf339b3a1487514981f9b12377114125b8160f41fbf679bc3a7a4a7",
  },
  material_ocr_revisions_source: {
    type: "index",
    tableName: "material_ocr_revisions",
    sha256: "cc45caf6584290ca1ff22bf1b0f5f254b7dc57cb04d47e6a84ed28956b2c5a71",
  },
  material_ocr_revisions_source_once: {
    type: "index",
    tableName: "material_ocr_revisions",
    sha256: "f20217dfb359ac5b7bc9601f3f37adeaeaba4ddb2d485be98484bfc95f5ae3aa",
  },
  material_ocr_artifacts: {
    type: "table",
    tableName: "material_ocr_artifacts",
    sha256: "3f6097f35c794ae905297c5bc3b93ed2eb35a3aa65e521fbc5053382b383bdc8",
  },
  material_ocr_artifacts_owner_day: {
    type: "index",
    tableName: "material_ocr_artifacts",
    sha256: "0b7b16e5e5ed6cdf977265698341ac00408bacd33c369452bae566b72cfbd82d",
  },
};

const largeUploadColumns: typeof frozenColumns = {
  material_large_upload_operations: [
    "owner_id",
    "operation_id",
    "request_hash",
    "revision",
    "state",
    "payload",
  ],
};
const largeUploadSchema: typeof frozenSchema = {
  material_large_upload_operations: {
    type: "table",
    tableName: "material_large_upload_operations",
    sha256: "35bdcd0082eaa7bdda08b4b1dfb180cddb8b734a876fb70cf744713196e584e2",
  },
};

function checkLargeUploadRows(
  snapshot: D1ApplicationSnapshot,
  mirroredUploads: boolean,
  restartIncompleteUploads: boolean,
) {
  const rows =
    snapshot.tables.find(
      (table) => table.name === "material_large_upload_operations",
    )?.rows ?? fail();
  const intakes =
    snapshot.tables.find((table) => table.name === "material_intakes")?.rows ??
    fail();
  for (const row of rows) {
    let state: ReturnType<typeof validateLargeUploadState>;
    try {
      state = validateLargeUploadState(json(row.payload));
    } catch {
      return fail();
    }
    match(
      [
        state.ownerId,
        state.operationId,
        state.requestHash,
        state.revision,
        state.state,
      ],
      [
        row.owner_id,
        row.operation_id,
        row.request_hash,
        row.revision,
        row.state,
      ],
    );
    // A completed staging object is readable and is explicitly included in the
    // protected object graph. Unfinished multipart parts are not readable.
    if (!/\.(?:pdf|docx|pptx|png|jpe?g)$/i.test(state.filename)) fail();
    if (state.state === "complete") continue;
    if (restartIncompleteUploads && canRestartRestoredLargeUpload(state))
      continue;
    if (
      mirroredUploads &&
      ["starting", "uploading", "writing", "completing", "verifying"].includes(
        state.state,
      )
    )
      continue;
    if (mirroredUploads && state.state === "unknown" && state.pending) continue;
    if (state.state !== "published") fail();
    const intake = intakes.find(
      (item) =>
        item.intake_id === state.publishedIntakeId &&
        item.owner_id === state.ownerId,
    );
    if (!intake) fail();
    const payload = json(intake!.payload),
      original = object(payload.original);
    match(
      [
        payload.ownerId,
        payload.byteLength,
        original.ownerId,
        original.serverSha256,
      ],
      [state.ownerId, state.byteLength, state.ownerId, state.originalSha256],
    );
  }
}

async function checkArchivedOcrRows(snapshot: D1ApplicationSnapshot) {
  const rows = (name: string) =>
    snapshot.tables.find((table) => table.name === name)?.rows ?? fail();
  const revisions = rows("material_ocr_revisions"),
    artifacts = rows("material_ocr_artifacts");
  const byRevision = new Map<
    string,
    ReturnType<typeof validateStoredOcrRevision>
  >();
  for (const row of revisions) {
    let revision: ReturnType<typeof validateStoredOcrRevision>;
    try {
      revision = validateStoredOcrRevision(json(row.payload));
    } catch {
      return fail();
    }
    match(
      [
        revision.revisionId,
        revision.ownerId,
        revision.versionId,
        revision.receiptId,
        revision.intakeId,
        revision.originalId,
        revision.originalSha256,
        revision.operationId,
        revision.sourceHash,
        revision.state,
        revision.rowRevision,
      ],
      [
        row.revision_id,
        row.owner_id,
        row.version_id,
        row.receipt_id,
        row.intake_id,
        row.original_id,
        row.original_sha256,
        row.operation_id,
        row.source_hash,
        row.state,
        row.row_revision,
      ],
    );
    if (
      byRevision.has(revision.revisionId) ||
      (revision.state === "running") !== (revision.workDeadline !== null)
    )
      fail();
    byRevision.set(revision.revisionId, revision);
    const intake = rows("material_intakes").find(
      (item) =>
        item.intake_id === revision.intakeId &&
        item.owner_id === revision.ownerId,
    );
    const original = rows("material_originals").find(
      (item) =>
        item.original_id === revision.originalId &&
        item.owner_id === revision.ownerId &&
        item.intake_id === revision.intakeId,
    );
    const receipt = rows("material_upload_receipts").find(
      (item) =>
        item.receipt_id === revision.receiptId &&
        item.owner_id === revision.ownerId &&
        item.version_id === revision.versionId &&
        item.intake_id === revision.intakeId &&
        item.original_id === revision.originalId,
    );
    const version = rows("material_versions").find(
      (item) => item.version_id === revision.versionId,
    );
    if (
      !intake ||
      !original ||
      !receipt ||
      !version ||
      intake.state !== "committed" ||
      receipt.committed_at === null
    )
      fail();
    const intakeData = json(intake.payload),
      originalData = object(json(original.payload).original),
      receiptData = json(receipt.payload),
      versionData = object(json(version.payload).version);
    const status = object(intakeData.status),
      statusReceipt = object(status.receipt),
      intakeOriginal = object(intakeData.original);
    if (
      !Array.isArray(intakeData.pages) ||
      intakeData.pages.length !== revision.pageCount ||
      intakeData.pages.some((item, index) => {
        const page = object(item);
        return (
          page.page !== index + 1 ||
          typeof page.text !== "string" ||
          Boolean(page.text.trim()) ||
          (page.unit !== undefined && page.unit !== "page")
        );
      }) ||
      (await requestHash(intakeData.pages)) !== revision.sourceHash ||
      intakeOriginal.ownerId !== revision.ownerId ||
      intakeOriginal.originalId !== revision.originalId ||
      intakeOriginal.serverSha256 !== revision.originalSha256 ||
      intakeOriginal.privateStorageKey !== originalData.privateStorageKey ||
      statusReceipt.receiptId !== revision.receiptId ||
      statusReceipt.intakeId !== revision.intakeId ||
      statusReceipt.accountId !== revision.ownerId ||
      statusReceipt.originalId !== revision.originalId ||
      statusReceipt.materialVersionId !== revision.versionId ||
      statusReceipt.serverSha256 !== revision.originalSha256 ||
      statusReceipt.byteLength !== revision.originalByteLength ||
      statusReceipt.committedAt !== receipt.committed_at ||
      receiptData.committedAt !== receipt.committed_at ||
      receiptData.revokedAt !== receipt.revoked_at ||
      receiptData.receiptId !== revision.receiptId ||
      receiptData.intakeId !== revision.intakeId ||
      receiptData.accountId !== revision.ownerId ||
      receiptData.originalId !== revision.originalId ||
      receiptData.materialVersionId !== revision.versionId ||
      originalData.serverSha256 !== revision.originalSha256 ||
      receiptData.serverSha256 !== revision.originalSha256 ||
      version.server_hash !== revision.originalSha256 ||
      receiptData.byteLength !== revision.originalByteLength ||
      versionData.byteLength !== revision.originalByteLength ||
      versionData.pageCount !== revision.pageCount ||
      versionData.mediaType !== "application/pdf"
    )
      fail();
    const state = revision.checkpoint as
      (OcrVisualCheckpoint & { result?: unknown }) | null;
    if (state === null) {
      if (!["preparing", "failed"].includes(revision.state)) fail();
      continue;
    }
    if (
      !state ||
      !exactKeys(state, [
        "version",
        "pageCount",
        "originalByteLength",
        "images",
        "plan",
        ...(state.result === undefined ? [] : ["result"]),
      ]) ||
      !Array.isArray(state.images) ||
      state.images.some(
        (image) =>
          !exactKeys(object(image), [
            "page",
            "sha256",
            "byteLength",
            "mediaType",
            "privateRef",
          ]),
      )
    )
      fail();
    if (!(await verifyOcrVisualCheckpoint(revision, state))) fail();
    if (
      state.plan &&
      (!exactKeys(state.plan, [
        "version",
        "ownerId",
        "intakeId",
        "parentOperationId",
        "workingRevision",
        "originalSha256",
        "originalByteLength",
        "sourceHash",
        "manifestHash",
        "batches",
      ]) ||
        state.plan.batches.some(
          (batch) =>
            !exactKeys(batch, [
              "operationId",
              "images",
              "state",
              ...(batch.retry === undefined ? [] : ["retry"]),
              ...(batch.outputHash === undefined ? [] : ["outputHash"]),
            ]),
        ))
    )
      fail();
    if (!state.plan && !["preparing", "failed"].includes(revision.state))
      fail();
    if (state.plan && revision.state === "preparing") fail();
    if (
      revision.state === "queued" &&
      state.plan?.batches.some(
        (batch) => batch.state === "unknown" || batch.state === "not_sent",
      )
    )
      fail();
    if (
      revision.state === "unknown" &&
      !state.plan?.batches.some((batch) => batch.state === "unknown")
    )
      fail();
    if (revision.state === "complete") {
      const result = ocrResultSchema.safeParse(state.result);
      if (
        !state.plan ||
        state.plan.batches.some((batch) => batch.state !== "complete") ||
        !result.success ||
        result.data.pages.length !== revision.pageCount ||
        result.data.pages.some((page, index) => page.page !== index + 1) ||
        !result.data.pages.some((page) => page.text.trim()) ||
        result.data.pages.reduce((sum, page) => sum + page.text.length, 0) >
          1_000_000
      )
        fail();
      for (const question of result.data.draft.recallQuestions ?? [])
        for (const evidence of question.sources) {
          const page = result.data.pages[evidence.page - 1];
          if (
            !page ||
            (evidence.unit ?? "page") !== "page" ||
            !evidence.excerpt.trim() ||
            !page.text.includes(evidence.excerpt)
          )
            fail();
        }
    } else if (state.result !== undefined) fail();
    for (const image of state.images) {
      const artifact = artifacts.find(
        (item) =>
          item.revision_id === revision.revisionId && item.page === image.page,
      );
      if (
        !artifact ||
        artifact.owner_id !== revision.ownerId ||
        artifact.state !== "staged" ||
        artifact.sha256 !== image.sha256 ||
        artifact.byte_length !== image.byteLength ||
        artifact.media_type !== image.mediaType ||
        artifact.private_ref !== image.privateRef
      )
        fail();
    }
  }
  for (const artifact of artifacts) {
    const revision = byRevision.get(string(artifact.revision_id));
    if (
      !revision ||
      artifact.owner_id !== revision.ownerId ||
      !Number.isSafeInteger(artifact.page) ||
      Number(artifact.page) < 1 ||
      Number(artifact.page) > revision.pageCount ||
      !["pending", "staged"].includes(string(artifact.state))
    )
      fail();
    const state = revision.checkpoint as OcrVisualCheckpoint | null;
    const item = state?.images.find((image) => image.page === artifact.page);
    if ((artifact.state === "staged") !== Boolean(item)) fail();
    if (
      artifact.private_ref !==
      ocrImageRef(revision, {
        page: Number(artifact.page),
        sha256: string(artifact.sha256),
        byteLength: Number(artifact.byte_length),
        mediaType: artifact.media_type as "image/png" | "image/jpeg",
      })
    )
      fail();
  }
}
const coursePreferenceColumns: typeof frozenColumns = {
  ...scopedEmailColumns,
  private_course_preferences: ["owner_id", "course_id", "revision", "payload"],
  private_course_preference_receipts: [
    "owner_id",
    "operation_id",
    "course_id",
    "request_hash",
    "result_payload",
  ],
};
const coursePreferenceSchema: typeof frozenSchema = {
  ...scopedEmailSchema,
  private_course_preferences: {
    type: "table",
    tableName: "private_course_preferences",
    sha256: "d4394313f8634076e7317fa3cf5fe3bdff9dcf9876956d0b63d5cab582ea250b",
  },
  private_course_preference_receipts: {
    type: "table",
    tableName: "private_course_preference_receipts",
    sha256: "2818e374925a2e12be66ac2acb8205b6b4fa6174ba2774add2c7da961b7e6267",
  },
};
function checkCoursePreferenceRows(snapshot: D1ApplicationSnapshot) {
  const rows = (name: string) =>
    snapshot.tables.find((table) => table.name === name)!.rows;
  const preferences = rows("private_course_preferences"),
    receipts = rows("private_course_preference_receipts");
  const seen = new Set<string>();
  for (const row of [...preferences, ...receipts]) {
    try {
      const owner = uuid.parse(row.owner_id),
        courseId = uuid.parse(row.course_id);
      const scopeRow = rows("workbench_snapshot").find(
        (item) => item.id === `private-course:${courseId}`,
      );
      const catalogRow = rows("course_catalog").find(
        (item) => item.course_id === courseId,
      );
      if (
        !rows("auth_users").some((item) => item.id === owner) ||
        !scopeRow ||
        !catalogRow
      )
        fail();
      const scope = privateCourseScopeSchema.parse(json(scopeRow.payload));
      const catalog = validateCourseIdentity(json(catalogRow.payload));
      if (
        scope.ownerId !== owner ||
        scope.courseId !== courseId ||
        catalog.courseId !== courseId ||
        !isPrivateCourseCatalog(catalog)
      )
        fail();
      if (Object.hasOwn(row, "revision")) {
        const revision = uuid.parse(row.revision);
        parseCoursePreference(String(row.payload), courseId, revision);
        const key = `current:${owner}:${courseId}`;
        if (seen.has(key)) fail();
        seen.add(key);
      } else {
        const operation = uuid.parse(row.operation_id);
        sha256.parse(row.request_hash);
        parseCoursePreference(String(row.result_payload), courseId);
        const key = `receipt:${owner}:${operation}`;
        if (seen.has(key)) fail();
        seen.add(key);
      }
    } catch {
      fail();
    }
  }
}
function checkScopedEmailRows(snapshot: D1ApplicationSnapshot) {
  const rows = (name: string) =>
    snapshot.tables.find((table) => table.name === name)!.rows;
  const shared = rows("trusted_shared_email_accounts");
  if (
    shared.length > 2 ||
    new Set(shared.map((r) => r.user_id)).size !== shared.length ||
    new Set(shared.map((r) => r.slot)).size !== shared.length ||
    shared.some(
      (r) =>
        !["provest", "provestx"].includes(String(r.slot)) ||
        !uuid.safeParse(r.user_id).success ||
        !rows("auth_users").some((u) => u.id === r.user_id),
    )
  )
    fail();
  const seen = new Map<string, unknown[]>();
  for (const row of rows("verified_account_emails")) {
    if (typeof row.email !== "string") fail();
    const email = row.email.toLowerCase(),
      prior = seen.get(email) ?? [];
    prior.push(row.user_id);
    seen.set(email, prior);
  }
  for (const [email, ids] of seen)
    if (
      ids.length > 1 &&
      (email !== "hmyzx13@nottingham.edu.cn" ||
        ids.length !== 2 ||
        ids.some((id) => !shared.some((r) => r.user_id === id)))
    )
      fail();
}
function checkTutorialCompletionRows(snapshot: D1ApplicationSnapshot) {
  const rows = (name: string) =>
    snapshot.tables.find((t) => t.name === name)!.rows;
  const seen = new Set<unknown>();
  for (const row of rows("private_learning_tutorial_completion")) {
    if (
      !uuid.safeParse(row.owner_id).success ||
      !uuid.safeParse(row.session_id).success ||
      !z.string().datetime({ offset: true }).safeParse(row.completed_at)
        .success ||
      seen.has(row.owner_id) ||
      !rows("auth_users").some((owner) => owner.id === row.owner_id) ||
      !rows("private_learning_sessions").some(
        (session) =>
          session.owner_id === row.owner_id &&
          session.session_id === row.session_id,
      )
    )
      fail();
    seen.add(row.owner_id);
  }
}
function checkInviteVerificationRows(snapshot: D1ApplicationSnapshot) {
  const rows = snapshot.tables.find(
    (t) => t.name === "registration_email_invites",
  )!.rows;
  const timestamp = (v: unknown) => Number.isSafeInteger(v) && Number(v) >= 0;
  for (const row of rows) {
    const challenge = row.verification_challenge_id !== null;
    const proof = row.verification_proof_digest !== null;
    if (
      !Number.isInteger(row.verification_attempts) ||
      Number(row.verification_attempts) < 0 ||
      Number(row.verification_attempts) > 5 ||
      (row.verification_issued_at !== null &&
        !timestamp(row.verification_issued_at)) ||
      challenge !== (row.verification_code_digest !== null) ||
      challenge !== (row.verification_expires_at !== null) ||
      proof !== (row.verification_proof_expires_at !== null) ||
      (challenge && proof)
    )
      fail();
    if (
      challenge &&
      (!uuid.safeParse(row.verification_challenge_id).success ||
        !sha256.safeParse(row.verification_code_digest).success ||
        !timestamp(row.verification_issued_at) ||
        !timestamp(row.verification_expires_at) ||
        Number(row.verification_expires_at) <=
          Number(row.verification_issued_at) ||
        Number(row.verification_expires_at) >
          Number(row.verification_issued_at) + 600000 ||
        Number(row.verification_expires_at) > Number(row.expires_at) ||
        row.claimed_by !== null)
    )
      fail();
    if (
      proof &&
      (!sha256.safeParse(row.verification_proof_digest).success ||
        !timestamp(row.verification_issued_at) ||
        !timestamp(row.verification_proof_expires_at) ||
        Number(row.verification_proof_expires_at) <=
          Number(row.verification_issued_at) ||
        Number(row.verification_proof_expires_at) >
          Number(row.verification_issued_at) + 1200000 ||
        Number(row.verification_proof_expires_at) > Number(row.expires_at) ||
        row.claimed_by !== null)
    )
      fail();
  }
}

function checkEmailRows(snapshot: D1ApplicationSnapshot) {
  const rows = (name: string) =>
    snapshot.tables.find((t) => t.name === name)!.rows;
  const users = new Set(rows("auth_users").map((r) => r.id));
  const account = (v: unknown) =>
    uuid.safeParse(v).success && users.has(v as Row[string]);
  const timestamp = (v: unknown) => Number.isSafeInteger(v) && Number(v) >= 0;
  const email = (v: unknown) =>
    typeof v === "string" &&
    v.length > 2 &&
    v.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
  const nullableTime = (v: unknown) => v === null || timestamp(v);
  for (const r of rows("verified_account_emails"))
    if (
      !account(r.user_id) ||
      !email(r.email) ||
      !uuid.safeParse(r.revision).success ||
      !timestamp(r.verified_at)
    )
      fail();
  const invites = rows("registration_email_invites"),
    inviteIds = new Set(invites.map((r) => r.id));
  for (const r of invites)
    if (
      !uuid.safeParse(r.id).success ||
      !sha256.safeParse(r.token_hash).success ||
      !email(r.email) ||
      !account(r.created_by) ||
      !timestamp(r.created_at) ||
      !timestamp(r.expires_at) ||
      Number(r.expires_at) <= Number(r.created_at) ||
      !nullableTime(r.revoked_at) ||
      !nullableTime(r.claimed_at) ||
      !nullableTime(r.verified_at) ||
      (r.revoked_at === null) !== (r.revocation_id === null) ||
      (r.revocation_id !== null && !uuid.safeParse(r.revocation_id).success) ||
      (r.claimed_by === null) !== (r.claimed_at === null) ||
      (r.claimed_by !== null && !account(r.claimed_by)) ||
      (r.verified_at !== null && r.claimed_by === null)
    )
      fail();
  const inviteEvents = rows("registration_email_invite_events");
  for (const r of inviteEvents)
    if (
      !uuid.safeParse(r.id).success ||
      !inviteIds.has(r.invite_id) ||
      (r.actor_id !== null && !account(r.actor_id)) ||
      !["issued", "revoked", "claimed"].includes(String(r.action)) ||
      !timestamp(r.created_at)
    )
      fail();
  for (const invite of invites) {
    const events = inviteEvents.filter(
      (event) => event.invite_id === invite.id,
    );
    const issued = events.filter((event) => event.action === "issued"),
      claimed = events.filter((event) => event.action === "claimed"),
      revoked = events.filter((event) => event.action === "revoked");
    if (
      issued.length !== 1 ||
      issued[0].actor_id !== invite.created_by ||
      claimed.length !== (invite.claimed_by === null ? 0 : 1) ||
      (claimed.length === 1 && claimed[0].actor_id !== invite.claimed_by) ||
      revoked.length !== (invite.revoked_at === null ? 0 : 1)
    )
      fail();
  }
  for (const r of rows("email_verification_challenges")) {
    if (
      !uuid.safeParse(r.id).success ||
      !account(r.user_id) ||
      !email(r.email) ||
      !uuid.safeParse(r.email_revision).success ||
      !sha256.safeParse(r.code_digest).success ||
      !timestamp(r.created_at) ||
      !timestamp(r.expires_at) ||
      Number(r.expires_at) <= Number(r.created_at) ||
      Number(r.expires_at) > Number(r.created_at) + 600000 ||
      !Number.isInteger(r.attempts) ||
      Number(r.attempts) < 0 ||
      Number(r.attempts) > 5
    )
      fail();
    if (r.purpose === "bind-email") {
      if (
        !sha256.safeParse(r.session_hash).success ||
        (r.previous_revision !== null &&
          !uuid.safeParse(r.previous_revision).success)
      )
        fail();
    } else if (r.purpose === "reset-password") {
      if (
        r.session_hash !== null ||
        r.previous_revision !== null ||
        typeof r.password_snapshot !== "string" ||
        !r.password_snapshot
      )
        fail();
    } else fail();
  }
}

function checkTaskMaterialRows(snapshot: D1ApplicationSnapshot) {
  const rows = (name: string) =>
    snapshot.tables.find((t) => t.name === name)!.rows;
  const owners = new Set(rows("auth_users").map((row) => row.id));
  const versions = new Set(
    rows("material_versions").map((row) => row.version_id),
  );
  const receipts = rows("material_upload_receipts");
  for (const row of rows("task_manual_material_links")) {
    if (
      !owners.has(row.owner_id) ||
      !versions.has(row.material_version_id) ||
      !uuid.safeParse(row.owner_id).success ||
      !uuid.safeParse(row.material_version_id).success ||
      !z.string().min(1).max(200).safeParse(row.task_id).success ||
      !z.string().datetime({ offset: true }).safeParse(row.created_at)
        .success ||
      !receipts.some(
        (receipt) =>
          receipt.owner_id === row.owner_id &&
          receipt.version_id === row.material_version_id &&
          receipt.committed_at !== null,
      )
    )
      fail();
  }
  const unlinks = snapshot.tables.find(
    (t) => t.name === "task_manual_material_unlinks",
  )?.rows;
  const unlinkReceipts = rows("workbench_snapshot").filter(
    (row) =>
      typeof row.id === "string" &&
      row.id.startsWith("site-task-material-unlink-op:"),
  );
  if (!unlinks && unlinkReceipts.length) fail();
  for (const row of unlinkReceipts) {
    const receipt = object(json(row.payload));
    const normalizedTaskId = taskKey({
      id: receipt.taskId,
      pageId: receipt.taskId,
    } as Task);
    if (
      !rows("task_manual_material_links").some(
        (link) =>
          link.owner_id === receipt.ownerId &&
          link.task_id === normalizedTaskId &&
          link.material_version_id === receipt.materialVersionId,
      )
    )
      fail();
  }
  const unlinkKeys = new Set<string>();
  for (const unlink of unlinks ?? []) {
    const unlinkKey = canonical([
      unlink.owner_id,
      unlink.task_id,
      unlink.material_version_id,
    ]);
    if (unlinkKeys.has(unlinkKey)) fail();
    unlinkKeys.add(unlinkKey);
    if (
      !uuid.safeParse(unlink.owner_id).success ||
      !uuid.safeParse(unlink.material_version_id).success ||
      !uuid.safeParse(unlink.operation_id).success ||
      !["linked", "unlinked"].includes(String(unlink.state)) ||
      !z.string().datetime({ offset: true }).safeParse(unlink.updated_at)
        .success ||
      !rows("task_manual_material_links").some(
        (link) =>
          link.owner_id === unlink.owner_id &&
          link.task_id === unlink.task_id &&
          link.material_version_id === unlink.material_version_id,
      ) ||
      !(
        unlink.state === "unlinked"
          ? unlinkReceipts
          : rows("workbench_snapshot").filter(
              (row) =>
                typeof row.id === "string" &&
                row.id.startsWith("site-task-material-op:"),
            )
      ).some((row) => {
        const receipt = object(json(row.payload));
        return (
          receipt.ownerId === unlink.owner_id &&
          receipt.operationId === unlink.operation_id &&
          receipt.materialVersionId === unlink.material_version_id &&
          taskKey({ id: receipt.taskId, pageId: receipt.taskId } as Task) ===
            unlink.task_id
        );
      })
    )
      fail();
  }
  for (const row of rows("workbench_snapshot")) {
    if (
      typeof row.id !== "string" ||
      !row.id.startsWith("site-task-material-op:")
    )
      continue;
    const receipt = object(json(row.payload));
    const normalizedTaskId = taskKey({
      id: receipt.taskId,
      pageId: receipt.taskId,
    } as Task);
    if (
      !owners.has(receipt.ownerId as Row[string]) ||
      !rows("task_manual_material_links").some(
        (link) =>
          link.owner_id === receipt.ownerId &&
          link.task_id === normalizedTaskId &&
          link.material_version_id === receipt.materialVersionId,
      )
    )
      fail();
  }
}

function checkReviewRows(snapshot: D1ApplicationSnapshot) {
  const rows = (name: string) =>
    snapshot.tables.find((t) => t.name === name)!.rows;
  const owners = new Set(rows("auth_users").map((r) => r.id));
  const receiptSchema = z
    .object({
      ownerId: uuid,
      operationId: uuid,
      requestHash: sha256,
      preferences: reviewPreferencesSchema.extend({ revision: uuid }),
    })
    .strict();
  const receipts = rows("private_learning_review_preference_ops").map((row) => {
    const receipt = receiptSchema.safeParse(json(row.receipt));
    if (
      !receipt.success ||
      !owners.has(row.owner_id) ||
      receipt.data.ownerId !== row.owner_id ||
      receipt.data.operationId !== row.operation_id ||
      receipt.data.requestHash !== row.request_hash
    )
      fail();
    return receipt.data;
  });
  for (const row of rows("private_learning_review_preferences")) {
    const preferences = reviewPreferencesSchema
      .extend({ revision: uuid })
      .safeParse({
        revision: row.revision,
        maxItems: row.max_items,
        maxMinutes: row.max_minutes,
      });
    if (
      !owners.has(row.owner_id) ||
      !preferences.success ||
      !z.string().datetime({ offset: true }).safeParse(row.updated_at)
        .success ||
      !receipts.some(
        (receipt) =>
          receipt.ownerId === row.owner_id &&
          canonical(receipt.preferences) === canonical(preferences.data),
      )
    )
      fail();
  }
}

function checkPersonalRows(snapshot: D1ApplicationSnapshot) {
  const rows = (name: string) =>
    snapshot.tables.find((t) => t.name === name)!.rows;
  const decoded = rows;
  const marker = decoded("material_personal_schema");
  if (marker.length !== 1 || marker[0].version !== 1) fail();
  const owners = new Set(decoded("auth_users").map((r) => r.id));
  const versions = new Set(
    decoded("material_versions").map((r) => r.version_id),
  );
  const originals = new Set(
    decoded("material_originals").map((r) =>
      canonical([r.owner_id, r.original_id]),
    ),
  );
  const receipts = decoded("material_upload_receipts");
  const owns = (owner: unknown, version: unknown) =>
    owners.has(owner as Row[string]) &&
    versions.has(version as Row[string]) &&
    receipts.some(
      (r) =>
        r.owner_id === owner &&
        r.version_id === version &&
        originals.has(canonical([owner, r.original_id])),
    );
  for (const row of decoded("material_display_names")) {
    if (
      !owns(row.owner_id, row.version_id) ||
      !uuid.safeParse(row.revision).success ||
      typeof row.display_name !== "string" ||
      !row.display_name.trim() ||
      row.display_name !== row.display_name.trim() ||
      row.display_name.length > 200 ||
      typeof row.updated_at !== "string" ||
      !z.string().datetime({ offset: true }).safeParse(row.updated_at).success
    )
      fail();
  }
  for (const row of decoded("material_name_operations")) {
    const receipt = materialNameReceiptSchema.safeParse(json(row.receipt));
    if (
      !receipt.success ||
      receipt.data.operationId !== row.operation_id ||
      receipt.data.requestHash !== row.request_hash ||
      !owns(row.owner_id, receipt.data.material.materialVersionId)
    )
      fail();
  }
}
