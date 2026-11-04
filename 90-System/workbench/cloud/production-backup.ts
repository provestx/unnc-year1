import { z } from "zod";
import {
  releaseSnapshotSchema,
  type ReleaseMaintenanceSnapshot,
} from "../lib/access/release-maintenance";

// Server construction only. This module supplies no production collector,
// credentials, resource provisioning, admission or deployment capability.
export class ProductionBackupError extends Error {
  constructor(
    public readonly code:
      | "INVALID_PORT"
      | "RESOURCE_ALIAS"
      | "OPEN_OR_CHANGED_EPOCH"
      | "CAPTURE_INCOMPLETE"
      | "TARGET_NOT_EMPTY"
      | "RESTORE_MISMATCH"
      | "PORT_FAILURE"
      | "GATE_REVOKED"
      | "CAPTURE_LIMIT"
      | "ARTIFACT_MISMATCH"
      | "INVALID_PROOF",
  ) {
    super(code);
  }
}
export type BackupResourceIdentity = {
  resourceId: string;
  handle: object;
  namespace?: { prefix: string; evidenceRef: string };
};
export type BackupObjectReference = {
  store: "originals" | "clean";
  key: string;
  sha256: string;
};
export type BackupDatabaseImage = {
  schemaBytes: Uint8Array;
  tables: readonly {
    name: string;
    columns: readonly string[];
    rowsBytes: Uint8Array;
    rowCount: number;
  }[];
  objectReferences: readonly BackupObjectReference[];
  jobReferences: readonly string[];
  foreignKeyViolations: number;
};
export type BackupObjectMetadata = {
  key: string;
  bytes: number;
  sha256: string;
  metadata?: {
    http: Readonly<Record<string, string>>;
    custom: Readonly<Record<string, string>>;
  };
};
export type BackupJobImage = {
  id: string;
  state: "pending" | "in-flight";
  attempt: number;
  operationId: string | null;
  requestHash: string | null;
  payloadBytes: Uint8Array;
  rowReferences: readonly { table: string; sha256: string }[];
  objectReferences: readonly BackupObjectReference[];
};
export type BackupMutationGate = {
  // A trusted restore adapter must use this at each actual mutation boundary,
  // including its DB transaction guard. Already dispatched IO is not undone.
  run<T>(mutation: () => Promise<T>): Promise<T>;
};
export type BackupDatabasePort = {
  identity: BackupResourceIdentity;
  capture(gate?: BackupMutationGate): Promise<BackupDatabaseImage>;
  restore(image: BackupDatabaseImage, gate: BackupMutationGate): Promise<void>;
};
export type BackupStoragePort =
  | { state: "absent"; evidenceRef: string }
  | {
      state: "present";
      identity: BackupResourceIdentity;
      list(gate?: BackupMutationGate): Promise<readonly BackupObjectMetadata[]>;
      read(key: string, gate?: BackupMutationGate): Promise<Uint8Array | null>;
      put(
        key: string,
        bytes: Uint8Array,
        metadata?: BackupObjectMetadata["metadata"],
      ): Promise<void>;
    };
export type BackupJobsPort = {
  mode: "durable-outbox" | "queue";
  identity: BackupResourceIdentity;
  capture(gate?: BackupMutationGate): Promise<readonly BackupJobImage[]>;
  // Preserve uncertain/in-flight state and operation IDs; never execute jobs.
  restore(
    jobs: readonly BackupJobImage[],
    gate: BackupMutationGate,
  ): Promise<void>;
};
export type ProductionBackupResourceSet = {
  database: BackupDatabasePort;
  originals: BackupStoragePort;
  clean: BackupStoragePort;
  jobs: BackupJobsPort;
};
export type ProductionBackupPorts = {
  epoch: { read(): Promise<ReleaseMaintenanceSnapshot> };
  source: ProductionBackupResourceSet;
  target: ProductionBackupResourceSet;
};
export type ProtectedArtifactMetadata = {
  format: "unnc-protected-backup-v1";
  ciphertextSha256: string;
  ciphertextBytes: number;
  plaintextSha256: string;
  plaintextBytes: number;
  aadSha256: string;
};
export type ProtectedArtifactRecord = {
  ciphertext: Uint8Array;
  metadata: ProtectedArtifactMetadata;
};
export type ProtectedArtifactRepository = {
  identity: BackupResourceIdentity;
  read(
    ref: string,
    gate?: BackupMutationGate,
  ): Promise<ProtectedArtifactRecord | null>;
  put(
    ref: string,
    record: ProtectedArtifactRecord,
    gate?: BackupMutationGate,
  ): Promise<void>;
};
export type BackupCryptoPort = {
  format: "aes-256-gcm-v1";
  seal(plaintext: Uint8Array, aad: Uint8Array): Promise<Uint8Array>;
  open(ciphertext: Uint8Array, aad: Uint8Array): Promise<Uint8Array>;
};
export type ProductionBackupLimits = {
  maxTables: number;
  maxRows: number;
  maxObjects: number;
  maxJobs: number;
  maxDatabaseBytes: number;
  maxObjectBytes: number;
  maxGraphBytes: number;
  maxArtifactBytes: number;
};
export type ProtectedProductionBackupPorts = ProductionBackupPorts & {
  artifact: {
    ref: string;
    repository: ProtectedArtifactRepository;
    crypto: BackupCryptoPort;
    limits?: Partial<ProductionBackupLimits>;
    // Optional only in a fenced deployment. The restore callback must apply
    // the aggregate's native create-only mutation guard to the supplied write.
    largeOriginals?: {
      source: R2Bucket;
      target: R2Bucket;
      maxTotalBytes: number;
      restore(
        key: string,
        sha256: string,
        gate: BackupMutationGate,
        write: () => Promise<void>,
      ): Promise<void>;
    };
  };
};
declare const proofBrand: unique symbol;
export type ProductionBackupProof = { readonly [proofBrand]: true };
export type ProductionBackupSummary = {
  sourceRevision: string;
  closedRevision: string;
  manifestHash: string;
  deploymentRevision: string;
  contentSha256: string;
  proofSha256: string;
  sourceResourceIds: readonly string[];
  targetResourceIds: readonly string[];
  tableCount: number;
  rowCount: number;
  objectCount: number;
  objectBytes: number;
  jobCount: number;
  jobMode: "durable-outbox" | "queue";
  absentStores: readonly ("originals" | "clean")[];
  actualIndependentReadback: true;
  protectedArtifactPersisted: boolean;
  protectedArtifact?: ProtectedArtifactMetadata & {
    ref: string;
    repositoryResourceId: string;
  };
  grantsProductionAdmission: false;
};
const identifier = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/);
const reference = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^[^\u0000-\u001f]+$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const keyRef = z
  .object({
    store: z.enum(["originals", "clean"]),
    key: reference,
    sha256: hash,
  })
  .strict();
const schemaRow = z
  .object({
    type: z.enum(["table", "index", "trigger", "view"]),
    name: identifier,
    tableName: identifier,
    sql: z.string().min(1),
  })
  .strict();
const cell = z.union([
  z.string(),
  z
    .number()
    .finite()
    .refine((v) => !Number.isInteger(v) || Number.isSafeInteger(v)),
  z.null(),
  z.object({ blob: z.array(z.number().int().min(0).max(255)) }).strict(),
]);
const objectMetadata = z
  .object({
    key: reference,
    bytes: z.number().int().nonnegative().safe(),
    sha256: hash,
    metadata: z
      .object({ http: z.record(z.string()), custom: z.record(z.string()) })
      .strict()
      .optional(),
  })
  .strict();
const jobMetadata = z
  .object({
    id: reference,
    state: z.enum(["pending", "in-flight"]),
    attempt: z.number().int().nonnegative().safe(),
    operationId: z.string().uuid().nullable(),
    requestHash: hash.nullable(),
    rowReferences: z.array(
      z.object({ table: identifier, sha256: hash }).strict(),
    ),
    objectReferences: z.array(keyRef),
  })
  .strict();
const failure = (code: ProductionBackupError["code"]): never => {
  throw new ProductionBackupError(code);
};
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
export function productionBackupCanonicalJson(value: unknown): string {
  const normalize = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(normalize);
    if (v && typeof v === "object")
      return Object.fromEntries(
        Object.keys(v)
          .sort()
          .map((key) => [key, normalize((v as Record<string, unknown>)[key])]),
      );
    return v;
  };
  return JSON.stringify(normalize(value));
}
const encode = (value: unknown) =>
  new TextEncoder().encode(productionBackupCanonicalJson(value));
export async function productionBackupDigest(
  value: Uint8Array,
): Promise<string> {
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", Uint8Array.from(value)),
    ),
  )
    .map((v) => v.toString(16).padStart(2, "0"))
    .join("");
}
function decode(bytes: Uint8Array): unknown {
  if (!(bytes instanceof Uint8Array)) return failure("CAPTURE_INCOMPLETE");
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const value = JSON.parse(text);
    // Canonical input excludes duplicate keys, undefined and ambiguous JSON.
    if (productionBackupCanonicalJson(value) !== text)
      return failure("CAPTURE_INCOMPLETE");
    return value;
  } catch {
    return failure("CAPTURE_INCOMPLETE");
  }
}
function unique<T>(rows: readonly T[], getKey: (row: T) => string): T[] {
  const seen = new Set<string>();
  for (const row of rows) {
    const key = getKey(row);
    if (seen.has(key)) return failure("CAPTURE_INCOMPLETE");
    seen.add(key);
  }
  return [...rows].sort((a, b) => compare(getKey(a), getKey(b)));
}
function references(raw: readonly BackupObjectReference[]) {
  return unique(
    z.array(keyRef).parse(raw),
    (row) => `${row.store}\0${row.key}`,
  );
}
function databaseImage(raw: BackupDatabaseImage): BackupDatabaseImage {
  const schema = unique(
    z.array(schemaRow).parse(decode(raw.schemaBytes)),
    (r) => `${r.type}\0${r.name}`,
  );
  const tables = unique(
    raw.tables.map((table) => {
      identifier.parse(table.name);
      const columns = z.array(identifier).min(1).parse(table.columns);
      if (new Set(columns).size !== columns.length)
        return failure("CAPTURE_INCOMPLETE");
      const rows = z.array(z.record(cell)).parse(decode(table.rowsBytes));
      if (
        table.rowCount !== rows.length ||
        rows.some(
          (row) =>
            Object.keys(row).sort().join("\0") !==
            [...columns].sort().join("\0"),
        )
      )
        return failure("CAPTURE_INCOMPLETE");
      rows.sort((a, b) =>
        compare(
          productionBackupCanonicalJson(a),
          productionBackupCanonicalJson(b),
        ),
      );
      return {
        name: table.name,
        columns,
        rowCount: rows.length,
        rowsBytes: encode(rows),
      };
    }),
    (row) => row.name,
  );
  if (
    schema
      .filter((r) => r.type === "table")
      .map((r) => r.name)
      .sort()
      .join("\0") !== tables.map((r) => r.name).join("\0") ||
    raw.foreignKeyViolations !== 0
  )
    return failure("CAPTURE_INCOMPLETE");
  return {
    schemaBytes: encode(schema),
    tables,
    objectReferences: references(raw.objectReferences),
    jobReferences: unique(
      z.array(reference).parse(raw.jobReferences),
      (r) => r,
    ),
    foreignKeyViolations: 0,
  };
}
function jobsImage(raw: readonly BackupJobImage[]): BackupJobImage[] {
  return unique(
    raw.map((row) => {
      const { payloadBytes, ...metadata } = row;
      const parsed = jobMetadata.parse(metadata);
      if ((parsed.operationId === null) !== (parsed.requestHash === null))
        return failure("CAPTURE_INCOMPLETE");
      return {
        ...parsed,
        rowReferences: unique(
          parsed.rowReferences,
          (r) => `${r.table}\0${r.sha256}`,
        ),
        objectReferences: references(parsed.objectReferences),
        payloadBytes: encode(decode(payloadBytes)),
      };
    }),
    (row) => row.id,
  );
}
type BoundSet = ProductionBackupResourceSet;
function identity(raw: BackupResourceIdentity): BackupResourceIdentity {
  if (
    !raw ||
    typeof raw.resourceId !== "string" ||
    !/^[A-Za-z0-9:._/-]{1,200}$/.test(raw.resourceId) ||
    !raw.handle ||
    typeof raw.handle !== "object"
  )
    return failure("INVALID_PORT");
  const namespace =
    raw.namespace === undefined
      ? undefined
      : z
          .object({
            prefix: z
              .string()
              .min(1)
              .max(512)
              .refine(
                (p) =>
                  p.endsWith("/") &&
                  !p.includes("..") &&
                  !p.includes("//") &&
                  !/[\u0000-\u001f]/.test(p),
              ),
            evidenceRef: reference,
          })
          .strict()
          .parse(raw.namespace);
  return Object.freeze({
    resourceId: raw.resourceId,
    handle: raw.handle,
    ...(namespace ? { namespace: Object.freeze(namespace) } : {}),
  });
}
function storage(raw: BackupStoragePort): BackupStoragePort {
  if (raw?.state === "absent") {
    reference.parse(raw.evidenceRef);
    return Object.freeze({ state: "absent", evidenceRef: raw.evidenceRef });
  }
  if (
    raw?.state !== "present" ||
    typeof raw.list !== "function" ||
    typeof raw.read !== "function" ||
    typeof raw.put !== "function"
  )
    return failure("INVALID_PORT");
  return Object.freeze({
    state: "present",
    identity: identity(raw.identity),
    list: raw.list.bind(raw),
    read: raw.read.bind(raw),
    put: raw.put.bind(raw),
  });
}
function bindSet(raw: ProductionBackupResourceSet): BoundSet {
  if (
    !raw ||
    typeof raw.database?.capture !== "function" ||
    typeof raw.database?.restore !== "function" ||
    !["durable-outbox", "queue"].includes(raw.jobs?.mode) ||
    typeof raw.jobs?.capture !== "function" ||
    typeof raw.jobs?.restore !== "function"
  )
    return failure("INVALID_PORT");
  return Object.freeze({
    database: Object.freeze({
      identity: identity(raw.database.identity),
      capture: raw.database.capture.bind(raw.database),
      restore: raw.database.restore.bind(raw.database),
    }),
    originals: storage(raw.originals),
    clean: storage(raw.clean),
    jobs: Object.freeze({
      mode: raw.jobs.mode,
      identity: identity(raw.jobs.identity),
      capture: raw.jobs.capture.bind(raw.jobs),
      restore: raw.jobs.restore.bind(raw.jobs),
    }),
  });
}
function identities(set: BoundSet): BackupResourceIdentity[] {
  return [
    set.database.identity,
    set.jobs.identity,
    ...[set.originals, set.clean].flatMap((s) =>
      s.state === "present" ? [s.identity] : [],
    ),
  ];
}
function assertSameSideResources(set: BoundSet): void {
  if (
    set.jobs.mode === "durable-outbox" &&
    set.jobs.identity.handle !== set.database.identity.handle
  )
    return failure("INVALID_PORT");
  const roles = [
    { role: "database", identity: set.database.identity },
    { role: "jobs", identity: set.jobs.identity },
    ...(["originals", "clean"] as const).flatMap((role) => {
      const port = set[role];
      return port.state === "present"
        ? [{ role, identity: port.identity }]
        : [];
    }),
  ];
  for (let i = 0; i < roles.length; i++)
    for (let j = i + 1; j < roles.length; j++) {
      const a = roles[i],
        b = roles[j];
      const aliases =
        a.identity.resourceId === b.identity.resourceId ||
        a.identity.handle === b.identity.handle;
      const sharedOutbox =
        a.role === "database" &&
        b.role === "jobs" &&
        set.jobs.mode === "durable-outbox" &&
        a.identity.handle === b.identity.handle;
      const sharedStorage =
        [a.role, b.role].every((r) => r === "originals" || r === "clean") &&
        disjointNamespaces(a.identity, b.identity);
      if (aliases && !sharedOutbox && !sharedStorage)
        return failure("RESOURCE_ALIAS");
    }
}
function disjointNamespaces(
  a: BackupResourceIdentity,
  b: BackupResourceIdentity,
): boolean {
  const p = a.namespace?.prefix,
    q = b.namespace?.prefix;
  return Boolean(p && q && !p.startsWith(q) && !q.startsWith(p));
}
type CapturedStorage = {
  state: "present" | "absent";
  objects: readonly (BackupObjectMetadata & { content: Uint8Array | null })[];
};
type Graph = {
  database: BackupDatabaseImage;
  originals: CapturedStorage;
  clean: CapturedStorage;
  jobs: BackupJobImage[];
};
type SavedProof = {
  owner: object;
  epoch: ReleaseMaintenanceSnapshot;
  summary: ProductionBackupSummary;
};
const proofs = new WeakMap<object, SavedProof>();
export function productionBackupProofSummary(
  proof: ProductionBackupProof,
): ProductionBackupSummary {
  const saved = proof && typeof proof === "object" ? proofs.get(proof) : null;
  if (!saved) return failure("INVALID_PROOF");
  return structuredClone(saved.summary);
}
async function graphManifest(graph: Graph) {
  return {
    schemaSha256: await productionBackupDigest(graph.database.schemaBytes),
    tables: await Promise.all(
      graph.database.tables.map(async (table) => ({
        name: table.name,
        columns: table.columns,
        rowCount: table.rowCount,
        rowsSha256: await productionBackupDigest(table.rowsBytes),
      })),
    ),
    objectReferences: graph.database.objectReferences,
    jobReferences: graph.database.jobReferences,
    foreignKeyViolations: graph.database.foreignKeyViolations,
    originals: {
      state: graph.originals.state,
      objects: graph.originals.objects.map((o) => ({
        key: o.key,
        bytes: o.bytes,
        sha256: o.sha256,
        ...(o.metadata ? { metadata: o.metadata } : {}),
      })),
    },
    clean: {
      state: graph.clean.state,
      objects: graph.clean.objects.map((o) => ({
        key: o.key,
        bytes: o.bytes,
        sha256: o.sha256,
        ...(o.metadata ? { metadata: o.metadata } : {}),
      })),
    },
    jobs: await Promise.all(
      graph.jobs.map(async ({ payloadBytes, ...metadata }) => ({
        ...metadata,
        payloadSha256: await productionBackupDigest(payloadBytes),
      })),
    ),
  };
}
async function graphDigest(graph: Graph) {
  return productionBackupDigest(encode(await graphManifest(graph)));
}
async function assertReferences(graph: Graph) {
  const objects = new Map(
    (["originals", "clean"] as const).flatMap((store) =>
      graph[store].objects.map(
        (o) => [`${store}\0${o.key}`, o.sha256] as const,
      ),
    ),
  );
  const check = (refs: readonly BackupObjectReference[]) => {
    if (refs.some((r) => objects.get(`${r.store}\0${r.key}`) !== r.sha256))
      return failure("CAPTURE_INCOMPLETE");
  };
  check(graph.database.objectReferences);
  const rows = new Set<string>();
  for (const table of graph.database.tables)
    for (const row of z.array(z.record(cell)).parse(decode(table.rowsBytes)))
      rows.add(`${table.name}\0${await productionBackupDigest(encode(row))}`);
  for (const job of graph.jobs) {
    check(job.objectReferences);
    if (
      !job.rowReferences.length ||
      job.rowReferences.some((r) => !rows.has(`${r.table}\0${r.sha256}`))
    )
      return failure("CAPTURE_INCOMPLETE");
  }
  const jobs = new Set(graph.jobs.map((j) => j.id));
  if (graph.database.jobReferences.some((id) => !jobs.has(id)))
    return failure("CAPTURE_INCOMPLETE");
}
export const DEFAULT_PRODUCTION_BACKUP_LIMITS: Readonly<ProductionBackupLimits> =
  Object.freeze({
    maxTables: 256,
    maxRows: 100000,
    maxObjects: 10000,
    maxJobs: 100000,
    maxDatabaseBytes: 32 * 1024 * 1024,
    maxObjectBytes: 20 * 1024 * 1024,
    maxGraphBytes: 64 * 1024 * 1024,
    maxArtifactBytes: 64 * 1024 * 1024 + 1024,
  });
const artifactMetadataSchema = z
  .object({
    format: z.literal("unnc-protected-backup-v1"),
    ciphertextSha256: hash,
    ciphertextBytes: z.number().int().positive().safe(),
    plaintextSha256: hash,
    plaintextBytes: z.number().int().positive().safe(),
    aadSha256: hash,
  })
  .strict();
function boundedLimits(
  raw: Partial<ProductionBackupLimits> = {},
): ProductionBackupLimits {
  if (
    !raw ||
    typeof raw !== "object" ||
    Object.keys(raw).some((k) => !(k in DEFAULT_PRODUCTION_BACKUP_LIMITS))
  )
    return failure("INVALID_PORT");
  const limits = { ...DEFAULT_PRODUCTION_BACKUP_LIMITS, ...raw };
  for (const n of Object.values(limits))
    if (!Number.isSafeInteger(n) || n <= 0 || n > 512 * 1024 * 1024)
      return failure("INVALID_PORT");
  return Object.freeze(limits);
}
function enforceGraphLimits(graph: Graph, limits: ProductionBackupLimits) {
  const dbBytes =
    graph.database.schemaBytes.byteLength +
    graph.database.tables.reduce((n, t) => n + t.rowsBytes.byteLength, 0);
  const objects = [...graph.originals.objects, ...graph.clean.objects];
  const total =
    dbBytes +
    objects.reduce((n, o) => n + (o.content?.byteLength ?? 0), 0) +
    graph.jobs.reduce((n, j) => n + j.payloadBytes.byteLength, 0);
  if (
    graph.database.tables.length > limits.maxTables ||
    graph.database.tables.reduce((n, t) => n + t.rowCount, 0) >
      limits.maxRows ||
    dbBytes > limits.maxDatabaseBytes ||
    objects.length > limits.maxObjects ||
    objects.some(
      (o) => o.content !== null && o.content.byteLength > limits.maxObjectBytes,
    ) ||
    graph.jobs.length > limits.maxJobs ||
    !Number.isSafeInteger(total) ||
    total > limits.maxGraphBytes
  )
    return failure("CAPTURE_LIMIT");
}
const bufferIndex = z.number().int().nonnegative().safe();
const artifactLayout = z
  .object({
    format: z.enum(["unnc-protected-graph-v1", "unnc-protected-graph-v2"]),
    database: z
      .object({
        schema: bufferIndex,
        tables: z.array(
          z
            .object({
              name: identifier,
              columns: z.array(identifier),
              rowCount: z.number().int().nonnegative().safe(),
              rows: bufferIndex,
            })
            .strict(),
        ),
        objectReferences: z.array(keyRef),
        jobReferences: z.array(reference),
        foreignKeyViolations: z.literal(0),
      })
      .strict(),
    originals: z
      .object({
        state: z.enum(["present", "absent"]),
        objects: z.array(
          objectMetadata
            .extend({
              content: z.union([bufferIndex, z.literal("large-original-v1")]),
            })
            .strict(),
        ),
      })
      .strict(),
    clean: z
      .object({
        state: z.enum(["present", "absent"]),
        objects: z.array(
          objectMetadata
            .extend({
              content: z.union([bufferIndex, z.literal("large-original-v1")]),
            })
            .strict(),
        ),
      })
      .strict(),
    jobs: z.array(jobMetadata.extend({ payload: bufferIndex }).strict()),
  })
  .strict();
function packGraph(graph: Graph, limits: ProductionBackupLimits): Uint8Array {
  enforceGraphLimits(graph, limits);
  const buffers: Uint8Array[] = [];
  const add = (value: Uint8Array) => {
    buffers.push(value);
    return buffers.length - 1;
  };
  const packStorage = (store: CapturedStorage) => ({
    state: store.state,
    objects: store.objects.map((o) => ({
      key: o.key,
      bytes: o.bytes,
      sha256: o.sha256,
      ...(o.metadata ? { metadata: o.metadata } : {}),
      content: o.content === null ? "large-original-v1" : add(o.content),
    })),
  });
  const layout = {
    format: graph.originals.objects.some((o) => o.content === null)
      ? "unnc-protected-graph-v2"
      : "unnc-protected-graph-v1",
    database: {
      schema: add(graph.database.schemaBytes),
      tables: graph.database.tables.map((t) => ({
        name: t.name,
        columns: t.columns,
        rowCount: t.rowCount,
        rows: add(t.rowsBytes),
      })),
      objectReferences: graph.database.objectReferences,
      jobReferences: graph.database.jobReferences,
      foreignKeyViolations: 0,
    },
    originals: packStorage(graph.originals),
    clean: packStorage(graph.clean),
    jobs: graph.jobs.map(({ payloadBytes, ...metadata }) => ({
      ...metadata,
      payload: add(payloadBytes),
    })),
  };
  const header = encode(layout),
    length =
      8 + header.byteLength + buffers.reduce((n, b) => n + 4 + b.byteLength, 0);
  if (
    !Number.isSafeInteger(length) ||
    length > limits.maxGraphBytes ||
    header.byteLength > 0xffffffff ||
    buffers.length > 0xffffffff
  )
    return failure("CAPTURE_LIMIT");
  const output = new Uint8Array(length),
    view = new DataView(output.buffer);
  view.setUint32(0, header.byteLength);
  view.setUint32(4, buffers.length);
  output.set(header, 8);
  let offset = 8 + header.byteLength;
  for (const b of buffers) {
    view.setUint32(offset, b.byteLength);
    offset += 4;
    output.set(b, offset);
    offset += b.byteLength;
  }
  return output;
}
async function unpackGraph(
  input: Uint8Array,
  limits: ProductionBackupLimits,
): Promise<Graph> {
  try {
    if (
      !(input instanceof Uint8Array) ||
      input.byteLength < 8 ||
      input.byteLength > limits.maxGraphBytes
    )
      return failure("ARTIFACT_MISMATCH");
    const view = new DataView(input.buffer, input.byteOffset, input.byteLength),
      headerBytes = view.getUint32(0),
      count = view.getUint32(4);
    if (
      headerBytes > input.byteLength - 8 ||
      count > input.byteLength / 4 ||
      count > 1 + limits.maxTables + limits.maxObjects + limits.maxJobs
    )
      return failure("ARTIFACT_MISMATCH");
    const layout = artifactLayout.parse(
        decode(input.slice(8, 8 + headerBytes)),
      ),
      buffers: Uint8Array[] = [];
    let offset = 8 + headerBytes;
    for (let n = 0; n < count; n++) {
      if (offset + 4 > input.byteLength) return failure("ARTIFACT_MISMATCH");
      const length = view.getUint32(offset);
      offset += 4;
      if (length > input.byteLength - offset)
        return failure("ARTIFACT_MISMATCH");
      buffers.push(input.slice(offset, offset + length));
      offset += length;
    }
    if (offset !== input.byteLength) return failure("ARTIFACT_MISMATCH");
    const used = new Set<number>();
    const get = (index: number) => {
      if (index >= buffers.length || used.has(index))
        return failure("ARTIFACT_MISMATCH");
      used.add(index);
      return buffers[index];
    };
    const unpackStorage = async (
      store: z.infer<typeof artifactLayout>["originals"],
      allowLarge: boolean,
    ): Promise<CapturedStorage> => {
      const objects = [];
      if (store.state === "absent" && store.objects.length)
        return failure("ARTIFACT_MISMATCH");
      for (const { content: index, ...metadata } of store.objects) {
        if (index === "large-original-v1") {
          if (
            !allowLarge ||
            layout.format !== "unnc-protected-graph-v2" ||
            metadata.bytes <= limits.maxObjectBytes ||
            metadata.bytes > 100_000_000
          )
            return failure("ARTIFACT_MISMATCH");
          objects.push({ ...metadata, content: null });
          continue;
        }
        const content = get(index);
        if (
          content.byteLength !== metadata.bytes ||
          (await productionBackupDigest(content)) !== metadata.sha256
        )
          return failure("ARTIFACT_MISMATCH");
        objects.push({ ...metadata, content });
      }
      unique(objects, (o) => o.key);
      return { state: store.state, objects };
    };
    const graph: Graph = {
      database: databaseImage({
        schemaBytes: get(layout.database.schema),
        tables: layout.database.tables.map(({ rows, ...t }) => ({
          ...t,
          rowsBytes: get(rows),
        })),
        objectReferences: layout.database.objectReferences,
        jobReferences: layout.database.jobReferences,
        foreignKeyViolations: 0,
      }),
      originals: await unpackStorage(layout.originals, true),
      clean: await unpackStorage(layout.clean, false),
      jobs: jobsImage(
        layout.jobs.map(({ payload, ...j }) => ({
          ...j,
          payloadBytes: get(payload),
        })),
      ),
    };
    if (used.size !== buffers.length) return failure("ARTIFACT_MISMATCH");
    enforceGraphLimits(graph, limits);
    await assertReferences(graph);
    return graph;
  } catch (error) {
    if (
      error instanceof ProductionBackupError &&
      error.code === "CAPTURE_LIMIT"
    )
      throw error;
    return failure("ARTIFACT_MISMATCH");
  }
}
type BoundArtifact = ProtectedProductionBackupPorts["artifact"] & {
  limits: ProductionBackupLimits;
};
function bindArtifact(
  raw: ProtectedProductionBackupPorts["artifact"],
): BoundArtifact {
  try {
    if (
      !raw ||
      typeof raw.ref !== "string" ||
      !reference.safeParse(raw.ref).success ||
      typeof raw.repository?.read !== "function" ||
      typeof raw.repository?.put !== "function" ||
      raw.crypto?.format !== "aes-256-gcm-v1" ||
      typeof raw.crypto.seal !== "function" ||
      typeof raw.crypto.open !== "function"
    )
      return failure("INVALID_PORT");
    return Object.freeze({
      ref: raw.ref,
      repository: Object.freeze({
        identity: identity(raw.repository.identity),
        read: raw.repository.read.bind(raw.repository),
        put: raw.repository.put.bind(raw.repository),
      }),
      crypto: Object.freeze({
        format: "aes-256-gcm-v1" as const,
        seal: raw.crypto.seal.bind(raw.crypto),
        open: raw.crypto.open.bind(raw.crypto),
      }),
      ...(raw.largeOriginals
        ? {
            largeOriginals: Object.freeze({
              source: raw.largeOriginals.source,
              target: raw.largeOriginals.target,
              maxTotalBytes: raw.largeOriginals.maxTotalBytes,
              restore: raw.largeOriginals.restore.bind(raw.largeOriginals),
            }),
          }
        : {}),
      limits: boundedLimits(raw.limits),
    });
  } catch (error) {
    if (error instanceof ProductionBackupError) throw error;
    return failure("INVALID_PORT");
  }
}
export function createProductionBackupCoordinator(raw: ProductionBackupPorts) {
  return createBackupCoordinator(raw);
}
export function createProtectedProductionBackupCoordinator(
  raw: ProtectedProductionBackupPorts,
) {
  return createBackupCoordinator(raw, bindArtifact(raw?.artifact));
}
function createBackupCoordinator(
  raw: ProductionBackupPorts,
  artifact?: BoundArtifact,
) {
  try {
    if (!raw || typeof raw.epoch?.read !== "function")
      return failure("INVALID_PORT");
    const readEpoch = raw.epoch.read.bind(raw.epoch);
    const source = bindSet(raw.source),
      target = bindSet(raw.target);
    const sourceIdentities = identities(source),
      targetIdentities = identities(target);
    if (
      sourceIdentities.some((s) =>
        targetIdentities.some(
          (t) => s.resourceId === t.resourceId || s.handle === t.handle,
        ),
      )
    )
      return failure("RESOURCE_ALIAS");
    assertSameSideResources(source);
    assertSameSideResources(target);
    if (artifact) {
      if (
        artifact.largeOriginals &&
        (source.originals.state !== "present" ||
          target.originals.state !== "present" ||
          source.originals.identity.handle !== artifact.largeOriginals.source ||
          target.originals.identity.handle !== artifact.largeOriginals.target ||
          !Number.isSafeInteger(artifact.largeOriginals.maxTotalBytes) ||
          artifact.largeOriginals.maxTotalBytes < 1 ||
          artifact.largeOriginals.maxTotalBytes > 512 * 1024 * 1024 ||
          typeof artifact.largeOriginals.restore !== "function")
      )
        return failure("INVALID_PORT");
      const repo = artifact.repository.identity;
      for (const set of [source, target]) {
        for (const rawIdentity of [set.database.identity, set.jobs.identity])
          if (
            rawIdentity.resourceId === repo.resourceId ||
            rawIdentity.handle === repo.handle
          )
            return failure("RESOURCE_ALIAS");
        for (const port of [set.originals, set.clean])
          if (
            port.state === "present" &&
            (port.identity.resourceId === repo.resourceId ||
              port.identity.handle === repo.handle) &&
            !(
              set === source &&
              port.identity.resourceId === repo.resourceId &&
              disjointNamespaces(port.identity, repo)
            )
          )
            return failure("RESOURCE_ALIAS");
      }
    }
    if (
      source.jobs.mode !== target.jobs.mode ||
      source.originals.state !== target.originals.state ||
      source.clean.state !== target.clean.state
    )
      return failure("INVALID_PORT");
    const owner = Object.freeze({});
    let busy = false;
    const epoch = async () => {
      const value = releaseSnapshotSchema.parse(await readEpoch());
      if (value.state !== "closed" || value.manifestHash === null)
        return failure("OPEN_OR_CHANGED_EPOCH");
      return Object.freeze(value);
    };
    function gates(expected: ReleaseMaintenanceSnapshot) {
      let active = true;
      const check = async () => {
        if (!active) return failure("GATE_REVOKED");
        const actual = await epoch();
        if (!active) return failure("GATE_REVOKED");
        if (
          productionBackupCanonicalJson(actual) !==
          productionBackupCanonicalJson(expected)
        )
          return failure("OPEN_OR_CHANGED_EPOCH");
      };
      const run = async <T>(work: () => Promise<T>): Promise<T> => {
        await check();
        if (!active) return failure("GATE_REVOKED");
        try {
          return await work();
        } finally {
          await check();
        }
      };
      return {
        check,
        gate: Object.freeze({ run }),
        revoke: () => {
          active = false;
        },
      };
    }
    async function largeContext(
      object: BackupObjectMetadata,
      expected: ReleaseMaintenanceSnapshot,
      sourceRevision: string,
      gate: BackupMutationGate,
    ) {
      if (!artifact?.largeOriginals || !object.metadata)
        return failure("CAPTURE_INCOMPLETE");
      const parts =
        /^original\/(?:large\/)?([0-9a-f-]{36})\/([0-9a-f-]{36})$/i.exec(
          object.key,
        );
      const staging =
        /^upload-staging\/([0-9a-f-]{36})\/([0-9a-f-]{36})\/([0-9a-f-]{36})$/i.exec(
          object.key,
        );
      const mirror =
        /^upload-parts\/([0-9a-f-]{36})\/([0-9a-f-]{36})\/([0-9a-f-]{36})\/([1-9]|1[0-9]|20)$/i.exec(
          object.key,
        );
      const ids = parts ?? staging ?? mirror;
      if (
        !ids ||
        !ids
          .slice(1, mirror ? 4 : undefined)
          .every((id) => z.string().uuid().safeParse(id).success) ||
        object.bytes > 100_000_000 ||
        (mirror && object.bytes > 5 * 1024 * 1024)
      )
        return failure("CAPTURE_INCOMPLETE");
      const original = {
        ownerId: ids[1],
        originalId: ids[2],
        byteLength: object.bytes,
        serverSha256: object.sha256,
        ...(parts && object.key.startsWith("original/large/")
          ? { isolated: true as const }
          : {}),
        ...(staging || mirror ? { stagingAttemptId: ids[3] } : {}),
        ...(mirror ? { partNumber: Number(mirror[4]) } : {}),
      };
      const scoped = (items: BackupResourceIdentity[]) =>
        items
          .map((v) => ({
            resourceId: v.resourceId,
            namespace: v.namespace ?? null,
          }))
          .sort((a, b) =>
            productionBackupCanonicalJson(a) < productionBackupCanonicalJson(b)
              ? -1
              : productionBackupCanonicalJson(a) >
                  productionBackupCanonicalJson(b)
                ? 1
                : 0,
          );
      const scope = await productionBackupDigest(
        encode({
          epoch: expected,
          sourceRevision,
          source: scoped(sourceIdentities),
          target: scoped(targetIdentities),
          repository: {
            resourceId: artifact.repository.identity.resourceId,
            namespace: artifact.repository.identity.namespace ?? null,
          },
          ref: artifact.ref,
        }),
      );
      const keyHash = await productionBackupDigest(encode(object.key));
      return {
        original,
        context: {
          scope,
          ref: `${artifact.ref}/large-${keyHash}`,
          repository: artifact.repository,
          crypto: artifact.crypto,
          gate,
        },
      };
    }
    async function verifyLargeGraph(
      graph: Graph,
      expected: ReleaseMaintenanceSnapshot,
      sourceRevision: string,
      gate: BackupMutationGate,
    ) {
      const total = graph.originals.objects.reduce(
        (n, o) => n + (o.content === null ? o.bytes : 0),
        0,
      );
      if (
        total &&
        (!artifact?.largeOriginals ||
          !Number.isSafeInteger(total) ||
          total > artifact.largeOriginals.maxTotalBytes)
      )
        return failure("CAPTURE_LIMIT");
      for (const object of graph.originals.objects)
        if (object.content === null) {
          const { original, context } = await largeContext(
            object,
            expected,
            sourceRevision,
            gate,
          );
          const { verifyLargeOriginalBackup } =
            await import("./production-backup-large");
          await verifyLargeOriginalBackup(context, original, object.metadata);
        }
    }
    async function capture(
      set: BoundSet,
      gate: BackupMutationGate,
      expected: ReleaseMaintenanceSnapshot,
      sourceRevision: string,
      saveLarge = false,
    ): Promise<Graph> {
      const database = databaseImage(
        await gate.run(() => set.database.capture(gate)),
      );
      if (artifact) {
        const n =
          database.schemaBytes.byteLength +
          database.tables.reduce((b, t) => b + t.rowsBytes.byteLength, 0);
        if (
          database.tables.length > artifact.limits.maxTables ||
          database.tables.reduce((r, t) => r + t.rowCount, 0) >
            artifact.limits.maxRows ||
          n > artifact.limits.maxDatabaseBytes
        )
          return failure("CAPTURE_LIMIT");
      }
      async function captureStorage(
        port: BackupStoragePort,
        store: "originals" | "clean",
      ): Promise<CapturedStorage> {
        if (port.state === "absent") return { state: "absent", objects: [] };
        const manifest = unique(
          z.array(objectMetadata).parse(await gate.run(() => port.list(gate))),
          (r) => r.key,
        );
        if (
          artifact &&
          (manifest.length > artifact.limits.maxObjects ||
            manifest.some(
              (o) =>
                o.bytes > artifact.limits.maxObjectBytes &&
                (store !== "originals" ||
                  !artifact.largeOriginals ||
                  o.bytes > 100_000_000),
            ) ||
            manifest.reduce(
              (n, o) =>
                n + (o.bytes > artifact.limits.maxObjectBytes ? 0 : o.bytes),
              0,
            ) > artifact.limits.maxGraphBytes)
        )
          return failure("CAPTURE_LIMIT");
        const objects = [];
        const largeTotal = artifact
          ? manifest.reduce(
              (n, o) =>
                n + (o.bytes > artifact.limits.maxObjectBytes ? o.bytes : 0),
              0,
            )
          : 0;
        if (
          largeTotal &&
          (!artifact?.largeOriginals ||
            !Number.isSafeInteger(largeTotal) ||
            largeTotal > artifact.largeOriginals.maxTotalBytes)
        )
          return failure("CAPTURE_LIMIT");
        for (const metadata of manifest) {
          if (artifact && metadata.bytes > artifact.limits.maxObjectBytes) {
            const { original, context } = await largeContext(
              metadata,
              expected,
              sourceRevision,
              gate,
            );
            const large = artifact.largeOriginals!;
            const { R2LargeUploadStorage } =
              await import("./intake/large-upload-storage");
            const bucket = set === source ? large.source : large.target;
            const storage = new R2LargeUploadStorage(bucket);
            if (saveLarge && set === source) {
              const { captureLargeOriginal } =
                await import("./production-backup-large");
              await captureLargeOriginal(
                context,
                storage,
                original,
                metadata.metadata!,
              );
            } else {
              const proof = await gate.run(() =>
                storage.verifyOriginal(original),
              );
              if (
                !proof ||
                productionBackupCanonicalJson(
                  await gate.run(() =>
                    storage.readOriginalMetadata(original, proof),
                  ),
                ) !== productionBackupCanonicalJson(metadata.metadata)
              )
                return failure("CAPTURE_INCOMPLETE");
            }
            objects.push({ ...metadata, content: null });
            continue;
          }
          const value = await gate.run(() => port.read(metadata.key, gate));
          if (!(value instanceof Uint8Array))
            return failure("CAPTURE_INCOMPLETE");
          const content = Uint8Array.from(value);
          if (
            content.byteLength !== metadata.bytes ||
            (await productionBackupDigest(content)) !== metadata.sha256
          )
            return failure("CAPTURE_INCOMPLETE");
          objects.push({ ...metadata, content });
        }
        return { state: "present", objects };
      }
      const graph = {
        database,
        originals: await captureStorage(set.originals, "originals"),
        clean: await captureStorage(set.clean, "clean"),
        jobs: jobsImage(await gate.run(() => set.jobs.capture(gate))),
      };
      if (artifact) enforceGraphLimits(graph, artifact.limits);
      await assertReferences(graph);
      return graph;
    }
    const resourceTuple = (set: BoundSet) => ({
      database: { resourceId: set.database.identity.resourceId },
      jobs: { mode: set.jobs.mode, resourceId: set.jobs.identity.resourceId },
      originals:
        set.originals.state === "absent"
          ? { state: "absent", evidenceRef: set.originals.evidenceRef }
          : {
              state: "present",
              resourceId: set.originals.identity.resourceId,
              namespace: set.originals.identity.namespace ?? null,
            },
      clean:
        set.clean.state === "absent"
          ? { state: "absent", evidenceRef: set.clean.evidenceRef }
          : {
              state: "present",
              resourceId: set.clean.identity.resourceId,
              namespace: set.clean.identity.namespace ?? null,
            },
    });
    function artifactAad(
      expected: ReleaseMaintenanceSnapshot,
      sourceRevision: string,
      digest: string,
    ) {
      if (!artifact) return failure("INVALID_PORT");
      return encode({
        format: "unnc-protected-scope-v1",
        epoch: expected,
        sourceRevision,
        contentSha256: digest,
        source: resourceTuple(source),
        target: resourceTuple(target),
        repository: {
          resourceId: artifact.repository.identity.resourceId,
          namespace: artifact.repository.identity.namespace ?? null,
        },
        ref: artifact.ref,
      });
    }
    async function openArtifact(
      record: ProtectedArtifactRecord,
      aad: Uint8Array,
      gate: BackupMutationGate,
      expected: ReleaseMaintenanceSnapshot,
      sourceRevision: string,
      verifyAllLarge = true,
    ): Promise<{ graph: Graph; metadata: ProtectedArtifactMetadata }> {
      if (!artifact) return failure("INVALID_PORT");
      try {
        const metadata = artifactMetadataSchema.parse(record?.metadata);
        if (
          !(record?.ciphertext instanceof Uint8Array) ||
          record.ciphertext.byteLength > artifact.limits.maxArtifactBytes ||
          metadata.plaintextBytes > artifact.limits.maxGraphBytes
        )
          return failure("CAPTURE_LIMIT");
        if (
          record.ciphertext.byteLength !== metadata.ciphertextBytes ||
          (await productionBackupDigest(record.ciphertext)) !==
            metadata.ciphertextSha256 ||
          (await productionBackupDigest(aad)) !== metadata.aadSha256
        )
          return failure("ARTIFACT_MISMATCH");
        const plain = await gate.run(() =>
          artifact.crypto.open(
            Uint8Array.from(record.ciphertext),
            Uint8Array.from(aad),
          ),
        );
        if (
          !(plain instanceof Uint8Array) ||
          plain.byteLength !== metadata.plaintextBytes ||
          (await productionBackupDigest(plain)) !== metadata.plaintextSha256
        )
          return failure("ARTIFACT_MISMATCH");
        const graph = await unpackGraph(plain, artifact.limits);
        if (verifyAllLarge)
          await verifyLargeGraph(graph, expected, sourceRevision, gate);
        return { graph, metadata };
      } catch (error) {
        if (error instanceof ProductionBackupError) throw error;
        return failure("ARTIFACT_MISMATCH");
      }
    }
    async function persistAndReopen(
      graph: Graph,
      expected: ReleaseMaintenanceSnapshot,
      sourceRevision: string,
      digest: string,
      gate: BackupMutationGate,
    ) {
      if (!artifact) return failure("INVALID_PORT");
      const plain = packGraph(graph, artifact.limits),
        plainSha = await productionBackupDigest(plain),
        aad = artifactAad(expected, sourceRevision, digest);
      let record = await gate.run(() =>
        artifact.repository.read(artifact.ref, gate),
      );
      if (record === null) {
        const ciphertext = await gate.run(() =>
          artifact.crypto.seal(Uint8Array.from(plain), Uint8Array.from(aad)),
        );
        if (
          !(ciphertext instanceof Uint8Array) ||
          !ciphertext.byteLength ||
          ciphertext.byteLength > artifact.limits.maxArtifactBytes
        )
          return failure("CAPTURE_LIMIT");
        const metadata: ProtectedArtifactMetadata = {
          format: "unnc-protected-backup-v1",
          ciphertextSha256: await productionBackupDigest(ciphertext),
          ciphertextBytes: ciphertext.byteLength,
          plaintextSha256: plainSha,
          plaintextBytes: plain.byteLength,
          aadSha256: await productionBackupDigest(aad),
        };
        let writeFailed = false;
        try {
          await gate.run(() =>
            artifact.repository.put(
              artifact.ref,
              {
                ciphertext: Uint8Array.from(ciphertext),
                metadata: structuredClone(metadata),
              },
              gate,
            ),
          );
        } catch (error) {
          // A persisted ciphertext does not override a native safety or
          // completeness refusal. Same-ref readback only recovers a transport
          // failure, never a typed rejection from the backup boundary.
          if (error instanceof ProductionBackupError) throw error;
          writeFailed = true;
        }
        // A lost acknowledgement is resolved by reading the SAME fixed ref;
        // never seal again, choose another ref, overwrite or repeat the write.
        record = await gate.run(() =>
          artifact.repository.read(artifact.ref, gate),
        );
        if (
          !record ||
          record.metadata?.ciphertextSha256 !== metadata.ciphertextSha256 ||
          (await productionBackupDigest(record.ciphertext)) !==
            metadata.ciphertextSha256
        ) {
          if (writeFailed) return failure("PORT_FAILURE");
          return failure("ARTIFACT_MISMATCH");
        }
      }
      const opened = await openArtifact(
        record,
        aad,
        gate,
        expected,
        sourceRevision,
      );
      if (
        opened.metadata.plaintextSha256 !== plainSha ||
        (await graphDigest(opened.graph)) !== digest
      )
        return failure("ARTIFACT_MISMATCH");
      return opened;
    }
    async function verifyPersisted(saved: SavedProof, verifyAllLarge = true) {
      if (!artifact || !saved.summary.protectedArtifact)
        return failure("INVALID_PROOF");
      const { check, gate, revoke } = gates(saved.epoch);
      try {
        const record = await gate.run(() =>
          artifact.repository.read(artifact.ref, gate),
        );
        const {
          format,
          ciphertextSha256,
          ciphertextBytes,
          plaintextSha256,
          plaintextBytes,
          aadSha256,
        } = saved.summary.protectedArtifact;
        if (
          !record ||
          productionBackupCanonicalJson(record.metadata) !==
            productionBackupCanonicalJson({
              format,
              ciphertextSha256,
              ciphertextBytes,
              plaintextSha256,
              plaintextBytes,
              aadSha256,
            })
        )
          return failure("ARTIFACT_MISMATCH");
        const opened = await openArtifact(
          record,
          artifactAad(
            saved.epoch,
            saved.summary.sourceRevision,
            saved.summary.contentSha256,
          ),
          gate,
          saved.epoch,
          saved.summary.sourceRevision,
          verifyAllLarge,
        );
        if ((await graphDigest(opened.graph)) !== saved.summary.contentSha256)
          return failure("ARTIFACT_MISMATCH");
        await check();
        return opened.graph;
      } finally {
        revoke();
      }
    }
    async function current(
      expected: ReleaseMaintenanceSnapshot,
      digest: string,
      sourceRevision: string,
    ) {
      const { check, gate, revoke } = gates(expected);
      try {
        await check();
        const captured = await capture(source, gate, expected, sourceRevision);
        if ((await graphDigest(captured)) !== digest)
          return failure("RESTORE_MISMATCH");
        let restored: Graph;
        try {
          restored = await capture(target, gate, expected, sourceRevision);
        } catch (error) {
          if (
            error instanceof ProductionBackupError &&
            error.code === "CAPTURE_INCOMPLETE"
          )
            return failure("RESTORE_MISMATCH");
          throw error;
        }
        if ((await graphDigest(restored)) !== digest)
          return failure("RESTORE_MISMATCH");
        await check();
        return captured;
      } finally {
        revoke();
      }
    }
    async function summarize(
      graph: Graph,
      closedEpoch: ReleaseMaintenanceSnapshot,
      sourceRevision: string,
      digest: string,
      protectedArtifact?: ProductionBackupSummary["protectedArtifact"],
    ): Promise<ProductionBackupSummary> {
      const resourceIds = (ids: BackupResourceIdentity[]) =>
        [...new Set(ids.map((i) => i.resourceId))].sort();
      const summaryBase = {
        sourceRevision,
        closedRevision: closedEpoch.revision,
        manifestHash: closedEpoch.manifestHash!,
        deploymentRevision: closedEpoch.deploymentRevision,
        contentSha256: digest,
        sourceResourceIds: resourceIds(sourceIdentities),
        targetResourceIds: resourceIds(targetIdentities),
        tableCount: graph.database.tables.length,
        rowCount: graph.database.tables.reduce((n, t) => n + t.rowCount, 0),
        objectCount:
          graph.originals.objects.length + graph.clean.objects.length,
        objectBytes: [
          ...graph.originals.objects,
          ...graph.clean.objects,
        ].reduce((n, o) => n + o.bytes, 0),
        jobCount: graph.jobs.length,
        jobMode: source.jobs.mode,
        absentStores: (["originals", "clean"] as const).filter(
          (s) => graph[s].state === "absent",
        ),
        actualIndependentReadback: true as const,
        grantsProductionAdmission: false as const,
        protectedArtifactPersisted: Boolean(artifact),
        ...(protectedArtifact ? { protectedArtifact } : {}),
      };
      return {
        ...summaryBase,
        proofSha256: await productionBackupDigest(encode(summaryBase)),
      };
    }
    return Object.freeze({
      // The encrypted graph, fixed resource identities and closed epoch are
      // independently authenticated before selecting a single large original.
      // This returns server ports only and grants neither write nor admission.
      async resolveProtectedLargeOriginal(
        expectedSummary: ProductionBackupSummary,
        requestHash: string,
        snapshotSha256: string,
      ) {
        if (
          !artifact?.largeOriginals ||
          !/^[a-f0-9]{64}$/.test(requestHash ?? "") ||
          !/^[a-f0-9]{64}$/.test(snapshotSha256 ?? "")
        )
          return failure("INVALID_PORT");
        const expected = structuredClone(expectedSummary),
          closedEpoch = await epoch();
        if (
          !expected ||
          !/^[a-f0-9]{40}$/.test(expected.sourceRevision ?? "") ||
          !/^[a-f0-9]{64}$/.test(expected.contentSha256 ?? "") ||
          !expected.protectedArtifactPersisted ||
          !expected.protectedArtifact ||
          expected.protectedArtifact.ref !== artifact.ref ||
          expected.protectedArtifact.repositoryResourceId !==
            artifact.repository.identity.resourceId ||
          expected.closedRevision !== closedEpoch.revision ||
          expected.manifestHash !== closedEpoch.manifestHash ||
          expected.deploymentRevision !== closedEpoch.deploymentRevision ||
          expected.grantsProductionAdmission !== false
        )
          return failure("INVALID_PROOF");
        const { proofSha256, ...summaryBody } = expected;
        if (
          !/^[a-f0-9]{64}$/.test(proofSha256 ?? "") ||
          (await productionBackupDigest(encode(summaryBody))) !== proofSha256
        )
          return failure("INVALID_PROOF");
        const graph = await verifyPersisted(
          { owner, epoch: closedEpoch, summary: expected },
          false,
        );
        const decodeSnapshot = (raw: Uint8Array) =>
          JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
        const application = {
          schema: decodeSnapshot(graph.database.schemaBytes),
          tables: graph.database.tables.map((table) => ({
            name: table.name,
            columns: [...table.columns],
            rows: decodeSnapshot(table.rowsBytes),
          })),
          foreignKeyViolations: graph.database.foreignKeyViolations,
        };
        if (
          (await productionBackupDigest(encode(application))) !== snapshotSha256
        )
          return failure("ARTIFACT_MISMATCH");
        if (graph.originals.state !== "present")
          return failure("CAPTURE_INCOMPLETE");
        const matches = [];
        for (const object of graph.originals.objects)
          if (
            object.content === null &&
            (await productionBackupDigest(
              encode({ key: object.key, sha256: object.sha256 }),
            )) === requestHash
          )
            matches.push(object);
        if (matches.length !== 1 || matches[0].key.startsWith("upload-parts/"))
          return failure("CAPTURE_INCOMPLETE");
        const guards = gates(closedEpoch);
        try {
          await guards.check();
          const { original, context } = await largeContext(
            matches[0],
            closedEpoch,
            expected.sourceRevision,
            guards.gate,
          );
          const ports = {
            scope: context.scope,
            ref: context.ref,
            repository: context.repository,
            crypto: context.crypto,
          };
          await guards.check();
          return { original, context: ports };
        } finally {
          guards.revoke();
        }
      },
      async captureAndRestore(input: {
        sourceRevision: string;
        // Server-owned durable preparation journal. The summary is only an
        // expected claim until later actual readback mints a private proof.
        onPrepared?: (expected: ProductionBackupSummary) => Promise<void>;
      }): Promise<ProductionBackupProof> {
        const sourceRevision = input?.sourceRevision;
        if (
          typeof sourceRevision !== "string" ||
          !/^[a-f0-9]{40}$/.test(sourceRevision) ||
          busy ||
          (input.onPrepared !== undefined &&
            (typeof input.onPrepared !== "function" || !artifact))
        )
          return failure("INVALID_PORT");
        busy = true;
        let revoke = () => {};
        try {
          const closedEpoch = await epoch();
          const guards = gates(closedEpoch);
          const { check, gate } = guards;
          revoke = guards.revoke;
          const graph = await capture(
            source,
            gate,
            closedEpoch,
            sourceRevision,
            true,
          );
          const empty = await capture(
            target,
            gate,
            closedEpoch,
            sourceRevision,
          );
          if (
            (decode(empty.database.schemaBytes) instanceof Array &&
              (decode(empty.database.schemaBytes) as unknown[]).length) ||
            empty.database.tables.length ||
            empty.jobs.length ||
            empty.originals.objects.length ||
            empty.clean.objects.length
          )
            return failure("TARGET_NOT_EMPTY");
          const digest = await graphDigest(graph);
          let restoreGraph = graph;
          let protectedArtifact: ProductionBackupSummary["protectedArtifact"];
          if (artifact) {
            const opened = await persistAndReopen(
              graph,
              closedEpoch,
              sourceRevision,
              digest,
              gate,
            );
            restoreGraph = opened.graph;
            protectedArtifact = {
              ...opened.metadata,
              ref: artifact.ref,
              repositoryResourceId: artifact.repository.identity.resourceId,
            };
          }
          if (input.onPrepared) {
            const expected = await summarize(
              graph,
              closedEpoch,
              sourceRevision,
              digest,
              protectedArtifact,
            );
            await gate.run(() => input.onPrepared!(structuredClone(expected)));
          }
          // Adapters receive private copies. They cannot replace captured bytes.
          await gate.run(() =>
            target.database.restore(
              databaseImage(structuredClone(restoreGraph.database)),
              gate,
            ),
          );
          for (const store of ["originals", "clean"] as const) {
            const port = target[store];
            if (port.state === "present")
              for (const object of restoreGraph[store].objects) {
                if (object.content !== null) {
                  await gate.run(() =>
                    port.put(
                      object.key,
                      Uint8Array.from(object.content!),
                      object.metadata,
                    ),
                  );
                } else {
                  if (store !== "originals" || !artifact?.largeOriginals)
                    return failure("CAPTURE_INCOMPLETE");
                  const { original, context } = await largeContext(
                    object,
                    closedEpoch,
                    sourceRevision,
                    gate,
                  );
                  const { restoreLargeOriginal } =
                    await import("./production-backup-large");
                  await artifact.largeOriginals.restore(
                    object.key,
                    object.sha256,
                    gate,
                    () =>
                      restoreLargeOriginal(
                        context,
                        artifact.largeOriginals!.target,
                        original,
                      ),
                  );
                }
              }
          }
          await gate.run(() =>
            target.jobs.restore(
              jobsImage(structuredClone(restoreGraph.jobs)),
              gate,
            ),
          );
          await current(closedEpoch, digest, sourceRevision);
          const summary = await summarize(
            graph,
            closedEpoch,
            sourceRevision,
            digest,
            protectedArtifact,
          );
          if (artifact)
            await verifyPersisted({ owner, epoch: closedEpoch, summary });
          await check();
          const proof = Object.freeze({}) as ProductionBackupProof;
          proofs.set(proof, { owner, epoch: closedEpoch, summary });
          return proof;
        } catch (error) {
          if (error instanceof ProductionBackupError) throw error;
          return failure("PORT_FAILURE");
        } finally {
          revoke();
          busy = false;
        }
      },
      // A persisted summary is a claim to recheck, never a serialized proof.
      // This path writes nothing and requires the current fixed encrypted
      // artifact plus independent source/target capture under the same epoch.
      async recover(expectedSummary: ProductionBackupSummary) {
        if (!artifact || busy) return failure("INVALID_PROOF");
        busy = true;
        try {
          const expected = structuredClone(expectedSummary);
          if (
            !expected ||
            !/^[a-f0-9]{40}$/.test(expected.sourceRevision) ||
            !/^[a-f0-9]{64}$/.test(expected.contentSha256) ||
            !expected.protectedArtifactPersisted ||
            !expected.protectedArtifact ||
            expected.protectedArtifact.ref !== artifact.ref ||
            expected.protectedArtifact.repositoryResourceId !==
              artifact.repository.identity.resourceId
          )
            return failure("INVALID_PROOF");
          const closedEpoch = await epoch();
          if (
            expected.closedRevision !== closedEpoch.revision ||
            expected.manifestHash !== closedEpoch.manifestHash ||
            expected.deploymentRevision !== closedEpoch.deploymentRevision
          )
            return failure("OPEN_OR_CHANGED_EPOCH");
          const candidate = { owner, epoch: closedEpoch, summary: expected };
          await verifyPersisted(candidate);
          const graph = await current(
            closedEpoch,
            expected.contentSha256,
            expected.sourceRevision,
          );
          const metadata: Record<string, unknown> = {
            ...expected.protectedArtifact,
          };
          delete metadata.ref;
          delete metadata.repositoryResourceId;
          const protectedArtifact = {
            ...artifactMetadataSchema.parse(metadata),
            ref: artifact.ref,
            repositoryResourceId: artifact.repository.identity.resourceId,
          };
          const summary = await summarize(
            graph,
            closedEpoch,
            expected.sourceRevision,
            expected.contentSha256,
            protectedArtifact,
          );
          if (
            productionBackupCanonicalJson(summary) !==
            productionBackupCanonicalJson(expected)
          )
            return failure("INVALID_PROOF");
          await verifyPersisted(candidate);
          const proof = Object.freeze({}) as ProductionBackupProof;
          proofs.set(proof, { owner, epoch: closedEpoch, summary });
          return proof;
        } catch (error) {
          if (error instanceof ProductionBackupError) throw error;
          return failure("INVALID_PROOF");
        } finally {
          busy = false;
        }
      },
      async verify(
        proof: ProductionBackupProof,
        expected: {
          sourceRevision: string;
          closedRevision: string;
          manifestHash: string;
        },
      ): Promise<ProductionBackupSummary> {
        const saved =
          proof && typeof proof === "object" ? proofs.get(proof) : null;
        if (
          !saved ||
          saved.owner !== owner ||
          saved.summary.sourceRevision !== expected.sourceRevision ||
          saved.summary.closedRevision !== expected.closedRevision ||
          saved.summary.manifestHash !== expected.manifestHash
        )
          return failure("INVALID_PROOF");
        try {
          if (artifact) await verifyPersisted(saved);
          await current(
            saved.epoch,
            saved.summary.contentSha256,
            saved.summary.sourceRevision,
          );
          if (artifact) await verifyPersisted(saved);
          return productionBackupProofSummary(proof);
        } catch (error) {
          if (error instanceof ProductionBackupError) throw error;
          return failure("PORT_FAILURE");
        }
      },
    });
  } catch (error) {
    if (error instanceof ProductionBackupError) throw error;
    return failure("INVALID_PORT");
  }
}
