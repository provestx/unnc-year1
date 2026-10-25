import {
  personalMigrationRootSchema,
  personalMigrationStatementHashes,
  personalMigrationSqlHash,
} from "../../lib/release/personal-migration-contract.mjs";
import { AsyncLocalStorage } from "node:async_hooks";
import {
  hasSiteMaintenance,
  assertSiteMaintenanceOpen,
  siteMaintenanceOpenChecks,
} from "./site-maintenance";
import {
  productionAssemblyReview,
  type ProductionAssemblyAuthority,
} from "../production-authority";
import {
  ReleaseMaintenanceError,
  releaseBindingSchema,
  releaseSnapshotSchema,
  releaseInitializeSchema,
  releaseTransitionSchema,
  releaseReceiptSchema,
  type ReleaseMaintenanceBinding,
  type ReleaseMaintenanceSnapshot,
  type ReleaseOfflineAuthority,
  type ReleaseSqlCheck,
  type ReleaseInitializeInput,
  type ReleaseTransitionInput,
  type ReleaseMaintenanceReceipt,
  releaseBackupArtifactSchema,
  releaseBackupRequirementsSchema,
  releaseSymbol,
  releaseSourceRef,
  type ReleaseBackupArtifact,
  type ReleaseBackupProvider,
  type ReleaseBackupSummary,
  type ReleaseBackupRequirements,
  type ReleaseBackupPreflight,
} from "../../lib/access/release-maintenance";
export * from "../../lib/access/release-maintenance";

type Bound = {
  config: Readonly<
    Omit<ReleaseMaintenanceBinding, "mode"> & {
      mode: "isolated-development" | "reviewed-production";
    }
  >;
  prepare: D1Database["prepare"];
  batch: D1Database["batch"];
  exec: D1Database["exec"];
  authority?: ProductionAssemblyAuthority;
};
type Wrapped = {
  db: D1Database;
  statement: D1PreparedStatement;
  sql: string;
  bindings: readonly unknown[];
};
const bindings = new WeakMap<object, Bound>();
type FailedProductionBinding = {
  previous?: Bound;
  descriptors: (readonly [string, PropertyDescriptor | undefined])[];
};
const failedProductionBindings = new WeakMap<Bound, FailedProductionBinding>();
const authorities = new WeakMap<object, { db: D1Database; bound: Bound }>();
const statements = new WeakMap<object, Wrapped>();
const epochs = new AsyncLocalStorage<
  ReadonlyMap<object, { snapshot: ReleaseMaintenanceSnapshot; bound: Bound }>
>();
const unavailable = () => new ReleaseMaintenanceError("UNAVAILABLE");
const closed = () => new ReleaseMaintenanceError("MAINTENANCE_CLOSED");
const fail = (error: unknown): never => {
  if (error instanceof ReleaseMaintenanceError) throw error;
  throw unavailable();
};
const boundFor = (db: object) => {
  const bound = bindings.get(db);
  if (!bound) throw new ReleaseMaintenanceError("FORBIDDEN", 403);
  if (bound.authority)
    productionAssemblyReview(bound.authority, db as D1Database);
  return bound;
};
export function hasReleaseMaintenance(db: object): boolean {
  return bindings.has(db);
}
export function assertReleaseOfflineAuthority(
  db: object,
  authority: ReleaseOfflineAuthority,
): void {
  const proof =
    authority && typeof authority === "object"
      ? authorities.get(authority)
      : null;
  if (!proof || proof.db !== db || proof.bound !== bindings.get(db))
    throw new ReleaseMaintenanceError("FORBIDDEN", 403);
}
export function assertReleaseSyntheticAccountScope(
  db: D1Database,
  authority: ReleaseOfflineAuthority,
  ids: readonly string[],
): void {
  assertReleaseOfflineAuthority(db, authority);
  const allowed = boundFor(db).config.syntheticAccountIds;
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => !allowed.includes(id))
  )
    throw new ReleaseMaintenanceError("FORBIDDEN", 403);
}
export function releaseCanonicalJson(value: unknown): string {
  const normalize = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(normalize);
    if (item && typeof item === "object")
      return Object.fromEntries(
        Object.keys(item)
          .sort()
          .map((key) => [
            key,
            normalize((item as Record<string, unknown>)[key]),
          ]),
      );
    return item;
  };
  return JSON.stringify(normalize(value));
}
export async function releaseDigest(
  value: Uint8Array | string,
): Promise<string> {
  const bytes =
    typeof value === "string"
      ? new TextEncoder().encode(value)
      : Uint8Array.from(value);
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
  )
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}
async function currentSnapshot(
  db: D1Database,
  b = boundFor(db),
): Promise<ReleaseMaintenanceSnapshot> {
  try {
    const row = await b
      .prepare(
        `SELECT m.*,(SELECT COUNT(*) FROM release_maintenance) row_count,
      o.receipt operation_receipt,o.request_hash operation_hash,o.new_revision operation_revision,
      o.action operation_action,o.expected_revision operation_expected,
      o.manifest_hash operation_manifest,o.deployment_revision operation_deployment
      FROM release_maintenance m LEFT JOIN release_maintenance_operations o ON o.operation_id=m.operation_id
      WHERE m.singleton=1`,
      )
      .first<Record<string, unknown>>();
    if (
      !row ||
      row.row_count !== 1 ||
      row.receipt_state !== "confirmed" ||
      row.receipt !== row.operation_receipt ||
      row.request_hash !== row.operation_hash ||
      row.revision !== row.operation_revision
    )
      throw unavailable();
    const receipt = releaseReceiptSchema.parse(
      JSON.parse(row.receipt as string),
    );
    const snapshot = releaseSnapshotSchema.parse({
      state: row.state,
      revision: row.revision,
      manifestHash: row.manifest_hash,
      deploymentRevision: row.deployment_revision,
    });
    if (
      receipt.operationId !== row.operation_id ||
      receipt.requestHash !== row.request_hash ||
      receipt.newRevision !== snapshot.revision ||
      receipt.state !== snapshot.state ||
      receipt.manifestHash !== snapshot.manifestHash ||
      receipt.deploymentRevision !== snapshot.deploymentRevision ||
      receipt.action !== row.operation_action ||
      receipt.expectedRevision !== row.operation_expected ||
      receipt.manifestHash !== row.operation_manifest ||
      receipt.deploymentRevision !== row.operation_deployment ||
      (receipt.action === "close"
        ? receipt.state !== "closed"
        : receipt.action === "open" && receipt.state !== "open")
    )
      throw unavailable();
    return Object.freeze(snapshot);
  } catch (error) {
    return fail(error);
  }
}
export async function maintenanceSnapshot(
  db: D1Database,
): Promise<ReleaseMaintenanceSnapshot> {
  return currentSnapshot(db);
}
export async function withMaintenanceEpoch<T>(
  db: D1Database,
  work: () => Promise<T>,
): Promise<T> {
  if (!bindings.has(db)) return work();
  const inherited = epochs.getStore();
  if (inherited?.has(db)) {
    if (inherited.get(db)!.bound !== boundFor(db)) throw closed();
    return work();
  }
  const bound = boundFor(db);
  const snapshot = await currentSnapshot(db);
  if (boundFor(db) !== bound) throw closed();
  const next = new Map(inherited);
  next.set(db, { snapshot, bound });
  return epochs.run(next, work);
}
async function capturedSnapshot(
  db: D1Database,
): Promise<ReleaseMaintenanceSnapshot> {
  const captured = epochs.getStore()?.get(db);
  if (captured) {
    if (captured.bound !== boundFor(db)) throw closed();
    return captured.snapshot;
  }
  return currentSnapshot(db);
}
function snapshotCheck(
  snapshot: ReleaseMaintenanceSnapshot,
  state: "open" | "closed",
): ReleaseSqlCheck {
  return {
    sql: `SELECT CASE WHEN (SELECT COUNT(*) FROM release_maintenance)=1 AND EXISTS(
      SELECT 1 FROM release_maintenance m JOIN release_maintenance_operations o ON o.operation_id=m.operation_id
      WHERE m.singleton=1 AND m.state=? AND m.revision=? AND m.manifest_hash IS ? AND m.deployment_revision=?
      AND m.receipt_state='confirmed' AND m.receipt=o.receipt AND m.request_hash=o.request_hash
      AND m.revision=o.new_revision AND m.manifest_hash IS o.manifest_hash AND m.deployment_revision=o.deployment_revision
      AND json_extract(o.receipt,'$.version')=1 AND json_extract(o.receipt,'$.operationId')=o.operation_id
      AND json_extract(o.receipt,'$.action')=o.action AND json_extract(o.receipt,'$.expectedRevision') IS o.expected_revision
      AND json_extract(o.receipt,'$.newRevision')=m.revision AND json_extract(o.receipt,'$.requestHash')=m.request_hash
      AND json_extract(o.receipt,'$.state')=m.state AND json_extract(o.receipt,'$.manifestHash') IS m.manifest_hash
      AND json_extract(o.receipt,'$.deploymentRevision')=m.deployment_revision
      AND (o.action='initialize' OR (o.action='close' AND m.state='closed') OR (o.action='open' AND m.state='open')))
      THEN 1 ELSE 0 END`,
    bindings: [
      state,
      snapshot.revision,
      snapshot.manifestHash,
      snapshot.deploymentRevision,
    ],
  };
}
export async function maintenanceOpenChecks(
  db: D1Database,
): Promise<readonly ReleaseSqlCheck[]> {
  if (hasSiteMaintenance(db)) return siteMaintenanceOpenChecks(db);
  if (!bindings.has(db)) return [];
  const snapshot = await capturedSnapshot(db);
  if (snapshot.deploymentRevision !== boundFor(db).config.deploymentRevision)
    throw closed();
  return [snapshotCheck(snapshot, "open")];
}
export async function assertMaintenanceOpen(db: D1Database): Promise<void> {
  if (hasSiteMaintenance(db)) return assertSiteMaintenanceOpen(db);
  if (!bindings.has(db)) return;
  const captured = await capturedSnapshot(db);
  const current = await currentSnapshot(db);
  if (
    captured.state !== "open" ||
    current.state !== "open" ||
    releaseCanonicalJson(captured) !== releaseCanonicalJson(current) ||
    current.deploymentRevision !== boundFor(db).config.deploymentRevision
  )
    throw closed();
}
export async function maintenanceClosedChecks(
  db: D1Database,
  input: { revision: string; manifestHash: string; deploymentRevision: string },
): Promise<readonly ReleaseSqlCheck[]> {
  const expected = releaseSnapshotSchema.safeParse({
    state: "closed",
    ...input,
  });
  if (
    !expected.success ||
    !expected.data.manifestHash ||
    expected.data.deploymentRevision !== boundFor(db).config.deploymentRevision
  )
    throw new ReleaseMaintenanceError("FORBIDDEN", 403);
  const current = await currentSnapshot(db);
  if (releaseCanonicalJson(current) !== releaseCanonicalJson(expected.data))
    throw closed();
  return [snapshotCheck(expected.data, "closed")];
}
function checkpoint(b: Bound, check: ReleaseSqlCheck): D1PreparedStatement {
  return b
    .prepare(
      `SELECT CASE WHEN (${check.sql})=1 THEN 1 ELSE json('release-maintenance-checkpoint-rejected') END`,
    )
    .bind(...check.bindings);
}
const unwrap = (db: D1Database, statement: D1PreparedStatement) => {
  const record = statements.get(statement);
  if (!record || record.db !== db)
    throw new ReleaseMaintenanceError("FORBIDDEN", 403);
  return record;
};
export async function executeMaintenanceBatch<T = unknown>(
  db: D1Database,
  authority: ReleaseOfflineAuthority,
  input: readonly D1PreparedStatement[],
): Promise<D1Result<T>[]> {
  assertReleaseOfflineAuthority(db, authority);
  const b = boundFor(db);
  return b.batch<T>(input.map((statement) => unwrap(db, statement).statement));
}

export type ProductionOwnerMaintenanceCoordinates = {
  revision: string;
  manifestHash: string;
  deploymentRevision: string;
};
export type ProductionOwnerMaintenancePort = {
  checks(
    expected: ProductionOwnerMaintenanceCoordinates,
  ): Promise<readonly ReleaseSqlCheck[]>;
  batch<T = unknown>(
    expected: ProductionOwnerMaintenanceCoordinates,
    input: readonly D1PreparedStatement[],
  ): Promise<D1Result<T>[]>;
};
const ownerMaintenancePorts = new WeakMap<
  object,
  { db: D1Database; authority: ProductionAssemblyAuthority; bound: Bound }
>();
export function assertProductionOwnerMaintenancePort(
  db: D1Database,
  authority: ProductionAssemblyAuthority,
  port: ProductionOwnerMaintenancePort,
): void {
  productionAssemblyReview(authority, db);
  const saved = ownerMaintenancePorts.get(port);
  if (
    !saved ||
    saved.db !== db ||
    saved.authority !== authority ||
    saved.bound !== bindings.get(db) ||
    saved.bound.authority !== authority ||
    saved.bound.config.mode !== "reviewed-production"
  )
    throw new ReleaseMaintenanceError("FORBIDDEN", 403);
}
// An owner operation has its own reviewed action. This port only supplies the
// same-transaction closed fence; it never grants an operation or account role.
export function createProductionOwnerMaintenancePort(
  db: D1Database,
  authority: ProductionAssemblyAuthority,
): ProductionOwnerMaintenancePort {
  productionAssemblyReview(authority, db);
  const b = boundFor(db);
  if (b.authority !== authority || b.config.mode !== "reviewed-production")
    throw new ReleaseMaintenanceError("FORBIDDEN", 403);
  const checks = async (expected: ProductionOwnerMaintenanceCoordinates) => {
    assertProductionOwnerMaintenancePort(db, authority, port);
    const review = productionAssemblyReview(authority, db);
    if (
      expected.manifestHash !== review.manifestHash ||
      expected.deploymentRevision !== review.deploymentRevision
    )
      throw new ReleaseMaintenanceError("FORBIDDEN", 403);
    return maintenanceClosedChecks(db, { ...expected });
  };
  const port: ProductionOwnerMaintenancePort = Object.freeze({
    checks,
    async batch<T>(
      expected: ProductionOwnerMaintenanceCoordinates,
      input: readonly D1PreparedStatement[],
    ) {
      if (!Array.isArray(input) || !input.length || input.length > 100)
        throw new ReleaseMaintenanceError("INVALID_INPUT", 403);
      const captured = Object.freeze({ ...expected });
      const guards = (await checks(captured)).map((check) =>
        checkpoint(b, check),
      );
      const raw = input.map((statement) => unwrap(db, statement).statement);
      assertProductionOwnerMaintenancePort(db, authority, port);
      try {
        const result = await b.batch<T>([...guards, ...raw, ...guards]);
        assertProductionOwnerMaintenancePort(db, authority, port);
        await checks(captured);
        return result.slice(guards.length, result.length - guards.length);
      } catch (error) {
        if (error instanceof ReleaseMaintenanceError) throw error;
        throw unavailable();
      }
    },
  });
  ownerMaintenancePorts.set(port, { db, authority, bound: b });
  return port;
}
// Conservative lexical classification: quoted text/comments cannot inject a
// second statement. Unknown SQL, CTE mutations and writable PRAGMAs are guarded.
function readOnlySql(sql: string): boolean {
  let text = "",
    quote = "",
    line = false,
    block = false;
  for (let index = 0; index < sql.length; index++) {
    const char = sql[index],
      next = sql[index + 1];
    if (line) {
      if (char === "\n") {
        line = false;
        text += " ";
      }
      continue;
    }
    if (block) {
      if (char === "*" && next === "/") {
        block = false;
        index++;
        text += " ";
      }
      continue;
    }
    if (quote) {
      if (char === quote) {
        if (next === quote) index++;
        else quote = "";
      }
      continue;
    }
    if (char === "-" && next === "-") {
      line = true;
      index++;
      continue;
    }
    if (char === "/" && next === "*") {
      block = true;
      index++;
      continue;
    }
    if (["'", '"', "`"].includes(char)) {
      quote = char;
      text += " X ";
      continue;
    }
    if (char === "[") {
      quote = "]";
      text += " X ";
      continue;
    }
    text += char;
  }
  if (quote || block) return false;
  text = text.trim().replace(/;\s*$/, "").trim();
  if (
    text.includes(";") ||
    /\b(?:INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER|ATTACH|DETACH|VACUUM|REINDEX|LOAD_EXTENSION|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\b/i.test(
      text,
    )
  )
    return false;
  if (/^PRAGMA\b/i.test(text))
    return /^PRAGMA\s+(?:table_info\s*\(\s*(?:[A-Za-z_][A-Za-z0-9_]*|X)\s*\)|foreign_key_check(?:\s*\(\s*(?:[A-Za-z_][A-Za-z0-9_]*|X)\s*\))?)$/i.test(
      text,
    );
  return /^(?:SELECT|WITH|EXPLAIN(?:\s+QUERY\s+PLAN)?\s+(?:SELECT|WITH))\b/i.test(
    text,
  );
}
async function ordinaryBatch<T>(
  db: D1Database,
  wrapped: readonly D1PreparedStatement[],
): Promise<D1Result<T>[]> {
  const b = boundFor(db);
  const records = wrapped.map((statement) => unwrap(db, statement));
  if (records.every((record) => readOnlySql(record.sql)))
    return b.batch<T>(records.map((record) => record.statement));
  return withMaintenanceEpoch(db, async () => {
    const checks = await maintenanceOpenChecks(db);
    const guard = checks.map((check) => checkpoint(b, check));
    try {
      if (boundFor(db) !== b) throw closed();
      const result = await b.batch<T>([
        ...guard,
        ...records.map((record) => record.statement),
        ...guard,
      ]);
      if (boundFor(db) !== b) throw closed();
      return result.slice(guard.length, result.length - guard.length);
    } catch (error) {
      if (error instanceof ReleaseMaintenanceError) throw error;
      throw closed();
    }
  });
}
function wrapStatement(
  db: D1Database,
  base: D1PreparedStatement,
  sql: string,
  values: readonly unknown[] = [],
): D1PreparedStatement {
  const wrapped = {
    bind(...values: unknown[]) {
      return wrapStatement(db, base.bind(...values), sql, values);
    },
    async run<T>() {
      return (await ordinaryBatch<T>(db, [wrapped as D1PreparedStatement]))[0];
    },
    async all<T>() {
      if (readOnlySql(sql)) return base.all<T>();
      return (await ordinaryBatch<T>(db, [wrapped as D1PreparedStatement]))[0];
    },
    async first<T>(column?: string) {
      if (readOnlySql(sql))
        return column === undefined ? base.first<T>() : base.first<T>(column);
      const result = (
        await ordinaryBatch<Record<string, unknown>>(db, [
          wrapped as D1PreparedStatement,
        ])
      )[0];
      const row = result.results[0] ?? null;
      return (column ? (row?.[column] ?? null) : row) as T | null;
    },
    async raw<T>(options?: { columnNames?: boolean }) {
      if (readOnlySql(sql))
        return options?.columnNames
          ? base.raw<T>({ columnNames: true })
          : base.raw<T>();
      if (options?.columnNames) throw unavailable();
      const result = (
        await ordinaryBatch<Record<string, unknown>>(db, [
          wrapped as D1PreparedStatement,
        ])
      )[0];
      return result.results.map((row) => Object.values(row)) as T[];
    },
  } as D1PreparedStatement;
  statements.set(wrapped, {
    db,
    statement: base,
    sql,
    bindings: Object.freeze([...values]),
  });
  return wrapped;
}
export function bindReleaseMaintenance(
  db: D1Database,
  config: ReleaseMaintenanceBinding,
): void {
  const parsed = releaseBindingSchema.safeParse(config);
  if (!parsed.success) throw new ReleaseMaintenanceError("INVALID_INPUT", 403);
  const normalized = {
    ...parsed.data,
    syntheticAccountIds: Object.freeze(
      [...parsed.data.syntheticAccountIds].sort(),
    ),
  };
  installMaintenanceBinding(db, normalized);
}

// An opaque, independently reviewed authority is required. No synthetic
// account is enrolled and the development-only mutation authority stays closed.
export function bindProductionReleaseMaintenance(
  db: D1Database,
  authority: ProductionAssemblyAuthority,
): void {
  const review = productionAssemblyReview(authority, db);
  installMaintenanceBinding(
    db,
    {
      mode: "reviewed-production",
      syntheticAccountIds: Object.freeze([]),
      deploymentRevision: review.deploymentRevision,
    },
    authority,
  );
}

// An unpublished assembly must not leave its fence on the legacy DB handle.
// Restore only this failed installation; a later binding is never removed.
export async function withProductionReleaseMaintenance<T>(
  db: D1Database,
  authority: ProductionAssemblyAuthority,
  construct: () => Promise<T>,
): Promise<T> {
  const previous = bindings.get(db);
  const descriptors = ["prepare", "batch", "exec", "withSession"].map(
    (key) => [key, Object.getOwnPropertyDescriptor(db, key)] as const,
  );
  bindProductionReleaseMaintenance(db, authority);
  const installed = bindings.get(db);
  try {
    return await construct();
  } catch (error) {
    if (installed && installed !== previous) {
      const failure: FailedProductionBinding = { previous, descriptors };
      failedProductionBindings.set(installed, failure);
      if (bindings.get(db) === installed) {
        let restore = failure;
        while (
          restore.previous &&
          failedProductionBindings.has(restore.previous)
        )
          restore = failedProductionBindings.get(restore.previous)!;
        if (restore.previous) bindings.set(db, restore.previous);
        else {
          bindings.delete(db);
          for (const [key, descriptor] of restore.descriptors) {
            if (descriptor) Object.defineProperty(db, key, descriptor);
            else Reflect.deleteProperty(db, key);
          }
        }
      }
    }
    throw error;
  }
}

export function hasProductionReleaseMaintenance(
  db: D1Database,
  authority: ProductionAssemblyAuthority,
): boolean {
  productionAssemblyReview(authority, db);
  const bound = bindings.get(db);
  return (
    bound?.config.mode === "reviewed-production" &&
    bound.authority === authority
  );
}

function installMaintenanceBinding(
  db: D1Database,
  normalized: Bound["config"],
  authority?: ProductionAssemblyAuthority,
): void {
  const existing = bindings.get(db);
  if (
    existing &&
    releaseCanonicalJson(existing.config) ===
      releaseCanonicalJson(normalized) &&
    existing.authority === authority
  )
    return;
  const b: Bound = {
    config: Object.freeze(normalized),
    authority,
    prepare: existing?.prepare ?? db.prepare.bind(db),
    batch: existing?.batch ?? db.batch.bind(db),
    exec:
      existing?.exec ??
      (typeof db.exec === "function"
        ? db.exec.bind(db)
        : async () => {
            throw unavailable();
          }),
  };
  if (!existing) {
    const original = ["prepare", "batch", "exec", "withSession"].map(
      (key) => [key, Object.getOwnPropertyDescriptor(db, key)] as const,
    );
    try {
      Object.defineProperties(db, {
        prepare: {
          configurable: true,
          writable: true,
          value: (sql: string) => wrapStatement(db, b.prepare(sql), sql),
        },
        batch: {
          configurable: true,
          writable: true,
          value: <T>(input: D1PreparedStatement[]) =>
            ordinaryBatch<T>(db, input),
        },
        exec: {
          configurable: true,
          writable: true,
          value: async (sql: string) => {
            if (!readOnlySql(sql)) throw unavailable();
            return b.exec(sql);
          },
        },
        withSession: {
          configurable: true,
          writable: true,
          value: () => {
            throw unavailable();
          },
        },
      });
    } catch {
      for (const [key, descriptor] of original) {
        if (descriptor) Object.defineProperty(db, key, descriptor);
        else Reflect.deleteProperty(db, key);
      }
      throw unavailable();
    }
  }
  bindings.set(db, b);
}
// These are metadata assertions only: no credential, token, body or private row
// is selected until this exact isolated database has passed the allowlist gate.
function identityScopeCheck(b: Bound): ReleaseSqlCheck {
  const allowed = JSON.stringify(b.config.syntheticAccountIds);
  return {
    sql: `SELECT CASE WHEN
      NOT EXISTS(SELECT 1 FROM auth_users WHERE id NOT IN (SELECT value FROM json_each(?)))
      AND NOT EXISTS(SELECT 1 FROM auth_users WHERE role!='user' OR username!=lower(username) COLLATE BINARY
        OR length(username) NOT BETWEEN 5 AND 15 OR username GLOB '*[^A-Za-z0-9_]*')
      AND NOT EXISTS(SELECT 1 FROM account_profiles p LEFT JOIN auth_users u ON u.id=p.user_id
        WHERE u.id IS NULL OR length(p.display_username) NOT BETWEEN 5 AND 15
        OR p.display_username GLOB '*[^A-Za-z0-9_]*' OR lower(p.display_username)!=u.username COLLATE BINARY)
      AND NOT EXISTS(SELECT 1 FROM account_grant_state WHERE user_id NOT IN (SELECT id FROM auth_users))
      AND NOT EXISTS(SELECT 1 FROM account_capability_grants WHERE user_id NOT IN (SELECT id FROM auth_users))
      AND NOT EXISTS(SELECT 1 FROM account_lifecycle WHERE user_id NOT IN (SELECT id FROM auth_users))
      AND NOT EXISTS(SELECT 1 FROM account_legacy_owner_map WHERE account_id NOT IN (SELECT id FROM auth_users))
      AND NOT EXISTS(SELECT 1 FROM auth_sessions WHERE user_id IS NOT NULL AND user_id NOT IN (SELECT id FROM auth_users))
      AND (SELECT COUNT(*) FROM platform_owner)+(SELECT COUNT(*) FROM platform_legacy_owner)<=1
      AND NOT EXISTS(SELECT 1 FROM platform_owner WHERE singleton!=1 OR user_id NOT IN (SELECT id FROM auth_users))
      AND NOT EXISTS(SELECT 1 FROM platform_legacy_owner p WHERE p.singleton!=1 OR p.subject!='legacy:admin'
        OR p.alias_enabled!=1 OR p.former_account_id=p.destiny_account_id
        OR p.former_account_id NOT IN (SELECT id FROM auth_users) OR p.destiny_account_id NOT IN (SELECT id FROM auth_users)
        OR NOT EXISTS(SELECT 1 FROM auth_users WHERE id=p.former_account_id AND username='provestx' COLLATE BINARY AND role='user')
        OR NOT EXISTS(SELECT 1 FROM account_profiles WHERE user_id=p.former_account_id AND display_username='Provestx' COLLATE BINARY)
        OR NOT EXISTS(SELECT 1 FROM auth_users WHERE id=p.destiny_account_id AND username='destinyrr' COLLATE BINARY AND role='user')
        OR EXISTS(SELECT 1 FROM account_profiles WHERE user_id=p.destiny_account_id AND lower(display_username)!='destinyrr' COLLATE BINARY)
        OR EXISTS(SELECT 1 FROM auth_users WHERE username='provest' COLLATE NOCASE)
        OR EXISTS(SELECT 1 FROM legacy_owner_operations WHERE route='owner_rollback_revoke' AND binding_revision=p.revision))
      AND NOT EXISTS(SELECT 1 FROM pragma_foreign_key_check)
      THEN 1 ELSE 0 END`,
    bindings: [allowed],
  };
}
async function assertIdentityScope(db: D1Database): Promise<void> {
  const b = boundFor(db),
    check = identityScopeCheck(b);
  try {
    const row = await b
      .prepare(check.sql)
      .bind(...check.bindings)
      .first<Record<string, unknown>>();
    if (!row || Object.values(row)[0] !== 1)
      throw new ReleaseMaintenanceError("FORBIDDEN", 403);
  } catch (error) {
    fail(error);
  }
}
function maintenanceMutation(
  b: Bound,
  input: ReleaseInitializeInput | ReleaseTransitionInput,
  receipt: ReleaseMaintenanceReceipt,
  before: ReleaseMaintenanceSnapshot | null,
  now: number,
): D1PreparedStatement[] {
  const {
    action,
    expectedRevision: expected,
    state,
    requestHash: hash,
  } = receipt;
  const serialized = releaseCanonicalJson(receipt),
    time = new Date(now).toISOString();
  const gate =
    "EXISTS(SELECT 1 FROM release_maintenance_operations WHERE operation_id=? AND action=? AND request_hash=? AND expected_revision IS ? AND new_revision=? AND manifest_hash IS ? AND deployment_revision=? AND receipt=? AND created_at=?)";
  const values = [
    input.operationId,
    action,
    hash,
    expected,
    input.revision,
    input.manifestHash,
    b.config.deploymentRevision,
    serialized,
    time,
  ];
  const ready = before
    ? "EXISTS(SELECT 1 FROM release_maintenance WHERE singleton=1 AND revision=? AND state=? AND manifest_hash IS ? AND deployment_revision=? AND receipt_state='confirmed')"
    : "NOT EXISTS(SELECT 1 FROM release_maintenance)";
  const old = before
    ? [
        before.revision,
        before.state,
        before.manifestHash,
        before.deploymentRevision,
      ]
    : [];
  return [
    b
      .prepare(
        `INSERT INTO release_maintenance_operations(operation_id,action,request_hash,expected_revision,new_revision,manifest_hash,deployment_revision,receipt,created_at) SELECT ?,?,?,?,?,?,?,?,? WHERE ${ready} AND NOT EXISTS(SELECT 1 FROM release_maintenance_operations WHERE new_revision=?)`,
      )
      .bind(...values, ...old, input.revision),
    action === "initialize"
      ? b
          .prepare(
            `INSERT INTO release_maintenance(singleton,state,revision,manifest_hash,deployment_revision,receipt_state,operation_id,request_hash,receipt) SELECT 1,?,?,?,?,'confirmed',?,?,? WHERE ${gate}`,
          )
          .bind(
            state,
            input.revision,
            input.manifestHash,
            b.config.deploymentRevision,
            input.operationId,
            hash,
            serialized,
            ...values,
          )
      : b
          .prepare(
            `UPDATE release_maintenance SET state=?,revision=?,manifest_hash=?,deployment_revision=?,receipt_state='confirmed',operation_id=?,request_hash=?,receipt=? WHERE singleton=1 AND ${ready} AND ${gate}`,
          )
          .bind(
            state,
            input.revision,
            input.manifestHash,
            b.config.deploymentRevision,
            input.operationId,
            hash,
            serialized,
            ...old,
            ...values,
          ),
    b
      .prepare(
        `SELECT CASE WHEN NOT(${gate}) OR EXISTS(SELECT 1 FROM release_maintenance WHERE singleton=1 AND state=? AND revision=? AND manifest_hash IS ? AND deployment_revision=? AND receipt_state='confirmed' AND operation_id=? AND request_hash=? AND receipt=?) THEN 1 ELSE json('release-maintenance-cas-incomplete') END`,
      )
      .bind(
        ...values,
        state,
        input.revision,
        input.manifestHash,
        b.config.deploymentRevision,
        input.operationId,
        hash,
        serialized,
      ),
  ];
}

export function createReleaseMaintenanceController(db: D1Database) {
  if (boundFor(db).config.mode !== "isolated-development")
    throw new ReleaseMaintenanceError("FORBIDDEN", 403);
  return maintenanceController(db);
}
export type ProductionTransitionHooks = {
  authority: ProductionAssemblyAuthority;
  now?: () => number;
  before(
    action: "initialize" | "close" | "open",
    input: ReleaseInitializeInput | ReleaseTransitionInput,
  ): Promise<{ hash: string; checks: readonly ReleaseSqlCheck[] }>;
  revalidate(): Promise<void>;
};
// The caller must provide an independently reviewed, action-bound policy. The
// development authority is private and never returned to production callers.
export function createServerProductionAdmissionController(
  db: D1Database,
  hooks: ProductionTransitionHooks,
) {
  if (!hasProductionReleaseMaintenance(db, hooks.authority))
    throw unavailable();
  const controller = maintenanceController(db, hooks);
  const authority = controller.authorize();
  return Object.freeze({
    initialize: (input: ReleaseInitializeInput) =>
      controller.initialize(authority, input),
    close: (input: ReleaseTransitionInput) =>
      controller.close(authority, input),
    open: (input: ReleaseTransitionInput) => controller.open(authority, input),
  });
}
async function prepareMaintenanceInput(
  b: Bound,
  production: ProductionTransitionHooks | undefined,
  action: "initialize" | "close" | "open",
  raw: ReleaseInitializeInput | ReleaseTransitionInput,
) {
  const parsed =
    action === "initialize"
      ? releaseInitializeSchema.safeParse(raw)
      : releaseTransitionSchema.safeParse(raw);
  if (!parsed.success) throw new ReleaseMaintenanceError("INVALID_INPUT", 403);
  const input = parsed.data;
  const expected = "expectedRevision" in input ? input.expectedRevision : null;
  const state =
    action === "initialize"
      ? (input as ReleaseInitializeInput).state
      : action === "close"
        ? "closed"
        : "open";
  if (production && action === "initialize" && state !== "closed")
    throw unavailable();
  const approved = production ? await production.before(action, input) : null;
  const hash = await releaseDigest(
    releaseCanonicalJson({
      action,
      input,
      deploymentRevision: b.config.deploymentRevision,
      accountIds: b.config.syntheticAccountIds,
      ...(approved ? { productionApproval: approved.hash } : {}),
    }),
  );
  return { b, input, expected, state, approved, hash };
}
// Offline migration preparation grants no executor and rejects an installed binding.
export async function prepareProductionMaintenanceInitialization(
  db: D1Database,
  production: ProductionTransitionHooks,
  raw: ReleaseInitializeInput,
) {
  const review = productionAssemblyReview(production.authority, db);
  const prepare = db.prepare,
    batch = db.batch;
  const revalidate = async () => {
    productionAssemblyReview(production.authority, db);
    if (
      hasReleaseMaintenance(db) ||
      db.prepare !== prepare ||
      db.batch !== batch
    )
      throw unavailable();
    await production.revalidate();
  };
  await revalidate();
  const b: Bound = {
    config: {
      mode: "reviewed-production",
      syntheticAccountIds: [],
      deploymentRevision: review.deploymentRevision,
    },
    prepare: prepare.bind(db),
    batch: batch.bind(db),
    exec: async () => {
      throw unavailable();
    },
  };
  const { input, state, approved, hash } = await prepareMaintenanceInput(
    b,
    production,
    "initialize",
    raw,
  );
  const snapshot = releaseSnapshotSchema.parse({
    state,
    revision: input.revision,
    manifestHash: input.manifestHash,
    deploymentRevision: b.config.deploymentRevision,
  });
  const receipt: ReleaseMaintenanceReceipt = {
    version: 1,
    operationId: input.operationId,
    action: "initialize",
    expectedRevision: null,
    newRevision: input.revision,
    state,
    manifestHash: input.manifestHash,
    deploymentRevision: b.config.deploymentRevision,
    requestHash: hash,
  };
  await revalidate();
  return Object.freeze({
    database: db,
    input: Object.freeze(input),
    snapshot: Object.freeze(snapshot),
    receipt: Object.freeze(receipt),
    revalidate,
    statements: Object.freeze([
      ...approved!.checks.map((check) => checkpoint(b, check)),
      ...maintenanceMutation(
        b,
        input,
        receipt,
        null,
        production.now?.() ?? Date.now(),
      ),
      ...approved!.checks.map((check) => checkpoint(b, check)),
    ]),
    check: Object.freeze({
      ...snapshotCheck(snapshot, "closed"),
      bindings: Object.freeze([...snapshotCheck(snapshot, "closed").bindings]),
    }),
    read: async () => {
      await revalidate();
      const saved = await currentSnapshot(db, b);
      await revalidate();
      return saved;
    },
  });
}
function maintenanceController(
  db: D1Database,
  production?: ProductionTransitionHooks,
) {
  boundFor(db);
  const authorize = (): ReleaseOfflineAuthority => {
    if (boundFor(db).config.mode !== "isolated-development" && !production)
      throw new ReleaseMaintenanceError("FORBIDDEN", 403);
    const token = Object.freeze({}) as ReleaseOfflineAuthority;
    authorities.set(token, { db, bound: boundFor(db) });
    return token;
  };
  const transition = async (
    authority: ReleaseOfflineAuthority,
    action: "initialize" | "close" | "open",
    raw: ReleaseInitializeInput | ReleaseTransitionInput,
  ): Promise<ReleaseMaintenanceReceipt> => {
    assertReleaseOfflineAuthority(db, authority);
    const { b, input, expected, state, approved, hash } =
      await prepareMaintenanceInput(boundFor(db), production, action, raw);
    const read = () =>
      b
        .prepare(
          "SELECT request_hash,receipt FROM release_maintenance_operations WHERE operation_id=?",
        )
        .bind(input.operationId)
        .first<{ request_hash: string; receipt: string }>();
    const decode = (stored: { request_hash: string; receipt: string }) => {
      if (stored.request_hash !== hash)
        throw new ReleaseMaintenanceError("IDEMPOTENCY_CONFLICT", 409);
      const receipt = releaseReceiptSchema.parse(JSON.parse(stored.receipt));
      if (
        receipt.requestHash !== hash ||
        receipt.operationId !== input.operationId ||
        receipt.action !== action ||
        receipt.expectedRevision !== expected ||
        receipt.newRevision !== input.revision ||
        receipt.state !== state ||
        receipt.manifestHash !== input.manifestHash ||
        receipt.deploymentRevision !== b.config.deploymentRevision
      )
        throw unavailable();
      return receipt;
    };
    try {
      const replay = await read();
      if (replay) {
        await production?.revalidate();
        return decode(replay);
      }
      const before = action === "initialize" ? null : await currentSnapshot(db);
      if (
        before &&
        (before.revision !== expected || before.revision === input.revision)
      )
        throw new ReleaseMaintenanceError("REVISION_CONFLICT", 409);
      if (state === "open" && !production) await assertIdentityScope(db);
      const receipt: ReleaseMaintenanceReceipt = {
        version: 1,
        operationId: input.operationId,
        action,
        expectedRevision: expected,
        newRevision: input.revision,
        state,
        manifestHash: input.manifestHash,
        deploymentRevision: b.config.deploymentRevision,
        requestHash: hash,
      };
      const rows = [
        ...(approved
          ? approved.checks.map((check) => checkpoint(b, check))
          : state === "open"
            ? [checkpoint(b, identityScopeCheck(b))]
            : []),
        ...(before ? [checkpoint(b, snapshotCheck(before, before.state))] : []),
        ...maintenanceMutation(
          b,
          input,
          receipt,
          before,
          production?.now?.() ?? Date.now(),
        ),
        ...(approved
          ? approved.checks.map((check) => checkpoint(b, check))
          : state === "open"
            ? [checkpoint(b, identityScopeCheck(b))]
            : []),
      ];
      try {
        await production?.revalidate();
        await b.batch(rows);
      } catch (error) {
        const resolved = await read();
        if (resolved) {
          await production?.revalidate();
          return decode(resolved);
        }
        return fail(error);
      }
      const saved = await read();
      if (!saved) throw new ReleaseMaintenanceError("REVISION_CONFLICT", 409);
      await production?.revalidate();
      return decode(saved);
    } catch (error) {
      return fail(error);
    }
  };
  return {
    authorize,
    initialize: (
      authority: ReleaseOfflineAuthority,
      input: ReleaseInitializeInput,
    ) => transition(authority, "initialize", input),
    close: (
      authority: ReleaseOfflineAuthority,
      input: ReleaseTransitionInput,
    ) => transition(authority, "close", input),
    open: (authority: ReleaseOfflineAuthority, input: ReleaseTransitionInput) =>
      transition(authority, "open", input),
    inspect: (authority: ReleaseOfflineAuthority) => {
      assertReleaseOfflineAuthority(db, authority);
      return maintenanceSnapshot(db);
    },
    preflight: (
      authority: ReleaseOfflineAuthority,
      provider: ReleaseBackupProvider,
      requirements: ReleaseBackupRequirements,
    ) => createReleaseBackupPreflight(db, authority, provider, requirements),
    dryRun: async (
      authority: ReleaseOfflineAuthority,
      provider: ReleaseBackupProvider,
    ) => {
      await validateProvider(db, authority, provider, true);
      return releaseBackupProviderSummary(provider);
    },
  };
}

const schemaQuery = `SELECT type,name,tbl_name AS tableName,sql FROM sqlite_master
  WHERE name NOT LIKE 'sqlite_%' AND name NOT IN ('_cf_METADATA','_cf_KV') AND sql IS NOT NULL
  ORDER BY type,name`;
const controlTables = new Set([
  "release_maintenance",
  "release_maintenance_operations",
  "release_backup_evidence",
]);
const MAX_BACKUP_BYTES = 8 * 1024 * 1024;
const quoteIdentifier = (name: string) => {
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name)) throw unavailable();
  return `"${name}"`;
};
function sortedRows(
  rows: Record<string, unknown>[],
): Record<string, string | number | null>[] {
  return rows
    .map((row) => {
      for (const value of Object.values(row)) {
        if (
          value !== null &&
          typeof value !== "string" &&
          (typeof value !== "number" || !Number.isFinite(value))
        )
          throw unavailable();
        if (
          typeof value === "number" &&
          Number.isInteger(value) &&
          !Number.isSafeInteger(value)
        )
          throw unavailable();
      }
      return row as Record<string, string | number | null>;
    })
    .sort((a, b) =>
      releaseCanonicalJson(a).localeCompare(releaseCanonicalJson(b), "en"),
    );
}
async function readSchema(
  prepare: D1Database["prepare"],
): Promise<ReleaseBackupArtifact["schema"]> {
  const rows = (await prepare(schemaQuery).all()).results;
  return releaseBackupArtifactSchema.shape.schema.parse(rows);
}
function schemaCheck(schema: ReleaseBackupArtifact["schema"]): ReleaseSqlCheck {
  const payload = JSON.stringify(
    schema.map((row) => ({
      type: row.type,
      name: row.name,
      tableName: row.tableName,
      sql: row.sql,
    })),
  );
  return {
    sql: `SELECT CASE WHEN (SELECT json_group_array(json_object('type',type,'name',name,'tableName',tbl_name,'sql',sql))
      FROM (SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'
      AND name NOT IN ('_cf_METADATA','_cf_KV') AND sql IS NOT NULL ORDER BY type,name)) IS ? THEN 1 ELSE 0 END`,
    bindings: [payload],
  };
}
async function readTables(
  prepare: D1Database["prepare"],
  batch: D1Database["batch"],
  schema: ReleaseBackupArtifact["schema"],
  prefix: readonly D1PreparedStatement[] = [],
): Promise<ReleaseBackupArtifact["tables"]> {
  const names = schema
    .filter((row) => row.type === "table")
    .map((row) => row.name)
    .sort();
  const columns = await Promise.all(
    names.map(async (name) => {
      const result = await prepare(
        `PRAGMA table_info(${quoteIdentifier(name)})`,
      ).all<{ name: string }>();
      return result.results.map((row) => row.name);
    }),
  );
  const results = await batch<Record<string, unknown>>([
    ...prefix,
    ...names.map((name) => prepare(`SELECT * FROM ${quoteIdentifier(name)}`)),
    checkpoint({ prepare } as Bound, schemaCheck(schema)),
  ]);
  return names.map((name, index) => ({
    name,
    columns: columns[index],
    rows: sortedRows(results[prefix.length + index].results),
  }));
}
const tableDigest = (table: ReleaseBackupArtifact["tables"][number]) =>
  releaseDigest(
    releaseCanonicalJson({
      columns: table.columns,
      rows: sortedRows(table.rows),
    }),
  );
function validateCoverage(artifact: ReleaseBackupArtifact): void {
  const expected = artifact.schema
    .filter((row) => row.type === "table")
    .map((row) => row.name)
    .sort();
  const actual = artifact.tables.map((table) => table.name).sort();
  if (
    new Set(artifact.schema.map((row) => row.name)).size !==
      artifact.schema.length ||
    new Set(actual).size !== actual.length ||
    releaseCanonicalJson(expected) !== releaseCanonicalJson(actual)
  )
    throw new ReleaseMaintenanceError("BACKUP_INCOMPLETE");
  for (const table of artifact.tables) {
    if (
      !table.columns.length ||
      new Set(table.columns).size !== table.columns.length ||
      table.rows.some(
        (row) =>
          releaseCanonicalJson(Object.keys(row).sort()) !==
          releaseCanonicalJson([...table.columns].sort()),
      )
    )
      throw new ReleaseMaintenanceError("BACKUP_INCOMPLETE");
    sortedRows(table.rows);
  }
}
function artifactMetadata(artifact: ReleaseBackupArtifact) {
  const table = (name: string) => {
    const found = artifact.tables.find((item) => item.name === name);
    if (!found) throw new ReleaseMaintenanceError("BACKUP_INCOMPLETE");
    return found.rows;
  };
  const pick = (name: string, fields: readonly string[]) =>
    table(name)
      .map((row) =>
        Object.fromEntries(fields.map((field) => [field, row[field]])),
      )
      .sort((a, b) =>
        releaseCanonicalJson(a).localeCompare(releaseCanonicalJson(b), "en"),
      );
  const sessions = new Map<
    string,
    {
      userId: string | number | null;
      role: string | number | null;
      count: number;
    }
  >();
  for (const row of table("auth_sessions")) {
    const key = releaseCanonicalJson([row.user_id, row.role]);
    const entry = sessions.get(key) ?? {
      userId: row.user_id,
      role: row.role,
      count: 0,
    };
    entry.count++;
    sessions.set(key, entry);
  }
  return {
    users: pick("auth_users", ["id", "username", "role"]),
    profiles: pick("account_profiles", ["user_id", "display_username"]),
    nativeOwner: pick("platform_owner", ["singleton", "user_id", "revision"]),
    legacyOwner: pick("platform_legacy_owner", [
      "singleton",
      "subject",
      "revision",
      "alias_enabled",
      "former_account_id",
      "destiny_account_id",
      "evidence_ref",
    ]),
    grantStates: pick("account_grant_state", ["user_id", "revision"]),
    grants: pick("account_capability_grants", [
      "user_id",
      "capability",
      "revision",
      "revoked_at",
    ]),
    lifecycle: pick("account_lifecycle", [
      "user_id",
      "state",
      "revision",
      "updated_at",
    ]),
    sessionCounts: [...sessions.values()].sort((a, b) =>
      releaseCanonicalJson(a).localeCompare(releaseCanonicalJson(b), "en"),
    ),
  };
}
function parseBytes(bytes: Uint8Array): ReleaseBackupArtifact {
  if (
    !(bytes instanceof Uint8Array) ||
    !bytes.byteLength ||
    bytes.byteLength > MAX_BACKUP_BYTES
  )
    throw new ReleaseMaintenanceError("BACKUP_INCOMPLETE");
  try {
    return releaseBackupArtifactSchema.parse(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
    );
  } catch {
    throw new ReleaseMaintenanceError("BACKUP_INCOMPLETE");
  }
}
export async function captureSyntheticReleaseBackup(
  db: D1Database,
  authority: ReleaseOfflineAuthority,
  sourceRef: string,
): Promise<Uint8Array> {
  assertReleaseOfflineAuthority(db, authority);
  if (!releaseSourceRef.safeParse(sourceRef).success)
    throw new ReleaseMaintenanceError("INVALID_INPUT", 403);
  try {
    await assertIdentityScope(db);
    const b = boundFor(db),
      schema = await readSchema(b.prepare);
    const tables = await readTables(b.prepare, b.batch, schema, [
      checkpoint(b, identityScopeCheck(b)),
    ]);
    const artifact = releaseBackupArtifactSchema.parse({
      format: "unnc-synthetic-db-backup-v1",
      scope: "synthetic_full",
      sourceRef,
      schema,
      tables,
    });
    validateCoverage(artifact);
    const bytes = new TextEncoder().encode(releaseCanonicalJson(artifact));
    if (bytes.byteLength > MAX_BACKUP_BYTES)
      throw new ReleaseMaintenanceError("BACKUP_INCOMPLETE");
    return bytes;
  } catch (error) {
    return fail(error);
  }
}
export type ReleaseBackupProviderOptions = {
  providerId: string;
  sourceRef: string;
  expectedBackupDigest: string;
  readBytes: () => Promise<Uint8Array>;
  restore: (
    bytes: Uint8Array,
  ) => Promise<{ db: D1Database; dispose: () => Promise<void> }>;
};
type Provider = {
  db: D1Database;
  bound: Bound;
  options: ReleaseBackupProviderOptions;
  artifact: ReleaseBackupArtifact;
  summary: ReleaseBackupSummary;
  restored: { db: D1Database; dispose: () => Promise<void> };
};
const providers = new WeakMap<object, Provider>();
const preflights = new WeakMap<
  object,
  { db: D1Database; bound: Bound; provider: ReleaseBackupProvider }
>();
export function assertReleaseBackupPreflight(
  db: D1Database,
  port: ReleaseBackupPreflight,
): void {
  const proof = port && typeof port === "object" ? preflights.get(port) : null;
  if (
    !proof ||
    proof.db !== db ||
    proof.bound !== bindings.get(db) ||
    !providers.has(proof.provider)
  )
    throw new ReleaseMaintenanceError("FORBIDDEN", 403);
}
function providerFor(
  db: D1Database,
  authority: ReleaseOfflineAuthority,
  token: ReleaseBackupProvider,
): Provider {
  assertReleaseOfflineAuthority(db, authority);
  const provider =
    token && typeof token === "object" ? providers.get(token) : null;
  if (!provider || provider.db !== db || provider.bound !== boundFor(db))
    throw new ReleaseMaintenanceError("FORBIDDEN", 403);
  return provider;
}
async function compareTables(
  expected: ReleaseBackupArtifact["tables"],
  actual: ReleaseBackupArtifact["tables"],
  excludeControls: boolean,
): Promise<void> {
  if (
    releaseCanonicalJson(expected.map((table) => table.name).sort()) !==
    releaseCanonicalJson(actual.map((table) => table.name).sort())
  )
    throw new ReleaseMaintenanceError("BACKUP_INCOMPLETE");
  for (const table of expected) {
    if (excludeControls && controlTables.has(table.name)) continue;
    const other = actual.find((row) => row.name === table.name)!;
    if ((await tableDigest(table)) !== (await tableDigest(other)))
      throw new ReleaseMaintenanceError("BACKUP_INCOMPLETE");
  }
}
async function verifyRestored(provider: Provider): Promise<void> {
  const db = provider.restored.db;
  if (
    !db ||
    db === provider.db ||
    typeof db.prepare !== "function" ||
    typeof db.batch !== "function"
  )
    throw new ReleaseMaintenanceError("BACKUP_INCOMPLETE");
  const prepare = db.prepare.bind(db),
    batch = db.batch.bind(db);
  const schema = await readSchema(prepare);
  if (
    releaseCanonicalJson(schema) !==
    releaseCanonicalJson(provider.artifact.schema)
  )
    throw new ReleaseMaintenanceError("BACKUP_INCOMPLETE");
  const rows = await readTables(prepare, batch, schema);
  await compareTables(provider.artifact.tables, rows, false);
  const fk = await prepare("PRAGMA foreign_key_check").all();
  if (fk.results.length) throw new ReleaseMaintenanceError("BACKUP_INCOMPLETE");
}
async function validateProvider(
  db: D1Database,
  authority: ReleaseOfflineAuthority,
  token: ReleaseBackupProvider,
  sourceFreshness: boolean,
): Promise<Provider> {
  const provider = providerFor(db, authority, token);
  if (provider.summary.scope !== "synthetic_full")
    throw new ReleaseMaintenanceError("BACKUP_INCOMPLETE");
  const bytes = await provider.options.readBytes();
  if (
    (await releaseDigest(bytes)) !== provider.summary.backupDigest ||
    releaseCanonicalJson(parseBytes(bytes)) !==
      releaseCanonicalJson(provider.artifact)
  )
    throw new ReleaseMaintenanceError("BACKUP_INCOMPLETE");
  const schema = await readSchema(provider.bound.prepare);
  if (
    (await releaseDigest(releaseCanonicalJson(schema))) !==
    provider.summary.schemaHash
  )
    throw new ReleaseMaintenanceError("BACKUP_INCOMPLETE");
  await verifyRestored(provider);
  if (sourceFreshness) {
    await assertIdentityScope(db);
    const tables = await readTables(
      provider.bound.prepare,
      provider.bound.batch,
      schema,
      [checkpoint(provider.bound, identityScopeCheck(provider.bound))],
    );
    await compareTables(provider.artifact.tables, tables, true);
    if (
      (await releaseDigest(
        releaseCanonicalJson(
          artifactMetadata({ ...provider.artifact, tables }),
        ),
      )) !== provider.summary.metadataHash
    )
      throw new ReleaseMaintenanceError("BACKUP_INCOMPLETE");
  }
  return provider;
}
export async function prepareReleaseBackupProvider(
  db: D1Database,
  authority: ReleaseOfflineAuthority,
  options: ReleaseBackupProviderOptions,
): Promise<ReleaseBackupProvider> {
  assertReleaseOfflineAuthority(db, authority);
  if (
    !releaseSymbol.safeParse(options.providerId).success ||
    !releaseSourceRef.safeParse(options.sourceRef).success ||
    !/^[a-f0-9]{64}$/.test(options.expectedBackupDigest) ||
    typeof options.readBytes !== "function" ||
    typeof options.restore !== "function"
  )
    throw new ReleaseMaintenanceError("INVALID_INPUT", 403);
  let restored: Provider["restored"] | undefined;
  try {
    await assertIdentityScope(db);
    const b = boundFor(db),
      bytes = Uint8Array.from(await options.readBytes()),
      artifact = parseBytes(bytes);
    if (
      artifact.scope !== "synthetic_full" ||
      artifact.sourceRef !== options.sourceRef ||
      (await releaseDigest(bytes)) !== options.expectedBackupDigest
    )
      throw new ReleaseMaintenanceError("BACKUP_INCOMPLETE");
    validateCoverage(artifact);
    const schema = await readSchema(b.prepare);
    if (releaseCanonicalJson(schema) !== releaseCanonicalJson(artifact.schema))
      throw new ReleaseMaintenanceError("BACKUP_INCOMPLETE");
    const tables = await readTables(b.prepare, b.batch, schema, [
      checkpoint(b, identityScopeCheck(b)),
    ]);
    await compareTables(artifact.tables, tables, true);
    const metadata = artifactMetadata(artifact);
    if (
      releaseCanonicalJson(metadata) !==
      releaseCanonicalJson(artifactMetadata({ ...artifact, tables }))
    )
      throw new ReleaseMaintenanceError("BACKUP_INCOMPLETE");
    restored = await options.restore(Uint8Array.from(bytes));
    const summary: ReleaseBackupSummary = {
      scope: "synthetic_full",
      backupDigest: options.expectedBackupDigest,
      schemaHash: await releaseDigest(releaseCanonicalJson(schema)),
      metadataHash: await releaseDigest(releaseCanonicalJson(metadata)),
      coverageHash: await releaseDigest(
        releaseCanonicalJson(
          artifact.tables.map((table) => ({
            name: table.name,
            columns: table.columns,
          })),
        ),
      ),
      rehearsalHash: await releaseDigest(
        releaseCanonicalJson({
          backupDigest: options.expectedBackupDigest,
          schemaHash: await releaseDigest(releaseCanonicalJson(schema)),
          tableDigests: await Promise.all(
            artifact.tables.map(async (table) => ({
              name: table.name,
              digest: await tableDigest(table),
            })),
          ),
        }),
      ),
      providerId: options.providerId,
      sourceRef: options.sourceRef,
    };
    const provider: Provider = {
      db,
      bound: b,
      options: { ...options },
      artifact,
      summary: Object.freeze(summary),
      restored,
    };
    await verifyRestored(provider);
    const token = Object.freeze({}) as ReleaseBackupProvider;
    providers.set(token, provider);
    return token;
  } catch (error) {
    if (restored?.dispose) await restored.dispose();
    return fail(error);
  }
}
export function releaseBackupProviderSummary(
  provider: ReleaseBackupProvider,
): Readonly<ReleaseBackupSummary> {
  const proof = providers.get(provider);
  if (!proof || proof.bound !== bindings.get(proof.db))
    throw new ReleaseMaintenanceError("FORBIDDEN", 403);
  return proof.summary;
}
export async function disposeReleaseBackupProvider(
  provider: ReleaseBackupProvider,
): Promise<void> {
  const proof = providers.get(provider);
  if (!proof) throw new ReleaseMaintenanceError("FORBIDDEN", 403);
  providers.delete(provider);
  await proof.restored.dispose();
}
export async function createReleaseBackupPreflight(
  db: D1Database,
  authority: ReleaseOfflineAuthority,
  token: ReleaseBackupProvider,
  raw: ReleaseBackupRequirements,
): Promise<ReleaseBackupPreflight> {
  try {
    const parsed = releaseBackupRequirementsSchema.safeParse(raw);
    if (!parsed.success)
      throw new ReleaseMaintenanceError("INVALID_INPUT", 403);
    const required = Object.freeze(parsed.data),
      provider = providerFor(db, authority, token);
    // Freeze the closed revision before source freshness reads. A close after
    // those reads, or close/open/close while they run, cannot certify old bytes.
    const snapshot = await currentSnapshot(db);
    if (
      snapshot.state !== "closed" ||
      snapshot.manifestHash !== required.manifestHash ||
      snapshot.deploymentRevision !== provider.bound.config.deploymentRevision
    )
      throw closed();
    await validateProvider(db, authority, token, true);
    const summary = provider.summary;
    if (
      summary.backupDigest !== required.backupDigest ||
      summary.schemaHash !== required.schemaHash
    )
      throw new ReleaseMaintenanceError("BACKUP_INCOMPLETE");
    const closedChecks = await maintenanceClosedChecks(db, {
      revision: snapshot.revision,
      manifestHash: required.manifestHash,
      deploymentRevision: snapshot.deploymentRevision,
    });
    const evidenceId = crypto.randomUUID(),
      createdAt = new Date().toISOString();
    const payload = releaseCanonicalJson({
      version: 1,
      ...summary,
      manifestHash: required.manifestHash,
      sourceFreshnessExcludedTables: [...controlTables].sort(),
      restoreVerified: "actual-independent-db-schema-and-all-row-digests",
    });
    const columns = [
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
    ];
    const values = [
      evidenceId,
      required.manifestHash,
      summary.backupDigest,
      summary.schemaHash,
      summary.metadataHash,
      summary.coverageHash,
      summary.rehearsalHash,
      summary.providerId,
      summary.sourceRef,
      summary.scope,
      payload,
      createdAt,
    ];
    const evidenceCheck: ReleaseSqlCheck = {
      sql: `SELECT CASE WHEN EXISTS(SELECT 1 FROM release_backup_evidence WHERE ${columns.map((column) => `${column} IS ?`).join(" AND ")}) THEN 1 ELSE 0 END`,
      bindings: values,
    };
    const guards = [
      ...closedChecks,
      schemaCheck(provider.artifact.schema),
      identityScopeCheck(provider.bound),
    ];
    const force = (check: ReleaseSqlCheck) =>
      db
        .prepare(
          `SELECT CASE WHEN (${check.sql})=1 THEN 1 ELSE json('release-backup-checkpoint-rejected') END`,
        )
        .bind(...check.bindings);
    const readEvidence = () =>
      provider.bound
        .prepare(
          "SELECT evidence_id FROM release_backup_evidence WHERE evidence_id=?",
        )
        .bind(evidenceId)
        .first();
    try {
      await executeMaintenanceBatch(db, authority, [
        ...guards.map(force),
        db
          .prepare(
            `INSERT INTO release_backup_evidence(${columns.join(",")}) VALUES(${columns.map(() => "?").join(",")})`,
          )
          .bind(...values),
        force(evidenceCheck),
        ...guards.map(force),
      ]);
    } catch (error) {
      if (!(await readEvidence())) return fail(error);
    }
    const port = Object.freeze({
      async checks(expected: {
        manifestHash: string;
        backupDigest: string;
      }): Promise<readonly ReleaseSqlCheck[]> {
        if (
          expected?.manifestHash !== required.manifestHash ||
          expected?.backupDigest !== required.backupDigest
        )
          throw new ReleaseMaintenanceError("FORBIDDEN", 403);
        await validateProvider(db, authority, token, false);
        // Read only: source names/enrollments/phase history legitimately change
        // during rollback. B independently freezes those exact CAS fields.
        const result = await provider.bound
          .prepare(evidenceCheck.sql)
          .bind(...evidenceCheck.bindings)
          .first<Record<string, unknown>>();
        if (!result || Object.values(result)[0] !== 1)
          throw new ReleaseMaintenanceError("BACKUP_INCOMPLETE");
        return Object.freeze([
          Object.freeze(evidenceCheck),
          Object.freeze(schemaCheck(provider.artifact.schema)),
        ]);
      },
    });
    preflights.set(port, { db, bound: provider.bound, provider: token });
    return port;
  } catch (error) {
    return fail(error);
  }
}

// Server-only 0013 capability. It does not grant a general closed-state writer.
// Trusted composition primitive for the fixed reviewed runner, never an operator
// SQL port. The runner owns full data/protection fences. Every non-read SQL must
// be the exact eleven immutable statements plus its approved journal insertion.
export function createProductionPersonalMigrationPort({
  database,
  authority,
  admissionState,
  approvalRoot,
  approvalId,
  now = Date.now,
}: {
  database: D1Database;
  authority: ProductionAssemblyAuthority;
  admissionState: import("../production-admission").ReviewedProductionAdmissionState;
  approvalRoot: { read(id: string): Promise<unknown> };
  approvalId: string;
  now?: () => number;
}) {
  const b = boundFor(database);
  if (
    b.authority !== authority ||
    b.config.mode !== "reviewed-production" ||
    typeof approvalRoot?.read !== "function"
  )
    throw new ReleaseMaintenanceError("FORBIDDEN", 403);
  const port = {
    database,
    async batch<T>(
      input: readonly D1PreparedStatement[],
    ): Promise<D1Result<T>[]> {
      const { assertReviewedProductionAdmissionState } =
        await import("../production-admission");
      const review = productionAssemblyReview(authority, database),
        root = personalMigrationRootSchema.parse(
          await approvalRoot.read(approvalId),
        );
      const expected = {
        revision: root.closedEpoch.revision,
        manifestHash: root.closedEpoch.manifestHash,
        deploymentRevision: root.closedEpoch.deploymentRevision,
      };
      assertReviewedProductionAdmissionState(
        admissionState,
        database,
        authority,
        { state: "closed", ...expected },
      );
      if (
        boundFor(database) !== b ||
        root.approvalId !== approvalId ||
        root.sourceRevision !== review.sourceRevision ||
        root.assemblyApprovalId !== review.approvalId ||
        root.resourceId !== review.resourceIds.database ||
        root.closedEpoch.resourceId !== root.resourceId ||
        root.expiresAt <= now() ||
        root.approvedAt > now() ||
        root.approvedAt >= root.expiresAt ||
        root.migration.sha256 !== personalMigrationSqlHash ||
        releaseCanonicalJson(root.migration.statementHashes) !==
          releaseCanonicalJson(personalMigrationStatementHashes) ||
        root.lease.owner !== "publish-" + root.lease.runId ||
        root.lease.expiresAt <= now() ||
        !Array.isArray(input) ||
        input.length < 12 ||
        input.length > 512
      )
        throw new ReleaseMaintenanceError("FORBIDDEN", 403);
      const records = input.map((s) => unwrap(database, s));
      const writes = records.filter((r) => !readOnlySql(r.sql));
      if (writes.length !== 12)
        throw new ReleaseMaintenanceError("FORBIDDEN", 403);
      for (let i = 0; i < 11; i++)
        if (
          (await releaseDigest(writes[i].sql)) !==
          personalMigrationStatementHashes[i]
        )
          throw new ReleaseMaintenanceError("FORBIDDEN", 403);
      const last = writes[11];
      const approvalHash = await releaseDigest(releaseCanonicalJson(root));
      const operationHash = await releaseDigest(
        releaseCanonicalJson({
          approvalHash,
          migration: "0013",
          predecessor: root.predecessor.terminalDigest,
        }),
      );
      const receipt = {
        migrationId: "0013",
        sqlHash: personalMigrationSqlHash,
        approvalHash,
        operationHash,
        beforeSchemaHash: root.beforeCatalogHash,
        afterSchemaHash: root.afterCatalogHash,
        closedRevision: root.closedEpoch.revision,
        predecessorDigest: root.predecessor.terminalDigest,
        beforeDataHash: root.beforeDataHash,
        protectionHash: await releaseDigest(
          releaseCanonicalJson(root.protection),
        ),
        runId: root.lease.runId,
        closeOperationId: root.closeOperationId,
      };
      if (
        last.sql !==
          "INSERT INTO workbench_migration_journal VALUES(?,?,?,?,?,?,?,?)" ||
        releaseCanonicalJson(last.bindings) !==
          releaseCanonicalJson([
            "0013",
            personalMigrationSqlHash,
            approvalHash,
            operationHash,
            root.beforeCatalogHash,
            root.afterCatalogHash,
            root.closedEpoch.revision,
            JSON.stringify(receipt),
          ])
      )
        throw new ReleaseMaintenanceError("FORBIDDEN", 403);
      const guards = (await maintenanceClosedChecks(database, expected)).map(
        (check) => checkpoint(b, check),
      );
      // Independently enforce the exact held writer lease and confirmed close
      // operation inside the same transaction, including at its tail.
      guards.push(
        checkpoint(b, {
          sql: "SELECT (SELECT count(*) FROM study_writer_lease)=1 AND EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND owner=? AND expires_at=? AND expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER)) AND EXISTS(SELECT 1 FROM release_maintenance m JOIN release_maintenance_operations o ON o.operation_id=m.operation_id WHERE m.singleton=1 AND m.operation_id=? AND o.action='close')",
          bindings: [
            root.lease.owner,
            root.lease.expiresAt,
            root.closeOperationId,
          ],
        }),
      );
      if (
        releaseCanonicalJson(root) !==
        releaseCanonicalJson(await approvalRoot.read(approvalId))
      )
        throw new ReleaseMaintenanceError("FORBIDDEN", 403);
      const result = await b.batch<T>([
        ...guards,
        ...records.map((r) => r.statement),
        ...guards,
      ]);
      if (boundFor(database) !== b)
        throw new ReleaseMaintenanceError("FORBIDDEN", 403);
      await maintenanceClosedChecks(database, expected);
      return result.slice(guards.length, result.length - guards.length);
    },
  };
  return Object.freeze(port);
}
