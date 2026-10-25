// AGENT: Actual SQLite Durable Object guard; server-owned bindings only, no production activation.
import { DurableObject } from "cloudflare:workers";
import { z } from "zod";
import {
  ProductionBackupError,
  productionBackupCanonicalJson as canonical,
  productionBackupDigest as digest,
  type BackupMutationGate,
  type BackupStoragePort,
} from "./production-backup";
import type { LegacyAssetBytesPort } from "./production-backup-projection";
import type {
  LegacyAssetsProducerScope,
  LegacyAssetsNativeWrite,
  NativeAssetsFenceEvidence,
  NativeAssetsMutationReceipt,
} from "./production-legacy-assets-producer";
import type {
  NativeGuardLease,
  NativeGuardMutation,
  NativeR2Effect,
  ServerOwnedAssetsGuardService,
} from "./production-legacy-assets-providers";
import type {
  NativeD1RestoreIntent,
  ProductionBackupD1Verifier,
} from "./production-backup-d1-verifier";
import {
  releaseSnapshotSchema,
  type ReleaseMaintenanceSnapshot,
} from "../lib/access/release-maintenance";
import { sha256, uuid } from "../lib/stage2-contracts";
import {
  productionBackupAggregateGuardProtocol,
  verifyProductionBackupAggregateProgression,
} from "./production-aggregate-providers";

export type ProductionBackupGuardResource =
  LegacyAssetsProducerScope["resources"][number];
export type ProductionBackupGuardR2Binding = {
  role:
    | "operation-store"
    | "protected-repository"
    | "main-protected-repository"
    | "target-assets"
    | "aggregate-store"
    | "target-originals"
    | "target-clean";
  bucket: R2Bucket;
  resourceId: string;
  namespace: { prefix: string; evidenceRef: string };
  artifactRef?: string;
};
export type ProductionBackupGuardResources = {
  resourceId: string;
  // A single server-configured DO name must cover this whole fixed group.
  resources: readonly ProductionBackupGuardResource[];
  source: LegacyAssetsProducerScope["source"];
  target: LegacyAssetsProducerScope["target"];
  repository: LegacyAssetsProducerScope["repository"];
  artifactRef: string;
  sourceAnchor: {
    kind: "immutable-deployment" | "native-inventory-generation";
    revision: string;
    evidenceRef: string;
  };
  epoch(): Promise<ReleaseMaintenanceSnapshot>;
  sourceAssets: LegacyAssetBytesPort;
  r2: readonly ProductionBackupGuardR2Binding[];
  createD1Verifier?: (gate: BackupMutationGate) => ProductionBackupD1Verifier;
  aggregate?: {
    protocol: typeof productionBackupAggregateGuardProtocol;
    sourceStorage: readonly {
      role: "source-originals" | "source-clean";
      port: Extract<BackupStoragePort, { state: "present" }>;
    }[];
  };
  // Installed trusted runtime actors only; this is not a user authorization API.
  writerIds: readonly string[];
  limits: {
    maxRecordBytes: number;
    maxRecords: number;
    maxObjectBytes: number;
  };
};
export type ProductionBackupGuardRelease = {
  leaseId: string;
  acquireId: string;
  scopeHash: string;
  state: "held" | "released";
  sequence: number;
};
export type ProductionBackupGuardWriterTicket = {
  ticketId: string;
  requestId: string;
  writerId: string;
  generation: number;
};
export interface ProductionBackupGuardService extends ServerOwnedAssetsGuardService {
  // Exactly one durable dispatch admission. Lost admission ACK stays pending.
  prepareD1Restore(input: { leaseId: string; mutationId: string }): Promise<{
    mutationId: string;
    intent: NativeD1RestoreIntent;
    intentSha256: string;
  }>;
  readRelease(leaseId: string): Promise<ProductionBackupGuardRelease | null>;
  readMutationStatus(input: { leaseId: string; mutationId: string }): Promise<{
    state: "pending" | "terminal";
    receipt: NativeAssetsMutationReceipt | null;
    effectKind: "r2" | "d1" | null;
  }>;
  admitWriter(input: {
    writerId: string;
    requestId: string;
    resources: readonly ProductionBackupGuardResource[];
    epoch: ReleaseMaintenanceSnapshot;
  }): Promise<ProductionBackupGuardWriterTicket>;
  checkWriter(ticket: ProductionBackupGuardWriterTicket): Promise<void>;
  // Trusted installed runtime must drain every started IO before calling this.
  finishWriter(ticket: ProductionBackupGuardWriterTicket): Promise<void>;
}

export type ProductionBackupGuardRpcRequest = {
  method: keyof ProductionBackupGuardService;
  argument: unknown;
};
export type ProductionBackupGuardWriterInput = Parameters<
  ProductionBackupGuardService["admitWriter"]
>[0];
// Install this at actual ordinary mutation boundaries. A failed/uncertain flow
// leaves its durable ticket pending; no cleanup path grants a timeout unlock.
export async function withProductionBackupGuardWriter<T>(
  service: ProductionBackupGuardService,
  input: ProductionBackupGuardWriterInput,
  work: (gate: BackupMutationGate) => Promise<T>,
  maxDispatches = 64,
): Promise<T> {
  if (
    !service ||
    typeof work !== "function" ||
    !Number.isSafeInteger(maxDispatches) ||
    maxDispatches < 1 ||
    maxDispatches > 1024
  )
    fail("INVALID_PORT");
  const ticket = await service.admitWriter(input);
  let accepting = true;
  const tasks: Promise<unknown>[] = [],
    errors: unknown[] = [];
  const gate: BackupMutationGate = {
    run<T>(io: () => Promise<T>): Promise<T> {
      if (!accepting || typeof io !== "function") fail("GATE_REVOKED");
      if (tasks.length >= maxDispatches) fail("CAPTURE_LIMIT");
      const task = (async () => {
        await service.checkWriter(ticket);
        if (!accepting) fail("GATE_REVOKED");
        const value = await io();
        await service.checkWriter(ticket);
        return value;
      })();
      tasks.push(task);
      task.catch((error) => {
        errors.push(error);
      });
      return task;
    },
  };
  let value!: T,
    failed = false,
    failure: unknown;
  try {
    value = await work(gate);
  } catch (error) {
    failed = true;
    failure = error;
  }
  accepting = false;
  await Promise.allSettled(tasks);
  if (failed) throw failure;
  if (errors.length)
    throw (
      errors.find((error) => error instanceof ProductionBackupError) ??
      errors[0]
    );
  await service.finishWriter(ticket);
  return value;
}
export type ProductionBackupGuardRpcResult =
  | { ok: true; value: unknown }
  | {
      ok: false;
      error: {
        format: "unnc-backup-guard-error-v1";
        code: ProductionBackupError["code"];
      };
    };
const guardErrorCode = z.enum([
  "INVALID_PORT",
  "RESOURCE_ALIAS",
  "OPEN_OR_CHANGED_EPOCH",
  "CAPTURE_INCOMPLETE",
  "TARGET_NOT_EMPTY",
  "RESTORE_MISMATCH",
  "PORT_FAILURE",
  "GATE_REVOKED",
  "CAPTURE_LIMIT",
  "ARTIFACT_MISMATCH",
  "INVALID_PROOF",
]);
// RPC serialization does not preserve a custom Error class. Keep authority
// rejections distinct from lost transport acknowledgements at the client.
export function createProductionBackupGuardRpcClient(stub: {
  rpc(
    input: ProductionBackupGuardRpcRequest,
  ): Promise<ProductionBackupGuardRpcResult>;
}): ProductionBackupGuardService {
  if (!stub || typeof stub.rpc !== "function") fail("INVALID_PORT");
  // RPC callable proxies do not implement a local Function.bind operation.
  const rpc = (input: ProductionBackupGuardRpcRequest) => stub.rpc(input);
  async function call<T>(
    method: keyof ProductionBackupGuardService,
    argument: unknown,
  ): Promise<T> {
    const raw = await rpc({ method, argument });
    if (!raw || typeof raw !== "object") fail();
    if (raw.ok === false) {
      const rejected = parse(
        z
          .object({
            ok: z.literal(false),
            error: z
              .object({
                format: z.literal("unnc-backup-guard-error-v1"),
                code: guardErrorCode,
              })
              .strict(),
          })
          .strict(),
        raw,
      );
      fail(rejected.error.code);
    }
    const accepted = parse(
      z.object({ ok: z.literal(true), value: z.unknown() }).strict(),
      raw,
    );
    if (!Object.prototype.hasOwnProperty.call(accepted, "value")) fail();
    return accepted.value as T;
  }
  const client: ProductionBackupGuardService = {
    acquire: (input) => call("acquire", input),
    readAcquisition: (input) => call("readAcquisition", input),
    readFence: (input) => call("readFence", input),
    beginMutation: (input) => call("beginMutation", input),
    registerEffect: (input) => call("registerEffect", input),
    commitMutation: (input) => call("commitMutation", input),
    readMutation: (input) => call("readMutation", input),
    reconcileMutation: (input) => call("reconcileMutation", input),
    release: (input) => call("release", input),
    prepareD1Restore: (input) => call("prepareD1Restore", input),
    readRelease: (input) => call("readRelease", input),
    readMutationStatus: (input) => call("readMutationStatus", input),
    admitWriter: (input) => call("admitWriter", input),
    checkWriter: (input) => call("checkWriter", input),
    finishWriter: (input) => call("finishWriter", input),
  };
  return Object.freeze(client);
}

const enc = new TextEncoder();
const encode = (v: unknown) => enc.encode(canonical(v));
const label = z.string().min(1).max(200);
const namespace = z
  .object({
    prefix: z.string().min(1).max(500),
    evidenceRef: z.string().min(1).max(500),
  })
  .strict();
const tuple = z
  .object({ resourceId: label, namespace: namespace.nullable() })
  .strict();
const resource = tuple.extend({ role: label }).strict();
const scopeSchema = z
  .object({
    format: z.literal("unnc-legacy-assets-producer-scope-v1"),
    operationId: uuid,
    snapshotSha256: sha256,
    artifactRef: z.string().min(1).max(1024),
    source: tuple.extend({ version: label }).strict(),
    target: tuple.extend({ version: label }).strict(),
    repository: tuple,
    epoch: releaseSnapshotSchema,
    resources: z.array(resource).min(5).max(69),
  })
  .strict();
const writeSchema = z
  .object({
    writeId: z.string().min(1).max(1024),
    resourceId: label,
    namespace: namespace.nullable(),
    requestHash: sha256,
    condition: z.enum(["create-only", "cas"]),
  })
  .strict();
const count = z.number().int().nonnegative().safe();
const observation = z
  .object({ etag: label, sha256, bytes: count, metadataSha256: sha256 })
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
const protectedMetadata = z
  .object({
    format: z.literal("unnc-protected-backup-v1"),
    ciphertextSha256: sha256,
    ciphertextBytes: count,
    plaintextSha256: sha256,
    plaintextBytes: count,
    aadSha256: sha256,
  })
  .strict();
const journal = z
  .object({
    format: z.literal("unnc-legacy-assets-producer-operation-v1"),
    operationId: uuid,
    scopeHash: sha256,
    sourceAnchorSha256: sha256,
    phase: z.enum(["reserved", "artifact_persisted", "complete"]),
    artifact: protectedMetadata.optional(),
  })
  .strict();
const owner = z
  .object({
    format: z.literal("unnc-legacy-assets-producer-artifact-owner-v1"),
    operationId: uuid,
    scopeHash: sha256,
    sourceAnchorSha256: sha256,
    phase: z.enum(["reserved", "complete"]),
  })
  .strict();
const ticketSchema = z
  .object({
    ticketId: uuid,
    requestId: uuid,
    writerId: label,
    generation: count,
  })
  .strict();
function fail(
  code: ProductionBackupError["code"] = "ARTIFACT_MISMATCH",
): never {
  throw new ProductionBackupError(code);
}
function parse<T>(
  schema: z.ZodType<T>,
  value: unknown,
  code: ProductionBackupError["code"] = "ARTIFACT_MISMATCH",
): T {
  const p = schema.safeParse(value);
  if (!p.success) fail(code);
  return p.data;
}
function same(a: unknown, b: unknown) {
  if (canonical(a) !== canonical(b)) fail();
}
function validKey(k: string) {
  return (
    k.length > 0 &&
    k.length <= 1024 &&
    !k.startsWith("/") &&
    !k.includes("\\") &&
    !k.split("/").some((p) => !p || p === "." || p === "..") &&
    !/[\u0000-\u001f\u007f]/.test(k)
  );
}
function validPrefix(p: string) {
  return p.endsWith("/") && validKey(p.slice(0, -1));
}
type StoredLease = {
  acquireId: string;
  leaseId: string;
  scope: LegacyAssetsProducerScope;
  scopeHash: string;
  state: "held" | "released";
  sequence: number;
  sourceAnchor: ProductionBackupGuardResources["sourceAnchor"];
  fence: string;
  fenceSha256: string;
};
type StoredMutation = {
  mutationId: string;
  leaseId: string;
  write: LegacyAssetsNativeWrite;
  inputSha256: string;
  beforeSequence: number;
  state: "pending" | "terminal";
  effect:
    | null
    | {
        kind: "r2";
        value: NativeR2Effect;
        sha256: string;
        beforeBytes: number[] | null;
      }
    | { kind: "d1"; value: NativeD1RestoreIntent; sha256: string };
  receipt: NativeAssetsMutationReceipt | null;
};
type Group = {
  mode: "open" | "draining" | "held";
  leaseId: string | null;
  acquireId: string | null;
  generation: number;
};
type Writer = {
  ticket: ProductionBackupGuardWriterTicket;
  resources: readonly ProductionBackupGuardResource[];
  state: "pending" | "complete";
};
type Actual = {
  bytes: Uint8Array;
  observation: z.infer<typeof observation>;
  custom: Record<string, string>;
  http: Record<string, string>;
};

// Resolver is installed in server source and receives existing handles. It is never an RPC argument.
export function createProductionBackupGuardClass<Env>(
  resolve: (env: Env) => ProductionBackupGuardResources,
) {
  return class ProductionBackupGuard
    extends DurableObject<Env>
    implements ProductionBackupGuardService
  {
    readonly #config: ProductionBackupGuardResources;
    constructor(ctx: DurableObjectState, env: Env) {
      super(ctx, env);
      if (typeof resolve !== "function") fail("INVALID_PORT");
      const c = resolve(env);
      if (
        !c ||
        typeof c.epoch !== "function" ||
        !c.sourceAssets ||
        !c.limits ||
        !c.r2 ||
        !c.writerIds
      )
        fail("INVALID_PORT");
      parse(label, c.resourceId, "INVALID_PORT");
      for (const n of Object.values(c.limits))
        if (!Number.isSafeInteger(n) || n <= 0) fail("INVALID_PORT");
      if (
        new Set(c.writerIds).size !== c.writerIds.length ||
        !c.writerIds.length
      )
        fail("INVALID_PORT");
      c.writerIds.forEach((x) => parse(label, x, "INVALID_PORT"));
      const resources = c.resources.map((r) =>
        parse(resource, r, "INVALID_PORT"),
      );
      if (
        resources.length < 5 ||
        resources.length > 69 ||
        new Set(resources.map((r) => r.role)).size !== resources.length
      )
        fail("INVALID_PORT");
      for (const r of resources)
        if (r.namespace && !validPrefix(r.namespace.prefix))
          fail("INVALID_PORT");
      const aggregate = c.aggregate;
      const aggregateRoles = [
        "aggregate-store",
        "target-originals",
        "target-clean",
      ];
      if (
        aggregate &&
        (aggregate.protocol !== productionBackupAggregateGuardProtocol ||
          !Array.isArray(aggregate.sourceStorage))
      )
        fail("INVALID_PORT");
      if (!aggregate && c.r2.some((b) => aggregateRoles.includes(b.role)))
        fail("INVALID_PORT");
      if (aggregate) {
        if (
          !c.r2.some((b) => b.role === "aggregate-store") ||
          !c.r2.some((b) => b.role === "main-protected-repository") ||
          new Set(aggregate.sourceStorage.map((v) => v.role)).size !==
            aggregate.sourceStorage.length
        )
          fail("INVALID_PORT");
        for (const source of aggregate.sourceStorage) {
          if (
            !["source-originals", "source-clean"].includes(source.role) ||
            source.port?.state !== "present" ||
            typeof source.port.read !== "function" ||
            typeof source.port.list !== "function" ||
            !resources.some(
              (r) =>
                r.role === source.role &&
                r.resourceId === source.port.identity.resourceId &&
                canonical(r.namespace) ===
                  canonical(source.port.identity.namespace ?? null),
            )
          )
            fail("INVALID_PORT");
          const targetRole =
            source.role === "source-originals"
              ? "target-originals"
              : "target-clean";
          const target = c.r2.find((b) => b.role === targetRole);
          if (
            !target ||
            source.port.identity.handle === target.bucket ||
            source.port.identity.resourceId === target.resourceId
          )
            fail("RESOURCE_ALIAS");
        }
        for (const role of ["target-originals", "target-clean"] as const) {
          if (
            resources.some((r) => r.role === role) !==
            c.r2.some((b) => b.role === role)
          )
            fail("INVALID_PORT");
          if (
            c.r2.some((b) => b.role === role) &&
            !aggregate.sourceStorage.some(
              (v) =>
                v.role ===
                (role === "target-originals"
                  ? "source-originals"
                  : "source-clean"),
            )
          )
            fail("INVALID_PORT");
        }
      }
      for (const binding of c.r2) {
        if (
          !binding.bucket ||
          typeof binding.bucket.get !== "function" ||
          !resources.some(
            (r) =>
              r.role === binding.role &&
              r.resourceId === binding.resourceId &&
              canonical(r.namespace) === canonical(binding.namespace),
          ) ||
          !validPrefix(binding.namespace.prefix)
        )
          fail("INVALID_PORT");
        if (
          binding.artifactRef &&
          (!validKey(binding.artifactRef) ||
            !binding.artifactRef.startsWith(binding.namespace.prefix))
        )
          fail("INVALID_PORT");
      }
      if (new Set(c.r2.map((r) => r.role)).size !== c.r2.length)
        fail("INVALID_PORT");
      for (const a of c.r2)
        for (const b of c.r2)
          if (
            a !== b &&
            a.bucket === b.bucket &&
            ((!aggregate &&
              (a.role === "target-assets") !== (b.role === "target-assets")) ||
              a.namespace.prefix.startsWith(b.namespace.prefix) ||
              b.namespace.prefix.startsWith(a.namespace.prefix))
          )
            fail("RESOURCE_ALIAS");
      for (const binding of c.r2) {
        const overlaps = (a: string, b: string) =>
          a.startsWith(b) || b.startsWith(a);
        if (
          binding.bucket === c.sourceAssets.identity.handle &&
          c.source.namespace &&
          overlaps(binding.namespace.prefix, c.source.namespace.prefix)
        )
          fail("RESOURCE_ALIAS");
        for (const source of aggregate?.sourceStorage ?? []) {
          const ns = source.port.identity.namespace;
          if (
            binding.bucket === source.port.identity.handle &&
            (!ns || overlaps(binding.namespace.prefix, ns.prefix))
          )
            fail("RESOURCE_ALIAS");
        }
        // Control/ASSETS prefixes may share an actual bucket only with disjoint
        // captured namespaces. Fixed registry roles cannot be silently omitted.
        for (const captured of resources.filter((r) =>
          [
            "source-assets",
            "source-originals",
            "source-clean",
            "target-originals",
            "target-clean",
          ].includes(r.role),
        )) {
          if (
            captured.role !== binding.role &&
            captured.resourceId === binding.resourceId &&
            captured.namespace &&
            overlaps(captured.namespace.prefix, binding.namespace.prefix)
          )
            fail("RESOURCE_ALIAS");
        }
      }
      const required = [
        { role: "source-assets", ...c.source },
        { role: "target-assets", ...c.target },
        { role: "protected-repository", ...c.repository },
        { role: "native-fence", resourceId: c.resourceId, namespace: null },
      ];
      for (const r of required)
        if (
          !resources.some(
            (x) =>
              x.role === r.role &&
              x.resourceId === r.resourceId &&
              canonical(x.namespace) === canonical(r.namespace),
          )
        )
          fail("INVALID_PORT");
      if (
        c.source.resourceId === c.target.resourceId ||
        c.r2.some(
          (b) =>
            b.role === "target-assets" &&
            b.bucket === c.sourceAssets.identity.handle,
        ) ||
        c.sourceAssets.identity.resourceId !== c.source.resourceId ||
        canonical(c.sourceAssets.identity.namespace ?? null) !==
          canonical(c.source.namespace)
      )
        fail("RESOURCE_ALIAS");
      parse(label, c.sourceAnchor.revision, "INVALID_PORT");
      parse(label, c.sourceAnchor.evidenceRef, "INVALID_PORT");
      if (
        c.sourceAnchor.kind === "immutable-deployment" &&
        c.sourceAnchor.revision !== c.source.version
      )
        fail("INVALID_PORT");
      this.#config = {
        ...c,
        resources: structuredClone(resources),
        source: structuredClone(c.source),
        target: structuredClone(c.target),
        repository: structuredClone(c.repository),
        sourceAnchor: structuredClone(c.sourceAnchor),
        r2: c.r2.map((x) => ({ ...x, namespace: { ...x.namespace } })),
        ...(aggregate
          ? {
              aggregate: {
                protocol: aggregate.protocol,
                sourceStorage: aggregate.sourceStorage.map((v) => ({
                  role: v.role,
                  port: Object.freeze({
                    state: "present" as const,
                    identity: {
                      ...v.port.identity,
                      ...(v.port.identity.namespace
                        ? { namespace: { ...v.port.identity.namespace } }
                        : {}),
                    },
                    read: v.port.read.bind(v.port),
                    list: v.port.list.bind(v.port),
                    put: v.port.put.bind(v.port),
                  }),
                })),
              },
            }
          : {}),
        writerIds: [...c.writerIds],
        limits: { ...c.limits },
      };
      ctx.storage.sql.exec(
        "CREATE TABLE IF NOT EXISTS production_backup_guard_records (key TEXT PRIMARY KEY,value TEXT NOT NULL)",
      );
      ctx.storage.transactionSync(() => {
        if (!this.#get<Group>("group"))
          this.#set("group", {
            mode: "open",
            leaseId: null,
            acquireId: null,
            generation: 0,
          });
        const hash = canonical({
          resources: this.#config.resources,
          source: c.source,
          target: c.target,
          repository: c.repository,
          artifactRef: c.artifactRef,
          sourceAnchor: c.sourceAnchor,
          writerIds: c.writerIds,
        });
        const old = this.#get<string>("registry");
        if (old && old !== hash) fail("RESOURCE_ALIAS");
        if (!old) this.#set("registry", hash);
      });
    }
    async rpc(
      raw: ProductionBackupGuardRpcRequest,
    ): Promise<ProductionBackupGuardRpcResult> {
      try {
        const input = parse(
          z
            .object({
              method: z.enum([
                "acquire",
                "readAcquisition",
                "readFence",
                "beginMutation",
                "registerEffect",
                "commitMutation",
                "readMutation",
                "reconcileMutation",
                "release",
                "prepareD1Restore",
                "readRelease",
                "readMutationStatus",
                "admitWriter",
                "checkWriter",
                "finishWriter",
              ]),
              argument: z.unknown(),
            })
            .strict(),
          raw,
        );
        if (!Object.prototype.hasOwnProperty.call(input, "argument"))
          fail("INVALID_PORT");
        const leaseMutation = z
          .object({ leaseId: uuid, mutationId: uuid })
          .strict();
        const argumentSchemas: Record<
          keyof ProductionBackupGuardService,
          z.ZodTypeAny
        > = {
          acquire: z
            .object({ acquireId: uuid, scope: scopeSchema, scopeHash: sha256 })
            .strict(),
          readAcquisition: z
            .object({ acquireId: uuid, scopeHash: sha256 })
            .strict(),
          readFence: uuid,
          release: uuid,
          readRelease: uuid,
          beginMutation: z
            .object({
              leaseId: uuid,
              write: writeSchema,
              expectedSequence: count,
            })
            .strict(),
          registerEffect: z
            .object({
              leaseId: uuid,
              mutationId: uuid,
              effect: effectSchema,
              effectSha256: sha256,
            })
            .strict(),
          commitMutation: leaseMutation,
          reconcileMutation: leaseMutation,
          prepareD1Restore: leaseMutation,
          readMutationStatus: leaseMutation,
          readMutation: z
            .object({ leaseId: uuid, write: writeSchema })
            .strict(),
          admitWriter: z
            .object({
              writerId: label,
              requestId: uuid,
              resources: z.array(resource).min(1).max(69),
              epoch: releaseSnapshotSchema,
            })
            .strict(),
          checkWriter: ticketSchema,
          finishWriter: ticketSchema,
        };
        const argument = parse(
          argumentSchemas[input.method],
          input.argument,
          "INVALID_PORT",
        );
        if (encode(argument).byteLength > this.#config.limits.maxRecordBytes)
          fail("CAPTURE_LIMIT");
        const method = this[input.method] as (
          argument: unknown,
        ) => Promise<unknown>;
        return { ok: true, value: await method.call(this, argument) };
      } catch (error) {
        if (error instanceof ProductionBackupError)
          return {
            ok: false,
            error: { format: "unnc-backup-guard-error-v1", code: error.code },
          };
        throw error;
      }
    }
    #get<T>(key: string): T | null {
      const rows = this.ctx.storage.sql
        .exec<{ value: string }>(
          "SELECT value FROM production_backup_guard_records WHERE key=?",
          key,
        )
        .toArray();
      return rows.length ? (JSON.parse(rows[0].value) as T) : null;
    }
    #set(key: string, value: unknown) {
      const bytes = canonical(value);
      if (enc.encode(bytes).byteLength > this.#config.limits.maxRecordBytes)
        fail("CAPTURE_LIMIT");
      if (!this.#get(key)) {
        const n = this.ctx.storage.sql
          .exec<{ n: number }>(
            "SELECT COUNT(*) AS n FROM production_backup_guard_records",
          )
          .toArray()[0].n;
        if (n >= this.#config.limits.maxRecords) fail("CAPTURE_LIMIT");
      }
      this.ctx.storage.sql.exec(
        "INSERT INTO production_backup_guard_records(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        key,
        bytes,
      );
    }
    #held(id: string) {
      parse(uuid, id);
      const l = this.#get<StoredLease>(`lease:${id}`);
      if (!l || l.state !== "held" || this.#get<Group>("group")?.leaseId !== id)
        fail("GATE_REVOKED");
      return l;
    }
    #mutation(id: string, leaseId: string) {
      parse(uuid, id);
      const m = this.#get<StoredMutation>(`mutation:${id}`);
      if (!m || m.leaseId !== leaseId) fail("GATE_REVOKED");
      return m;
    }
    #evidence(l: StoredLease): NativeAssetsFenceEvidence {
      return { recordBytes: enc.encode(l.fence), sha256: l.fenceSha256 };
    }
    async #checkEpoch(l: StoredLease) {
      const e = parse(releaseSnapshotSchema, await this.#config.epoch());
      if (
        e.state !== "closed" ||
        e.manifestHash === null ||
        canonical(e) !== canonical(l.scope.epoch)
      )
        fail("OPEN_OR_CHANGED_EPOCH");
    }
    async #fenceRecord(
      l: Pick<
        StoredLease,
        "scopeHash" | "scope" | "leaseId" | "sequence" | "sourceAnchor"
      >,
    ) {
      const text = canonical({
        format: "unnc-native-assets-write-fence-v1",
        scopeHash: l.scopeHash,
        operationId: l.scope.operationId,
        leaseId: l.leaseId,
        state: "held",
        sequence: l.sequence,
        storeResourceId: this.#config.resourceId,
        sourceAnchor: l.sourceAnchor,
      });
      return { fence: text, fenceSha256: await digest(enc.encode(text)) };
    }
    async #actual(
      binding: ProductionBackupGuardR2Binding,
      key: string,
    ): Promise<Actual | null> {
      const object = await binding.bucket.get(key);
      if (!object) return null;
      if (object.key !== key || !object.etag) fail("CAPTURE_INCOMPLETE");
      if (object.size > this.#config.limits.maxObjectBytes)
        fail("CAPTURE_LIMIT");
      const bytes = new Uint8Array(await object.arrayBuffer());
      if (
        bytes.byteLength !== object.size ||
        bytes.byteLength > this.#config.limits.maxObjectBytes
      )
        fail("CAPTURE_INCOMPLETE");
      const custom = { ...(object.customMetadata ?? {}) };
      const http = Object.fromEntries(
        Object.entries(object.httpMetadata ?? {})
          .filter(([, v]) => v !== undefined)
          .map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v]),
      ) as Record<string, string>;
      return {
        bytes,
        custom,
        http,
        observation: {
          etag: object.etag,
          sha256: await digest(bytes),
          bytes: bytes.byteLength,
          metadataSha256: await digest(
            encode({ customMetadata: custom, httpMetadata: http }),
          ),
        },
      };
    }
    async acquire(raw: {
      acquireId: string;
      scope: LegacyAssetsProducerScope;
      scopeHash: string;
    }): Promise<NativeGuardLease> {
      const id = parse(uuid, raw.acquireId),
        scope = parse(scopeSchema, raw.scope),
        scopeHash = parse(sha256, raw.scopeHash);
      if ((await digest(encode(scope))) !== scopeHash) fail();
      same(scope.resources, this.#config.resources);
      same(scope.source, this.#config.source);
      same(scope.target, this.#config.target);
      same(scope.repository, this.#config.repository);
      same(scope.artifactRef, this.#config.artifactRef);
      const prior = this.#get<{ leaseId: string; scopeHash: string }>(
        `acquire:${id}`,
      );
      if (prior) {
        same(prior.scopeHash, scopeHash);
        const l = this.#held(prior.leaseId);
        await this.#checkEpoch(l);
        return {
          acquireId: id,
          leaseId: l.leaseId,
          evidence: this.#evidence(l),
        };
      }
      const reserved: { leaseId: string | null } = { leaseId: null };
      this.ctx.storage.transactionSync(() => {
        const existing = this.#get<{ leaseId: string; scopeHash: string }>(
          `acquire:${id}`,
        );
        if (existing) {
          same(existing.scopeHash, scopeHash);
          reserved.leaseId = existing.leaseId;
          return;
        }
        const g = this.#get<Group>("group")!;
        if (g.mode === "held" || (g.acquireId && g.acquireId !== id))
          fail("CAPTURE_INCOMPLETE");
        const reservation = this.#get<{ scopeHash: string }>(
          `reservation:${id}`,
        );
        if (reservation) same(reservation.scopeHash, scopeHash);
        else this.#set(`reservation:${id}`, { scopeHash });
        this.#set("group", { ...g, mode: "draining", acquireId: id });
      });
      if (reserved.leaseId)
        return (await this.readAcquisition({ acquireId: id, scopeHash }))!;
      const rows = this.ctx.storage.sql
        .exec<{ value: string }>(
          "SELECT value FROM production_backup_guard_records WHERE key LIKE 'writer:%'",
        )
        .toArray();
      if (rows.some((r) => (JSON.parse(r.value) as Writer).state === "pending"))
        fail("CAPTURE_INCOMPLETE");
      const epoch = parse(releaseSnapshotSchema, await this.#config.epoch());
      if (
        epoch.state !== "closed" ||
        epoch.manifestHash === null ||
        canonical(epoch) !== canonical(scope.epoch)
      ) {
        this.#unreserveEmpty(id);
        fail("OPEN_OR_CHANGED_EPOCH");
      }
      const g = this.#get<Group>("group")!,
        leaseId = crypto.randomUUID(),
        sourceAnchor = { ...this.#config.sourceAnchor };
      if (sourceAnchor.kind === "native-inventory-generation")
        sourceAnchor.revision = `${sourceAnchor.revision}:${g.generation}`;
      parse(label, sourceAnchor.revision);
      const l: StoredLease = {
        acquireId: id,
        leaseId,
        scope,
        scopeHash,
        state: "held",
        sequence: 0,
        sourceAnchor,
        fence: "",
        fenceSha256: "",
      };
      Object.assign(l, await this.#fenceRecord(l));
      const after = parse(releaseSnapshotSchema, await this.#config.epoch());
      if (canonical(after) !== canonical(epoch)) {
        this.#unreserveEmpty(id);
        fail("OPEN_OR_CHANGED_EPOCH");
      }
      const published: { lease: StoredLease | null } = { lease: null };
      this.ctx.storage.transactionSync(() => {
        const existing = this.#get<{ leaseId: string; scopeHash: string }>(
          `acquire:${id}`,
        );
        if (existing) {
          same(existing.scopeHash, scopeHash);
          published.lease = this.#held(existing.leaseId);
          return;
        }
        same(this.#get<Group>("group"), g);
        this.#set(`lease:${leaseId}`, l);
        this.#set(`acquire:${id}`, { leaseId, scopeHash });
        this.#set("group", { ...g, mode: "held", leaseId });
      });
      if (published.lease)
        return {
          acquireId: id,
          leaseId: published.lease.leaseId,
          evidence: this.#evidence(published.lease),
        };
      return { acquireId: id, leaseId, evidence: this.#evidence(l) };
    }
    #unreserveEmpty(id: string) {
      this.ctx.storage.transactionSync(() => {
        const g = this.#get<Group>("group")!;
        if (
          g.mode !== "draining" ||
          g.acquireId !== id ||
          g.leaseId !== null ||
          this.#get(`acquire:${id}`)
        )
          return;
        const writers = this.ctx.storage.sql
          .exec<{ value: string }>(
            "SELECT value FROM production_backup_guard_records WHERE key LIKE 'writer:%'",
          )
          .toArray();
        if (
          writers.some(
            (r) => (JSON.parse(r.value) as Writer).state === "pending",
          )
        )
          return;
        this.#set("group", { ...g, mode: "open", acquireId: null });
      });
    }
    async readAcquisition(raw: {
      acquireId: string;
      scopeHash: string;
    }): Promise<NativeGuardLease | null> {
      const id = parse(uuid, raw.acquireId),
        hash = parse(sha256, raw.scopeHash),
        found = this.#get<{ leaseId: string; scopeHash: string }>(
          `acquire:${id}`,
        );
      if (!found) return null;
      same(found.scopeHash, hash);
      const l = this.#held(found.leaseId);
      await this.#checkEpoch(l);
      return { acquireId: id, leaseId: l.leaseId, evidence: this.#evidence(l) };
    }
    async readFence(id: string) {
      const l = this.#held(id);
      await this.#checkEpoch(l);
      same(this.#held(id), l);
      return this.#evidence(l);
    }
    async readRelease(
      id: string,
    ): Promise<ProductionBackupGuardRelease | null> {
      parse(uuid, id);
      const l = this.#get<StoredLease>(`lease:${id}`);
      return l
        ? {
            leaseId: id,
            acquireId: l.acquireId,
            scopeHash: l.scopeHash,
            state: l.state,
            sequence: l.sequence,
          }
        : null;
    }
    async beginMutation(raw: {
      leaseId: string;
      write: LegacyAssetsNativeWrite;
      expectedSequence: number;
    }): Promise<NativeGuardMutation> {
      const l = this.#held(raw.leaseId),
        write = parse(writeSchema, raw.write),
        expected = parse(count, raw.expectedSequence);
      await this.#checkEpoch(l);
      const role = this.#config.resources.find(
        (r) =>
          r.resourceId === write.resourceId &&
          canonical(r.namespace) === canonical(write.namespace),
      );
      if (!role) fail("INVALID_PORT");
      const binding = this.#config.r2.find(
        (b) =>
          b.resourceId === write.resourceId &&
          canonical(b.namespace) === canonical(write.namespace),
      );
      const isD1 =
        role.role === "target-database" &&
        write.namespace === null &&
        write.condition === "create-only" &&
        write.writeId === `restore-database:${write.requestHash}` &&
        !!this.#config.createD1Verifier;
      if (!binding && !isD1) fail("INVALID_PORT");
      if (binding && !this.#supportedWrite(binding, write))
        fail("INVALID_PORT");
      const inputSha256 = await digest(encode(write));
      let result!: StoredMutation;
      this.ctx.storage.transactionSync(() => {
        const current = this.#held(l.leaseId);
        if (current.sequence !== expected) fail("OPEN_OR_CHANGED_EPOCH");
        const index = `write:${l.leaseId}:${write.writeId}`,
          existing = this.#get<string>(index);
        if (existing) {
          result = this.#mutation(existing, l.leaseId);
          same(result.write, write);
          if (result.state !== "pending") fail("GATE_REVOKED");
          return;
        }
        const pending = this.#get<string>(`pending:${l.leaseId}`);
        if (pending) fail("CAPTURE_INCOMPLETE");
        result = {
          mutationId: crypto.randomUUID(),
          leaseId: l.leaseId,
          write,
          inputSha256,
          beforeSequence: expected,
          state: "pending",
          effect: null,
          receipt: null,
        };
        this.#set(`mutation:${result.mutationId}`, result);
        this.#set(index, result.mutationId);
        this.#set(`pending:${l.leaseId}`, result.mutationId);
      });
      return {
        mutationId: result.mutationId,
        inputSha256,
        evidence: this.#evidence(this.#held(l.leaseId)),
      };
    }
    #supportedWrite(
      b: ProductionBackupGuardR2Binding,
      w: LegacyAssetsNativeWrite,
    ) {
      if (b.role === "operation-store")
        return (
          w.condition === "cas" &&
          /^(journal:(reserved|artifact_persisted|complete)|owner:(create|complete))$/.test(
            w.writeId,
          )
        );
      if (b.role === "target-assets")
        return (
          w.condition === "create-only" &&
          /^target:[a-f0-9]{64}$/.test(w.writeId)
        );
      if (b.role === "protected-repository")
        return w.condition === "create-only" && w.writeId === "artifact:create";
      if (b.role === "main-protected-repository")
        return (
          w.condition === "create-only" &&
          w.writeId === `main-artifact:${w.requestHash}`
        );
      if (
        this.#config.aggregate?.protocol !==
        productionBackupAggregateGuardProtocol
      )
        return false;
      if (b.role === "aggregate-store")
        return (
          w.condition === "cas" &&
          /^aggregate:(prepared|complete):[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(
            w.writeId,
          )
        );
      return (
        (b.role === "target-originals" || b.role === "target-clean") &&
        w.condition === "create-only" &&
        w.writeId === `restore-object:${w.requestHash}`
      );
    }

    #binding(e: NativeR2Effect) {
      const b = this.#config.r2.find(
        (b) =>
          b.resourceId === e.resourceId &&
          canonical(b.namespace) === canonical(e.namespace),
      );
      if (!b || !validKey(e.key) || !e.key.startsWith(b.namespace.prefix))
        fail("INVALID_PORT");
      return b;
    }
    async #verifyPlan(l: StoredLease, m: StoredMutation, e: NativeR2Effect) {
      const b = this.#binding(e),
        request = e.request;
      const w = m.write;
      same(e.resourceId, w.resourceId);
      same(e.namespace, w.namespace);
      same(e.condition, w.condition);
      same(await digest(encode(request)), w.requestHash);
      let metadata: Record<string, string>, http: Record<string, string>;
      if (b.role === "operation-store") {
        const operation = m.write.writeId.startsWith("journal:"),
          create = m.write.writeId === "owner:create";
        const r = operation
          ? parse(
              z
                .object({
                  operationId: uuid,
                  previousSha256: sha256.nullable(),
                  nextSha256: sha256,
                })
                .strict(),
              request,
            )
          : create
            ? parse(
                z
                  .object({ artifactRef: z.string(), ownerSha256: sha256 })
                  .strict(),
                request,
              )
            : parse(
                z
                  .object({
                    artifactRef: z.string(),
                    previousSha256: sha256.nullable(),
                    nextSha256: sha256,
                  })
                  .strict(),
                request,
              );
        const logical = operation
          ? (r as { operationId: string }).operationId
          : (r as { artifactRef: string }).artifactRef;
        same(logical, operation ? l.scope.operationId : l.scope.artifactRef);
        same(
          e.key,
          b.namespace.prefix +
            (operation
              ? `operations/${logical}`
              : `artifact-owners/${await digest(enc.encode(logical))}`) +
            ".json",
        );
        same(e.condition, "cas");
        same(
          e.previousSha256,
          create
            ? null
            : (r as { previousSha256: string | null }).previousSha256,
        );
        same(
          e.after.sha256,
          create
            ? (r as { ownerSha256: string }).ownerSha256
            : (r as { nextSha256: string }).nextSha256,
        );
        metadata = {
          format: "unnc-legacy-assets-r2-cas-v1",
          kind: operation ? "operation" : "artifact-owner",
          logicalKeySha256: await digest(enc.encode(logical)),
          payloadSha256: e.after.sha256,
          payloadBytes: String(e.after.bytes),
        };
        http = {
          contentType: "application/json",
          cacheControl: "private, no-store",
        };
      } else if (b.role === "aggregate-store") {
        if (!this.#config.aggregate) fail("INVALID_PORT");
        const r = parse(
          z
            .object({ previousSha: sha256.nullable(), nextSha: sha256 })
            .strict(),
          request,
        );
        same(
          e.key,
          b.namespace.prefix + `aggregates/${l.scope.operationId}.json`,
        );
        if (
          ![
            `aggregate:prepared:${l.scope.operationId}`,
            `aggregate:complete:${l.scope.operationId}`,
          ].includes(w.writeId)
        )
          fail("INVALID_PORT");
        same(e.condition, "cas");
        same(e.previousSha256, r.previousSha);
        same(e.after.sha256, r.nextSha);
        if (w.writeId.startsWith("aggregate:prepared:"))
          same(r.previousSha, null);
        else if (r.previousSha === null) fail();
        metadata = {
          format: "unnc-production-backup-aggregate-cas-v1",
          payloadSha256: r.nextSha,
          payloadBytes: String(e.after.bytes),
        };
        http = {
          contentType: "application/json",
          cacheControl: "private, no-store",
        };
      } else if (b.role === "target-originals" || b.role === "target-clean") {
        if (!this.#config.aggregate) fail("INVALID_PORT");
        const r = parse(
          z
            .object({
              key: z.string(),
              sha256,
              metadata: z
                .object({
                  http: z.record(z.string()),
                  custom: z.record(z.string()),
                })
                .strict(),
            })
            .strict(),
          request,
        );
        same(e.key, r.key);
        same(e.condition, "create-only");
        same(e.previousSha256, null);
        same(e.before, null);
        same(w.writeId, `restore-object:${w.requestHash}`);
        const source = this.#config.aggregate.sourceStorage.find(
          (v) =>
            v.role ===
            (b.role === "target-originals"
              ? "source-originals"
              : "source-clean"),
        );
        if (!source) fail("INVALID_PORT");
        const entries = await source.port.list(this.#gate(l.leaseId)),
          matches = entries.filter((v) => v.key === r.key);
        if (matches.length !== 1) fail("CAPTURE_INCOMPLETE");
        const original = await source.port.read(r.key, this.#gate(l.leaseId));
        if (
          !(original instanceof Uint8Array) ||
          original.byteLength > this.#config.limits.maxObjectBytes
        )
          fail("CAPTURE_INCOMPLETE");
        same(await digest(original), r.sha256);
        same(matches[0].sha256, r.sha256);
        same(matches[0].bytes, original.byteLength);
        same(matches[0].metadata, r.metadata);
        same(e.after.sha256, r.sha256);
        same(e.after.bytes, original.byteLength);
        const directives = (r.metadata.http.cacheControl ?? "")
          .toLowerCase()
          .split(",")
          .map((v) => v.trim());
        if (
          !directives.includes("private") ||
          !directives.includes("no-store") ||
          directives.includes("public")
        )
          fail("INVALID_PORT");
        metadata = r.metadata.custom;
        http = r.metadata.http;
      } else if (b.role === "target-assets") {
        const r = parse(
          z.object({ key: z.string(), sha256, bytes: count }).strict(),
          request,
        );
        same(e.key, r.key);
        same(e.condition, "create-only");
        same(e.previousSha256, null);
        const key = r.key.slice(b.namespace.prefix.length);
        if (!validKey(key)) fail("INVALID_PORT");
        same(w.writeId, `target:${await digest(enc.encode(r.key))}`);
        const bytes = await this.#config.sourceAssets.read(key);
        if (
          !(bytes instanceof Uint8Array) ||
          bytes.byteLength > this.#config.limits.maxObjectBytes
        )
          fail("CAPTURE_INCOMPLETE");
        same(await digest(bytes), r.sha256);
        same(bytes.byteLength, r.bytes);
        same(e.after.sha256, r.sha256);
        same(e.after.bytes, r.bytes);
        same(await this.#config.sourceAssets.version(), l.scope.source.version);
        metadata = {};
        http = { cacheControl: "private, no-store" };
      } else {
        const r = parse(
          z
            .object(
              b.role === "protected-repository"
                ? { artifactRef: z.string(), metadata: protectedMetadata }
                : { ref: z.string(), metadata: protectedMetadata },
            )
            .strict(),
          request,
        );
        const ref = "artifactRef" in r ? r.artifactRef : r.ref;
        same(ref, b.artifactRef ?? l.scope.artifactRef);
        same(e.key, ref);
        same(e.condition, "create-only");
        same(e.previousSha256, null);
        same(e.after.sha256, r.metadata.ciphertextSha256);
        same(e.after.bytes, r.metadata.ciphertextBytes);
        metadata = Object.fromEntries(
          Object.entries(r.metadata).map(([k, v]) => [k, String(v)]),
        );
        http = {
          contentType: "application/octet-stream",
          cacheControl: "private, no-store",
        };
      }
      same(
        e.after.metadataSha256,
        await digest(encode({ customMetadata: metadata, httpMetadata: http })),
      );
      if (e.after.bytes > this.#config.limits.maxObjectBytes)
        fail("CAPTURE_LIMIT");
      return b;
    }
    async registerEffect(raw: {
      leaseId: string;
      mutationId: string;
      effect: NativeR2Effect;
      effectSha256: string;
    }) {
      const l = this.#held(raw.leaseId),
        m = this.#mutation(raw.mutationId, l.leaseId),
        effect = parse(effectSchema, raw.effect),
        hash = parse(sha256, raw.effectSha256);
      await this.#checkEpoch(l);
      if (m.state !== "pending") fail("GATE_REVOKED");
      same(await digest(encode(effect)), hash);
      const b = await this.#verifyPlan(l, m, effect);
      if (m.effect) {
        same(m.effect, {
          kind: "r2",
          value: effect,
          sha256: hash,
          beforeBytes: m.effect.kind === "r2" ? m.effect.beforeBytes : null,
        });
        return { mutationId: m.mutationId, effectSha256: hash };
      }
      const actual = await this.#actual(b, effect.key);
      same(actual?.observation ?? null, effect.before);
      same(actual?.observation.sha256 ?? null, effect.previousSha256);
      await this.#checkEpoch(l);
      this.ctx.storage.transactionSync(() => {
        same(this.#mutation(m.mutationId, l.leaseId), m);
        same(this.#held(l.leaseId), l);
        this.#set(`mutation:${m.mutationId}`, {
          ...m,
          effect: {
            kind: "r2",
            value: effect,
            sha256: hash,
            beforeBytes: actual ? [...actual.bytes] : null,
          },
        });
      });
      return { mutationId: m.mutationId, effectSha256: hash };
    }
    async prepareD1Restore(raw: { leaseId: string; mutationId: string }) {
      const l = this.#held(raw.leaseId),
        m = this.#mutation(raw.mutationId, l.leaseId);
      await this.#checkEpoch(l);
      if (m.state !== "pending" || m.effect) fail("CAPTURE_INCOMPLETE");
      if (
        !this.#config.createD1Verifier ||
        !this.#config.resources.some(
          (r) =>
            r.role === "target-database" &&
            r.resourceId === m.write.resourceId &&
            r.namespace === null,
        )
      )
        fail("INVALID_PORT");
      const verifier = this.#config.createD1Verifier(this.#gate(l.leaseId)),
        intent = await verifier.prepare({
          write: m.write,
          scope: l.scope,
          scopeHash: l.scopeHash,
        }),
        intentSha256 = await digest(encode(intent));
      await this.#checkEpoch(l);
      this.ctx.storage.transactionSync(() => {
        same(this.#mutation(m.mutationId, l.leaseId), m);
        same(this.#held(l.leaseId), l);
        this.#set(`mutation:${m.mutationId}`, {
          ...m,
          effect: { kind: "d1", value: intent, sha256: intentSha256 },
        });
      });
      return { mutationId: m.mutationId, intent, intentSha256 };
    }
    #gate(id: string): BackupMutationGate {
      return {
        run: async <T>(io: () => Promise<T>) => {
          await this.readFence(id);
          const value = await io();
          await this.readFence(id);
          return value;
        },
      };
    }
    async #verifyJournal(l: StoredLease, m: StoredMutation, actual: Actual) {
      if (m.effect?.kind !== "r2") fail();
      const e = m.effect.value,
        b = this.#binding(e);
      if (b.role === "aggregate-store") {
        const previous =
          m.effect.beforeBytes === null
            ? null
            : Uint8Array.from(m.effect.beforeBytes);
        const value = await verifyProductionBackupAggregateProgression(
          previous,
          actual.bytes,
          this.#config.limits.maxRecordBytes,
        );
        same(value.operationId, l.scope.operationId);
        same(value.scopeHash, l.scopeHash);
        same(value.snapshotSha256, l.scope.snapshotSha256);
        same(
          m.write.writeId,
          `aggregate:${value.format === "unnc-production-backup-prepared-v1" ? "prepared" : "complete"}:${l.scope.operationId}`,
        );
        same(value.core.closedRevision, l.scope.epoch.revision);
        same(value.core.manifestHash, l.scope.epoch.manifestHash);
        same(value.core.deploymentRevision, l.scope.epoch.deploymentRevision);
        for (const side of ["source", "target"] as const) {
          const expectedIds = [
            ...new Set(
              l.scope.resources
                .filter((r) =>
                  [
                    `${side}-database`,
                    `${side}-originals`,
                    `${side}-clean`,
                  ].includes(r.role),
                )
                .map((r) => r.resourceId),
            ),
          ].sort();
          same(
            value.core[
              side === "source" ? "sourceResourceIds" : "targetResourceIds"
            ],
            expectedIds,
          );
        }
        same(
          value.core.absentStores,
          (["originals", "clean"] as const).filter(
            (kind) =>
              !l.scope.resources.some((r) => r.role === `source-${kind}`),
          ),
        );
        const repository = this.#config.r2.find(
          (v) => v.role === "main-protected-repository",
        );
        if (!repository) fail("INVALID_PORT");
        same(
          value.core.protectedArtifact.repositoryResourceId,
          repository.resourceId,
        );
        same(value.core.protectedArtifact.ref, repository.artifactRef);
        const persisted = await this.#actual(
          repository,
          value.core.protectedArtifact.ref,
        );
        if (!persisted) fail("CAPTURE_INCOMPLETE");
        const artifactMetadata = protectedMetadata.parse(
          Object.fromEntries(
            Object.entries(value.core.protectedArtifact).filter(
              ([k]) => k !== "ref" && k !== "repositoryResourceId",
            ),
          ),
        );
        same(persisted.observation.sha256, artifactMetadata.ciphertextSha256);
        same(persisted.observation.bytes, artifactMetadata.ciphertextBytes);
        same(
          persisted.custom,
          Object.fromEntries(
            Object.entries(artifactMetadata).map(([k, v]) => [k, String(v)]),
          ),
        );
        if (value.format === "unnc-production-backup-aggregate-v1") {
          const e = value.application.legacyAssets.evidence;
          same(e.sourceResourceId, l.scope.source.resourceId);
          same(e.targetResourceId, l.scope.target.resourceId);
          same(e.sourceVersion, l.scope.source.version);
          same(e.targetVersion, l.scope.target.version);
          same(e.sourceNamespace, l.scope.source.namespace);
          same(e.targetNamespace, l.scope.target.namespace);
          same(e.repositoryNamespace, l.scope.repository.namespace);
          same(e.artifact.ref, l.scope.artifactRef);
          same(e.artifact.repositoryResourceId, l.scope.repository.resourceId);
        }
        return;
      }
      if (b.role !== "operation-store") return;
      let raw: unknown;
      try {
        raw = JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(actual.bytes),
        );
      } catch {
        fail();
      }
      same(canonical(raw), new TextDecoder().decode(actual.bytes));
      const isOperation = m.write.writeId.startsWith("journal:"),
        next = isOperation ? parse(journal, raw) : parse(owner, raw);
      same(next.operationId, l.scope.operationId);
      same(next.scopeHash, l.scopeHash);
      same(next.sourceAnchorSha256, await digest(encode(l.sourceAnchor)));
      if (isOperation) {
        const n = next as z.infer<typeof journal>;
        if ((n.phase === "reserved") !== !n.artifact) fail();
        same(m.write.writeId, `journal:${n.phase}`);
      } else
        same(
          m.write.writeId,
          next.phase === "reserved" ? "owner:create" : "owner:complete",
        );
      let old: typeof next | null = null;
      if (m.effect.beforeBytes) {
        try {
          const prior = JSON.parse(
            new TextDecoder().decode(Uint8Array.from(m.effect.beforeBytes)),
          );
          old = isOperation ? parse(journal, prior) : parse(owner, prior);
        } catch {
          fail();
        }
      }
      if (!old) {
        if (next.phase !== "reserved") fail();
      } else {
        same(old.operationId, next.operationId);
        same(old.scopeHash, next.scopeHash);
        same(old.sourceAnchorSha256, next.sourceAnchorSha256);
        const phases = isOperation
          ? ["reserved", "artifact_persisted", "complete"]
          : ["reserved", "complete"];
        if (phases.indexOf(next.phase) !== phases.indexOf(old.phase) + 1)
          fail();
        if ("artifact" in old && old.artifact)
          same(old.artifact, (next as z.infer<typeof journal>).artifact);
      }
    }
    async commitMutation(raw: { leaseId: string; mutationId: string }) {
      const l = this.#held(raw.leaseId),
        m = this.#mutation(raw.mutationId, l.leaseId);
      await this.#checkEpoch(l);
      if (m.state === "terminal") return this.#terminal(l, m);
      if (!m.effect) fail("CAPTURE_INCOMPLETE");
      let outcome: "applied" | "conflict";
      if (m.effect.kind === "d1") {
        if (!this.#config.createD1Verifier) fail("INVALID_PORT");
        same(await digest(encode(m.effect.value)), m.effect.sha256);
        await this.#config
          .createD1Verifier(this.#gate(l.leaseId))
          .verify(m.effect.value, {
            write: m.write,
            scope: l.scope,
            scopeHash: l.scopeHash,
          });
        outcome = "applied";
      } else {
        const e = m.effect.value;
        same(await digest(encode(e)), m.effect.sha256);
        const b = await this.#verifyPlan(l, m, e),
          actual = await this.#actual(b, e.key);
        const after = actual
          ? {
              sha256: actual.observation.sha256,
              bytes: actual.observation.bytes,
              metadataSha256: actual.observation.metadataSha256,
            }
          : null;
        if (canonical(after) === canonical(e.after)) {
          outcome = "applied";
          await this.#verifyJournal(l, m, actual!);
        } else fail("CAPTURE_INCOMPLETE");
      }
      await this.#checkEpoch(l);
      const next = { ...l, sequence: l.sequence + 1 };
      Object.assign(next, await this.#fenceRecord(next));
      const receipt: NativeAssetsMutationReceipt = {
        scopeHash: l.scopeHash,
        operationId: l.scope.operationId,
        leaseId: l.leaseId,
        ...m.write,
        outcome,
        beforeSequence: l.sequence,
        afterSequence: next.sequence,
        recordSha256: next.fenceSha256,
      };
      const result: { duplicate: StoredMutation | null } = { duplicate: null };
      this.ctx.storage.transactionSync(() => {
        const current = this.#mutation(m.mutationId, l.leaseId);
        if (current.state === "terminal") {
          same(current.write, m.write);
          same(current.effect, m.effect);
          same(current.inputSha256, m.inputSha256);
          result.duplicate = current;
          return;
        }
        same(this.#held(l.leaseId), l);
        same(current, m);
        if (m.beforeSequence !== l.sequence) fail("OPEN_OR_CHANGED_EPOCH");
        this.#set(`lease:${l.leaseId}`, next);
        this.#set(`mutation:${m.mutationId}`, {
          ...m,
          state: "terminal",
          receipt,
        });
        this.ctx.storage.sql.exec(
          "DELETE FROM production_backup_guard_records WHERE key=?",
          `pending:${l.leaseId}`,
        );
      });
      if (result.duplicate)
        return this.#terminal(this.#held(l.leaseId), result.duplicate);
      return { receipt, evidence: this.#evidence(next) };
    }
    async #terminal(l: StoredLease, m: StoredMutation) {
      if (!m.receipt || m.state !== "terminal") fail();
      const recorded = { ...l, sequence: m.receipt.afterSequence };
      Object.assign(recorded, await this.#fenceRecord(recorded));
      same(recorded.fenceSha256, m.receipt.recordSha256);
      return { receipt: m.receipt, evidence: this.#evidence(recorded) };
    }
    async readMutation(raw: {
      leaseId: string;
      write: LegacyAssetsNativeWrite;
    }) {
      const l = this.#held(raw.leaseId),
        w = parse(writeSchema, raw.write);
      await this.#checkEpoch(l);
      const id = this.#get<string>(`write:${l.leaseId}:${w.writeId}`);
      if (!id) return null;
      const m = this.#mutation(id, l.leaseId);
      same(w, m.write);
      return m.receipt;
    }
    async readMutationStatus(raw: { leaseId: string; mutationId: string }) {
      const l = this.#held(raw.leaseId);
      await this.#checkEpoch(l);
      const m = this.#mutation(raw.mutationId, l.leaseId);
      return {
        state: m.state,
        receipt: m.receipt,
        effectKind: m.effect?.kind ?? null,
      };
    }
    async reconcileMutation(raw: { leaseId: string; mutationId: string }) {
      await this.commitMutation(raw);
    }
    async release(id: string) {
      parse(uuid, id);
      const prior = this.#get<StoredLease>(`lease:${id}`);
      if (!prior) fail("GATE_REVOKED");
      if (prior.state === "released") return;
      const l = this.#held(id);
      await this.#checkEpoch(l);
      this.ctx.storage.transactionSync(() => {
        same(this.#held(id), l);
        if (this.#get(`pending:${id}`)) fail("CAPTURE_INCOMPLETE");
        const g = this.#get<Group>("group")!;
        this.#set(`lease:${id}`, { ...l, state: "released" });
        this.#set("group", {
          ...g,
          mode: "open",
          leaseId: null,
          acquireId: null,
        });
      });
    }
    async admitWriter(raw: {
      writerId: string;
      requestId: string;
      resources: readonly ProductionBackupGuardResource[];
      epoch: ReleaseMaintenanceSnapshot;
    }) {
      const writerId = parse(label, raw.writerId),
        requestId = parse(uuid, raw.requestId),
        resources = raw.resources.map((r) => parse(resource, r)),
        epoch = parse(releaseSnapshotSchema, raw.epoch);
      if (
        !this.#config.writerIds.includes(writerId) ||
        !resources.length ||
        resources.length > 69 ||
        new Set(resources.map((r) => r.role)).size !== resources.length
      )
        fail("INVALID_PORT");
      for (const r of resources)
        if (!this.#config.resources.some((v) => canonical(v) === canonical(r)))
          fail("INVALID_PORT");
      const actual = parse(releaseSnapshotSchema, await this.#config.epoch());
      if (actual.state !== "open" || canonical(actual) !== canonical(epoch))
        fail("OPEN_OR_CHANGED_EPOCH");
      let ticket!: ProductionBackupGuardWriterTicket;
      this.ctx.storage.transactionSync(() => {
        const prior = this.#get<Writer>(`writer:${requestId}`);
        if (prior) {
          same(prior.ticket.writerId, writerId);
          same(prior.resources, resources);
          // A lost admission ACK cannot grant a second physical dispatch.
          fail(
            prior.state === "pending" ? "CAPTURE_INCOMPLETE" : "GATE_REVOKED",
          );
        }
        const g = this.#get<Group>("group")!;
        if (g.mode !== "open") fail("CAPTURE_INCOMPLETE");
        ticket = {
          ticketId: crypto.randomUUID(),
          requestId,
          writerId,
          generation: g.generation,
        };
        this.#set(`writer:${requestId}`, {
          ticket,
          resources,
          state: "pending",
        });
      });
      return ticket;
    }
    async checkWriter(raw: ProductionBackupGuardWriterTicket) {
      const ticket = parse(ticketSchema, raw),
        writer = this.#get<Writer>(`writer:${ticket.requestId}`);
      if (!writer || writer.state !== "pending") fail("GATE_REVOKED");
      same(writer.ticket, ticket);
      if (this.#get<Group>("group")?.mode === "held") fail("GATE_REVOKED");
    }
    async finishWriter(raw: ProductionBackupGuardWriterTicket) {
      const ticket = parse(ticketSchema, raw);
      this.ctx.storage.transactionSync(() => {
        const w = this.#get<Writer>(`writer:${ticket.requestId}`);
        if (!w) fail("GATE_REVOKED");
        same(w.ticket, ticket);
        if (w.state === "complete") return;
        const g = this.#get<Group>("group")!;
        if (g.mode === "held") fail("GATE_REVOKED");
        this.#set(`writer:${ticket.requestId}`, { ...w, state: "complete" });
        this.#set("group", { ...g, generation: g.generation + 1 });
      });
    }
  };
}
