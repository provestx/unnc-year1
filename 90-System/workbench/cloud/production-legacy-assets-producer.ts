import { z } from "zod";
import {
  ProductionBackupError,
  productionBackupCanonicalJson as canonical,
  productionBackupDigest as digest,
  type BackupCryptoPort,
  type BackupMutationGate,
  type BackupResourceIdentity,
  type ProtectedArtifactMetadata,
  type ProtectedArtifactRecord,
  type ProtectedArtifactRepository,
} from "./production-backup";
import {
  legacyAssetArtifactScope,
  type LegacyAssetBytesPort,
  type LegacyAssetCoveragePort,
  type LegacyAssetManifest,
} from "./production-backup-projection";
import {
  releaseSnapshotSchema,
  type ReleaseMaintenanceSnapshot,
} from "../lib/access/release-maintenance";
import { sha256, uuid } from "../lib/stage2-contracts";

// Explicit server ports only; no provider/key discovery, schema creation,
// resource provisioning, role change, deployment or production admission.
export type LegacyAssetsProducerLimits = {
  maxObjects: number;
  maxObjectBytes: number;
  maxTotalBytes: number;
  maxPlaintextBytes: number;
  maxArtifactBytes: number;
  maxJournalBytes: number;
};
export type LegacyAssetsProducerScope = {
  format: "unnc-legacy-assets-producer-scope-v1";
  operationId: string;
  snapshotSha256: string;
  artifactRef: string;
  source: {
    resourceId: string;
    namespace: BackupResourceIdentity["namespace"] | null;
    version: string;
  };
  target: {
    resourceId: string;
    namespace: BackupResourceIdentity["namespace"] | null;
    version: string;
  };
  repository: {
    resourceId: string;
    namespace: BackupResourceIdentity["namespace"] | null;
  };
  epoch: ReleaseMaintenanceSnapshot;
  resources: readonly {
    role: string;
    resourceId: string;
    namespace: BackupResourceIdentity["namespace"] | null;
  }[];
};
export type LegacyAssetsNativeWrite = {
  writeId: string;
  resourceId: string;
  namespace: BackupResourceIdentity["namespace"] | null;
  requestHash: string;
  condition: "create-only" | "cas";
};
export type LegacyAssetsProducerSession = BackupMutationGate & {
  scope: LegacyAssetsProducerScope;
  scopeHash: string;
  check(): Promise<NativeAssetsFenceEvidence>;
  mutate(
    input: LegacyAssetsNativeWrite,
    mutation: () => Promise<unknown>,
  ): Promise<void>;
};
// A session is usable only within its native exclusive-scope callback. This
// witness cannot be fabricated from a matching scope object or retained after
// the callback returns. The native provider still must be genuinely installed.
const activeProducerSessions = new WeakMap<
  object,
  ReadonlyMap<string, BackupResourceIdentity>
>();
export async function assertActiveLegacyAssetsProducerSession(
  session: LegacyAssetsProducerSession,
): Promise<void> {
  if (!session || !activeProducerSessions.has(session)) fail("GATE_REVOKED");
  await session.check();
  if (!activeProducerSessions.has(session)) fail("GATE_REVOKED");
}
export async function assertLegacyAssetsSessionResource(
  session: LegacyAssetsProducerSession,
  role: string,
  resourceId: string,
  handle: object,
): Promise<void> {
  await assertActiveLegacyAssetsProducerSession(session);
  const bound = activeProducerSessions.get(session)?.get(role);
  if (!bound || bound.resourceId !== resourceId || bound.handle !== handle)
    fail("INVALID_PORT");
}
export type NativeAssetsFenceEvidence = {
  recordBytes: Uint8Array;
  sha256: string;
};
export type NativeAssetsMutationReceipt = {
  scopeHash: string;
  operationId: string;
  leaseId: string;
  writeId: string;
  resourceId: string;
  namespace: BackupResourceIdentity["namespace"] | null;
  requestHash: string;
  condition: "create-only" | "cas";
  outcome: "applied" | "conflict";
  beforeSequence: number;
  afterSequence: number;
  recordSha256: string;
};
export type NativeAssetsFenceSession = {
  // Native provider must exclude ALL other scope writers for the entire
  // callback, not just check a version string before a mutation.
  readEvidence(): Promise<NativeAssetsFenceEvidence>;
  mutate<T>(
    input: LegacyAssetsNativeWrite,
    mutation: () => Promise<T>,
  ): Promise<{ value: T; receipt: NativeAssetsMutationReceipt }>;
  // Durable receipt, bound to the same native guard, used after transport loss.
  readMutation(
    input: LegacyAssetsNativeWrite,
  ): Promise<NativeAssetsMutationReceipt | null>;
};
export interface NativeAssetsConsistencyPort {
  identity: BackupResourceIdentity;
  withExclusiveScope<T>(
    scope: LegacyAssetsProducerScope,
    scopeHash: string,
    work: (session: NativeAssetsFenceSession) => Promise<T>,
  ): Promise<T>;
}
export interface LegacyAssetsOperationStore {
  identity: BackupResourceIdentity;
  read(operationId: string): Promise<Uint8Array | null>;
  readArtifactOwner(ref: string): Promise<Uint8Array | null>;
  compareAndSwapArtifactOwner(
    ref: string,
    previousSha256: string | null,
    next: Uint8Array,
  ): Promise<"applied" | "conflict">;
  // Persisted CAS only; the producer also reads back the exact bytes.
  compareAndSwap(
    operationId: string,
    previousSha256: string | null,
    next: Uint8Array,
  ): Promise<"applied" | "conflict">;
}
export type LegacyAssetsTargetPort = {
  reader: LegacyAssetBytesPort;
  // Actual physical key; no overwrite, and no writing outside the exact scope.
  putIfAbsent(
    key: string,
    bytes: Uint8Array,
    gate: BackupMutationGate,
  ): Promise<void>;
};
export type ProductionLegacyAssetsProducerOptions = {
  source: LegacyAssetBytesPort;
  sourceVersion: string;
  target: LegacyAssetsTargetPort;
  targetVersion: string;
  repository: ProtectedArtifactRepository;
  crypto: BackupCryptoPort;
  epoch(): Promise<ReleaseMaintenanceSnapshot>;
  artifactRef: string;
  persistence: LegacyAssetsOperationStore;
  consistency: NativeAssetsConsistencyPort;
  limits: LegacyAssetsProducerLimits;
  // Explicit [] means ASSETS-only. A root aggregate must declare every
  // additional physical resource, and its native provider must guard them all.
  additionalResources: readonly {
    role: string;
    identity: BackupResourceIdentity;
  }[];
};
const count = z.number().int().nonnegative().safe(),
  positive = count.positive();
const instant = z.string().min(1).max(200);
const namespaceSchema = z
  .object({
    prefix: z.string().min(1).max(500),
    evidenceRef: z.string().min(1).max(500),
  })
  .strict();
const nativeStateSchema = z
  .object({
    format: z.literal("unnc-native-assets-write-fence-v1"),
    scopeHash: sha256,
    operationId: uuid,
    leaseId: uuid,
    state: z.literal("held"),
    sequence: count,
    storeResourceId: instant,
    sourceAnchor: z
      .object({
        kind: z.enum(["immutable-deployment", "native-inventory-generation"]),
        revision: instant,
        evidenceRef: instant,
      })
      .strict(),
  })
  .strict();
type NativeState = z.infer<typeof nativeStateSchema>;
const metadataSchema = z
  .object({
    format: z.literal("unnc-protected-backup-v1"),
    ciphertextSha256: sha256,
    ciphertextBytes: count,
    plaintextSha256: sha256,
    plaintextBytes: count,
    aadSha256: sha256,
  })
  .strict();
const entrySchema = z
  .object({ key: z.string().min(1).max(1024), sha256, bytes: count })
  .strict();
const manifestSchema = z
  .object({
    format: z.literal("unnc-legacy-assets-v1"),
    sourceResourceId: instant,
    targetResourceId: instant,
    revision: instant,
    entries: z.array(entrySchema),
  })
  .strict();
const operationSchema = z
  .object({
    format: z.literal("unnc-legacy-assets-producer-operation-v1"),
    operationId: uuid,
    scopeHash: sha256,
    sourceAnchorSha256: sha256,
    phase: z.enum(["reserved", "artifact_persisted", "complete"]),
    artifact: metadataSchema.optional(),
  })
  .strict()
  .refine((op) =>
    op.phase === "reserved"
      ? op.artifact === undefined
      : op.artifact !== undefined,
  );
type Operation = z.infer<typeof operationSchema>;
const artifactOwnerSchema = z
  .object({
    format: z.literal("unnc-legacy-assets-producer-artifact-owner-v1"),
    operationId: uuid,
    scopeHash: sha256,
    sourceAnchorSha256: sha256,
    phase: z.enum(["reserved", "complete"]),
  })
  .strict();
const encoder = new TextEncoder();
const encode = (v: unknown) => encoder.encode(canonical(v));
function fail(
  code: ProductionBackupError["code"] = "CAPTURE_INCOMPLETE",
): never {
  throw new ProductionBackupError(code);
}
function parse<T>(schema: z.ZodType<T>, v: unknown): T {
  const result = schema.safeParse(v);
  return result.success ? result.data : fail();
}
function decode(raw: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  } catch {
    return fail();
  }
}
function same(a: unknown, b: unknown) {
  if (canonical(a) !== canonical(b)) fail("ARTIFACT_MISMATCH");
}
function key(v: unknown): v is string {
  return (
    typeof v === "string" &&
    v.length > 0 &&
    v.length <= 1024 &&
    !/^[\/]|[\\\u0000-\u001f]/.test(v) &&
    !v.split("/").some((p) => p === "." || p === "..")
  );
}
function identity(raw: BackupResourceIdentity): BackupResourceIdentity {
  if (
    !raw ||
    typeof raw.resourceId !== "string" ||
    !raw.resourceId ||
    raw.resourceId.length > 200 ||
    !raw.handle ||
    typeof raw.handle !== "object"
  )
    fail("INVALID_PORT");
  if (raw.namespace) {
    const ns = parse(namespaceSchema, raw.namespace);
    if (!key(ns.prefix) || !ns.prefix.endsWith("/")) fail("INVALID_PORT");
  }
  return Object.freeze({
    resourceId: raw.resourceId,
    handle: raw.handle,
    ...(raw.namespace
      ? { namespace: Object.freeze({ ...raw.namespace }) }
      : {}),
  });
}
const tuple = (p: BackupResourceIdentity) => ({
  resourceId: p.resourceId,
  namespace: p.namespace ?? null,
});
function freezeScope<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freezeScope(child);
    Object.freeze(value);
  }
  return value;
}
const physicalAlias = (a: BackupResourceIdentity, b: BackupResourceIdentity) =>
  a.resourceId === b.resourceId || a.handle === b.handle;
const disjoint = (a: BackupResourceIdentity, b: BackupResourceIdentity) =>
  !!a.namespace &&
  !!b.namespace &&
  !a.namespace.prefix.startsWith(b.namespace.prefix) &&
  !b.namespace.prefix.startsWith(a.namespace.prefix);
function bindReader(p: LegacyAssetBytesPort): LegacyAssetBytesPort {
  if (!p || ![p.version, p.list, p.read].every((f) => typeof f === "function"))
    fail("INVALID_PORT");
  return {
    identity: identity(p.identity),
    version: p.version.bind(p),
    list: p.list.bind(p),
    read: p.read.bind(p),
  };
}
function copyRecord(r: ProtectedArtifactRecord | null) {
  if (r === null) return null;
  if (!r || !(r.ciphertext instanceof Uint8Array)) fail();
  return {
    ciphertext: Uint8Array.from(r.ciphertext),
    metadata: parse(metadataSchema, structuredClone(r.metadata)),
  };
}

export function createProductionLegacyAssetsProducer(
  options: ProductionLegacyAssetsProducerOptions,
) {
  if (
    !options ||
    ![
      options.epoch,
      options.repository?.read,
      options.repository?.put,
      options.crypto?.seal,
      options.crypto?.open,
      options.persistence?.read,
      options.persistence?.readArtifactOwner,
      options.persistence?.compareAndSwapArtifactOwner,
      options.persistence?.compareAndSwap,
      options.consistency?.withExclusiveScope,
      options.target?.putIfAbsent,
    ].every((f) => typeof f === "function") ||
    options.crypto.format !== "aes-256-gcm-v1"
  )
    fail("INVALID_PORT");
  const limits = parse(
    z
      .object({
        maxObjects: positive,
        maxObjectBytes: positive,
        maxTotalBytes: positive,
        maxPlaintextBytes: positive,
        maxArtifactBytes: positive,
        maxJournalBytes: positive,
      })
      .strict(),
    options.limits,
  );
  const source = bindReader(options.source),
    target = bindReader(options.target.reader),
    repository = {
      ...options.repository,
      identity: identity(options.repository.identity),
      read: options.repository.read.bind(options.repository),
      put: options.repository.put.bind(options.repository),
    };
  const crypto = {
      ...options.crypto,
      seal: options.crypto.seal.bind(options.crypto),
      open: options.crypto.open.bind(options.crypto),
    },
    persistence = {
      ...options.persistence,
      identity: identity(options.persistence.identity),
      read: options.persistence.read.bind(options.persistence),
      readArtifactOwner: options.persistence.readArtifactOwner.bind(
        options.persistence,
      ),
      compareAndSwapArtifactOwner:
        options.persistence.compareAndSwapArtifactOwner.bind(
          options.persistence,
        ),
      compareAndSwap: options.persistence.compareAndSwap.bind(
        options.persistence,
      ),
    },
    consistency = {
      identity: identity(options.consistency.identity),
      withExclusiveScope: options.consistency.withExclusiveScope.bind(
        options.consistency,
      ),
    };
  const readEpoch = options.epoch.bind(options),
    writeTarget = options.target.putIfAbsent.bind(options.target),
    sourceVersion = parse(instant, options.sourceVersion),
    targetVersion = parse(instant, options.targetVersion),
    artifactRef = options.artifactRef;
  if (
    !key(artifactRef) ||
    !repository.identity.namespace ||
    !artifactRef.startsWith(repository.identity.namespace.prefix) ||
    !target.identity.namespace
  )
    fail("INVALID_PORT");
  if (
    physicalAlias(source.identity, target.identity) ||
    physicalAlias(repository.identity, target.identity) ||
    (physicalAlias(source.identity, repository.identity) &&
      !disjoint(source.identity, repository.identity))
  )
    fail("RESOURCE_ALIAS");
  if (
    !Array.isArray(options.additionalResources) ||
    options.additionalResources.length > 64
  )
    fail("INVALID_PORT");
  const declared = [
    { role: "source-assets", identity: source.identity },
    { role: "target-assets", identity: target.identity },
    { role: "protected-repository", identity: repository.identity },
    { role: "operation-store", identity: persistence.identity },
    { role: "native-fence", identity: consistency.identity },
    ...options.additionalResources.map((r) => ({
      role: parse(instant, r.role),
      identity: identity(r.identity),
    })),
  ];
  if (new Set(declared.map((r) => r.role)).size !== declared.length)
    fail("INVALID_PORT");
  for (const a of declared.filter((r) => r.role.startsWith("source-")))
    for (const b of declared.filter((r) => r.role.startsWith("target-")))
      if (physicalAlias(a.identity, b.identity)) fail("RESOURCE_ALIAS");
  const resources = declared
    .map((r) => ({ role: r.role, ...tuple(r.identity) }))
    .sort((a, b) => a.role.localeCompare(b.role));
  let busy = false;
  return Object.freeze({
    async withSession<T>(
      request: { snapshotSha256: string; operationId: string },
      work: (
        port: LegacyAssetCoveragePort,
        session: LegacyAssetsProducerSession,
      ) => Promise<T>,
    ): Promise<T> {
      if (busy || typeof work !== "function") fail("INVALID_PORT");
      request = freezeScope(
        parse(
          z.object({ snapshotSha256: sha256, operationId: uuid }).strict(),
          request,
        ),
      );
      busy = true;
      try {
        const epoch = parse(releaseSnapshotSchema, await readEpoch());
        if (epoch.state !== "closed" || epoch.manifestHash === null)
          fail("OPEN_OR_CHANGED_EPOCH");
        const scope: LegacyAssetsProducerScope = freezeScope({
          format: "unnc-legacy-assets-producer-scope-v1",
          ...request,
          artifactRef,
          source: { ...tuple(source.identity), version: sourceVersion },
          target: { ...tuple(target.identity), version: targetVersion },
          repository: tuple(repository.identity),
          epoch,
          resources: structuredClone(resources),
        });
        const scopeHash = await digest(encode(scope));
        return await consistency.withExclusiveScope(
          scope,
          scopeHash,
          async (native) => {
            if (
              !native ||
              typeof native.readEvidence !== "function" ||
              typeof native.mutate !== "function" ||
              typeof native.readMutation !== "function"
            )
              fail("INVALID_PORT");
            let active = true,
              lease: NativeState | null = null,
              lastSequence = 0;
            const readNative = native.readEvidence.bind(native),
              mutateNative = native.mutate.bind(native),
              readMutation = native.readMutation.bind(native);
            async function check(): Promise<{
              state: NativeState;
              hash: string;
              recordBytes: Uint8Array;
            }> {
              if (!active) fail("GATE_REVOKED");
              if (
                canonical(parse(releaseSnapshotSchema, await readEpoch())) !==
                canonical(epoch)
              )
                fail("OPEN_OR_CHANGED_EPOCH");
              if (!active) fail("GATE_REVOKED");
              const raw = await readNative();
              if (!raw || !(raw.recordBytes instanceof Uint8Array)) fail();
              if (raw.recordBytes.byteLength > limits.maxJournalBytes)
                fail("CAPTURE_LIMIT");
              const saved = Uint8Array.from(raw.recordBytes);
              if (
                saved.byteLength > limits.maxJournalBytes ||
                (await digest(saved)) !== raw.sha256
              )
                fail();
              const state = parse(nativeStateSchema, decode(saved));
              if (
                state.scopeHash !== scopeHash ||
                state.operationId !== request.operationId ||
                state.storeResourceId !== consistency.identity.resourceId ||
                state.sequence < lastSequence
              )
                fail("OPEN_OR_CHANGED_EPOCH");
              if (lease) {
                same(state.leaseId, lease.leaseId);
                same(state.sourceAnchor, lease.sourceAnchor);
              } else {
                lease = state;
                if (
                  state.sourceAnchor.kind === "immutable-deployment" &&
                  state.sourceAnchor.revision !== sourceVersion
                )
                  fail();
              }
              lastSequence = state.sequence;
              if (
                canonical(parse(releaseSnapshotSchema, await readEpoch())) !==
                canonical(epoch)
              )
                fail("OPEN_OR_CHANGED_EPOCH");
              if (!active) fail("GATE_REVOKED");
              return { state, hash: raw.sha256, recordBytes: saved };
            }
            const gate: BackupMutationGate = Object.freeze({
              async run<U>(mutation: () => Promise<U>) {
                await check();
                if (!active) fail("GATE_REVOKED");
                const value = await mutation();
                await check();
                return value;
              },
            });
            async function performWrite(
              input: LegacyAssetsNativeWrite,
              mutation: () => Promise<unknown>,
            ): Promise<void> {
              if (
                !key(input.writeId) ||
                !sha256.safeParse(input.requestHash).success ||
                !["create-only", "cas"].includes(input.condition) ||
                !scope.resources.some(
                  (r) =>
                    r.resourceId === input.resourceId &&
                    canonical(r.namespace) === canonical(input.namespace),
                )
              )
                fail("INVALID_PORT");
              const before = await check();
              if (!active) fail("GATE_REVOKED");
              let receipt: NativeAssetsMutationReceipt | null;
              try {
                const result = await mutateNative(
                  structuredClone(input),
                  async () => {
                    await check();
                    if (!active) fail("GATE_REVOKED");
                    return mutation();
                  },
                );
                receipt = result?.receipt ?? null;
              } catch (error) {
                // Security failures are never recast as lost acknowledgments.
                if (error instanceof ProductionBackupError) throw error;
                await check();
                receipt = await gate.run(() =>
                  readMutation(structuredClone(input)),
                );
                if (!receipt) fail("PORT_FAILURE");
              }
              const after = await check();
              if (
                !receipt ||
                receipt.scopeHash !== scopeHash ||
                receipt.operationId !== request.operationId ||
                receipt.leaseId !== before.state.leaseId ||
                receipt.writeId !== input.writeId ||
                receipt.resourceId !== input.resourceId ||
                canonical(receipt.namespace) !== canonical(input.namespace) ||
                receipt.requestHash !== input.requestHash ||
                receipt.condition !== input.condition ||
                receipt.beforeSequence !== before.state.sequence ||
                receipt.afterSequence !== after.state.sequence ||
                receipt.afterSequence !== receipt.beforeSequence + 1 ||
                receipt.recordSha256 !== after.hash
              )
                fail("CAPTURE_INCOMPLETE");
              if (receipt.outcome !== "applied") fail("PORT_FAILURE");
            }
            let writeTail: Promise<void> = Promise.resolve();
            function write(
              input: LegacyAssetsNativeWrite,
              mutation: () => Promise<unknown>,
            ): Promise<void> {
              const saved = freezeScope(structuredClone(input));
              const result = writeTail.then(() =>
                performWrite(saved, mutation),
              );
              writeTail = result.catch(() => undefined);
              return result;
            }
            async function inventory(port: LegacyAssetBytesPort) {
              const raw = await gate.run(() => port.list());
              if (!Array.isArray(raw) || raw.length > limits.maxObjects)
                fail("CAPTURE_LIMIT");
              const entries = raw
                .map((r) => parse(entrySchema, structuredClone(r)))
                .sort((a, b) => a.key.localeCompare(b.key));
              let total = 0;
              const keys = new Set<string>();
              for (const e of entries) {
                if (
                  !key(e.key) ||
                  keys.has(e.key) ||
                  (port.identity.namespace &&
                    !e.key.startsWith(port.identity.namespace.prefix))
                )
                  fail();
                keys.add(e.key);
                total += e.bytes;
                if (
                  e.bytes > limits.maxObjectBytes ||
                  total > limits.maxTotalBytes
                )
                  fail("CAPTURE_LIMIT");
              }
              return entries;
            }
            async function readBytes(port: LegacyAssetBytesPort, k: string) {
              const raw = await gate.run(() => port.read(k));
              if (raw === null) return null;
              if (!(raw instanceof Uint8Array)) fail();
              if (raw.byteLength > limits.maxObjectBytes) fail("CAPTURE_LIMIT");
              const saved = Uint8Array.from(raw);
              if (saved.byteLength > limits.maxObjectBytes)
                fail("CAPTURE_LIMIT");
              return saved;
            }
            async function verifyObject(
              port: LegacyAssetBytesPort,
              e: { key: string; sha256: string; bytes: number },
            ) {
              const saved = await readBytes(port, e.key);
              if (
                !saved ||
                saved.byteLength !== e.bytes ||
                (await digest(saved)) !== e.sha256
              )
                fail("RESTORE_MISMATCH");
              return saved;
            }
            async function readArtifact() {
              return gate.run(async () => {
                const raw = await repository.read(artifactRef, gate);
                if (
                  raw &&
                  (!(raw.ciphertext instanceof Uint8Array) ||
                    raw.ciphertext.byteLength > limits.maxArtifactBytes)
                )
                  fail("CAPTURE_LIMIT");
                return copyRecord(raw);
              });
            }
            async function readOperation() {
              const raw = await gate.run(() =>
                persistence.read(request.operationId),
              );
              if (raw === null) return null;
              if (!(raw instanceof Uint8Array)) fail();
              if (raw.byteLength > limits.maxJournalBytes)
                fail("CAPTURE_LIMIT");
              const saved = Uint8Array.from(raw);
              if (saved.byteLength > limits.maxJournalBytes)
                fail("CAPTURE_LIMIT");
              const op = parse(operationSchema, decode(saved));
              if ((await digest(saved)) !== (await digest(encode(op))))
                fail("ARTIFACT_MISMATCH");
              if (
                op.scopeHash !== scopeHash ||
                op.operationId !== request.operationId
              )
                fail("ARTIFACT_MISMATCH");
              return { bytes: saved, op };
            }
            async function persist(
              previous: { bytes: Uint8Array; op: Operation } | null,
              op: Operation,
            ) {
              const next = encode(op);
              if (next.byteLength > limits.maxJournalBytes)
                fail("CAPTURE_LIMIT");
              const previousSha256 = previous
                ? await digest(previous.bytes)
                : null;
              await write(
                {
                  writeId: `journal:${op.phase}`,
                  ...tuple(persistence.identity),
                  requestHash: await digest(
                    encode({
                      operationId: request.operationId,
                      previousSha256,
                      nextSha256: await digest(next),
                    }),
                  ),
                  condition: "cas",
                },
                () =>
                  persistence.compareAndSwap(
                    request.operationId,
                    previousSha256,
                    next,
                  ),
              );
              const actual = await readOperation();
              if (!actual) fail("PORT_FAILURE");
              same(actual.op, op);
              return actual;
            }
            async function openArtifact(
              record: ProtectedArtifactRecord,
              aad: Uint8Array,
              manifest: LegacyAssetManifest,
              assetScope: unknown,
            ) {
              const metadata = parse(metadataSchema, record.metadata);
              if (
                record.ciphertext.byteLength > limits.maxArtifactBytes ||
                metadata.plaintextBytes > limits.maxPlaintextBytes
              )
                fail("CAPTURE_LIMIT");
              if (
                record.ciphertext.byteLength !== metadata.ciphertextBytes ||
                (await digest(record.ciphertext)) !==
                  metadata.ciphertextSha256 ||
                (await digest(aad)) !== metadata.aadSha256
              )
                fail("ARTIFACT_MISMATCH");
              const raw = await gate.run(() =>
                crypto.open(
                  Uint8Array.from(record.ciphertext),
                  Uint8Array.from(aad),
                ),
              );
              if (
                !(raw instanceof Uint8Array) ||
                raw.byteLength > limits.maxPlaintextBytes
              )
                fail("CAPTURE_LIMIT");
              const plain = Uint8Array.from(raw);
              if (
                plain.byteLength !== metadata.plaintextBytes ||
                (await digest(plain)) !== metadata.plaintextSha256
              )
                fail("ARTIFACT_MISMATCH");
              const graph = parse(
                z
                  .object({
                    format: z.literal("unnc-legacy-assets-protected-v1"),
                    scope: z.unknown(),
                    manifest: manifestSchema,
                    objects: z
                      .array(
                        z
                          .object({
                            key: z.string(),
                            bytes: z.array(z.number().int().min(0).max(255)),
                          })
                          .strict(),
                      )
                      .max(limits.maxObjects),
                  })
                  .strict(),
                decode(plain),
              );
              same(graph.scope, assetScope);
              same(graph.manifest, manifest);
              if (graph.objects.length !== manifest.entries.length) fail();
              const objects = new Map<string, Uint8Array>();
              let total = 0;
              for (const o of graph.objects) {
                if (
                  !key(o.key) ||
                  objects.has(o.key) ||
                  o.bytes.length > limits.maxObjectBytes
                )
                  fail();
                total += o.bytes.length;
                if (total > limits.maxTotalBytes) fail("CAPTURE_LIMIT");
                const expected = manifest.entries.find((e) => e.key === o.key),
                  b = Uint8Array.from(o.bytes);
                if (
                  !expected ||
                  b.byteLength !== expected.bytes ||
                  (await digest(b)) !== expected.sha256
                )
                  fail("ARTIFACT_MISMATCH");
                objects.set(o.key, b);
              }
              return objects;
            }
            const guardedReader = (
              p: LegacyAssetBytesPort,
            ): LegacyAssetBytesPort =>
              Object.freeze({
                identity: p.identity,
                async version() {
                  const v = await gate.run(() => p.version());
                  if (v !== (p === source ? sourceVersion : targetVersion))
                    fail("OPEN_OR_CHANGED_EPOCH");
                  return v;
                },
                list: () => inventory(p),
                read: (k) => {
                  if (
                    !key(k) ||
                    (p.identity.namespace &&
                      !k.startsWith(p.identity.namespace.prefix))
                  )
                    fail("INVALID_PORT");
                  return readBytes(p, k);
                },
              });
            const guardedRepository: ProtectedArtifactRepository =
              Object.freeze({
                ...repository,
                read: (ref) => {
                  if (ref !== artifactRef) fail("INVALID_PORT");
                  return readArtifact();
                },
                put: async () => fail("INVALID_PORT"),
              });
            let capturing = false;
            const port: LegacyAssetCoveragePort = Object.freeze({
              source: guardedReader(source),
              target: guardedReader(target),
              repository: guardedRepository,
              crypto: Object.freeze({
                format: crypto.format,
                seal: (plain: Uint8Array, aad: Uint8Array) =>
                  gate.run(() =>
                    crypto.seal(Uint8Array.from(plain), Uint8Array.from(aad)),
                  ),
                open: (cipher: Uint8Array, aad: Uint8Array) =>
                  gate.run(() =>
                    crypto.open(Uint8Array.from(cipher), Uint8Array.from(aad)),
                  ),
              }),
              epoch: () => gate.run(readEpoch),
              async capture(snapshotSha256: string) {
                if (capturing) fail("INVALID_PORT");
                capturing = true;
                try {
                  if (snapshotSha256 !== request.snapshotSha256)
                    fail("ARTIFACT_MISMATCH");
                  await check();
                  if (
                    (await gate.run(() => source.version())) !==
                      sourceVersion ||
                    (await gate.run(() => target.version())) !== targetVersion
                  )
                    fail("OPEN_OR_CHANGED_EPOCH");
                  let operation = await readOperation();
                  const sourceAnchorSha256 = await digest(
                    encode((await check()).state.sourceAnchor),
                  );
                  if (
                    operation &&
                    operation.op.sourceAnchorSha256 !== sourceAnchorSha256
                  )
                    fail("ARTIFACT_MISMATCH");
                  const ownerBinding = {
                    format:
                      "unnc-legacy-assets-producer-artifact-owner-v1" as const,
                    operationId: request.operationId,
                    scopeHash,
                    sourceAnchorSha256,
                  };
                  async function readOwner() {
                    const raw = await gate.run(() =>
                      persistence.readArtifactOwner(artifactRef),
                    );
                    if (raw === null) return null;
                    if (
                      !(raw instanceof Uint8Array) ||
                      raw.byteLength > limits.maxJournalBytes
                    )
                      fail("CAPTURE_LIMIT");
                    const saved = Uint8Array.from(raw);
                    const actual = parse(artifactOwnerSchema, decode(saved));
                    if (
                      (await digest(saved)) !== (await digest(encode(actual)))
                    )
                      fail("ARTIFACT_MISMATCH");
                    return actual;
                  }
                  const existingOwner = await readOwner();
                  let owner = existingOwner ?? {
                    ...ownerBinding,
                    phase: "reserved" as const,
                  };
                  if (existingOwner) {
                    const { phase, ...binding } = existingOwner;
                    same(binding, ownerBinding);
                    if (
                      phase === "complete" &&
                      operation?.op.phase !== "complete"
                    )
                      fail("ARTIFACT_MISMATCH");
                    // Do not reconstruct a lost operation journal from a cipher.
                    if (
                      !operation &&
                      (phase !== "reserved" || (await readArtifact()))
                    )
                      fail("ARTIFACT_MISMATCH");
                  } else {
                    // An unowned old artifact cannot be adopted into a new op.
                    if (operation || (await readArtifact()))
                      fail("ARTIFACT_MISMATCH");
                    const ownerBytes = encode(owner);
                    if (ownerBytes.byteLength > limits.maxJournalBytes)
                      fail("CAPTURE_LIMIT");
                    await write(
                      {
                        writeId: "owner:create",
                        ...tuple(persistence.identity),
                        requestHash: await digest(
                          encode({
                            artifactRef,
                            ownerSha256: await digest(ownerBytes),
                          }),
                        ),
                        condition: "cas",
                      },
                      () =>
                        persistence.compareAndSwapArtifactOwner(
                          artifactRef,
                          null,
                          ownerBytes,
                        ),
                    );
                    same(await readOwner(), owner);
                  }
                  if (!operation)
                    operation = await persist(null, {
                      format: "unnc-legacy-assets-producer-operation-v1",
                      operationId: request.operationId,
                      scopeHash,
                      sourceAnchorSha256,
                      phase: "reserved",
                    });
                  const entries = await inventory(source),
                    manifest: LegacyAssetManifest = {
                      format: "unnc-legacy-assets-v1",
                      sourceResourceId: source.identity.resourceId,
                      targetResourceId: target.identity.resourceId,
                      revision: sourceVersion,
                      entries,
                    };
                  const assetScope = await legacyAssetArtifactScope({
                      snapshotSha256,
                      manifest,
                      sourceVersion,
                      targetVersion,
                      epoch,
                      repositoryResourceId: repository.identity.resourceId,
                      artifactRef,
                      sourceNamespace: source.identity.namespace,
                      targetNamespace: target.identity.namespace,
                      repositoryNamespace: repository.identity.namespace,
                    }),
                    aad = encode(assetScope);
                  let record = await readArtifact();
                  if (!record) {
                    if (operation.op.phase !== "reserved")
                      fail("ARTIFACT_MISMATCH");
                    const objects = [];
                    for (const e of entries)
                      objects.push({
                        key: e.key,
                        bytes: [...(await verifyObject(source, e))],
                      });
                    same(await inventory(source), entries);
                    const plaintext = encode({
                      format: "unnc-legacy-assets-protected-v1",
                      scope: assetScope,
                      manifest,
                      objects,
                    });
                    if (plaintext.byteLength > limits.maxPlaintextBytes)
                      fail("CAPTURE_LIMIT");
                    const encrypted = await gate.run(() =>
                      crypto.seal(
                        Uint8Array.from(plaintext),
                        Uint8Array.from(aad),
                      ),
                    );
                    if (
                      !(encrypted instanceof Uint8Array) ||
                      encrypted.byteLength > limits.maxArtifactBytes
                    )
                      fail("CAPTURE_LIMIT");
                    const ciphertext = Uint8Array.from(encrypted),
                      candidate: ProtectedArtifactRecord = {
                        ciphertext,
                        metadata: {
                          format: "unnc-protected-backup-v1",
                          ciphertextSha256: await digest(ciphertext),
                          ciphertextBytes: ciphertext.byteLength,
                          plaintextSha256: await digest(plaintext),
                          plaintextBytes: plaintext.byteLength,
                          aadSha256: await digest(aad),
                        },
                      };
                    await write(
                      {
                        writeId: "artifact:create",
                        ...tuple(repository.identity),
                        requestHash: await digest(
                          encode({ artifactRef, metadata: candidate.metadata }),
                        ),
                        condition: "create-only",
                      },
                      () =>
                        repository.put(
                          artifactRef,
                          copyRecord(candidate)!,
                          gate,
                        ),
                    );
                    record = await readArtifact();
                    if (!record) fail("PORT_FAILURE");
                    same(record.metadata, candidate.metadata);
                  }
                  const restored = await openArtifact(
                    record,
                    aad,
                    manifest,
                    assetScope,
                  );
                  if (operation.op.artifact)
                    same(operation.op.artifact, record.metadata);
                  if (operation.op.phase === "reserved")
                    operation = await persist(operation, {
                      ...operation.op,
                      phase: "artifact_persisted",
                      artifact: record.metadata,
                    });
                  const prefix = target.identity.namespace!.prefix,
                    expectedTarget = entries.map((e) => ({
                      ...e,
                      key: prefix + e.key,
                    }));
                  if (expectedTarget.some((e) => !key(e.key)))
                    fail("CAPTURE_INCOMPLETE");
                  const present = await inventory(target);
                  for (const e of present) {
                    const expected = expectedTarget.find(
                      (x) => x.key === e.key,
                    );
                    if (!expected || canonical(expected) !== canonical(e))
                      fail("TARGET_NOT_EMPTY");
                    await verifyObject(target, e);
                  }
                  for (const e of expectedTarget) {
                    const actual = await readBytes(target, e.key);
                    if (actual) {
                      if (
                        actual.byteLength !== e.bytes ||
                        (await digest(actual)) !== e.sha256
                      )
                        fail("RESTORE_MISMATCH");
                      continue;
                    }
                    if (operation.op.phase === "complete")
                      fail("RESTORE_MISMATCH");
                    const data = restored.get(e.key.slice(prefix.length));
                    if (!data) fail();
                    await write(
                      {
                        writeId: `target:${await digest(encoder.encode(e.key))}`,
                        ...tuple(target.identity),
                        requestHash: await digest(encode(e)),
                        condition: "create-only",
                      },
                      () => writeTarget(e.key, Uint8Array.from(data), gate),
                    );
                    await verifyObject(target, e);
                  }
                  same(await inventory(source), entries);
                  same(
                    await inventory(target),
                    expectedTarget.sort((a, b) => a.key.localeCompare(b.key)),
                  );
                  for (const e of entries) await verifyObject(source, e);
                  for (const e of expectedTarget) await verifyObject(target, e);
                  same(await inventory(source), entries);
                  same(await inventory(target), expectedTarget);
                  const finalRecord = await readArtifact();
                  if (!finalRecord) fail();
                  same(finalRecord.metadata, record.metadata);
                  if (
                    (await digest(finalRecord.ciphertext)) !==
                    record.metadata.ciphertextSha256
                  )
                    fail("ARTIFACT_MISMATCH");
                  await check();
                  if (operation.op.phase !== "complete")
                    await persist(operation, {
                      ...operation.op,
                      phase: "complete",
                      artifact: record.metadata,
                    });
                  if (owner.phase !== "complete") {
                    const completedOwner = {
                      ...owner,
                      phase: "complete" as const,
                    };
                    const previous = encode(owner),
                      next = encode(completedOwner);
                    if (next.byteLength > limits.maxJournalBytes)
                      fail("CAPTURE_LIMIT");
                    const awaitedOwnerHash = await digest(previous);
                    await write(
                      {
                        writeId: "owner:complete",
                        ...tuple(persistence.identity),
                        condition: "cas",
                        requestHash: await digest(
                          encode({
                            artifactRef,
                            previousSha256: await digest(previous),
                            nextSha256: await digest(next),
                          }),
                        ),
                      },
                      () =>
                        persistence.compareAndSwapArtifactOwner(
                          artifactRef,
                          awaitedOwnerHash,
                          next,
                        ),
                    );
                    owner = completedOwner;
                  }
                  same(await readOwner(), owner);
                  await check();
                  return { manifest: structuredClone(manifest), artifactRef };
                } finally {
                  capturing = false;
                }
              },
            });
            let issuedSession: LegacyAssetsProducerSession | undefined;
            try {
              await check();
              const session: LegacyAssetsProducerSession = Object.freeze({
                scope: freezeScope(structuredClone(scope)),
                scopeHash,
                run: gate.run,
                async check() {
                  const actual = await check();
                  return {
                    recordBytes: Uint8Array.from(actual.recordBytes),
                    sha256: actual.hash,
                  };
                },
                mutate: write,
              });
              issuedSession = session;
              activeProducerSessions.set(
                session,
                new Map(declared.map(({ role, identity }) => [role, identity])),
              );
              const result = await work(port, session);
              await check();
              return result;
            } finally {
              if (issuedSession) activeProducerSessions.delete(issuedSession);
              active = false;
            }
          },
        );
      } finally {
        busy = false;
      }
    },
  });
}
