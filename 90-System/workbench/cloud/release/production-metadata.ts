import { z } from "zod";

// A server-only diagnostic reader. No connection discovery, HTTP endpoint,
// credential access, production adapter, migration or authority is supplied.
export const PRODUCTION_METADATA_BASE_TABLES = Object.freeze([
  "workbench_snapshot",
  "cloud_sessions",
  "login_attempts",
  "cloud_reviews",
  "cloud_sync",
  "task_checks",
  "recall_followups",
  "task_cache",
  "task_operations",
  "task_sync_state",
  "practice_archives",
  "study_writer_lease",
  "task_versions",
  "auth_users",
  "auth_sessions",
  "auth_rate_limits",
  "auth_form_tokens",
  "auth_revoked_legacy",
  "user_workbench_snapshots",
  "user_files",
  "account_task_content",
  "auth_password_reset_tokens",
] as const);
export const PRODUCTION_METADATA_PROPOSAL_TABLES = Object.freeze([
  "account_profiles",
  "account_grant_state",
  "account_capability_grants",
  "platform_owner",
  "account_legacy_owner_map",
  "account_admin_audit",
  "account_access_operations",
  "course_catalog",
  "course_aliases",
  "material_versions",
  "material_originals",
  "material_upload_receipts",
  "material_legacy_ids",
  "material_initial_questions",
  "material_intakes",
  "material_intake_artifacts",
  "material_intake_operations",
  "material_task_links",
  "material_model_calls",
  "material_contributors",
  "private_learning_sessions",
  "private_learning_mastery",
  "private_learning_operations",
  "material_question_proofs",
  "private_learning_model_calls",
  "platform_legacy_owner",
  "legacy_owner_sessions",
  "legacy_owner_operations",
  "legacy_owner_audit",
  "account_lifecycle",
  "material_lifecycle",
  "material_lifecycle_operations",
  "release_maintenance",
  "release_maintenance_operations",
  "release_backup_evidence",
] as const);
export const PRODUCTION_METADATA_EXTENSION_TABLES = Object.freeze([
  "ai_daily_usage",
  "material_personal_schema",
  "material_display_names",
  "material_name_operations",
  "private_course_preferences",
  "private_course_preference_receipts",
  "workbench_migration_journal",
] as const);
export const PRODUCTION_METADATA_PREPARED_TABLES = Object.freeze([
  ...PRODUCTION_METADATA_BASE_TABLES,
  ...PRODUCTION_METADATA_PROPOSAL_TABLES,
]);
export const PRODUCTION_METADATA_TABLES = Object.freeze([
  ...PRODUCTION_METADATA_PREPARED_TABLES,
  ...PRODUCTION_METADATA_EXTENSION_TABLES,
]);
type TableName = (typeof PRODUCTION_METADATA_TABLES)[number];
const tableSet = new Set<string>(PRODUCTION_METADATA_TABLES);
const journalName = "workbench_migration_journal";
const journalObjects = new Map([
  [journalName, "table"],
  [`${journalName}_insert_immutable`, "trigger"],
  [`${journalName}_update_immutable`, "trigger"],
  [`${journalName}_delete_immutable`, "trigger"],
]);
const flags = { diagnosticOnly: true, releaseReady: false } as const;
const identifier = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/);
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const source = z.string().regex(/^[a-f0-9]{40}$/);
const reference = z.string().regex(/^[A-Za-z0-9:._/-]{1,200}$/);
const symbol = z.string().regex(/^[A-Za-z0-9_-]{1,50}$/);
const bindingSchema = z
  .object({ sourceRevision: source, resourceRef: reference })
  .strict();
const schemaProfileSchema = z
  .object({
    profileId: symbol,
    phase: z.enum(["legacy", "prepared", "daily", "personal"]),
    catalogHash: sha,
    structureHash: sha,
    journal: z.boolean().optional(),
    coursePreferences: z.boolean().optional(),
    tables: z.array(identifier).max(PRODUCTION_METADATA_TABLES.length),
  })
  .strict();
const expectationSchema = bindingSchema
  .extend({
    identityEvidenceRef: reference,
    expectedNativeIds: z
      .object({
        formerProvestId: z.string().uuid(),
        destinyId: z.string().uuid(),
      })
      .strict(),
    schemaRegistry: z.array(schemaProfileSchema).min(1).max(10),
  })
  .strict();
export type ProductionMetadataBinding = z.infer<typeof bindingSchema>;
export type ProductionMetadataExpectation = Omit<
  z.infer<typeof expectationSchema>,
  "schemaRegistry"
> & {
  schemaRegistry: readonly (Omit<
    z.infer<typeof schemaProfileSchema>,
    "tables"
  > & { tables: readonly string[] })[];
};
export class ProductionMetadataError extends Error {
  constructor(
    public readonly code:
      | "INVALID_INPUT"
      | "FORBIDDEN"
      | "READ_UNCONFIRMED"
      | "SCHEMA_UNREVIEWED"
      | "SCHEMA_DRIFT"
      | "IDENTITY_CONFLICT",
  ) {
    super(code);
  }
}
const reject = (code: ProductionMetadataError["code"]): never => {
  throw new ProductionMetadataError(code);
};
export function productionMetadataCanonicalJson(value: unknown): string {
  const normalize = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(normalize)
      : v && typeof v === "object"
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((key) => [
                key,
                normalize((v as Record<string, unknown>)[key]),
              ]),
          )
        : v;
  return JSON.stringify(normalize(value));
}
export async function productionMetadataHash(value: unknown): Promise<string> {
  const data = new TextEncoder().encode(productionMetadataCanonicalJson(value));
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", data))]
    .map((n) => n.toString(16).padStart(2, "0"))
    .join("");
}
const fixedSql = Object.freeze({
  catalog: `SELECT type,name,tbl_name AS table_name,sql FROM sqlite_schema
    WHERE type IN ('table','index','trigger','view') AND name NOT GLOB 'sqlite_*'
    AND name NOT IN ('_cf_METADATA','_cf_KV') ORDER BY type,name`,
  columns: `SELECT cid,name,type,"notnull" AS not_null,dflt_value,pk FROM pragma_table_info(?) ORDER BY cid`,
  indexes: `SELECT name,"unique" AS is_unique,origin,partial FROM pragma_index_list(?) ORDER BY name`,
  indexColumns: `SELECT seqno,cid,name,"desc" AS descending,coll,"key" AS key_column FROM pragma_index_xinfo(?) ORDER BY seqno`,
  foreignKeys: `SELECT id,seq,"table" AS referenced_table,"from" AS source_column,"to" AS target_column,on_update,on_delete,match FROM pragma_foreign_key_list(?) ORDER BY id,seq`,
  candidates: `SELECT id,username,role FROM auth_users WHERE username COLLATE NOCASE IN ('provest','provestx','destinyrr') ORDER BY lower(username),id LIMIT 4`,
});
const countSql = new Map(
  PRODUCTION_METADATA_TABLES.map((name) => [
    name,
    `SELECT COUNT(*) AS n FROM "${name}"`,
  ]),
);
const allowedSql = new Set<string>([
  ...Object.values(fixedSql),
  ...countSql.values(),
]);
export function productionMetadataSqlWhitelist(): readonly string[] {
  return Object.freeze([...allowedSql]);
}
export type ProductionMetadataDatabase = Pick<D1Database, "prepare">;
declare const readPortBrand: unique symbol;
export type ProductionMetadataReadPort = { readonly [readPortBrand]: true };
type Bound = {
  prepare: D1Database["prepare"];
  binding: Readonly<ProductionMetadataBinding>;
};
const ports = new WeakMap<object, Bound>();
export function createProductionMetadataReadPort(
  db: ProductionMetadataDatabase,
  raw: ProductionMetadataBinding,
): ProductionMetadataReadPort {
  const binding = bindingSchema.safeParse(raw);
  if (!binding.success || !db || typeof db.prepare !== "function")
    return reject("INVALID_INPUT");
  const token = Object.freeze({}) as ProductionMetadataReadPort;
  ports.set(token, {
    prepare: db.prepare.bind(db),
    binding: Object.freeze(binding.data),
  });
  return token;
}
function bound(port: ProductionMetadataReadPort): Bound {
  if (!port || typeof port !== "object") return reject("FORBIDDEN");
  return ports.get(port) ?? reject("FORBIDDEN");
}
async function read(
  b: Bound,
  sql: string,
  args: readonly string[] = [],
): Promise<Record<string, unknown>[]> {
  if (!allowedSql.has(sql)) return reject("FORBIDDEN");
  try {
    const statement = b.prepare(sql);
    const result = await (
      args.length ? statement.bind(...args) : statement
    ).all();
    if (
      !result ||
      result.success !== true ||
      !Array.isArray(result.results) ||
      result.results.length > 2000 ||
      result.results.some(
        (row) => !row || typeof row !== "object" || Array.isArray(row),
      )
    )
      return reject("READ_UNCONFIRMED");
    return result.results as Record<string, unknown>[];
  } catch {
    return reject("READ_UNCONFIRMED");
  }
}
const integer = z.number().int().safe();
const catalogRow = z
  .object({
    type: z.enum(["table", "index", "trigger", "view"]),
    name: identifier,
    table_name: identifier,
    sql: z.string().min(1).max(128000),
  })
  .strict();
const columnRow = z
  .object({
    cid: integer.nonnegative(),
    name: identifier,
    type: z.string().max(200),
    not_null: z.union([z.literal(0), z.literal(1)]),
    dflt_value: z.string().max(10000).nullable(),
    pk: integer.nonnegative(),
  })
  .strict();
const indexRow = z
  .object({
    name: identifier,
    is_unique: z.union([z.literal(0), z.literal(1)]),
    origin: z.enum(["c", "u", "pk"]),
    partial: z.union([z.literal(0), z.literal(1)]),
  })
  .strict();
const indexColumnRow = z
  .object({
    seqno: integer.nonnegative(),
    cid: integer.min(-2),
    name: identifier.nullable(),
    descending: z.union([z.literal(0), z.literal(1)]),
    coll: z.string().max(200),
    key_column: z.union([z.literal(0), z.literal(1)]),
  })
  .strict();
const fkRow = z
  .object({
    id: integer.nonnegative(),
    seq: integer.nonnegative(),
    referenced_table: identifier,
    source_column: identifier,
    target_column: identifier.nullable(),
    on_update: z.string().max(50),
    on_delete: z.string().max(50),
    match: z.string().max(50),
  })
  .strict();
const candidateRow = z
  .object({
    id: z.string().uuid(),
    username: z.string().regex(/^[A-Za-z0-9_]{5,15}$/),
    role: z.literal("user"),
  })
  .strict();
function parseRows<S extends z.ZodTypeAny>(
  schema: S,
  rows: unknown[],
  code: ProductionMetadataError["code"] = "SCHEMA_UNREVIEWED",
): z.infer<S>[] {
  const parsed = z.array(schema).safeParse(rows);
  return parsed.success ? parsed.data : reject(code);
}
type TableStructure = {
  name: TableName;
  columns: z.infer<typeof columnRow>[];
  indexes: (z.infer<typeof indexRow> & {
    columns: z.infer<typeof indexColumnRow>[];
  })[];
  foreignKeys: z.infer<typeof fkRow>[];
};
function boundedCatalog(rows: Record<string, unknown>[]) {
  const catalog = parseRows(catalogRow, rows);
  if (catalog.length > 500) return reject("SCHEMA_UNREVIEWED");
  let ddlBytes = 0;
  for (const row of catalog) {
    ddlBytes += new TextEncoder().encode(row.sql).byteLength;
    if (ddlBytes > 1024 * 1024) return reject("SCHEMA_UNREVIEWED");
  }
  return catalog;
}
async function collectSchema(b: Bound) {
  const catalog = boundedCatalog(await read(b, fixedSql.catalog));
  if (
    catalog.length > 500 ||
    new Set(catalog.map((row) => row.name)).size !== catalog.length ||
    catalog.some(
      (row) =>
        !tableSet.has(row.table_name) ||
        row.type === "view" ||
        (row.type === "table" && row.name !== row.table_name),
    )
  )
    return reject("SCHEMA_UNREVIEWED");
  const tables = catalog
    .filter((row) => row.type === "table")
    .map((row) => row.name as TableName)
    .sort();
  if (PRODUCTION_METADATA_BASE_TABLES.some((name) => !tables.includes(name)))
    return reject("SCHEMA_UNREVIEWED");
  const journalCatalog = catalog.filter(
    (row) => row.table_name === journalName || journalObjects.has(row.name),
  );
  // Optional journal means the complete table and three immutable triggers.
  // Exact SQL, columns, indexes and FK shape still require both registry hashes;
  // this name check alone never approves a journal or its stored receipts.
  if (
    journalCatalog.length &&
    (journalCatalog.length !== journalObjects.size ||
      journalCatalog.some(
        (row) =>
          row.table_name !== journalName ||
          journalObjects.get(row.name) !== row.type,
      ))
  )
    return reject("SCHEMA_UNREVIEWED");
  const proposalCount = PRODUCTION_METADATA_PROPOSAL_TABLES.filter((name) =>
    tables.includes(name),
  ).length;
  if (
    proposalCount !== 0 &&
    proposalCount !== PRODUCTION_METADATA_PROPOSAL_TABLES.length
  )
    return reject("SCHEMA_UNREVIEWED");
  const hasDaily = tables.includes("ai_daily_usage");
  const personalCount = [
    "material_personal_schema",
    "material_display_names",
    "material_name_operations",
  ].filter((n) => tables.includes(n as TableName)).length;
  if (
    (hasDaily && proposalCount === 0) ||
    (personalCount && (!hasDaily || personalCount !== 3))
  )
    return reject("SCHEMA_UNREVIEWED");
  const structures: TableStructure[] = [];
  for (const name of tables) {
    const columns = parseRows(
      columnRow,
      await read(b, fixedSql.columns, [name]),
    );
    const indexes = parseRows(
      indexRow,
      await read(b, fixedSql.indexes, [name]),
    );
    const foreignKeys = parseRows(
      fkRow,
      await read(b, fixedSql.foreignKeys, [name]),
    );
    if (
      !columns.length ||
      indexes.length > 100 ||
      foreignKeys.length > 100 ||
      columns.length > 100 ||
      new Set(columns.map((column) => column.name)).size !== columns.length ||
      foreignKeys.some(
        (key) => !tables.includes(key.referenced_table as TableName),
      )
    )
      return reject("SCHEMA_UNREVIEWED");
    const details = [];
    for (const index of indexes) {
      const catalogIndex = catalog.some(
        (row) =>
          row.type === "index" &&
          row.name === index.name &&
          row.table_name === name,
      );
      const automaticIndex = new RegExp(
        `^sqlite_autoindex_${name}_[0-9]+$`,
      ).test(index.name);
      if (!catalogIndex && !automaticIndex) return reject("SCHEMA_UNREVIEWED");
      const indexedColumns = parseRows(
        indexColumnRow,
        await read(b, fixedSql.indexColumns, [index.name]),
      );
      if (indexedColumns.length > 100) return reject("SCHEMA_UNREVIEWED");
      details.push({ ...index, columns: indexedColumns });
    }
    structures.push({ name, columns, indexes: details, foreignKeys });
  }
  const catalogAfter = boundedCatalog(await read(b, fixedSql.catalog));
  if (
    productionMetadataCanonicalJson(catalog) !==
    productionMetadataCanonicalJson(catalogAfter)
  )
    return reject("SCHEMA_DRIFT");
  const catalogHash = await productionMetadataHash(catalog),
    structureHash = await productionMetadataHash(structures);
  const publicCatalog = await Promise.all(
    catalog.map(async (row) => ({
      type: row.type,
      name: row.name,
      tableName: row.table_name,
      ddlHash: await productionMetadataHash(row.sql),
    })),
  );
  const publicTables = await Promise.all(
    structures.map(async (table) => ({
      ...table,
      columns: await Promise.all(
        table.columns.map(async ({ dflt_value, ...column }) => ({
          ...column,
          defaultHash:
            dflt_value === null
              ? null
              : await productionMetadataHash(dflt_value),
        })),
      ),
    })),
  );
  return {
    ...flags,
    sourceRevision: b.binding.sourceRevision,
    resourceRef: b.binding.resourceRef,
    catalogHash,
    structureHash,
    tables,
    catalog: publicCatalog,
    tableMetadata: publicTables,
    phase: personalCount
      ? ("personal" as const)
      : hasDaily
        ? ("daily" as const)
        : proposalCount === 0
          ? ("legacy" as const)
          : ("prepared" as const),
  };
}
export async function readProductionSchemaMetadata(
  port: ProductionMetadataReadPort,
) {
  return collectSchema(bound(port));
}
function validateProfiles(profiles: z.infer<typeof schemaProfileSchema>[]) {
  if (
    new Set(profiles.map((profile) => profile.profileId)).size !==
    profiles.length
  )
    return reject("INVALID_INPUT");
  for (const profile of profiles) {
    if (profile.coursePreferences && profile.phase !== "personal")
      return reject("INVALID_INPUT");
    const names = [...profile.tables].sort();
    const exact = [
      ...(profile.phase === "legacy"
        ? PRODUCTION_METADATA_BASE_TABLES
        : PRODUCTION_METADATA_PREPARED_TABLES),
      ...(profile.phase === "daily" || profile.phase === "personal"
        ? ["ai_daily_usage"]
        : []),
      ...(profile.phase === "personal"
        ? [
            "material_personal_schema",
            "material_display_names",
            "material_name_operations",
          ]
        : []),
      ...(profile.journal ? ["workbench_migration_journal"] : []),
      ...(profile.coursePreferences
        ? ["private_course_preferences", "private_course_preference_receipts"]
        : []),
    ].sort();
    if (
      productionMetadataCanonicalJson(names) !==
      productionMetadataCanonicalJson(exact)
    )
      return reject("INVALID_INPUT");
  }
}
export async function inspectProductionMetadata(
  port: ProductionMetadataReadPort,
  raw: ProductionMetadataExpectation,
) {
  const b = bound(port),
    parsed = expectationSchema.safeParse(raw);
  if (!parsed.success) return reject("INVALID_INPUT");
  const expectation = parsed.data;
  if (
    expectation.sourceRevision !== b.binding.sourceRevision ||
    expectation.resourceRef !== b.binding.resourceRef
  )
    return reject("FORBIDDEN");
  if (
    expectation.expectedNativeIds.formerProvestId ===
    expectation.expectedNativeIds.destinyId
  )
    return reject("INVALID_INPUT");
  validateProfiles(expectation.schemaRegistry);
  const schema = await collectSchema(b);
  const matches = expectation.schemaRegistry.filter(
    (profile) =>
      profile.catalogHash === schema.catalogHash &&
      profile.structureHash === schema.structureHash &&
      profile.phase === schema.phase &&
      productionMetadataCanonicalJson([...profile.tables].sort()) ===
        productionMetadataCanonicalJson(schema.tables),
  );
  if (matches.length !== 1) return reject("SCHEMA_UNREVIEWED");
  const counts = {} as Record<TableName, number | null>;
  for (const name of PRODUCTION_METADATA_TABLES) {
    if (!schema.tables.includes(name)) {
      counts[name] = null;
      continue;
    }
    const rows = await read(b, countSql.get(name)!);
    const count = z
      .array(z.object({ n: integer.nonnegative() }).strict())
      .length(1)
      .safeParse(rows);
    if (!count.success) return reject("READ_UNCONFIRMED");
    counts[name] = count.data[0].n;
  }
  const candidates = parseRows(
    candidateRow,
    await read(b, fixedSql.candidates),
    "IDENTITY_CONFLICT",
  );
  const former = candidates.filter((row) =>
    ["provest", "provestx"].includes(row.username.toLowerCase()),
  );
  const destiny = candidates.filter(
    (row) => row.username.toLowerCase() === "destinyrr",
  );
  if (
    former.length !== 1 ||
    destiny.length !== 1 ||
    candidates.length !== 2 ||
    former[0].id !== expectation.expectedNativeIds.formerProvestId ||
    destiny[0].id !== expectation.expectedNativeIds.destinyId
  )
    return reject("IDENTITY_CONFLICT");
  const finalCatalog = boundedCatalog(await read(b, fixedSql.catalog));
  if ((await productionMetadataHash(finalCatalog)) !== schema.catalogHash)
    return reject("SCHEMA_DRIFT");
  const candidatesAfter = parseRows(
    candidateRow,
    await read(b, fixedSql.candidates),
    "IDENTITY_CONFLICT",
  );
  if (
    productionMetadataCanonicalJson(candidatesAfter) !==
    productionMetadataCanonicalJson(candidates)
  )
    return reject("IDENTITY_CONFLICT");
  // Counts and native name candidates never establish an owner, grant, backup,
  // enrollment or transactional release fence. A later reviewed operation must
  // revalidate its own exact CAS fields; this observation grants no admission.
  const ownerTablesAbsent =
    counts.platform_owner === null || counts.platform_legacy_owner === null;
  const ownerCount =
    (counts.platform_owner ?? 0) + (counts.platform_legacy_owner ?? 0);
  const result = {
    ...flags,
    sourceRevision: b.binding.sourceRevision,
    resourceRef: b.binding.resourceRef,
    identityEvidenceRef: expectation.identityEvidenceRef,
    observedAtUtc: new Date().toISOString(),
    schema,
    schemaProfileId: matches[0].profileId,
    counts,
    missingProposalTables: PRODUCTION_METADATA_PROPOSAL_TABLES.filter(
      (name) => counts[name] === null,
    ),
    needsMigration: schema.phase === "legacy",
    needsPersonalMigration: schema.phase !== "personal",
    candidates,
    expectedNativeIds: expectation.expectedNativeIds,
    ownerAssessment: ownerTablesAbsent
      ? ("owner-tables-absent-requires-migration" as const)
      : ownerCount > 1
        ? ("conflict" as const)
        : ownerCount === 1
          ? ("requires-separate-owner-review" as const)
          : ("no-owner-row-observed" as const),
    metadataHash: "",
  };
  result.metadataHash = await productionMetadataHash({
    ...result,
    observedAtUtc: undefined,
    metadataHash: undefined,
  });
  return result;
}
