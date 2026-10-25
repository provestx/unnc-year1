import { z } from "zod";
import {
  ProductionBackupError,
  productionBackupCanonicalJson as canonical,
  productionBackupDigest as digest,
  type BackupObjectMetadata,
  type BackupStoragePort,
} from "./production-backup";
import { createR2BackupStoragePort } from "./production-backup-adapters";
import type { ProductionBackupAggregateStore } from "./production-backup-aggregate";
import type {
  GuardedR2Writes,
  NativeR2Effect,
} from "./production-legacy-assets-providers";
import { sha256, uuid } from "../lib/stage2-contracts";

// Explicit server composition opt-in; these adapters never provision resources.
export const productionBackupAggregateGuardProtocol =
  "unnc-production-backup-aggregate-guard-v1" as const;
const encode = (value: unknown) => new TextEncoder().encode(canonical(value));
const count = z.number().int().nonnegative().safe();
const label = z.string().min(1).max(1024);
const namespace = z.object({ prefix: label, evidenceRef: label }).strict();
const artifact = z
  .object({
    format: z.literal("unnc-protected-backup-v1"),
    ciphertextSha256: sha256,
    ciphertextBytes: count,
    plaintextSha256: sha256,
    plaintextBytes: count,
    aadSha256: sha256,
    ref: label,
    repositoryResourceId: label,
  })
  .strict();
const core = z
  .object({
    sourceRevision: z.string().regex(/^[a-f0-9]{40}$/),
    closedRevision: label,
    manifestHash: sha256,
    deploymentRevision: label,
    contentSha256: sha256,
    proofSha256: sha256,
    sourceResourceIds: z.array(label),
    targetResourceIds: z.array(label),
    tableCount: count,
    rowCount: count,
    objectCount: count,
    objectBytes: count,
    jobCount: count,
    jobMode: z.literal("durable-outbox"),
    absentStores: z.array(z.enum(["originals", "clean"])),
    actualIndependentReadback: z.literal(true),
    protectedArtifactPersisted: z.literal(true),
    protectedArtifact: artifact,
    grantsProductionAdmission: z.literal(false),
  })
  .strict();
const evidence = z
  .object({
    sourceResourceId: label,
    sourceVersion: label,
    targetResourceId: label,
    targetVersion: label,
    snapshotSha256: sha256,
    manifestSha256: sha256,
    byteGraphSha256: sha256,
    closedRevision: label,
    manifestHash: sha256,
    deploymentRevision: label,
    sourceNamespace: namespace.nullable(),
    targetNamespace: namespace.nullable(),
    repositoryNamespace: namespace.nullable(),
    artifact,
  })
  .strict();
const application = z
  .object({
    complete: z.literal(true),
    schemaProfile: z.enum([
      "stage8-6264621",
      "legacy-0005-6264621",
      "daily-0012-v1",
      "personal-0013-v1",
    ]),
    snapshotSha256: sha256,
    rows: count,
    jobs: count,
    objectReferences: count,
    legacyAssets: z
      .object({
        state: z.literal("covered"),
        manifestSha256: sha256,
        entries: count,
        evidence,
      })
      .strict(),
    grantsProductionAdmission: z.literal(false),
  })
  .strict();
const common = {
  operationId: uuid,
  sourceRevision: z.string().regex(/^[a-f0-9]{40}$/),
  scopeHash: sha256,
  snapshotSha256: sha256,
  core,
  grantsProductionAdmission: z.literal(false),
};
const recordSchema = z.union([
  z
    .object({
      ...common,
      format: z.literal("unnc-production-backup-prepared-v1"),
      phase: z.literal("core-prepared"),
      preparedSha256: sha256,
    })
    .strict(),
  z
    .object({
      ...common,
      format: z.literal("unnc-production-backup-aggregate-v1"),
      application,
      aggregateSha256: sha256,
    })
    .strict(),
]);
function fail(
  code: ProductionBackupError["code"] = "ARTIFACT_MISMATCH",
): never {
  throw new ProductionBackupError(code);
}
function same(a: unknown, b: unknown) {
  if (canonical(a) !== canonical(b)) fail();
}
function key(value: string) {
  if (
    typeof value !== "string" ||
    !value ||
    value.length > 1024 ||
    /^[\/]|[\\\u0000-\u001f\u007f]/.test(value) ||
    value.split("/").some((part) => !part || part === "." || part === "..")
  )
    fail("INVALID_PORT");
  return value;
}
function prefix(value: string) {
  if (!value?.endsWith("/") || value.length > 500) fail("INVALID_PORT");
  key(value.slice(0, -1));
  return value;
}
export async function parseProductionBackupAggregateRecord(
  bytes: Uint8Array,
  maxBytes: number,
) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > maxBytes)
    fail("CAPTURE_LIMIT");
  let raw: unknown, text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    raw = JSON.parse(text);
  } catch {
    fail();
  }
  same(canonical(raw), text);
  const result = recordSchema.safeParse(raw);
  if (!result.success) fail();
  const record = result.data,
    body: Record<string, unknown> = { ...record };
  const hash =
    record.format === "unnc-production-backup-prepared-v1"
      ? record.preparedSha256
      : record.aggregateSha256;
  delete body.preparedSha256;
  delete body.aggregateSha256;
  same(await digest(encode(body)), hash);
  same(record.sourceRevision, record.core.sourceRevision);
  const coreBody: Record<string, unknown> = { ...record.core };
  delete coreBody.proofSha256;
  same(record.core.proofSha256, await digest(encode(coreBody)));
  if (record.format === "unnc-production-backup-aggregate-v1") {
    const e = record.application.legacyAssets.evidence;
    same(record.application.snapshotSha256, record.snapshotSha256);
    same(e.snapshotSha256, record.snapshotSha256);
    same(record.application.legacyAssets.manifestSha256, e.manifestSha256);
    for (const field of [
      "closedRevision",
      "manifestHash",
      "deploymentRevision",
    ] as const)
      same(e[field], record.core[field]);
  }
  return record;
}
export async function verifyProductionBackupAggregateProgression(
  previous: Uint8Array | null,
  next: Uint8Array,
  maxBytes: number,
) {
  const value = await parseProductionBackupAggregateRecord(next, maxBytes);
  if (!previous) {
    if (value.format !== "unnc-production-backup-prepared-v1") fail();
  } else {
    const old = await parseProductionBackupAggregateRecord(previous, maxBytes);
    if (
      old.format !== "unnc-production-backup-prepared-v1" ||
      value.format !== "unnc-production-backup-aggregate-v1"
    )
      fail();
    for (const field of [
      "operationId",
      "sourceRevision",
      "scopeHash",
      "snapshotSha256",
      "core",
    ] as const)
      same(old[field], value[field]);
  }
  return value;
}
function normalizedHttp(value: R2HTTPMetadata | undefined) {
  return Object.fromEntries(
    Object.entries(value ?? {})
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v]),
  );
}
async function inspect(bucket: R2Bucket, path: string, max: number) {
  const object = await bucket.get(path);
  if (!object) return null;
  if (
    object.key !== path ||
    !object.etag ||
    !Number.isSafeInteger(object.size) ||
    object.size < 0 ||
    object.size > max
  )
    fail("CAPTURE_LIMIT");
  const reader = object.body.getReader(),
    chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      length += part.value.byteLength;
      if (length > max || length > object.size) fail("CAPTURE_LIMIT");
      chunks.push(Uint8Array.from(part.value));
    }
  } finally {
    reader.releaseLock();
  }
  if (length !== object.size) fail("CAPTURE_INCOMPLETE");
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const metadataSha256 = await digest(
    encode({
      customMetadata: object.customMetadata ?? {},
      httpMetadata: normalizedHttp(object.httpMetadata),
    }),
  );
  return {
    bytes,
    object,
    observation: {
      etag: object.etag,
      sha256: await digest(bytes),
      bytes: length,
      metadataSha256,
    },
  };
}
export function createR2ProductionBackupAggregateStore(config: {
  bucket: R2Bucket;
  resourceId: string;
  prefix: string;
  evidenceRef: string;
  maxRecordBytes: number;
  writes: GuardedR2Writes;
}): ProductionBackupAggregateStore {
  if (
    !config ||
    !config.bucket ||
    typeof config.bucket.get !== "function" ||
    typeof config.bucket.put !== "function" ||
    typeof config.writes?.run !== "function" ||
    !Number.isSafeInteger(config.maxRecordBytes) ||
    config.maxRecordBytes < 1024 ||
    config.maxRecordBytes > 1024 * 1024 ||
    !label.safeParse(config.resourceId).success ||
    !label.safeParse(config.evidenceRef).success
  )
    fail("INVALID_PORT");
  const bucket = config.bucket,
    ns = Object.freeze({
      prefix: prefix(config.prefix),
      evidenceRef: config.evidenceRef,
    }),
    max = config.maxRecordBytes,
    writes = config.writes;
  const identity = Object.freeze({
    handle: bucket,
    resourceId: config.resourceId,
    namespace: ns,
  });
  function physical(id: string) {
    if (!uuid.safeParse(id).success) fail("INVALID_PORT");
    return key(ns.prefix + "aggregates/" + id + ".json");
  }
  async function read(id: string) {
    const actual = await inspect(bucket, physical(id), max);
    if (!actual) return null;
    const record = await parseProductionBackupAggregateRecord(
      actual.bytes,
      max,
    );
    same(record.operationId, id);
    same(actual.object.customMetadata, {
      format: "unnc-production-backup-aggregate-cas-v1",
      payloadSha256: actual.observation.sha256,
      payloadBytes: String(actual.bytes.byteLength),
    });
    same(normalizedHttp(actual.object.httpMetadata), {
      contentType: "application/json",
      cacheControl: "private, no-store",
    });
    return actual;
  }
  return Object.freeze({
    identity,
    read: async (id: string) => (await read(id))?.bytes ?? null,
    async compareAndSwap(
      id: string,
      previousSha256: string | null,
      raw: Uint8Array,
    ) {
      if (previousSha256 !== null && !sha256.safeParse(previousSha256).success)
        fail("INVALID_PORT");
      const path = physical(id),
        old = await read(id);
      if ((old?.observation.sha256 ?? null) !== previousSha256)
        return "conflict" as const;
      if (!(raw instanceof Uint8Array)) fail("INVALID_PORT");
      const bytes = Uint8Array.from(raw),
        record = await verifyProductionBackupAggregateProgression(
          old?.bytes ?? null,
          bytes,
          max,
        );
      same(record.operationId, id);
      const nextSha = await digest(bytes),
        customMetadata = {
          format: "unnc-production-backup-aggregate-cas-v1",
          payloadSha256: nextSha,
          payloadBytes: String(bytes.byteLength),
        },
        httpMetadata = {
          contentType: "application/json",
          cacheControl: "private, no-store",
        };
      const effect: NativeR2Effect = {
        format: "unnc-native-r2-effect-v1",
        resourceId: identity.resourceId,
        namespace: ns,
        key: path,
        condition: "cas",
        previousSha256,
        before: old?.observation ?? null,
        after: {
          sha256: nextSha,
          bytes: bytes.byteLength,
          metadataSha256: await digest(
            encode({ customMetadata, httpMetadata }),
          ),
        },
        request: { previousSha: previousSha256, nextSha },
      };
      return writes.run(effect, async () => {
        const result = await bucket.put(path, bytes, {
          onlyIf: old
            ? { etagMatches: old.object.etag }
            : { etagDoesNotMatch: "*" },
          customMetadata,
          httpMetadata,
        });
        if (!result) return "conflict" as const;
        const actual = await read(id);
        if (!actual) fail("CAPTURE_INCOMPLETE");
        same([...actual.bytes], [...bytes]);
        return "applied" as const;
      });
    },
  });
}
export function createGuardedR2ProductionBackupStoragePort(
  config: Parameters<typeof createR2BackupStoragePort>[0] & {
    writes: GuardedR2Writes;
  },
): Extract<BackupStoragePort, { state: "present" }> {
  if (
    !config ||
    config.scope !== "prefix" ||
    typeof config.writes?.run !== "function"
  )
    fail("INVALID_PORT");
  const base = createR2BackupStoragePort(config),
    bucket = config.bucket,
    writes = config.writes,
    limits = Object.freeze({ ...config.limits });
  return Object.freeze({
    ...base,
    async put(
      path: string,
      raw: Uint8Array,
      metadata?: BackupObjectMetadata["metadata"],
    ) {
      key(path);
      if (
        !path.startsWith(base.identity.namespace!.prefix) ||
        path.length <= base.identity.namespace!.prefix.length ||
        !(raw instanceof Uint8Array) ||
        raw.byteLength > limits.maxObjectBytes
      )
        fail("INVALID_PORT");
      const bytes = Uint8Array.from(raw),
        value = z
          .object({ http: z.record(z.string()), custom: z.record(z.string()) })
          .strict()
          .safeParse(metadata);
      if (!value.success) fail("CAPTURE_INCOMPLETE");
      const directives = (value.data.http.cacheControl ?? "")
        .toLowerCase()
        .split(",")
        .map((v) => v.trim());
      if (
        !directives.includes("private") ||
        !directives.includes("no-store") ||
        directives.includes("public")
      )
        fail("CAPTURE_INCOMPLETE");
      const allowedHttp = [
        "contentType",
        "contentLanguage",
        "contentDisposition",
        "contentEncoding",
        "cacheControl",
        "cacheExpiry",
      ];
      const expiry = value.data.http.cacheExpiry;
      if (
        Object.keys(value.data.http).some(
          (field) => !allowedHttp.includes(field),
        ) ||
        (expiry !== undefined &&
          (!Number.isFinite(Date.parse(expiry)) ||
            new Date(expiry).toISOString() !== expiry)) ||
        bytes.byteLength > limits.maxTotalBytes ||
        encode(value.data).byteLength > limits.maxTotalBytes
      )
        fail("CAPTURE_INCOMPLETE");
      const before = await inspect(bucket, path, limits.maxObjectBytes);
      if (before) fail("TARGET_NOT_EMPTY");
      const customMetadata = value.data.custom,
        http = value.data.http,
        { cacheExpiry, ...fields } = http;
      const effect: NativeR2Effect = {
        format: "unnc-native-r2-effect-v1",
        resourceId: base.identity.resourceId,
        namespace: base.identity.namespace!,
        key: path,
        condition: "create-only",
        previousSha256: null,
        before: null,
        after: {
          sha256: await digest(bytes),
          bytes: bytes.byteLength,
          metadataSha256: await digest(
            encode({ customMetadata, httpMetadata: http }),
          ),
        },
        request: {
          key: path,
          sha256: await digest(bytes),
          metadata: value.data,
        },
      };
      await writes.run(effect, async () => {
        const result = await bucket.put(path, bytes, {
          onlyIf: { etagDoesNotMatch: "*" },
          customMetadata,
          httpMetadata: {
            ...fields,
            ...(cacheExpiry === undefined
              ? {}
              : { cacheExpiry: new Date(cacheExpiry) }),
          },
        });
        if (!result) fail("TARGET_NOT_EMPTY");
        const actual = await inspect(bucket, path, limits.maxObjectBytes);
        if (!actual) fail("CAPTURE_INCOMPLETE");
        same(actual.observation.sha256, effect.after.sha256);
        same(actual.observation.metadataSha256, effect.after.metadataSha256);
      });
    },
  });
}
