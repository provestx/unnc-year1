import { z } from "zod";
import { sha256 as streamingSha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  ProductionBackupError,
  productionBackupCanonicalJson,
  productionBackupDigest,
  type BackupCryptoPort,
  type BackupDatabaseImage,
  type BackupDatabasePort,
  type BackupJobImage,
  type BackupJobsPort,
  type BackupMutationGate,
  type BackupObjectMetadata,
  type BackupObjectReference,
  type BackupStoragePort,
  type ProtectedArtifactRecord,
  type ProtectedArtifactRepository,
} from "./production-backup";

// Existing resources and a nonextractable key are supplied by the caller.
// These adapters do not discover bindings, provision resources or execute jobs.
const identifier = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/);
const reference = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^[^\u0000-\u001f]+$/);
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const positive = z.number().int().positive().safe();
const nonnegative = z.number().int().nonnegative().safe();
const objectReference = z
  .object({
    store: z.enum(["originals", "clean"]),
    key: reference,
    sha256,
  })
  .strict();
const schemaEntry = z
  .object({
    type: z.enum(["table", "index", "view", "trigger"]),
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
type Cell = z.infer<typeof cell>;
type Row = Record<string, Cell>;
type SchemaEntry = z.infer<typeof schemaEntry>;
export type D1ApplicationSnapshot = {
  schema: readonly SchemaEntry[];
  tables: readonly {
    name: string;
    columns: readonly string[];
    rows: readonly Row[];
  }[];
  foreignKeyViolations: number;
};
export type D1BackupLimits = {
  maxTables: number;
  maxRows: number;
  maxSchemaEntries: number;
  maxDatabaseBytes: number;
  pageRows: number;
};
export type DurableOutboxBackupLimits = {
  maxRows: number;
  maxJobs: number;
  maxBytes: number;
  pageRows: number;
};
export type R2BackupLimits = {
  maxObjects: number;
  maxObjectBytes: number;
  maxTotalBytes: number;
  maxPages: number;
  pageSize: number;
};
const fail = (code: ProductionBackupError["code"]): never => {
  throw new ProductionBackupError(code);
};
function parse<T>(
  schema: z.ZodType<T>,
  value: unknown,
  code: ProductionBackupError["code"],
): T {
  const result = schema.safeParse(value);
  return result.success ? result.data : fail(code);
}
const encode = (value: unknown) =>
  new TextEncoder().encode(productionBackupCanonicalJson(value));
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;
function json(bytes: Uint8Array): unknown {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const result: unknown = JSON.parse(text);
    if (productionBackupCanonicalJson(result) !== text)
      return fail("CAPTURE_INCOMPLETE");
    return result;
  } catch {
    return fail("CAPTURE_INCOMPLETE");
  }
}
function identity(
  handle: object,
  resourceId: string,
  namespace?: { prefix: string; evidenceRef: string },
) {
  if (
    !handle ||
    typeof handle !== "object" ||
    typeof resourceId !== "string" ||
    !/^[A-Za-z0-9:._/-]{1,200}$/.test(resourceId)
  )
    return fail("INVALID_PORT");
  return Object.freeze({
    handle,
    resourceId,
    ...(namespace ? { namespace: Object.freeze(namespace) } : {}),
  });
}
function database(db: D1Database) {
  if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function")
    return fail("INVALID_PORT");
  return db;
}
function bucketPort(bucket: R2Bucket) {
  if (
    !bucket ||
    typeof bucket.get !== "function" ||
    typeof bucket.put !== "function" ||
    typeof bucket.list !== "function"
  )
    return fail("INVALID_PORT");
  return bucket;
}
function io<T>(
  gate: BackupMutationGate | undefined,
  work: () => Promise<T>,
): Promise<T> {
  if (gate !== undefined && (!gate || typeof gate.run !== "function"))
    return fail("INVALID_PORT");
  return gate ? gate.run(work) : work();
}
function immutable<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) immutable(child);
    Object.freeze(value);
  }
  return value;
}
function unique<T>(rows: readonly T[], key: (row: T) => string): T[] {
  const seen = new Set<string>();
  for (const row of rows) {
    const name = key(row);
    if (seen.has(name)) return fail("CAPTURE_INCOMPLETE");
    seen.add(name);
  }
  return [...rows].sort((a, b) => compare(key(a), key(b)));
}
function normalizedRow(
  raw: Record<string, unknown>,
  columns: readonly string[],
): Row {
  if (Object.keys(raw).sort().join("\0") !== [...columns].sort().join("\0"))
    return fail("CAPTURE_INCOMPLETE");
  return Object.fromEntries(
    columns.map((name) => {
      const value = raw[name];
      const normalized = Array.isArray(value)
        ? { blob: value }
        : value instanceof ArrayBuffer
          ? { blob: [...new Uint8Array(value)] }
          : ArrayBuffer.isView(value)
            ? {
                blob: [
                  ...new Uint8Array(
                    value.buffer,
                    value.byteOffset,
                    value.byteLength,
                  ),
                ],
              }
            : value;
      return [name, parse(cell, normalized, "CAPTURE_INCOMPLETE")];
    }),
  );
}
async function all(
  db: D1Database,
  sql: string,
  bindings: readonly unknown[],
  gate?: BackupMutationGate,
) {
  const result = await io(gate, () =>
    db
      .prepare(sql)
      .bind(...bindings)
      .all(),
  );
  if (!result.success || !Array.isArray(result.results))
    return fail("CAPTURE_INCOMPLETE");
  return result.results;
}
async function count(
  db: D1Database,
  sql: string,
  gate?: BackupMutationGate,
): Promise<number> {
  const result = await io(gate, () => db.prepare(sql).first<number>("count"));
  return parse(nonnegative, result, "CAPTURE_INCOMPLETE");
}
const schemaWhere = `WHERE lower(name) NOT GLOB 'sqlite_*' AND name NOT IN ('_cf_METADATA','_cf_KV') AND sql IS NOT NULL`;
async function readSchema(
  db: D1Database,
  limit: number,
  gate?: BackupMutationGate,
): Promise<SchemaEntry[]> {
  const expected = await count(
    db,
    `SELECT COUNT(*) AS count FROM sqlite_master ${schemaWhere}`,
    gate,
  );
  if (expected > limit) return fail("CAPTURE_INCOMPLETE");
  const result = parse(
    z.array(schemaEntry),
    await all(
      db,
      `SELECT type,name,tbl_name AS tableName,sql FROM sqlite_master ${schemaWhere} ORDER BY type,name LIMIT ?`,
      [limit + 1],
      gate,
    ),
    "CAPTURE_INCOMPLETE",
  );
  if (result.length !== expected) return fail("CAPTURE_INCOMPLETE");
  return unique(result, (row) => `${row.type}\0${row.name}`);
}
async function columnsOf(
  db: D1Database,
  name: string,
  gate?: BackupMutationGate,
) {
  const raw = await all(db, `PRAGMA table_xinfo(${quoted(name)})`, [], gate);
  const columns = raw.map((row) => ({
    name: parse(identifier, row.name, "CAPTURE_INCOMPLETE"),
    hidden: parse(nonnegative, row.hidden, "CAPTURE_INCOMPLETE"),
  }));
  if (
    !columns.length ||
    new Set(columns.map((column) => column.name)).size !== columns.length
  )
    return fail("CAPTURE_INCOMPLETE");
  return columns;
}
async function readTable(
  db: D1Database,
  name: string,
  limits: { maxRows: number; maxBytes: number; pageRows: number },
  gate?: BackupMutationGate,
) {
  const columns = (await columnsOf(db, name, gate)).map(
    (column) => column.name,
  );
  const expected = await count(
    db,
    `SELECT COUNT(*) AS count FROM ${quoted(name)}`,
    gate,
  );
  if (expected > limits.maxRows) return fail("CAPTURE_INCOMPLETE");
  const rows: Row[] = [];
  let byteCount = 2;
  while (rows.length < expected) {
    const page = await all(
      db,
      `SELECT ${columns.map(quoted).join(",")} FROM ${quoted(name)} ORDER BY ${columns.map(quoted).join(",")} LIMIT ? OFFSET ?`,
      [Math.min(limits.pageRows, expected - rows.length), rows.length],
      gate,
    );
    if (
      !page.length ||
      page.length > limits.pageRows ||
      rows.length + page.length > expected
    )
      return fail("CAPTURE_INCOMPLETE");
    for (const raw of page) {
      const row = normalizedRow(raw, columns);
      byteCount += encode(row).byteLength + (rows.length ? 1 : 0);
      if (byteCount > limits.maxBytes) return fail("CAPTURE_INCOMPLETE");
      rows.push(row);
    }
  }
  if (
    (await count(db, `SELECT COUNT(*) AS count FROM ${quoted(name)}`, gate)) !==
    expected
  )
    return fail("CAPTURE_INCOMPLETE");
  rows.sort((a, b) =>
    compare(productionBackupCanonicalJson(a), productionBackupCanonicalJson(b)),
  );
  return { name, columns, rows };
}
function projection(raw: unknown) {
  const result = parse(
    z
      .object({
        objectReferences: z.array(objectReference),
        jobReferences: z.array(reference),
      })
      .strict(),
    raw,
    "CAPTURE_INCOMPLETE",
  );
  return {
    objectReferences: unique(
      result.objectReferences,
      (row) => `${row.store}\0${row.key}`,
    ),
    jobReferences: unique(result.jobReferences, (row) => row),
  };
}
export function createD1BackupPort(config: {
  db: D1Database;
  resourceId: string;
  limits: D1BackupLimits;
  referenceProjector(snapshot: D1ApplicationSnapshot):
    | Promise<{
        objectReferences: readonly BackupObjectReference[];
        jobReferences: readonly string[];
      }>
    | {
        objectReferences: readonly BackupObjectReference[];
        jobReferences: readonly string[];
      };
}): BackupDatabasePort {
  if (!config || typeof config.referenceProjector !== "function")
    return fail("INVALID_PORT");
  const projectReferences = config.referenceProjector.bind(config);
  const db = database(config.db),
    bound = identity(db, config.resourceId);
  const limits = parse(
    z
      .object({
        maxTables: positive,
        maxRows: positive,
        maxSchemaEntries: positive,
        maxDatabaseBytes: positive,
        pageRows: positive.max(1000),
      })
      .strict(),
    config.limits,
    "INVALID_PORT",
  );
  async function capture(
    gate?: BackupMutationGate,
  ): Promise<BackupDatabaseImage> {
    const schema = await readSchema(db, limits.maxSchemaEntries, gate);
    const tableEntries = schema.filter((row) => row.type === "table");
    if (tableEntries.length > limits.maxTables)
      return fail("CAPTURE_INCOMPLETE");
    let rowCount = 0,
      byteCount = encode(schema).byteLength;
    if (byteCount > limits.maxDatabaseBytes) return fail("CAPTURE_INCOMPLETE");
    const tables = [];
    for (const entry of tableEntries) {
      const table = await readTable(
        db,
        entry.name,
        {
          maxRows: limits.maxRows - rowCount,
          maxBytes: limits.maxDatabaseBytes - byteCount,
          pageRows: limits.pageRows,
        },
        gate,
      );
      rowCount += table.rows.length;
      byteCount += encode(table).byteLength;
      if (byteCount > limits.maxDatabaseBytes)
        return fail("CAPTURE_INCOMPLETE");
      tables.push(table);
    }
    const violations = await all(db, "PRAGMA foreign_key_check", [], gate);
    if (
      violations.length ||
      productionBackupCanonicalJson(
        await readSchema(db, limits.maxSchemaEntries, gate),
      ) !== productionBackupCanonicalJson(schema)
    )
      return fail("CAPTURE_INCOMPLETE");
    const refs = projection(
      await projectReferences(
        immutable({ schema, tables, foreignKeyViolations: 0 }),
      ),
    );
    return {
      schemaBytes: encode(schema),
      tables: tables.map((table) => ({
        name: table.name,
        columns: table.columns,
        rowsBytes: encode(table.rows),
        rowCount: table.rows.length,
      })),
      ...refs,
      foreignKeyViolations: 0,
    };
  }
  async function restore(image: BackupDatabaseImage, gate: BackupMutationGate) {
    if (!gate || typeof gate.run !== "function") return fail("INVALID_PORT");
    if (
      !image ||
      !(image.schemaBytes instanceof Uint8Array) ||
      image.schemaBytes.byteLength > limits.maxDatabaseBytes ||
      image.foreignKeyViolations !== 0
    )
      return fail("CAPTURE_INCOMPLETE");
    const schema = unique(
      parse(
        z.array(schemaEntry).max(limits.maxSchemaEntries),
        json(image.schemaBytes),
        "CAPTURE_INCOMPLETE",
      ),
      (row) => `${row.type}\0${row.name}`,
    );
    if (!Array.isArray(image.tables) || image.tables.length > limits.maxTables)
      return fail("CAPTURE_INCOMPLETE");
    let totalRows = 0,
      totalBytes = image.schemaBytes.byteLength;
    const tables = unique(
      image.tables.map((table) => {
        const name = parse(identifier, table.name, "CAPTURE_INCOMPLETE");
        const columns = parse(
          z.array(identifier).min(1),
          table.columns,
          "CAPTURE_INCOMPLETE",
        );
        if (
          new Set(columns).size !== columns.length ||
          !(table.rowsBytes instanceof Uint8Array)
        )
          return fail("CAPTURE_INCOMPLETE");
        totalBytes +=
          table.rowsBytes.byteLength + encode({ name, columns }).byteLength;
        if (totalBytes > limits.maxDatabaseBytes)
          return fail("CAPTURE_INCOMPLETE");
        const rows = parse(
          z.array(z.record(cell)),
          json(table.rowsBytes),
          "CAPTURE_INCOMPLETE",
        );
        if (
          rows.length !== table.rowCount ||
          rows.some(
            (row) =>
              Object.keys(row).sort().join("\0") !==
              [...columns].sort().join("\0"),
          )
        )
          return fail("CAPTURE_INCOMPLETE");
        totalRows += rows.length;
        if (totalRows > limits.maxRows) return fail("CAPTURE_INCOMPLETE");
        return { name, columns, rows };
      }),
      (table) => table.name,
    );
    if (
      schema
        .filter((row) => row.type === "table")
        .map((row) => row.name)
        .sort()
        .join("\0") !== tables.map((table) => table.name).join("\0")
    )
      return fail("CAPTURE_INCOMPLETE");
    if ((await readSchema(db, limits.maxSchemaEntries, gate)).length)
      return fail("TARGET_NOT_EMPTY");
    for (const entry of schema.filter((row) => row.type === "table"))
      await io(gate, () => db.prepare(entry.sql).run());
    for (const entry of schema.filter((row) => row.type === "index"))
      await io(gate, () => db.prepare(entry.sql).run());
    const dependencies = new Map<string, Set<string>>();
    const writable = new Map<string, string[]>();
    for (const table of tables) {
      const columns = await columnsOf(db, table.name, gate);
      if (
        columns.map((column) => column.name).join("\0") !==
        table.columns.join("\0")
      )
        return fail("RESTORE_MISMATCH");
      writable.set(
        table.name,
        columns
          .filter((column) => column.hidden === 0)
          .map((column) => column.name),
      );
      const fks = await all(
        db,
        `PRAGMA foreign_key_list(${quoted(table.name)})`,
        [],
        gate,
      );
      dependencies.set(
        table.name,
        new Set(
          fks
            .map((row) => parse(identifier, row.table, "CAPTURE_INCOMPLETE"))
            .filter((name) => name !== table.name),
        ),
      );
    }
    const pending = new Map(tables.map((table) => [table.name, table]));
    const ordered = [];
    while (pending.size) {
      const ready = [...pending.values()].filter((table) =>
        [...dependencies.get(table.name)!].every((name) => !pending.has(name)),
      );
      // Deferred checks in the single D1 batch also support self/cyclic FKs.
      const next = ready.length ? ready : [...pending.values()];
      for (const table of next) {
        ordered.push(table);
        pending.delete(table.name);
      }
    }
    const statements: D1PreparedStatement[] = [
      db.prepare("PRAGMA defer_foreign_keys=ON"),
    ];
    for (const table of ordered) {
      const columns = writable.get(table.name)!;
      if (!columns.length && table.rows.length)
        return fail("CAPTURE_INCOMPLETE");
      const sql = `INSERT INTO ${quoted(table.name)}(${columns.map(quoted).join(",")}) VALUES(${columns.map(() => "?").join(",")})`;
      for (const row of table.rows)
        statements.push(
          db.prepare(sql).bind(
            ...columns.map((column) => {
              const value = row[column];
              return value && typeof value === "object"
                ? Uint8Array.from(value.blob)
                : value;
            }),
          ),
        );
    }
    if (statements.length > 1) await io(gate, () => db.batch(statements));
    for (const type of ["view", "trigger"] as const)
      for (const entry of schema.filter((row) => row.type === type))
        await io(gate, () => db.prepare(entry.sql).run());
    if ((await all(db, "PRAGMA foreign_key_check", [], gate)).length)
      return fail("RESTORE_MISMATCH");
  }
  return Object.freeze({ identity: bound, capture, restore });
}

const jobSchema = z
  .object({
    id: reference,
    state: z.enum(["pending", "in-flight"]),
    attempt: nonnegative,
    operationId: z.string().uuid().nullable(),
    requestHash: sha256.nullable(),
    rowReferences: z.array(z.object({ table: identifier, sha256 }).strict()),
    objectReferences: z.array(objectReference),
  })
  .strict();
function normalizedJobs(
  raw: readonly BackupJobImage[],
  maxJobs: number,
  maxBytes: number,
): BackupJobImage[] {
  if (!Array.isArray(raw) || raw.length > maxJobs)
    return fail("CAPTURE_INCOMPLETE");
  let bytes = 0;
  return unique(
    raw.map((job) => {
      if (!job || !(job.payloadBytes instanceof Uint8Array))
        return fail("CAPTURE_INCOMPLETE");
      const { payloadBytes, ...rest } = job;
      const metadata = parse(jobSchema, rest, "CAPTURE_INCOMPLETE");
      if ((metadata.operationId === null) !== (metadata.requestHash === null))
        return fail("CAPTURE_INCOMPLETE");
      bytes += payloadBytes.byteLength + encode(metadata).byteLength;
      if (bytes > maxBytes) return fail("CAPTURE_INCOMPLETE");
      return {
        ...metadata,
        payloadBytes: encode(json(payloadBytes)),
        rowReferences: unique(
          metadata.rowReferences,
          (row) => `${row.table}\0${row.sha256}`,
        ),
        objectReferences: unique(
          metadata.objectReferences,
          (row) => `${row.store}\0${row.key}`,
        ),
      };
    }),
    (job) => job.id,
  );
}
function jobsComparable(jobs: readonly BackupJobImage[]) {
  return productionBackupCanonicalJson(
    jobs.map((job) => ({ ...job, payloadBytes: [...job.payloadBytes] })),
  );
}
export function createDurableOutboxBackupPort(config: {
  db: D1Database;
  resourceId: string;
  table: string;
  limits: DurableOutboxBackupLimits;
  jobProjector(snapshot: {
    table: string;
    columns: readonly string[];
    rows: readonly Row[];
  }): Promise<readonly BackupJobImage[]> | readonly BackupJobImage[];
}): BackupJobsPort {
  if (!config || typeof config.jobProjector !== "function")
    return fail("INVALID_PORT");
  const projectJobs = config.jobProjector.bind(config);
  const db = database(config.db),
    bound = identity(db, config.resourceId);
  const table = parse(identifier, config.table, "INVALID_PORT");
  const limits = parse(
    z
      .object({
        maxRows: positive,
        maxJobs: positive,
        maxBytes: positive,
        pageRows: positive.max(1000),
      })
      .strict(),
    config.limits,
    "INVALID_PORT",
  );
  async function capture(gate?: BackupMutationGate) {
    const exists = await all(
      db,
      "SELECT name FROM sqlite_master WHERE type='table' AND name=?",
      [table],
      gate,
    );
    const snapshot = exists.length
      ? await readTable(
          db,
          table,
          {
            maxRows: limits.maxRows,
            maxBytes: limits.maxBytes,
            pageRows: limits.pageRows,
          },
          gate,
        )
      : { name: table, columns: [] as string[], rows: [] as Row[] };
    const jobs = normalizedJobs(
      await projectJobs(
        immutable({ table, columns: snapshot.columns, rows: snapshot.rows }),
      ),
      limits.maxJobs,
      limits.maxBytes,
    );
    const rowHashes = new Set(
      await Promise.all(
        snapshot.rows.map((row) => productionBackupDigest(encode(row))),
      ),
    );
    for (const job of jobs)
      if (
        !job.rowReferences.some(
          (ref) => ref.table === table && rowHashes.has(ref.sha256),
        )
      )
        return fail("CAPTURE_INCOMPLETE");
    return jobs;
  }
  async function restore(
    raw: readonly BackupJobImage[],
    gate: BackupMutationGate,
  ) {
    if (!gate || typeof gate.run !== "function") return fail("INVALID_PORT");
    const jobs = normalizedJobs(raw, limits.maxJobs, limits.maxBytes);
    // Database restore owns these same durable rows. Verify; never run a job.
    if (jobsComparable(await capture(gate)) !== jobsComparable(jobs))
      return fail("RESTORE_MISMATCH");
  }
  return Object.freeze({
    mode: "durable-outbox",
    identity: bound,
    capture,
    restore,
  });
}

function safePath(value: string) {
  return (
    typeof value === "string" &&
    value.length <= 1024 &&
    !/^[\/]|[\\\u0000-\u001f]/.test(value) &&
    !value.split("/").some((part) => part === "." || part === "..")
  );
}
function prefixConfig(prefix: string, allowEmpty: boolean) {
  if (
    !safePath(prefix) ||
    (!allowEmpty && !prefix) ||
    (prefix && !prefix.endsWith("/"))
  )
    return fail("INVALID_PORT");
  return prefix;
}
function scopedKey(key: string, prefix: string) {
  if (!safePath(key) || !key.startsWith(prefix) || key.length <= prefix.length)
    return fail("CAPTURE_INCOMPLETE");
  return key;
}
const httpFields = new Set([
  "contentType",
  "contentLanguage",
  "contentDisposition",
  "contentEncoding",
  "cacheControl",
  "cacheExpiry",
]);
function privateMetadata(
  metadata: BackupObjectMetadata["metadata"],
): NonNullable<BackupObjectMetadata["metadata"]> {
  const value = parse(
    z
      .object({ http: z.record(z.string()), custom: z.record(z.string()) })
      .strict(),
    metadata,
    "CAPTURE_INCOMPLETE",
  );
  if (Object.keys(value.http).some((key) => !httpFields.has(key)))
    return fail("CAPTURE_INCOMPLETE");
  const directives = (value.http.cacheControl ?? "")
    .toLowerCase()
    .split(",")
    .map((part) => part.trim());
  if (
    !directives.includes("private") ||
    !directives.includes("no-store") ||
    directives.includes("public")
  )
    return fail("CAPTURE_INCOMPLETE");
  if (
    value.http.cacheExpiry !== undefined &&
    (!Number.isFinite(Date.parse(value.http.cacheExpiry)) ||
      new Date(value.http.cacheExpiry).toISOString() !== value.http.cacheExpiry)
  )
    return fail("CAPTURE_INCOMPLETE");
  return value;
}
function objectMetadata(
  raw: R2Object,
): NonNullable<BackupObjectMetadata["metadata"]> {
  if (!raw.httpMetadata || !raw.customMetadata)
    return fail("CAPTURE_INCOMPLETE");
  if (
    raw.httpMetadata.cacheExpiry !== undefined &&
    (!(raw.httpMetadata.cacheExpiry instanceof Date) ||
      !Number.isFinite(raw.httpMetadata.cacheExpiry.getTime()))
  )
    return fail("CAPTURE_INCOMPLETE");
  const http = Object.fromEntries(
    Object.entries(raw.httpMetadata)
      .filter(([, value]) => value !== undefined)
      .map(([name, value]) => [
        name,
        name === "cacheExpiry" && value instanceof Date
          ? value.toISOString()
          : value,
      ]),
  );
  return privateMetadata({
    http: http as Record<string, string>,
    custom: raw.customMetadata,
  });
}
function r2Options(
  metadata: NonNullable<BackupObjectMetadata["metadata"]>,
): R2PutOptions {
  const { cacheExpiry, ...http } = metadata.http;
  return {
    httpMetadata: {
      ...http,
      ...(cacheExpiry === undefined
        ? {}
        : { cacheExpiry: new Date(cacheExpiry) }),
    },
    customMetadata: { ...metadata.custom },
  };
}
async function objectBytes(
  object: R2ObjectBody,
  maxBytes: number,
  gate?: BackupMutationGate,
) {
  if (
    !Number.isSafeInteger(object.size) ||
    object.size < 0 ||
    object.size > maxBytes
  )
    return fail("CAPTURE_INCOMPLETE");
  const reader = object.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const part = await io(gate, () => reader.read());
      if (part.done) break;
      if (!(part.value instanceof Uint8Array))
        return fail("CAPTURE_INCOMPLETE");
      length += part.value.byteLength;
      if (length > maxBytes || length > object.size)
        return fail("CAPTURE_INCOMPLETE");
      chunks.push(Uint8Array.from(part.value));
    }
  } catch (error) {
    // Cancellation also remains behind the same gate if it is still live.
    try {
      await io(gate, () => reader.cancel());
    } catch {
      /* Preserve the original failure. */
    }
    throw error;
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  if (bytes.byteLength !== object.size || bytes.byteLength > maxBytes)
    return fail("CAPTURE_INCOMPLETE");
  return bytes;
}
async function objectDigest(
  object: R2ObjectBody,
  maxBytes: number,
  gate?: BackupMutationGate,
): Promise<string> {
  if (
    !Number.isSafeInteger(object.size) ||
    object.size < 0 ||
    object.size > maxBytes
  )
    return fail("CAPTURE_INCOMPLETE");
  const reader = object.body.getReader(),
    digest = streamingSha256.create();
  let length = 0;
  try {
    for (;;) {
      const part = await io(gate, () => reader.read());
      if (part.done) break;
      if (!(part.value instanceof Uint8Array))
        return fail("CAPTURE_INCOMPLETE");
      length += part.value.byteLength;
      if (length > maxBytes || length > object.size)
        return fail("CAPTURE_INCOMPLETE");
      digest.update(part.value);
    }
    if (length !== object.size) return fail("CAPTURE_INCOMPLETE");
    return bytesToHex(digest.digest());
  } catch (error) {
    try {
      await io(gate, () => reader.cancel());
    } catch {
      /* Preserve the capture failure. */
    }
    throw error;
  } finally {
    reader.releaseLock();
  }
}
export function createR2BackupStoragePort(config: {
  bucket: R2Bucket;
  resourceId: string;
  prefix: string;
  scope: "bucket" | "prefix";
  evidenceRef: string;
  limits: R2BackupLimits;
}): Extract<BackupStoragePort, { state: "present" }> {
  if (!config || !["bucket", "prefix"].includes(config.scope))
    return fail("INVALID_PORT");
  const bucket = bucketPort(config.bucket);
  parse(reference, config.evidenceRef, "INVALID_PORT");
  const prefix = prefixConfig(config.prefix, config.scope === "bucket");
  if (config.scope === "bucket" && prefix !== "") return fail("INVALID_PORT");
  const bound = identity(
    bucket,
    config.resourceId,
    config.scope === "prefix"
      ? { prefix, evidenceRef: config.evidenceRef }
      : undefined,
  );
  const limits = parse(
    z
      .object({
        maxObjects: positive,
        maxObjectBytes: positive,
        maxTotalBytes: positive,
        maxPages: positive,
        pageSize: positive.max(1000),
      })
      .strict(),
    config.limits,
    "INVALID_PORT",
  );
  async function readObject(key: string, gate?: BackupMutationGate) {
    scopedKey(key, prefix);
    const object = await io(gate, () => bucket.get(key));
    if (!object) return null;
    if (object.key !== key) return fail("CAPTURE_INCOMPLETE");
    const metadata = objectMetadata(object);
    const bytes = await objectBytes(object, limits.maxObjectBytes, gate);
    if (encode(metadata).byteLength > limits.maxTotalBytes)
      return fail("CAPTURE_INCOMPLETE");
    return { bytes, metadata };
  }
  async function list(gate?: BackupMutationGate) {
    const objects: BackupObjectMetadata[] = [];
    const cursors = new Set<string>(),
      keys = new Set<string>();
    let cursor: string | undefined,
      pages = 0,
      totalBytes = 0;
    for (;;) {
      if (++pages > limits.maxPages) return fail("CAPTURE_INCOMPLETE");
      const page = await io(gate, () =>
        bucket.list({
          prefix,
          limit: limits.pageSize,
          ...(cursor === undefined ? {} : { cursor }),
        }),
      );
      if (
        !page ||
        !Array.isArray(page.objects) ||
        page.objects.length > limits.pageSize ||
        page.delimitedPrefixes?.length ||
        typeof page.truncated !== "boolean"
      )
        return fail("CAPTURE_INCOMPLETE");
      for (const entry of page.objects) {
        scopedKey(entry.key, prefix);
        if (keys.has(entry.key) || objects.length >= limits.maxObjects)
          return fail("CAPTURE_INCOMPLETE");
        keys.add(entry.key);
        const object = await io(gate, () => bucket.get(entry.key));
        if (!object || object.key !== entry.key || entry.size !== object.size)
          return fail("CAPTURE_INCOMPLETE");
        const metadata = objectMetadata(object);
        if (encode(metadata).byteLength > limits.maxTotalBytes)
          return fail("CAPTURE_INCOMPLETE");
        totalBytes += object.size;
        if (totalBytes > limits.maxTotalBytes)
          return fail("CAPTURE_INCOMPLETE");
        objects.push({
          key: entry.key,
          bytes: object.size,
          sha256: await objectDigest(object, limits.maxObjectBytes, gate),
          metadata,
        });
      }
      if (!page.truncated) break;
      if (
        typeof page.cursor !== "string" ||
        !page.cursor ||
        cursors.has(page.cursor)
      )
        return fail("CAPTURE_INCOMPLETE");
      cursors.add(page.cursor);
      cursor = page.cursor;
    }
    return objects.sort((a, b) => compare(a.key, b.key));
  }
  async function read(key: string, gate?: BackupMutationGate) {
    return (await readObject(key, gate))?.bytes ?? null;
  }
  async function put(
    key: string,
    bytes: Uint8Array,
    metadata?: BackupObjectMetadata["metadata"],
  ) {
    scopedKey(key, prefix);
    if (
      !(bytes instanceof Uint8Array) ||
      bytes.byteLength > limits.maxObjectBytes ||
      bytes.byteLength > limits.maxTotalBytes
    )
      return fail("CAPTURE_INCOMPLETE");
    const value = privateMetadata(metadata);
    if (encode(value).byteLength > limits.maxTotalBytes)
      return fail("CAPTURE_INCOMPLETE");
    await bucket.put(key, Uint8Array.from(bytes), r2Options(value));
  }
  return Object.freeze({ state: "present", identity: bound, list, read, put });
}

const artifactMetadata = z
  .object({
    format: z.literal("unnc-protected-backup-v1"),
    ciphertextSha256: sha256,
    ciphertextBytes: positive,
    plaintextSha256: sha256,
    plaintextBytes: nonnegative,
    aadSha256: sha256,
  })
  .strict();
export function createR2ProtectedArtifactRepository(config: {
  bucket: R2Bucket;
  resourceId: string;
  prefix: string;
  evidenceRef: string;
  limits: { maxArtifactBytes: number; maxPlaintextBytes: number };
}): ProtectedArtifactRepository {
  if (!config) return fail("INVALID_PORT");
  const bucket = bucketPort(config.bucket);
  const prefix = prefixConfig(config.prefix, false);
  parse(reference, config.evidenceRef, "INVALID_PORT");
  const bound = identity(bucket, config.resourceId, {
    prefix,
    evidenceRef: config.evidenceRef,
  });
  const limits = parse(
    z
      .object({ maxArtifactBytes: positive, maxPlaintextBytes: positive })
      .strict(),
    config.limits,
    "INVALID_PORT",
  );
  async function checked(record: ProtectedArtifactRecord) {
    if (
      !record ||
      !(record.ciphertext instanceof Uint8Array) ||
      record.ciphertext.byteLength > limits.maxArtifactBytes
    )
      return fail("CAPTURE_INCOMPLETE");
    const ciphertext = Uint8Array.from(record.ciphertext);
    const metadata = parse(
      artifactMetadata,
      record.metadata,
      "CAPTURE_INCOMPLETE",
    );
    if (
      metadata.ciphertextBytes !== ciphertext.byteLength ||
      metadata.ciphertextBytes > limits.maxArtifactBytes ||
      metadata.plaintextBytes > limits.maxPlaintextBytes ||
      (await productionBackupDigest(ciphertext)) !== metadata.ciphertextSha256
    )
      return fail("CAPTURE_INCOMPLETE");
    return { ciphertext, metadata };
  }
  async function read(
    ref: string,
    gate?: BackupMutationGate,
  ): Promise<ProtectedArtifactRecord | null> {
    scopedKey(ref, prefix);
    const object = await io(gate, () => bucket.get(ref));
    if (!object) return null;
    if (object.key !== ref) return fail("CAPTURE_INCOMPLETE");
    const { custom } = objectMetadata(object);
    const raw = { ...custom };
    if (
      !/^(0|[1-9][0-9]*)$/.test(raw.ciphertextBytes ?? "") ||
      !/^(0|[1-9][0-9]*)$/.test(raw.plaintextBytes ?? "")
    )
      return fail("CAPTURE_INCOMPLETE");
    const metadata = parse(
      artifactMetadata,
      {
        ...raw,
        ciphertextBytes: Number(raw.ciphertextBytes),
        plaintextBytes: Number(raw.plaintextBytes),
      },
      "CAPTURE_INCOMPLETE",
    );
    if (
      metadata.ciphertextBytes > limits.maxArtifactBytes ||
      metadata.plaintextBytes > limits.maxPlaintextBytes ||
      metadata.ciphertextBytes !== object.size
    )
      return fail("CAPTURE_INCOMPLETE");
    return checked({
      metadata,
      ciphertext: await objectBytes(object, limits.maxArtifactBytes, gate),
    });
  }
  function same(a: ProtectedArtifactRecord, b: ProtectedArtifactRecord) {
    return (
      productionBackupCanonicalJson(a.metadata) ===
        productionBackupCanonicalJson(b.metadata) &&
      a.ciphertext.byteLength === b.ciphertext.byteLength &&
      a.ciphertext.every((byte, index) => byte === b.ciphertext[index])
    );
  }
  async function put(
    ref: string,
    raw: ProtectedArtifactRecord,
    gate?: BackupMutationGate,
  ) {
    scopedKey(ref, prefix);
    const record = await checked(raw);
    const existing = await read(ref, gate);
    if (existing) {
      if (!same(existing, record)) return fail("RESTORE_MISMATCH");
      return;
    }
    const customMetadata = Object.fromEntries(
      Object.entries(record.metadata).map(([name, value]) => [
        name,
        String(value),
      ]),
    );
    // R2 conditional creation prevents replacing another artifact at this ref.
    await io(gate, () =>
      bucket.put(ref, record.ciphertext, {
        onlyIf: { etagDoesNotMatch: "*" },
        httpMetadata: {
          contentType: "application/octet-stream",
          cacheControl: "private, no-store",
        },
        customMetadata,
      }),
    );
    const stored = await read(ref, gate);
    if (!stored || !same(stored, record)) return fail("RESTORE_MISMATCH");
  }
  return Object.freeze({ identity: bound, read, put });
}

const cryptoHeader = new TextEncoder().encode("unnc-aes-256-gcm-v1\0");
const ivBytes = 12,
  tagBytes = 16;
export function createWebCryptoBackupSealer(config: {
  key: CryptoKey;
  limits: {
    maxPlaintextBytes: number;
    maxCiphertextBytes: number;
    maxAadBytes: number;
  };
}): BackupCryptoPort {
  if (!config) return fail("INVALID_PORT");
  const { key } = config;
  if (
    typeof CryptoKey === "undefined" ||
    !(key instanceof CryptoKey) ||
    key.type !== "secret" ||
    key.extractable !== false ||
    key.algorithm.name !== "AES-GCM" ||
    (key.algorithm as AesKeyAlgorithm).length !== 256 ||
    !key.usages.includes("encrypt") ||
    !key.usages.includes("decrypt")
  )
    return fail("INVALID_PORT");
  const limits = parse(
    z
      .object({
        maxPlaintextBytes: positive,
        maxCiphertextBytes: positive,
        maxAadBytes: positive,
      })
      .strict(),
    config.limits,
    "INVALID_PORT",
  );
  const overhead = cryptoHeader.byteLength + ivBytes + tagBytes;
  if (limits.maxCiphertextBytes < overhead) return fail("INVALID_PORT");
  const aadCheck = (aad: Uint8Array) => {
    if (!(aad instanceof Uint8Array) || aad.byteLength > limits.maxAadBytes)
      return fail("CAPTURE_INCOMPLETE");
    return Uint8Array.from(aad);
  };
  async function seal(plaintext: Uint8Array, aad: Uint8Array) {
    if (
      !(plaintext instanceof Uint8Array) ||
      plaintext.byteLength > limits.maxPlaintextBytes ||
      plaintext.byteLength + overhead > limits.maxCiphertextBytes
    )
      return fail("CAPTURE_INCOMPLETE");
    const additionalData = aadCheck(aad),
      iv = crypto.getRandomValues(new Uint8Array(ivBytes));
    const encrypted = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData, tagLength: 128 },
        key,
        Uint8Array.from(plaintext),
      ),
    );
    const result = new Uint8Array(
      cryptoHeader.byteLength + ivBytes + encrypted.byteLength,
    );
    result.set(cryptoHeader);
    result.set(iv, cryptoHeader.byteLength);
    result.set(encrypted, cryptoHeader.byteLength + ivBytes);
    return result;
  }
  async function open(ciphertext: Uint8Array, aad: Uint8Array) {
    if (
      !(ciphertext instanceof Uint8Array) ||
      ciphertext.byteLength < overhead ||
      ciphertext.byteLength > limits.maxCiphertextBytes ||
      ciphertext.byteLength - overhead > limits.maxPlaintextBytes ||
      !cryptoHeader.every((byte, index) => ciphertext[index] === byte)
    )
      return fail("CAPTURE_INCOMPLETE");
    const additionalData = aadCheck(aad),
      iv = Uint8Array.from(
        ciphertext.slice(
          cryptoHeader.byteLength,
          cryptoHeader.byteLength + ivBytes,
        ),
      );
    try {
      const plaintext = new Uint8Array(
        await crypto.subtle.decrypt(
          { name: "AES-GCM", iv, additionalData, tagLength: 128 },
          key,
          Uint8Array.from(ciphertext.slice(cryptoHeader.byteLength + ivBytes)),
        ),
      );
      if (plaintext.byteLength > limits.maxPlaintextBytes)
        return fail("CAPTURE_INCOMPLETE");
      return plaintext;
    } catch {
      return fail("CAPTURE_INCOMPLETE");
    }
  }
  return Object.freeze({ format: "aes-256-gcm-v1", seal, open });
}
