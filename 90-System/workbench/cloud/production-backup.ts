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
      | "INVALID_PROOF",
  ) {
    super(code);
  }
}
export type BackupResourceIdentity = {
  resourceId: string;
  handle: object;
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
  capture(): Promise<BackupDatabaseImage>;
  restore(image: BackupDatabaseImage, gate: BackupMutationGate): Promise<void>;
};
export type BackupStoragePort =
  | { state: "absent"; evidenceRef: string }
  | {
      state: "present";
      identity: BackupResourceIdentity;
      list(): Promise<readonly BackupObjectMetadata[]>;
      read(key: string): Promise<Uint8Array | null>;
      put(key: string, bytes: Uint8Array): Promise<void>;
    };
export type BackupJobsPort = {
  mode: "durable-outbox" | "queue";
  identity: BackupResourceIdentity;
  capture(): Promise<readonly BackupJobImage[]>;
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
  protectedArtifactPersisted: false;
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
  return Object.freeze({ resourceId: raw.resourceId, handle: raw.handle });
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
      if (aliases && !sharedOutbox) return failure("RESOURCE_ALIAS");
    }
}
type CapturedStorage = {
  state: "present" | "absent";
  objects: readonly (BackupObjectMetadata & { content: Uint8Array })[];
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
      })),
    },
    clean: {
      state: graph.clean.state,
      objects: graph.clean.objects.map((o) => ({
        key: o.key,
        bytes: o.bytes,
        sha256: o.sha256,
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
export function createProductionBackupCoordinator(raw: ProductionBackupPorts) {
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
    async function capture(
      set: BoundSet,
      gate: BackupMutationGate,
    ): Promise<Graph> {
      const database = databaseImage(
        await gate.run(() => set.database.capture()),
      );
      async function captureStorage(
        port: BackupStoragePort,
      ): Promise<CapturedStorage> {
        if (port.state === "absent") return { state: "absent", objects: [] };
        const manifest = unique(
          z.array(objectMetadata).parse(await gate.run(() => port.list())),
          (r) => r.key,
        );
        const objects = [];
        for (const metadata of manifest) {
          const value = await gate.run(() => port.read(metadata.key));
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
        originals: await captureStorage(set.originals),
        clean: await captureStorage(set.clean),
        jobs: jobsImage(await gate.run(() => set.jobs.capture())),
      };
      await assertReferences(graph);
      return graph;
    }
    async function current(
      expected: ReleaseMaintenanceSnapshot,
      digest: string,
    ) {
      const { check, gate, revoke } = gates(expected);
      try {
        await check();
        if ((await graphDigest(await capture(source, gate))) !== digest)
          return failure("RESTORE_MISMATCH");
        let restored: Graph;
        try {
          restored = await capture(target, gate);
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
      } finally {
        revoke();
      }
    }
    return Object.freeze({
      async captureAndRestore(input: {
        sourceRevision: string;
      }): Promise<ProductionBackupProof> {
        const sourceRevision = input?.sourceRevision;
        if (
          typeof sourceRevision !== "string" ||
          !/^[a-f0-9]{40}$/.test(sourceRevision) ||
          busy
        )
          return failure("INVALID_PORT");
        busy = true;
        let revoke = () => {};
        try {
          const closedEpoch = await epoch();
          const guards = gates(closedEpoch);
          const { check, gate } = guards;
          revoke = guards.revoke;
          const graph = await capture(source, gate);
          const empty = await capture(target, gate);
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
          // Adapters receive private copies. They cannot replace captured bytes.
          await gate.run(() =>
            target.database.restore(
              databaseImage(structuredClone(graph.database)),
              gate,
            ),
          );
          for (const store of ["originals", "clean"] as const) {
            const port = target[store];
            if (port.state === "present")
              for (const object of graph[store].objects)
                await gate.run(() =>
                  port.put(object.key, Uint8Array.from(object.content)),
                );
          }
          await gate.run(() =>
            target.jobs.restore(jobsImage(structuredClone(graph.jobs)), gate),
          );
          await current(closedEpoch, digest);
          const manifestHash = closedEpoch.manifestHash!;
          const resourceIds = (ids: BackupResourceIdentity[]) =>
            [...new Set(ids.map((i) => i.resourceId))].sort();
          const summaryBase = {
            sourceRevision,
            closedRevision: closedEpoch.revision,
            manifestHash,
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
            protectedArtifactPersisted: false as const,
          };
          const summary = {
            ...summaryBase,
            proofSha256: await productionBackupDigest(encode(summaryBase)),
          };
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
          await current(saved.epoch, saved.summary.contentSha256);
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
