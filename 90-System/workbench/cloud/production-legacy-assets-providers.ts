import { z } from "zod";
import {
  ProductionBackupError,
  productionBackupCanonicalJson as canonical,
  productionBackupDigest as digest,
  type BackupMutationGate,
  type BackupResourceIdentity,
  type ProtectedArtifactRepository,
  type ProtectedArtifactRecord,
} from "./production-backup";
import {
  createR2ProtectedArtifactRepository,
  createWebCryptoBackupSealer,
} from "./production-backup-adapters";
import type {
  LegacyAssetsOperationStore,
  LegacyAssetsProducerScope,
  LegacyAssetsNativeWrite,
  NativeAssetsConsistencyPort,
  NativeAssetsFenceEvidence,
  NativeAssetsFenceSession,
  NativeAssetsMutationReceipt,
} from "./production-legacy-assets-producer";
import { sha256, uuid } from "../lib/stage2-contracts";
import { releaseSnapshotSchema } from "../lib/access/release-maintenance";
import type { NativeD1RestoreIntent } from "./production-backup-d1-verifier";
import type { NativeOriginalRestoreIntent } from "./production-backup-original-verifier";

// Existing handles only. No binding discovery, key generation, provisioning,
// migration, activation or production admission occurs in these adapters.
export type NativeR2Effect = {
  format: "unnc-native-r2-effect-v1";
  resourceId: string;
  namespace: { prefix: string; evidenceRef: string };
  key: string;
  condition: "create-only" | "cas";
  previousSha256: string | null;
  before: null | {
    etag: string;
    sha256: string;
    bytes: number;
    metadataSha256: string;
  };
  after: { sha256: string; bytes: number; metadataSha256: string };
  request: Record<string, unknown>;
};
export interface GuardedR2Writes {
  // Registration must persist before physical dispatch. The supplied service
  // independently reads the actual resources before issuing a terminal receipt.
  run<T>(effect: NativeR2Effect, work: () => Promise<T>): Promise<T>;
}
export type NativeGuardLease = {
  acquireId: string;
  leaseId: string;
  evidence: NativeAssetsFenceEvidence;
};
export type NativeGuardMutation = {
  mutationId: string;
  inputSha256: string;
  evidence: NativeAssetsFenceEvidence;
};
export interface ServerOwnedAssetsGuardService {
  acquire(input: {
    acquireId: string;
    scope: LegacyAssetsProducerScope;
    scopeHash: string;
  }): Promise<NativeGuardLease>;
  // Acquire is idempotent for its ID; this is a read-only durable lookup.
  readAcquisition(input: {
    acquireId: string;
    scopeHash: string;
  }): Promise<NativeGuardLease | null>;
  readFence(leaseId: string): Promise<NativeAssetsFenceEvidence>;
  beginMutation(input: {
    leaseId: string;
    write: LegacyAssetsNativeWrite;
    expectedSequence: number;
  }): Promise<NativeGuardMutation>;
  registerEffect(input: {
    leaseId: string;
    mutationId: string;
    effect: NativeR2Effect;
    effectSha256: string;
  }): Promise<{ mutationId: string; effectSha256: string }>;
  // This RPC verifies persisted typed effects against actual storage. It must
  // not accept a client "applied", callback return value or verify=true flag.
  // Recompute requestHash from supported canonical owner/journal/artifact/target
  // plans and bind descriptor fields to the actual resource key/body/metadata.
  // Unknown D1 plans or extra effects refuse, even with a well-formed hash.
  commitMutation(input: { leaseId: string; mutationId: string }): Promise<{
    receipt: NativeAssetsMutationReceipt;
    evidence: NativeAssetsFenceEvidence;
  }>;
  readMutation(input: {
    leaseId: string;
    write: LegacyAssetsNativeWrite;
  }): Promise<NativeAssetsMutationReceipt | null>;
  // Reconcile only independently verified persisted effects. Unknown/in-flight
  // work stays pending and prevents release; neither abort nor TTL opens it.
  reconcileMutation(input: {
    leaseId: string;
    mutationId: string;
  }): Promise<void>;
  release(leaseId: string): Promise<void>;
  // Optional only for existing R2-only services. D1 dispatch requires this
  // concrete persistent admission; transport loss never permits replay.
  prepareD1Restore?(input: { leaseId: string; mutationId: string }): Promise<{
    mutationId: string;
    intent: NativeD1RestoreIntent;
    intentSha256: string;
  }>;
  prepareOriginalRestore?(input: {
    leaseId: string;
    mutationId: string;
  }): Promise<{
    mutationId: string;
    intent: NativeOriginalRestoreIntent;
    intentSha256: string;
  }>;
  readRelease?(leaseId: string): Promise<{
    leaseId: string;
    acquireId: string;
    scopeHash: string;
    state: "held" | "released";
    sequence: number;
  } | null>;
}

const positive = z.number().int().positive().safe();
const count = z.number().int().nonnegative().safe();
const label = z.string().min(1).max(200);
const d1IntentSchema = z
  .object({
    format: z.literal("unnc-native-d1-restore-intent-v1"),
    operationId: uuid,
    scopeHash: sha256,
    writeId: z.string().min(1).max(1024),
    resourceId: label,
    namespace: z.null(),
    condition: z.literal("create-only"),
    requestHash: sha256,
    sourceResourceId: label,
    snapshotSha256: sha256,
    beforeSnapshotSha256: sha256,
    epoch: releaseSnapshotSchema,
  })
  .strict();
const d1PreparationSchema = z
  .object({ mutationId: uuid, intent: d1IntentSchema, intentSha256: sha256 })
  .strict();
const releasedSchema = z
  .object({
    leaseId: uuid,
    acquireId: uuid,
    scopeHash: sha256,
    state: z.enum(["held", "released"]),
    sequence: count,
  })
  .strict();
const namespace = z
  .object({
    prefix: z.string().min(1).max(500),
    evidenceRef: z.string().min(1).max(500),
  })
  .strict();
const originalIntentSchema = z
  .object({
    format: z.literal("unnc-original-restore-intent-v1"),
    operationId: uuid,
    scopeHash: sha256,
    writeId: z.string().min(1).max(1024),
    resourceId: label,
    namespace: namespace.nullable(),
    requestHash: sha256,
    key: z.string().min(1).max(1024),
    sha256,
    byteLength: z.number().int().min(1).max(100_000_000),
    backupScope: z.string().min(1).max(512),
    backupRef: z.string().min(1).max(800),
    epoch: releaseSnapshotSchema,
  })
  .strict();
const originalPreparationSchema = z
  .object({
    mutationId: uuid,
    intent: originalIntentSchema,
    intentSha256: sha256,
  })
  .strict();
const metadata = z
  .object({
    format: z.literal("unnc-protected-backup-v1"),
    ciphertextSha256: sha256,
    ciphertextBytes: count,
    plaintextSha256: sha256,
    plaintextBytes: count,
    aadSha256: sha256,
  })
  .strict();
const operation = z
  .object({
    format: z.literal("unnc-legacy-assets-producer-operation-v1"),
    operationId: uuid,
    scopeHash: sha256,
    sourceAnchorSha256: sha256,
    phase: z.enum(["reserved", "artifact_persisted", "complete"]),
    artifact: metadata.optional(),
  })
  .strict()
  .refine((v) =>
    v.phase === "reserved"
      ? v.artifact === undefined
      : v.artifact !== undefined,
  );
const owner = z
  .object({
    format: z.literal("unnc-legacy-assets-producer-artifact-owner-v1"),
    operationId: uuid,
    scopeHash: sha256,
    sourceAnchorSha256: sha256,
    phase: z.enum(["reserved", "complete"]),
  })
  .strict();
const fence = z
  .object({
    format: z.literal("unnc-native-assets-write-fence-v1"),
    scopeHash: sha256,
    operationId: uuid,
    leaseId: uuid,
    state: z.literal("held"),
    sequence: count,
    storeResourceId: label,
    sourceAnchor: z
      .object({
        kind: z.enum(["immutable-deployment", "native-inventory-generation"]),
        revision: label,
        evidenceRef: label,
      })
      .strict(),
  })
  .strict();
const receiptSchema = z
  .object({
    scopeHash: sha256,
    operationId: uuid,
    leaseId: uuid,
    writeId: z.string().min(1).max(1024),
    resourceId: label,
    namespace: namespace.nullable(),
    requestHash: sha256,
    condition: z.enum(["create-only", "cas"]),
    outcome: z.enum(["applied", "conflict"]),
    beforeSequence: count,
    afterSequence: count,
    recordSha256: sha256,
  })
  .strict();
const writeSchema = receiptSchema.pick({
  writeId: true,
  resourceId: true,
  namespace: true,
  requestHash: true,
  condition: true,
});
const observation = z
  .object({
    etag: z.string().min(1).max(200),
    sha256,
    bytes: count,
    metadataSha256: sha256,
  })
  .strict();
const effectSchema = z
  .object({
    format: z.literal("unnc-native-r2-effect-v1"),
    resourceId: label,
    namespace,
    key: z.string().min(1).max(1024),
    condition: z.enum(["create-only", "cas"]),
    previousSha256: sha256.nullable(),
    before: observation.nullable(),
    after: observation.omit({ etag: true }),
    request: z.record(z.unknown()),
  })
  .strict();
const resourceTupleSchema = z
  .object({ resourceId: label, namespace: namespace.nullable() })
  .strict();
const scopeSchema = z
  .object({
    format: z.literal("unnc-legacy-assets-producer-scope-v1"),
    operationId: uuid,
    snapshotSha256: sha256,
    artifactRef: z.string().min(1).max(1024),
    source: resourceTupleSchema.extend({ version: label }),
    target: resourceTupleSchema.extend({ version: label }),
    repository: resourceTupleSchema,
    epoch: releaseSnapshotSchema,
    resources: z
      .array(resourceTupleSchema.extend({ role: label }))
      .min(5)
      .max(69),
  })
  .strict();
function immutable<T>(v: T): T {
  if (v && typeof v === "object") {
    for (const child of Object.values(v)) immutable(child);
    Object.freeze(v);
  }
  return v;
}
const encoder = new TextEncoder();
const encode = (v: unknown) => encoder.encode(canonical(v));
function fail(
  code: ProductionBackupError["code"] = "CAPTURE_INCOMPLETE",
): never {
  throw new ProductionBackupError(code);
}
function parse<T>(
  schema: z.ZodType<T>,
  raw: unknown,
  code: ProductionBackupError["code"] = "CAPTURE_INCOMPLETE",
): T {
  const v = schema.safeParse(raw);
  return v.success ? v.data : fail(code);
}
function same(a: unknown, b: unknown) {
  if (canonical(a) !== canonical(b)) fail("ARTIFACT_MISMATCH");
}
function validKey(v: unknown): v is string {
  return (
    typeof v === "string" &&
    v.length > 0 &&
    v.length <= 1024 &&
    !/^[\/]|[\\\u0000-\u001f]/.test(v) &&
    !v.split("/").some((p) => p === "." || p === "..")
  );
}
function prefix(v: unknown) {
  if (!validKey(v) || !v.endsWith("/") || v.length > 500) fail("INVALID_PORT");
  return v;
}
function identity(
  handle: object,
  resourceId: string,
  ns?: { prefix: string; evidenceRef: string },
): BackupResourceIdentity {
  if (!handle || typeof handle !== "object") fail("INVALID_PORT");
  parse(label, resourceId, "INVALID_PORT");
  return Object.freeze({
    handle,
    resourceId,
    ...(ns ? { namespace: Object.freeze({ ...ns }) } : {}),
  });
}
function io<T>(gate: BackupMutationGate | undefined, work: () => Promise<T>) {
  if (gate && typeof gate.run !== "function") fail("INVALID_PORT");
  return gate ? gate.run(work) : work();
}
function payload(
  raw: Uint8Array,
  kind: "operation" | "artifact-owner",
  limit: number,
) {
  if (!(raw instanceof Uint8Array) || raw.byteLength > limit)
    fail("CAPTURE_LIMIT");
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  } catch {
    fail();
  }
  const result =
    kind === "operation" ? parse(operation, value) : parse(owner, value);
  if (canonical(result) !== new TextDecoder().decode(raw))
    fail("ARTIFACT_MISMATCH");
  return result;
}
function progression(
  old: ReturnType<typeof payload> | null,
  next: ReturnType<typeof payload>,
) {
  if (!old) {
    if (next.phase !== "reserved") fail("ARTIFACT_MISMATCH");
    return;
  }
  const omit = (v: ReturnType<typeof payload>) => ({
    format: v.format,
    operationId: v.operationId,
    scopeHash: v.scopeHash,
    sourceAnchorSha256: v.sourceAnchorSha256,
  });
  same(omit(old), omit(next));
  const rank = (v: ReturnType<typeof payload>) =>
    v.phase === "reserved"
      ? 0
      : v.phase === "artifact_persisted"
        ? 1
        : v.format === owner.shape.format.value
          ? 1
          : 2;
  if (rank(next) < rank(old) || rank(next) > rank(old) + 1)
    fail("ARTIFACT_MISMATCH");
  if (rank(next) === rank(old)) same(old, next);
  if ("artifact" in old && old.artifact && "artifact" in next)
    same(old.artifact, next.artifact);
}
async function objectBytes(object: R2ObjectBody, max: number) {
  if (
    !Number.isSafeInteger(object.size) ||
    object.size < 0 ||
    object.size > max
  )
    fail("CAPTURE_LIMIT");
  const reader = object.body.getReader(),
    chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      if (!(part.value instanceof Uint8Array)) fail();
      size += part.value.byteLength;
      if (size > max || size > object.size) fail("CAPTURE_LIMIT");
      chunks.push(Uint8Array.from(part.value));
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
  if (size !== object.size) fail();
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}
async function inspectR2(bucket: R2Bucket, key: string, max: number) {
  const object = await bucket.get(key);
  if (!object) return null;
  if (object.key !== key || typeof object.etag !== "string" || !object.etag)
    fail();
  const bytes = await objectBytes(object, max);
  return {
    bytes,
    object,
    observation: {
      etag: object.etag,
      sha256: await digest(bytes),
      bytes: bytes.byteLength,
      metadataSha256: await digest(
        encode({
          customMetadata: object.customMetadata ?? {},
          httpMetadata: object.httpMetadata ?? {},
        }),
      ),
    },
  };
}

// Fixed-operation aggregate journal. Every mutation must be registered with
// the native guard before its conditional R2 write; uncertain writes are not
// blindly retried and require the guard's durable readback.
export function createGuardedR2AggregateStore(config: {
  bucket: R2Bucket;
  resourceId: string;
  prefix: string;
  evidenceRef: string;
  maxRecordBytes: number;
  writes: GuardedR2Writes;
}) {
  if (
    !config?.bucket ||
    typeof config.bucket.get !== "function" ||
    typeof config.bucket.put !== "function" ||
    typeof config.writes?.run !== "function"
  )
    fail("INVALID_PORT");
  const bucket = config.bucket,
    scopePrefix = prefix(config.prefix),
    max = parse(positive, config.maxRecordBytes, "INVALID_PORT");
  parse(label, config.evidenceRef, "INVALID_PORT");
  const bound = identity(bucket, config.resourceId, {
    prefix: scopePrefix,
    evidenceRef: config.evidenceRef,
  });
  const key = (operationId: string) =>
    `${scopePrefix}${parse(uuid, operationId, "INVALID_PORT")}.json`;
  async function readRecord(operationId: string) {
    const actual = await inspectR2(bucket, key(operationId), max);
    if (!actual) return null;
    const metadata = parse(
      z
        .object({
          format: z.literal("unnc-aggregate-r2-cas-v1"),
          operationId: uuid,
          payloadSha256: sha256,
          payloadBytes: z.string().regex(/^(0|[1-9][0-9]*)$/),
        })
        .strict(),
      actual.object.customMetadata,
    );
    same(metadata.operationId, operationId);
    same(metadata.payloadSha256, actual.observation.sha256);
    same(metadata.payloadBytes, String(actual.bytes.byteLength));
    same(actual.object.httpMetadata, {
      contentType: "application/json",
      cacheControl: "private, no-store",
    });
    return actual;
  }
  return Object.freeze({
    identity: bound,
    async read(operationId: string) {
      return (await readRecord(operationId))?.bytes ?? null;
    },
    async compareAndSwap(
      operationId: string,
      previousSha: string | null,
      raw: Uint8Array,
    ) {
      if (previousSha !== null) parse(sha256, previousSha, "INVALID_PORT");
      if (!(raw instanceof Uint8Array) || raw.byteLength > max)
        fail("CAPTURE_LIMIT");
      const bytes = Uint8Array.from(raw),
        objectKey = key(operationId),
        old = await readRecord(operationId);
      if ((old?.observation.sha256 ?? null) !== previousSha)
        return "conflict" as const;
      const nextSha = await digest(bytes),
        customMetadata = {
          format: "unnc-aggregate-r2-cas-v1",
          operationId,
          payloadSha256: nextSha,
          payloadBytes: String(bytes.byteLength),
        };
      const httpMetadata = {
        contentType: "application/json",
        cacheControl: "private, no-store",
      };
      const effect: NativeR2Effect = {
        format: "unnc-native-r2-effect-v1",
        resourceId: bound.resourceId,
        namespace: bound.namespace!,
        key: objectKey,
        condition: "cas",
        previousSha256: previousSha,
        before: old?.observation ?? null,
        after: {
          sha256: nextSha,
          bytes: bytes.byteLength,
          metadataSha256: await digest(
            encode({ customMetadata, httpMetadata }),
          ),
        },
        request: { previousSha, nextSha },
      };
      return config.writes.run(effect, async () => {
        const written = await bucket.put(objectKey, bytes, {
          onlyIf: old
            ? { etagMatches: old.object.etag }
            : { etagDoesNotMatch: "*" },
          customMetadata,
          httpMetadata,
        });
        if (!written) return "conflict" as const;
        const actual = await readRecord(operationId);
        if (!actual) fail("PORT_FAILURE");
        same([...actual.bytes], [...bytes]);
        return "applied" as const;
      });
    },
  });
}

export function createR2LegacyAssetsOperationStore(config: {
  bucket: R2Bucket;
  resourceId: string;
  prefix: string;
  artifactPrefix: string;
  evidenceRef: string;
  maxRecordBytes: number;
  writes?: GuardedR2Writes;
}): LegacyAssetsOperationStore {
  if (
    !config ||
    !config.bucket ||
    ![config.bucket.get, config.bucket.put].every(
      (f) => typeof f === "function",
    )
  )
    fail("INVALID_PORT");
  const bucket = config.bucket,
    scopePrefix = prefix(config.prefix),
    artifactPrefix = prefix(config.artifactPrefix),
    max = parse(positive, config.maxRecordBytes, "INVALID_PORT");
  parse(label, config.evidenceRef, "INVALID_PORT");
  if (config.writes && typeof config.writes.run !== "function")
    fail("INVALID_PORT");
  const bound = identity(bucket, config.resourceId, {
    prefix: scopePrefix,
    evidenceRef: config.evidenceRef,
  });
  const metaSchema = z
    .object({
      format: z.literal("unnc-legacy-assets-r2-cas-v1"),
      kind: z.enum(["operation", "artifact-owner"]),
      logicalKeySha256: sha256,
      payloadSha256: sha256,
      payloadBytes: z.string().regex(/^(0|[1-9][0-9]*)$/),
    })
    .strict();
  async function physical(
    kind: "operation" | "artifact-owner",
    logical: string,
  ) {
    if (kind === "operation") parse(uuid, logical, "INVALID_PORT");
    else if (!validKey(logical) || !logical.startsWith(artifactPrefix))
      fail("INVALID_PORT");
    const key =
      scopePrefix +
      (kind === "operation"
        ? "operations/" + logical
        : "artifact-owners/" + (await digest(encoder.encode(logical)))) +
      ".json";
    if (!validKey(key)) fail("INVALID_PORT");
    return key;
  }
  async function readRecord(
    kind: "operation" | "artifact-owner",
    logical: string,
  ) {
    const key = await physical(kind, logical),
      actual = await inspectR2(bucket, key, max);
    if (!actual) return null;
    const m = parse(metaSchema, actual.object.customMetadata);
    if (
      m.kind !== kind ||
      m.logicalKeySha256 !== (await digest(encoder.encode(logical))) ||
      m.payloadSha256 !== actual.observation.sha256 ||
      m.payloadBytes !== String(actual.bytes.byteLength)
    )
      fail("ARTIFACT_MISMATCH");
    same(actual.object.httpMetadata, {
      contentType: "application/json",
      cacheControl: "private, no-store",
    });
    const parsed = payload(actual.bytes, kind, max);
    if (kind === "operation" && parsed.operationId !== logical)
      fail("ARTIFACT_MISMATCH");
    return { ...actual, parsed };
  }
  async function cas(
    kind: "operation" | "artifact-owner",
    logical: string,
    previous: string | null,
    raw: Uint8Array,
  ) {
    if (previous !== null) parse(sha256, previous, "INVALID_PORT");
    if (!(raw instanceof Uint8Array) || raw.byteLength > max)
      fail("CAPTURE_LIMIT");
    const bytes = Uint8Array.from(raw),
      next = payload(bytes, kind, max),
      key = await physical(kind, logical),
      old = await readRecord(kind, logical);
    if (kind === "operation" && next.operationId !== logical)
      fail("ARTIFACT_MISMATCH");
    if ((old?.observation.sha256 ?? null) !== previous)
      return "conflict" as const;
    progression(old?.parsed ?? null, next);
    const customMetadata = {
      format: "unnc-legacy-assets-r2-cas-v1",
      kind,
      logicalKeySha256: await digest(encoder.encode(logical)),
      payloadSha256: await digest(bytes),
      payloadBytes: String(bytes.byteLength),
    };
    const httpMetadata = {
      contentType: "application/json",
      cacheControl: "private, no-store",
    };
    const effect: NativeR2Effect = {
      format: "unnc-native-r2-effect-v1",
      resourceId: bound.resourceId,
      namespace: bound.namespace!,
      key,
      condition: "cas",
      previousSha256: previous,
      before: old?.observation ?? null,
      request:
        kind === "operation"
          ? {
              operationId: logical,
              previousSha256: previous,
              nextSha256: customMetadata.payloadSha256,
            }
          : next.phase === "complete"
            ? {
                artifactRef: logical,
                previousSha256: previous,
                nextSha256: customMetadata.payloadSha256,
              }
            : {
                artifactRef: logical,
                ownerSha256: customMetadata.payloadSha256,
              },
      after: {
        sha256: customMetadata.payloadSha256,
        bytes: bytes.byteLength,
        metadataSha256: await digest(encode({ customMetadata, httpMetadata })),
      },
    };
    const work = async () => {
      let result: R2Object | null;
      try {
        result = await bucket.put(key, bytes, {
          onlyIf: old
            ? { etagMatches: old.object.etag }
            : { etagDoesNotMatch: "*" },
          customMetadata,
          httpMetadata,
        });
      } catch (error) {
        if (error instanceof ProductionBackupError) throw error;
        const recovered = await readRecord(kind, logical);
        if (
          !recovered ||
          canonical([...recovered.bytes]) !== canonical([...bytes])
        )
          throw error;
        return "applied" as const;
      }
      if (!result) return "conflict" as const;
      const actual = await readRecord(kind, logical);
      if (!actual) fail("PORT_FAILURE");
      same([...actual.bytes], [...bytes]);
      return "applied" as const;
    };
    return config.writes ? config.writes.run(effect, work) : work();
  }
  return Object.freeze({
    identity: bound,
    read: async (id: string) =>
      (await readRecord("operation", id))?.bytes ?? null,
    compareAndSwap: (id: string, previous: string | null, next: Uint8Array) =>
      cas("operation", id, previous, next),
    readArtifactOwner: async (ref: string) =>
      (await readRecord("artifact-owner", ref))?.bytes ?? null,
    compareAndSwapArtifactOwner: (
      ref: string,
      previous: string | null,
      next: Uint8Array,
    ) => cas("artifact-owner", ref, previous, next),
  });
}

export function createFixedR2LegacyArtifactRepository(
  config: Parameters<typeof createR2ProtectedArtifactRepository>[0] & {
    artifactRef: string;
    writes?: GuardedR2Writes;
  },
): ProtectedArtifactRepository {
  if (
    !config ||
    !validKey(config.artifactRef) ||
    !config.artifactRef.startsWith(prefix(config.prefix))
  )
    fail("INVALID_PORT");
  if (config.writes && typeof config.writes.run !== "function")
    fail("INVALID_PORT");
  const base = createR2ProtectedArtifactRepository(config),
    ref = config.artifactRef;
  return Object.freeze({
    identity: base.identity,
    read(requested: string, gate?: BackupMutationGate) {
      if (requested !== ref) fail("INVALID_PORT");
      return base.read(ref, gate);
    },
    async put(
      requested: string,
      record: ProtectedArtifactRecord,
      gate?: BackupMutationGate,
    ) {
      if (requested !== ref) fail("INVALID_PORT");
      const before = await io(gate, () =>
        inspectR2(config.bucket, ref, config.limits.maxArtifactBytes),
      );
      const customMetadata = Object.fromEntries(
        Object.entries(record.metadata).map(([k, v]) => [k, String(v)]),
      );
      const httpMetadata = {
        contentType: "application/octet-stream",
        cacheControl: "private, no-store",
      };
      const effect: NativeR2Effect = {
        format: "unnc-native-r2-effect-v1",
        resourceId: base.identity.resourceId,
        namespace: base.identity.namespace!,
        key: ref,
        condition: "create-only",
        previousSha256: null,
        request: {
          artifactRef: ref,
          metadata: structuredClone(record.metadata),
        },
        before: before?.observation ?? null,
        after: {
          sha256: await digest(record.ciphertext),
          bytes: record.ciphertext.byteLength,
          metadataSha256: await digest(
            encode({ customMetadata, httpMetadata }),
          ),
        },
      };
      const work = () => base.put(ref, record, gate);
      await (config.writes ? config.writes.run(effect, work) : work());
    },
  });
}

export { createWebCryptoBackupSealer };

export function createGuardedLegacyAssetsConsistencyAdapter(config: {
  service: ServerOwnedAssetsGuardService;
  resourceId: string;
  maxEvidenceBytes: number;
  maxEffectBytes: number;
}): { consistency: NativeAssetsConsistencyPort; writes: GuardedR2Writes } {
  if (
    !config ||
    !config.service ||
    ![
      config.service.acquire,
      config.service.readAcquisition,
      config.service.readFence,
      config.service.beginMutation,
      config.service.registerEffect,
      config.service.commitMutation,
      config.service.readMutation,
      config.service.reconcileMutation,
      config.service.release,
    ].every((f) => typeof f === "function")
  )
    fail("INVALID_PORT");
  const service = config.service,
    bound = identity(service, config.resourceId),
    maxEvidence = parse(positive, config.maxEvidenceBytes, "INVALID_PORT"),
    maxEffect = parse(positive, config.maxEffectBytes, "INVALID_PORT");
  type Context = {
    active: boolean;
    scope: LegacyAssetsProducerScope;
    scopeHash: string;
    leaseId: string;
    last: z.infer<typeof fence>;
    hash: string;
    mutation: null | {
      id: string;
      write: LegacyAssetsNativeWrite;
      effects: number;
      accepting: boolean;
      revoked: boolean;
      tasks: Set<Promise<unknown>>;
    };
    tasks: Set<Promise<unknown>>;
    check: () => Promise<NativeAssetsFenceEvidence>;
  };
  let current: Context | null = null,
    reserving = false;
  let unresolvedAcquisition: null | {
    acquireId: string;
    scopeHash: string;
    release?: { leaseId: string; sequence: number };
  } = null;
  async function resolveRelease() {
    const prior = unresolvedAcquisition;
    if (!prior?.release || typeof service.readRelease !== "function")
      fail("GATE_REVOKED");
    const raw = await service.readRelease(prior.release.leaseId);
    if (raw === null) fail("GATE_REVOKED");
    const released = parse(
      releasedSchema,
      structuredClone(raw),
      "ARTIFACT_MISMATCH",
    );
    if (
      released.leaseId !== prior.release.leaseId ||
      released.acquireId !== prior.acquireId ||
      released.scopeHash !== prior.scopeHash ||
      released.sequence !== prior.release.sequence
    )
      fail("ARTIFACT_MISMATCH");
    if (released.state !== "released") fail("GATE_REVOKED");
    // A terminal release clears the old ID; it never revives that lease.
    if (unresolvedAcquisition !== prior) fail("GATE_REVOKED");
    unresolvedAcquisition = null;
  }
  async function evidence(
    raw: NativeAssetsFenceEvidence,
    scope: LegacyAssetsProducerScope,
    scopeHash: string,
    leaseId?: string,
  ) {
    if (
      !raw ||
      !(raw.recordBytes instanceof Uint8Array) ||
      raw.recordBytes.byteLength > maxEvidence
    )
      fail("CAPTURE_LIMIT");
    const bytes = Uint8Array.from(raw.recordBytes),
      hash = parse(sha256, raw.sha256);
    if ((await digest(bytes)) !== hash) fail("ARTIFACT_MISMATCH");
    let value: unknown;
    try {
      value = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      );
    } catch {
      fail();
    }
    const state = parse(fence, value);
    if (
      state.scopeHash !== scopeHash ||
      state.operationId !== scope.operationId ||
      state.storeResourceId !== bound.resourceId ||
      (leaseId && state.leaseId !== leaseId)
    )
      fail("OPEN_OR_CHANGED_EPOCH");
    if (
      state.sourceAnchor.kind === "immutable-deployment" &&
      state.sourceAnchor.revision !== scope.source.version
    )
      fail("ARTIFACT_MISMATCH");
    return { state, hash, raw: { recordBytes: bytes, sha256: hash } };
  }
  function context() {
    if (!current || !current.active) fail("GATE_REVOKED");
    return current;
  }
  const writes: GuardedR2Writes = Object.freeze({
    run<T>(raw: NativeR2Effect, work: () => Promise<T>) {
      const c = context(),
        m = c.mutation;
      if (!m || !m.accepting || m.revoked || typeof work !== "function")
        fail("INVALID_PORT");
      if (m.tasks.size >= 16) fail("CAPTURE_LIMIT");
      const task = (async () => {
        const effect = parse(effectSchema, structuredClone(raw)),
          effectBytes = encode(effect);
        if (effectBytes.byteLength > maxEffect) fail("CAPTURE_LIMIT");
        if ((await digest(encode(effect.request))) !== m.write.requestHash)
          fail("ARTIFACT_MISMATCH");
        if (
          !validKey(effect.key) ||
          !effect.key.startsWith(prefix(effect.namespace.prefix)) ||
          effect.resourceId !== m.write.resourceId ||
          canonical(effect.namespace) !== canonical(m.write.namespace) ||
          effect.condition !== m.write.condition ||
          !c.scope.resources.some(
            (r) =>
              r.resourceId === effect.resourceId &&
              canonical(r.namespace) === canonical(effect.namespace),
          )
        )
          fail("INVALID_PORT");
        await c.check();
        if (!c.active || current !== c || c.mutation !== m || m.revoked)
          fail("GATE_REVOKED");
        const effectSha256 = await digest(effectBytes);
        const registered = await service.registerEffect({
          leaseId: c.leaseId,
          mutationId: m.id,
          effect,
          effectSha256,
        });
        if (
          !registered ||
          registered.mutationId !== m.id ||
          registered.effectSha256 !== effectSha256
        )
          fail("ARTIFACT_MISMATCH");
        await c.check();
        if (!c.active || current !== c || c.mutation !== m || m.revoked)
          fail("GATE_REVOKED");
        m.effects++;
        const value = await work();
        await c.check();
        return value;
      })();
      m.tasks.add(task);
      c.tasks.add(task);
      task.then(
        () => c.tasks.delete(task),
        () => c.tasks.delete(task),
      );
      return task;
    },
  });
  const consistency: NativeAssetsConsistencyPort = Object.freeze({
    identity: bound,
    async withExclusiveScope<T>(
      scope: LegacyAssetsProducerScope,
      scopeHash: string,
      work: (session: NativeAssetsFenceSession) => Promise<T>,
    ) {
      if (current || reserving || typeof work !== "function")
        fail("INVALID_PORT");
      reserving = true;
      try {
        parse(sha256, scopeHash, "INVALID_PORT");
        const saved = immutable(
          parse(scopeSchema, structuredClone(scope), "INVALID_PORT"),
        );
        if (
          saved.format !== "unnc-legacy-assets-producer-scope-v1" ||
          saved.epoch.state !== "closed" ||
          saved.epoch.manifestHash === null ||
          !Array.isArray(saved.resources) ||
          saved.resources.length < 5 ||
          saved.resources.length > 69 ||
          (await digest(encode(saved))) !== scopeHash ||
          !saved.resources.some(
            (r) =>
              r.role === "native-fence" &&
              r.resourceId === bound.resourceId &&
              r.namespace === null,
          )
        )
          fail("INVALID_PORT");
        if (unresolvedAcquisition?.release) await resolveRelease();
        if (
          unresolvedAcquisition &&
          unresolvedAcquisition.scopeHash !== scopeHash
        )
          fail("GATE_REVOKED");
        const acquireId =
          unresolvedAcquisition?.acquireId ?? crypto.randomUUID();
        unresolvedAcquisition = { acquireId, scopeHash };
        let acquired: NativeGuardLease;
        try {
          acquired = await service.acquire({
            acquireId,
            scope: saved,
            scopeHash,
          });
        } catch (error) {
          if (error instanceof ProductionBackupError) throw error;
          const persisted = await service.readAcquisition({
            acquireId,
            scopeHash,
          });
          if (!persisted) throw error;
          acquired = persisted;
        }
        if (!acquired || acquired.acquireId !== acquireId)
          fail("ARTIFACT_MISMATCH");
        const leaseId = parse(uuid, acquired.leaseId),
          initial = await evidence(
            acquired.evidence,
            saved,
            scopeHash,
            leaseId,
          );
        const c: Context = {
          active: true,
          scope: saved,
          scopeHash,
          leaseId,
          last: initial.state,
          hash: initial.hash,
          mutation: null,
          tasks: new Set(),
          async check() {
            if (!c.active || current !== c) fail("GATE_REVOKED");
            const actual = await evidence(
              await service.readFence(leaseId),
              saved,
              scopeHash,
              leaseId,
            );
            if (!c.active || current !== c) fail("GATE_REVOKED");
            same(actual.state.sourceAnchor, c.last.sourceAnchor);
            if (actual.state.sequence < c.last.sequence)
              fail("OPEN_OR_CHANGED_EPOCH");
            c.last = actual.state;
            c.hash = actual.hash;
            return actual.raw;
          },
        };
        current = c;
        function validateReceipt(
          raw: NativeAssetsMutationReceipt,
          write: LegacyAssetsNativeWrite,
          before?: number,
        ) {
          const receipt = parse(receiptSchema, structuredClone(raw));
          if (
            receipt.scopeHash !== scopeHash ||
            receipt.operationId !== saved.operationId ||
            receipt.leaseId !== leaseId ||
            receipt.writeId !== write.writeId ||
            receipt.resourceId !== write.resourceId ||
            canonical(receipt.namespace) !== canonical(write.namespace) ||
            receipt.requestHash !== write.requestHash ||
            receipt.condition !== write.condition ||
            receipt.afterSequence !== receipt.beforeSequence + 1 ||
            (before !== undefined && receipt.beforeSequence !== before) ||
            receipt.afterSequence !== c.last.sequence ||
            receipt.recordSha256 !== c.hash
          )
            fail("ARTIFACT_MISMATCH");
          return receipt;
        }
        let mutationStarting = false;
        const native = {
          readEvidence: () => c.check(),
          async readMutation(raw: LegacyAssetsNativeWrite) {
            const write = parse(writeSchema, structuredClone(raw));
            await c.check();
            const receipt = await service.readMutation({ leaseId, write });
            await c.check();
            return receipt === null ? null : validateReceipt(receipt, write);
          },
          async mutate<U>(
            raw: LegacyAssetsNativeWrite,
            mutation: () => Promise<U>,
          ) {
            const write = parse(writeSchema, structuredClone(raw));
            if (
              c.mutation ||
              mutationStarting ||
              typeof mutation !== "function" ||
              !saved.resources.some(
                (r) =>
                  r.resourceId === write.resourceId &&
                  canonical(r.namespace) === canonical(write.namespace),
              )
            )
              fail("INVALID_PORT");
            const matchingResources = saved.resources.filter(
              (r) =>
                r.resourceId === write.resourceId &&
                canonical(r.namespace) === canonical(write.namespace),
            );
            const d1 =
              matchingResources.length === 1 &&
              matchingResources[0].role === "target-database";
            const original =
              matchingResources.length === 1 &&
              matchingResources[0].role === "target-originals";
            const supportedRoles = [
              "operation-store",
              "artifact-repository",
              "protected-repository",
              "main-protected-repository",
              "aggregate-store",
              "target-assets",
            ];
            if (
              !matchingResources.length ||
              (d1
                ? matchingResources.length !== 1 ||
                  matchingResources[0].role !== "target-database" ||
                  write.condition !== "create-only" ||
                  write.writeId !== `restore-database:${write.requestHash}` ||
                  typeof service.prepareD1Restore !== "function"
                : original
                  ? write.condition !== "create-only" ||
                    write.writeId !==
                      `restore-large-original:${write.requestHash}` ||
                    typeof service.prepareOriginalRestore !== "function"
                  : write.namespace === null ||
                    !matchingResources.every(
                      (r) =>
                        supportedRoles.includes(r.role) &&
                        (r.role !== "aggregate-store" ||
                          (write.condition === "cas" &&
                            /^aggregate:(prepared|complete):[a-f0-9-]{36}$/.test(
                              write.writeId,
                            ))),
                    ))
            )
              fail("INVALID_PORT");
            mutationStarting = true;
            try {
              await c.check();
              const before = c.last.sequence;
              const begun = await service.beginMutation({
                leaseId,
                write,
                expectedSequence: before,
              });
              if (!begun || begun.inputSha256 !== (await digest(encode(write))))
                fail("ARTIFACT_MISMATCH");
              const mutationId = parse(uuid, begun.mutationId);
              await evidence(begun.evidence, saved, scopeHash, leaseId);
              await c.check();
              if (c.last.sequence !== before) fail("OPEN_OR_CHANGED_EPOCH");
              const pending = {
                id: mutationId,
                write,
                effects: 0,
                accepting: true,
                revoked: false,
                tasks: new Set<Promise<unknown>>(),
              };
              c.mutation = pending;
              try {
                if (!c.active || current !== c) fail("GATE_REVOKED");
                if (d1) {
                  const sources = saved.resources.filter(
                    (r) => r.role === "source-database" && r.namespace === null,
                  );
                  if (sources.length !== 1 || !service.prepareD1Restore)
                    fail("INVALID_PORT");
                  const prepared = parse(
                    d1PreparationSchema,
                    structuredClone(
                      await service.prepareD1Restore({ leaseId, mutationId }),
                    ),
                  );
                  const intent = prepared.intent;
                  if (
                    prepared.mutationId !== mutationId ||
                    encode(intent).byteLength > 4096 ||
                    prepared.intentSha256 !== (await digest(encode(intent))) ||
                    intent.operationId !== saved.operationId ||
                    intent.scopeHash !== scopeHash ||
                    intent.writeId !== write.writeId ||
                    intent.resourceId !== write.resourceId ||
                    intent.requestHash !== write.requestHash ||
                    intent.sourceResourceId !== sources[0].resourceId ||
                    intent.snapshotSha256 !== saved.snapshotSha256 ||
                    intent.beforeSnapshotSha256 !==
                      (await digest(
                        encode({
                          schema: [],
                          tables: [],
                          foreignKeyViolations: 0,
                        }),
                      )) ||
                    canonical(intent.epoch) !== canonical(saved.epoch)
                  )
                    fail("ARTIFACT_MISMATCH");
                  pending.effects++;
                  await c.check();
                  if (!c.active || current !== c || pending.revoked)
                    fail("GATE_REVOKED");
                } else if (original) {
                  if (!service.prepareOriginalRestore) fail("INVALID_PORT");
                  const prepared = parse(
                    originalPreparationSchema,
                    structuredClone(
                      await service.prepareOriginalRestore({
                        leaseId,
                        mutationId,
                      }),
                    ),
                  );
                  const intent = prepared.intent;
                  if (
                    prepared.mutationId !== mutationId ||
                    encode(intent).byteLength > 4096 ||
                    prepared.intentSha256 !== (await digest(encode(intent))) ||
                    intent.operationId !== saved.operationId ||
                    intent.scopeHash !== scopeHash ||
                    intent.writeId !== write.writeId ||
                    intent.resourceId !== write.resourceId ||
                    canonical(intent.namespace) !==
                      canonical(write.namespace) ||
                    intent.requestHash !== write.requestHash ||
                    canonical(intent.epoch) !== canonical(saved.epoch) ||
                    !validKey(intent.key) ||
                    (write.namespace !== null &&
                      !intent.key.startsWith(write.namespace.prefix)) ||
                    (await digest(
                      encode({ key: intent.key, sha256: intent.sha256 }),
                    )) !== write.requestHash
                  )
                    fail("ARTIFACT_MISMATCH");
                  pending.effects++;
                  await c.check();
                  if (!c.active || current !== c || pending.revoked)
                    fail("GATE_REVOKED");
                }
                const value = await mutation();
                pending.accepting = false;
                const outcomes = await Promise.allSettled([...pending.tasks]);
                const failure =
                  outcomes.find(
                    (v) =>
                      v.status === "rejected" &&
                      v.reason instanceof ProductionBackupError,
                  ) ?? outcomes.find((v) => v.status === "rejected");
                if (failure?.status === "rejected") throw failure.reason;
                await c.check();
                // A root D1 call without a concrete registered independent verifier
                // cannot produce a receipt merely because its callback returned.
                if (pending.effects === 0) fail("CAPTURE_INCOMPLETE");
                const committed = await service.commitMutation({
                  leaseId,
                  mutationId,
                });
                await evidence(committed.evidence, saved, scopeHash, leaseId);
                await c.check();
                return {
                  value,
                  receipt: validateReceipt(committed.receipt, write, before),
                };
              } catch (error) {
                pending.accepting = false;
                pending.revoked = true;
                const drained = await Promise.allSettled([...pending.tasks]);
                const security = drained.find(
                  (v) =>
                    v.status === "rejected" &&
                    v.reason instanceof ProductionBackupError,
                );
                if (security?.status === "rejected") throw security.reason;
                if (error instanceof ProductionBackupError) throw error;
                if (pending.effects > 0) {
                  await service.reconcileMutation({ leaseId, mutationId });
                  await c.check();
                  const receipt = await service.readMutation({
                    leaseId,
                    write,
                  });
                  await c.check();
                  if (receipt) validateReceipt(receipt, write, before);
                }
                // Keep the original lost acknowledgment. The producer resolves the
                // durable receipt; we never invent a generic callback return value.
                throw error;
              } finally {
                pending.accepting = false;
                pending.revoked = true;
                await Promise.allSettled([...pending.tasks]);
                if (c.mutation === pending) c.mutation = null;
              }
            } finally {
              mutationStarting = false;
            }
          },
        };
        let failed = false,
          error: unknown,
          value: T | undefined;
        try {
          value = await work(native);
          await c.check();
        } catch (e) {
          failed = true;
          error = e;
        } finally {
          c.active = false;
          if (c.mutation) {
            c.mutation.accepting = false;
            c.mutation.revoked = true;
          }
          await Promise.allSettled([...c.tasks]);
          current = null;
        }
        unresolvedAcquisition = {
          acquireId,
          scopeHash,
          release: { leaseId, sequence: c.last.sequence },
        };
        try {
          await service.release(leaseId);
          unresolvedAcquisition = null;
        } catch (e) {
          let recovered = false;
          if (
            e instanceof ProductionBackupError &&
            e.code === "CAPTURE_INCOMPLETE"
          ) {
            // A known pending mutation refuses release before dispatch. Retain
            // its held ID for receipt recovery and the original lost IO ACK.
            unresolvedAcquisition = { acquireId, scopeHash };
          } else if (
            e instanceof ProductionBackupError &&
            (!failed || !(error instanceof ProductionBackupError))
          ) {
            // A malformed RPC response does not prove the lease is held. Keep
            // its terminal-lookup marker and preserve the safety refusal.
            failed = true;
            error = e;
          }
          if (!(e instanceof ProductionBackupError) && service.readRelease) {
            try {
              await resolveRelease();
              recovered = true;
            } catch (recoveryError) {
              // Preserve the original failure and resolve the persisted release
              // before any later acquisition, including a lost lookup ACK.
              if (
                recoveryError instanceof ProductionBackupError &&
                (!failed || !(error instanceof ProductionBackupError))
              ) {
                failed = true;
                error = recoveryError;
              }
            }
          }
          if (!failed && !recovered) {
            failed = true;
            error = e;
          }
        }
        if (failed) throw error;
        return value as T;
      } finally {
        reserving = false;
      }
    },
  });
  return Object.freeze({ consistency, writes });
}
