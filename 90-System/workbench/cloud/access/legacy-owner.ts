import {
  LEGACY_OWNER_CAPABILITIES,
  LegacyOwnerError,
  legacyOwnerBridgeSchema,
  legacyOwnerActivationSchema,
  legacyOwnerActivationReceiptSchema,
  legacyOwnerAssignmentReceiptSchema,
  legacyOwnerAuditSchema,
  type LegacyOwnerBridge,
  type LegacyOwnerBinding,
  type LegacyOwnerPrincipal,
  type LegacyOwnerSqlCheck,
  type LegacyOwnerIdentity,
  type LegacyOwnerActivation,
  type LegacyOwnerActivationReceipt,
  type LegacyOwnerAssignmentReceipt,
  type LegacyOwnerAuditEvent,
} from "../../lib/access/legacy-owner";
import { canonicalLoginUsername } from "../../lib/access/identity-names";
import { displayUsername } from "../../lib/access/username";
import {
  adminAssignmentSchema,
  capabilities as knownCapabilities,
  type TrustedPrincipal,
} from "../../lib/stage2-contracts";
import { canonical } from "../../lib/intake/primitives";
import { inflightReadFor } from "./inflight-read";
import {
  productionOwnerOperationBinding,
  type ProductionOwnerOperationAuthority,
} from "../production-owner-operations";

export * from "../../lib/access/legacy-owner";
type Bridge = Readonly<LegacyOwnerBridge | LegacyOwnerBinding> & {
  productionAuthority?: ProductionOwnerOperationAuthority;
};
const bridges = new WeakMap<object, Bridge>();
function bridgeFor(db: object): Bridge | undefined {
  const bridge = bridges.get(db);
  if (bridge?.productionAuthority) {
    const approved = productionOwnerOperationBinding(
      db as D1Database,
      bridge.productionAuthority,
    ).record;
    if (
      approved.action.kind !== "activate" ||
      canonical(bridgeBinding(bridge)) !== canonical(approved.binding)
    )
      throw new LegacyOwnerError("FORBIDDEN");
  }
  return bridge;
}
const SUBJECT = "legacy:admin";
const ASSIGN_ROUTE = "/api/local/v2/admins/assign";
const ACTIVATE_ROUTE = "owner_activation";
const BUSINESS = ["business:manage", "business:body:read"] as const;
const unavailable = () => new LegacyOwnerError("UNAVAILABLE", 503, true);
const rethrow = (error: unknown): never => {
  if (error instanceof LegacyOwnerError) throw error;
  if (error && typeof error === "object") {
    const known = error as {
      code?: unknown;
      status?: unknown;
      retryable?: unknown;
    };
    if (known.code === "AUTH_REQUIRED" && known.status === 401)
      throw new LegacyOwnerError("AUTH_REQUIRED", 401);
    if (known.code === "FORBIDDEN" && known.status === 403)
      throw new LegacyOwnerError("FORBIDDEN", 403);
    if (known.code === "UNAVAILABLE" && known.status === 503)
      throw new LegacyOwnerError("UNAVAILABLE", 503, known.retryable === true);
  }
  throw unavailable();
};
const revisionValid = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{1,50}$/.test(value);

// The DB row alone never enables this development bridge. The integrator must
// bind the exact database object after checking isolated loopback construction.
export function bindLegacyOwnerBridge(
  db: object,
  bridge: LegacyOwnerBridge,
): void {
  const parsed = legacyOwnerBridgeSchema.safeParse(bridge);
  if (!parsed.success) throw new LegacyOwnerError("INVALID_INPUT", 422);
  if (bridges.get(db)?.productionAuthority)
    throw new LegacyOwnerError("FORBIDDEN");
  bridges.set(db, Object.freeze({ ...parsed.data }));
}
export function bindProductionLegacyOwnerBridge(
  db: D1Database,
  authority: ProductionOwnerOperationAuthority,
): void {
  const approved = productionOwnerOperationBinding(db, authority).record;
  if (approved.action.kind !== "activate")
    throw new LegacyOwnerError("FORBIDDEN");
  const previous = bridges.get(db);
  if (previous && !previous.productionAuthority)
    throw new LegacyOwnerError("FORBIDDEN");
  if (
    previous &&
    canonical(bridgeBinding(previous)) !== canonical(approved.binding)
  )
    throw new LegacyOwnerError("FORBIDDEN");
  bridges.set(
    db,
    Object.freeze({ ...approved.binding, productionAuthority: authority }),
  );
}
export function hasLegacyOwnerBridge(db: object): boolean {
  return bridges.has(db);
}
export function unbindLegacyOwnerBridge(db: object): void {
  bridges.delete(db);
}
const bridgeBinding = (
  bridge: LegacyOwnerBridge | LegacyOwnerBinding,
): LegacyOwnerBinding =>
  Object.freeze({
    bindingRevision: bridge.bindingRevision,
    formerProvestAccountId: bridge.formerProvestAccountId,
    destinyAccountId: bridge.destinyAccountId,
    evidenceRef: bridge.evidenceRef,
    aliasEnabled: true,
  });

export async function readLegacyOwnerBinding(
  db: D1Database,
): Promise<LegacyOwnerBinding | null> {
  return inflightReadFor(db, () => readLegacyOwnerBindingNow(db));
}

async function readLegacyOwnerBindingNow(
  db: D1Database,
): Promise<LegacyOwnerBinding | null> {
  const bridge = bridgeFor(db);
  if (!bridge) return null;
  try {
    const row = await db
      .prepare(
        `SELECT (SELECT COUNT(*) FROM platform_owner) native_count,
        (SELECT COUNT(*) FROM platform_legacy_owner) legacy_count,
        l.subject,l.revision,l.alias_enabled,l.former_account_id,l.destiny_account_id,l.evidence_ref,
        (SELECT username FROM auth_users WHERE id=l.former_account_id AND role='user') former_login,
        (SELECT display_username FROM account_profiles WHERE user_id=l.former_account_id) former_display,
        (SELECT username FROM auth_users WHERE id=l.destiny_account_id AND role='user') destiny_login,
        (SELECT display_username FROM account_profiles WHERE user_id=l.destiny_account_id) destiny_display,
        (SELECT COUNT(*) FROM auth_users WHERE username='provest' COLLATE NOCASE) provest_count,
        EXISTS(SELECT 1 FROM legacy_owner_operations WHERE binding_revision=l.revision AND route='owner_rollback_revoke') revoked
        FROM (SELECT 1) base LEFT JOIN platform_legacy_owner l ON l.singleton=1`,
      )
      .first<Record<string, unknown>>();
    if (!row || Number(row.native_count) + Number(row.legacy_count) > 1)
      throw unavailable();
    if (Number(row.legacy_count) === 0) return null;
    if (bridge.productionAuthority && Number(row.revoked) === 1) return null;
    if (
      Number(row.native_count) !== 0 ||
      Number(row.legacy_count) !== 1 ||
      row.subject !== SUBJECT ||
      row.revision !== bridge.bindingRevision ||
      row.alias_enabled !== 1 ||
      row.former_account_id !== bridge.formerProvestAccountId ||
      row.destiny_account_id !== bridge.destinyAccountId ||
      row.evidence_ref !== bridge.evidenceRef ||
      row.former_login !== "provestx" ||
      row.former_display !== "Provestx" ||
      row.destiny_login !== "destinyrr" ||
      Number(row.provest_count) !== 0
    )
      throw unavailable();
    displayUsername("destinyrr", row.destiny_display as string | null);
    if (bridge.productionAuthority)
      await confirmedProductionActivation(db, bridge.productionAuthority);
    return bridgeBinding(bridge);
  } catch (error) {
    if (error instanceof LegacyOwnerError) throw error;
    throw unavailable();
  }
}

// Return the original verifier name, never a UUID account or fallback password.
// Existing admin/preview recovery handling remains with the account module.
export async function resolveLegacyOwnerLogin(
  db: D1Database,
  raw: string,
): Promise<"admin" | null> {
  if (canonicalLoginUsername(raw) !== "provest") return null;
  return (await readLegacyOwnerBinding(db)) ? "admin" : null;
}

// Only identity.resolve may expose this after authenticating a v2 NULL-user
// admin session. Old signed cookies retain the unprivileged legacy principal.
export function principalFromLegacyOwner(
  binding: LegacyOwnerBinding,
): LegacyOwnerPrincipal {
  if (!revisionValid(binding.bindingRevision) || !binding.aliasEnabled)
    throw new LegacyOwnerError("FORBIDDEN");
  return Object.freeze({
    kind: "legacy_admin",
    accountId: null,
    dataOwner: SUBJECT,
    username: "Provest",
    role: "platform_owner",
    capabilities: LEGACY_OWNER_CAPABILITIES,
    grantRevision: `lo:${binding.bindingRevision}`,
  });
}

export function legacyOwnerBindingChecks(
  db: object,
  binding: LegacyOwnerBinding,
): readonly LegacyOwnerSqlCheck[] {
  const bridge = bridgeFor(db);
  if (
    !bridge ||
    binding.bindingRevision !== bridge.bindingRevision ||
    binding.formerProvestAccountId !== bridge.formerProvestAccountId ||
    binding.destinyAccountId !== bridge.destinyAccountId ||
    binding.evidenceRef !== bridge.evidenceRef ||
    binding.aliasEnabled !== true
  )
    throw new LegacyOwnerError("FORBIDDEN");
  return [
    {
      sql: `SELECT CASE WHEN EXISTS(SELECT 1 FROM platform_legacy_owner l
        JOIN auth_users f ON f.id=l.former_account_id AND f.role='user'
        JOIN account_profiles p ON p.user_id=f.id
        JOIN auth_users d ON d.id=l.destiny_account_id AND d.role='user'
        LEFT JOIN account_profiles dp ON dp.user_id=d.id
        WHERE l.singleton=1 AND l.subject='legacy:admin' AND l.revision=? AND l.alias_enabled=1
        AND l.former_account_id=? AND l.destiny_account_id=? AND l.evidence_ref=?
        AND f.username='provestx' COLLATE BINARY AND p.display_username='Provestx' COLLATE BINARY
        AND d.username='destinyrr' COLLATE BINARY
        AND (dp.display_username IS NULL OR dp.display_username=d.username COLLATE NOCASE))
        AND (SELECT COUNT(*) FROM platform_legacy_owner)=1
        AND NOT EXISTS(SELECT 1 FROM platform_owner)
        AND NOT EXISTS(SELECT 1 FROM auth_users WHERE username='provest' COLLATE NOCASE)
        THEN 1 ELSE 0 END`,
      bindings: [
        binding.bindingRevision,
        binding.formerProvestAccountId,
        binding.destinyAccountId,
        binding.evidenceRef,
      ],
    },
    ...(bridge.productionAuthority
      ? [
          {
            sql: "SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM legacy_owner_operations WHERE binding_revision=? AND route='owner_rollback_revoke') THEN 1 ELSE 0 END",
            bindings: [binding.bindingRevision],
          },
        ]
      : []),
  ];
}

export const legacyOwnerAuditColumns = Object.freeze([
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
] as const);
const auditValues = (event: LegacyOwnerAuditEvent) => [
  event.eventId,
  event.requestId,
  event.action,
  event.phase,
  event.actorSubject,
  event.bindingRevision,
  event.targetOwner,
  event.targetKind,
  event.targetId,
  event.targetRevision,
  event.page,
  event.purpose,
  event.reason,
  event.createdAt,
];
const auditSelectSql = (bindings: readonly unknown[]) =>
  `INSERT INTO legacy_owner_audit(${legacyOwnerAuditColumns.join(",")}) SELECT ${bindings.map(() => "?").join(",")}`;
export function legacyOwnerAuditInsert(event: LegacyOwnerAuditEvent) {
  const checked = legacyOwnerAuditSchema.parse(event);
  return {
    sql: `INSERT INTO legacy_owner_audit(${legacyOwnerAuditColumns.join(",")}) VALUES(${legacyOwnerAuditColumns.map(() => "?").join(",")})`,
    bindings: auditValues(checked),
  };
}
export function legacyOwnerAuditRowMatches(
  event: LegacyOwnerAuditEvent,
  row: unknown,
): boolean {
  const parsed = legacyOwnerAuditSchema.safeParse(event);
  if (!parsed.success || !row || typeof row !== "object") return false;
  const values = auditValues(parsed.data);
  return legacyOwnerAuditColumns.every(
    (key, index) => (row as Record<string, unknown>)[key] === values[index],
  );
}

async function requestHash(value: unknown): Promise<string> {
  const canonical = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(canonical);
    if (item && typeof item === "object")
      return Object.fromEntries(
        Object.entries(item)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, nested]) => [key, canonical(nested)]),
      );
    return item;
  };
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(JSON.stringify(canonical(value))),
      ),
    ),
  )
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}
type StoredOperation = {
  request_hash: string;
  binding_revision: string;
  receipt: string;
  created_at: string;
};
const readOperation = (db: D1Database, route: string, operationId: string) =>
  db
    .prepare(
      "SELECT request_hash,binding_revision,receipt,created_at FROM legacy_owner_operations WHERE actor_subject='legacy:admin' AND route=? AND operation_id=?",
    )
    .bind(route, operationId)
    .first<StoredOperation>();
async function confirmedEnvelope(
  db: D1Database,
  stored: StoredOperation,
  expectedHash: string,
): Promise<{ receipt: unknown; auditEvent: LegacyOwnerAuditEvent }> {
  if (stored.request_hash !== expectedHash)
    throw new LegacyOwnerError("IDEMPOTENCY_CONFLICT", 409);
  const envelope = JSON.parse(stored.receipt);
  if (
    !envelope ||
    Object.keys(envelope).length !== 2 ||
    !Object.hasOwn(envelope, "receipt") ||
    !Object.hasOwn(envelope, "auditEvent")
  )
    throw unavailable();
  const event = legacyOwnerAuditSchema.parse(envelope.auditEvent);
  if (stored.binding_revision !== event.bindingRevision) throw unavailable();
  const row = await db
    .prepare("SELECT * FROM legacy_owner_audit WHERE event_id=?")
    .bind(event.eventId)
    .first();
  if (!legacyOwnerAuditRowMatches(event, row)) throw unavailable();
  return { receipt: envelope.receipt, auditEvent: event };
}
async function confirmedProductionActivation(
  db: D1Database,
  authority: ProductionOwnerOperationAuthority,
) {
  const approved = productionOwnerOperationBinding(db, authority).record;
  if (approved.action.kind !== "activate")
    throw new LegacyOwnerError("FORBIDDEN");
  const stored = await readOperation(
    db,
    ACTIVATE_ROUTE,
    approved.action.input.operationId,
  );
  if (!stored) throw unavailable();
  const envelope = await confirmedEnvelope(
    db,
    stored,
    approved.action.requestHash,
  );
  const receipt = legacyOwnerActivationReceiptSchema.parse(envelope.receipt),
    event = envelope.auditEvent;
  if (
    receipt.operationId !== approved.action.input.operationId ||
    receipt.requestHash !== approved.action.requestHash ||
    receipt.bindingRevision !== approved.binding.bindingRevision ||
    receipt.formerAccountId !== approved.binding.formerProvestAccountId ||
    receipt.destinyAccountId !== approved.binding.destinyAccountId ||
    event.requestId !== receipt.operationId ||
    event.bindingRevision !== receipt.bindingRevision ||
    event.action !== "owner_activation" ||
    event.phase !== "succeeded" ||
    event.targetOwner !== receipt.formerAccountId ||
    event.targetId !== receipt.formerAccountId ||
    event.targetKind !== "account" ||
    event.targetRevision !== receipt.bindingRevision ||
    event.reason !== null ||
    event.page !== null ||
    event.purpose !== null ||
    event.createdAt !== stored.created_at
  )
    throw unavailable();
  return receipt;
}
const auditEvent = (
  binding: LegacyOwnerBinding,
  operationId: string,
  action: "owner_activation" | "administrator_assignment",
  targetId: string,
  targetRevision: string,
  time: string,
): LegacyOwnerAuditEvent => ({
  eventId: crypto.randomUUID(),
  requestId: operationId,
  action,
  phase: "succeeded",
  actorSubject: SUBJECT,
  bindingRevision: binding.bindingRevision,
  targetOwner: targetId,
  targetKind: "account",
  targetId,
  targetRevision,
  page: null,
  purpose: null,
  reason: null,
  createdAt: time,
});
function checkPredicates(checks: readonly LegacyOwnerSqlCheck[]) {
  if (!checks.length || checks.some((check) => !/^SELECT\b/i.test(check.sql)))
    throw unavailable();
  return {
    sql: checks.map((check) => `(${check.sql})=1`).join(" AND "),
    bindings: checks.flatMap((check) => [...check.bindings]),
  };
}
const operationGate =
  "EXISTS(SELECT 1 FROM legacy_owner_operations WHERE actor_subject=? AND route=? AND operation_id=? AND request_hash=? AND receipt=? AND binding_revision=?)";
function operationValues(
  route: string,
  operationId: string,
  hash: string,
  envelope: string,
  binding: LegacyOwnerBinding,
) {
  return [SUBJECT, route, operationId, hash, envelope, binding.bindingRevision];
}
const prepared = (
  db: D1Database,
  sql: string,
  bindings: readonly (string | number | null)[],
) => db.prepare(sql).bind(...bindings);

export function createLegacyOwnerGrantManager(
  db: D1Database,
  identity: LegacyOwnerIdentity,
  options: {
    now?: () => Date;
    targetChecks?: (
      accountId: string,
    ) => Promise<readonly LegacyOwnerSqlCheck[]>;
  } = {},
) {
  return {
    async assign(
      principal: TrustedPrincipal | LegacyOwnerPrincipal,
      raw: unknown,
    ): Promise<LegacyOwnerAssignmentReceipt> {
      try {
        const actor = await identity.revalidateLegacyOwner(principal);
        const binding = await readLegacyOwnerBinding(db);
        if (
          !binding ||
          actor.kind !== "legacy_admin" ||
          actor.accountId !== null ||
          actor.dataOwner !== SUBJECT ||
          actor.role !== "platform_owner" ||
          actor.grantRevision !== `lo:${binding.bindingRevision}` ||
          !actor.capabilities.includes("platform:admins:assign")
        )
          throw new LegacyOwnerError("FORBIDDEN");
        const parsed = adminAssignmentSchema.safeParse(raw);
        if (!parsed.success) throw new LegacyOwnerError("INVALID_INPUT", 422);
        const input = parsed.data;
        // Public receipt matches the canonical HTTP input; binding revision is separately fenced and stored.
        const hash = await requestHash(input);
        const replay = async (stored: StoredOperation) => {
          const envelope = await confirmedEnvelope(db, stored, hash);
          const receipt = legacyOwnerAssignmentReceiptSchema.parse(
            envelope.receipt,
          );
          if (
            receipt.operationId !== input.operationId ||
            receipt.requestHash !== hash ||
            receipt.targetAccountId !== input.targetAccountId ||
            receipt.administrator !== input.administrator ||
            envelope.auditEvent.requestId !== input.operationId ||
            envelope.auditEvent.bindingRevision !== binding.bindingRevision ||
            envelope.auditEvent.action !== "administrator_assignment" ||
            envelope.auditEvent.phase !== "succeeded" ||
            envelope.auditEvent.targetId !== input.targetAccountId ||
            envelope.auditEvent.targetRevision !== receipt.grantRevision
          )
            throw unavailable();
          return receipt;
        };
        const existing = await readOperation(
          db,
          ASSIGN_ROUTE,
          input.operationId,
        );
        if (existing) return replay(existing);
        const target = await db
          .prepare(
            `SELECT u.id,COALESCE(s.revision,'ungranted') revision,
            (SELECT COUNT(*) FROM account_capability_grants g WHERE g.user_id=u.id AND
            (g.revision<>COALESCE(s.revision,'ungranted') OR g.capability='platform:admins:assign'
            OR g.capability NOT IN (${knownCapabilities.map(() => "?").join(",")}))) invalid_grants
            FROM auth_users u LEFT JOIN account_grant_state s ON s.user_id=u.id WHERE u.id=? AND u.role='user'`,
          )
          .bind(...knownCapabilities, input.targetAccountId)
          .first<{ id: string; revision: string; invalid_grants: number }>();
        if (!target) throw new LegacyOwnerError("NOT_FOUND", 404);
        if (!revisionValid(target.revision) || target.invalid_grants !== 0)
          throw unavailable();
        if (`g:${target.revision}.o:-` !== input.expectedRevision)
          throw new LegacyOwnerError("REVISION_CONFLICT", 409);
        const sessionChecks =
          await identity.legacyOwnerTransactionChecks(principal);
        if (!sessionChecks.length) throw unavailable();
        const checks = checkPredicates([
          ...sessionChecks,
          ...((await options.targetChecks?.(input.targetAccountId)) ?? []),
          ...legacyOwnerBindingChecks(db, binding),
        ]);
        const next = crypto.randomUUID();
        const time = (options.now?.() ?? new Date()).toISOString();
        const receipt: LegacyOwnerAssignmentReceipt = {
          contractVersion: "unnc-stage2-v1",
          operationId: input.operationId,
          targetAccountId: input.targetAccountId,
          administrator: input.administrator,
          grantRevision: `g:${next}.o:-`,
          requestHash: hash,
        };
        const event = auditEvent(
          binding,
          input.operationId,
          "administrator_assignment",
          input.targetAccountId,
          receipt.grantRevision,
          time,
        );
        const audit = legacyOwnerAuditInsert(event);
        const envelope = JSON.stringify({ receipt, auditEvent: event });
        const gate = operationValues(
          ASSIGN_ROUTE,
          input.operationId,
          hash,
          envelope,
          binding,
        );
        const stateReady =
          "EXISTS(SELECT 1 FROM account_grant_state WHERE user_id=? AND revision=?)";
        const stateValues = [input.targetAccountId, next];
        const businessReady = BUSINESS.map(
          () =>
            "EXISTS(SELECT 1 FROM account_capability_grants WHERE user_id=? AND capability=? AND revision=? AND revoked_at IS ?)",
        ).join(" AND ");
        const businessValues = BUSINESS.flatMap((capability) => [
          input.targetAccountId,
          capability,
          next,
          input.administrator ? null : time,
        ]);
        const batch = [
          prepared(
            db,
            `INSERT INTO legacy_owner_operations(actor_subject,route,operation_id,request_hash,receipt,binding_revision,created_at)
            SELECT ?,?,?,?,?,?,? WHERE ${checks.sql}
            AND EXISTS(SELECT 1 FROM auth_users WHERE id=? AND role='user')
            AND COALESCE((SELECT revision FROM account_grant_state WHERE user_id=?),'ungranted')=?
            ON CONFLICT(actor_subject,route,operation_id) DO NOTHING`,
            [
              ...gate,
              time,
              ...checks.bindings,
              input.targetAccountId,
              input.targetAccountId,
              target.revision,
            ],
          ),
          prepared(
            db,
            `INSERT INTO account_grant_state(user_id,revision) SELECT ?,? WHERE ${operationGate}
            ON CONFLICT(user_id) DO UPDATE SET revision=excluded.revision`,
            [input.targetAccountId, next, ...gate],
          ),
          ...BUSINESS.map((capability) =>
            prepared(
              db,
              `INSERT INTO account_capability_grants(user_id,capability,revision,revoked_at)
              SELECT ?,?,?,? WHERE ${operationGate} AND ${stateReady}
              ON CONFLICT(user_id,capability) DO UPDATE SET revision=excluded.revision,revoked_at=excluded.revoked_at`,
              [
                input.targetAccountId,
                capability,
                next,
                input.administrator ? null : time,
                ...gate,
                ...stateValues,
              ],
            ),
          ),
          prepared(
            db,
            `UPDATE account_capability_grants SET revision=? WHERE user_id=? AND ${operationGate} AND ${stateReady}`,
            [next, input.targetAccountId, ...gate, ...stateValues],
          ),
          prepared(
            db,
            `DELETE FROM auth_password_reset_tokens WHERE user_id=? AND ${operationGate} AND ${stateReady} AND ${businessReady}`,
            [input.targetAccountId, ...gate, ...stateValues, ...businessValues],
          ),
          prepared(
            db,
            `${auditSelectSql(audit.bindings)} WHERE ${operationGate} AND ${stateReady} AND ${businessReady}`,
            [...audit.bindings, ...gate, ...stateValues, ...businessValues],
          ),
          prepared(
            db,
            `INSERT INTO legacy_owner_operations(actor_subject,route,operation_id,request_hash,receipt,binding_revision,created_at)
            SELECT ?,?,?,?,?,?,? WHERE ${operationGate} AND NOT(${stateReady} AND ${businessReady}
            AND NOT EXISTS(SELECT 1 FROM auth_password_reset_tokens WHERE user_id=?)
            AND NOT EXISTS(SELECT 1 FROM account_capability_grants WHERE user_id=? AND revision<>?)
            AND EXISTS(SELECT 1 FROM legacy_owner_audit WHERE ${legacyOwnerAuditColumns.map((column) => `${column} IS ?`).join(" AND ")}))`,
            [
              ...gate,
              time,
              ...gate,
              ...stateValues,
              ...businessValues,
              input.targetAccountId,
              input.targetAccountId,
              next,
              ...audit.bindings,
            ],
          ),
        ];
        const results = await db.batch(batch);
        if (results.some((result) => result.success !== true))
          throw unavailable();
        const stored = await readOperation(db, ASSIGN_ROUTE, input.operationId);
        if (!stored) throw new LegacyOwnerError("REVISION_CONFLICT", 409);
        return replay(stored);
      } catch (error) {
        return rethrow(error);
      }
    },
  };
}

// Development-only server operation. No HTTP endpoint, credential, account or
// production migration is discovered or created by this function.
export async function activateLegacyOwnerBridge(
  db: D1Database,
  raw: LegacyOwnerActivation,
  options: { now?: () => Date } = {},
): Promise<LegacyOwnerActivationReceipt> {
  try {
    const bridge = bridgeFor(db);
    if (!bridge) throw new LegacyOwnerError("FORBIDDEN");
    const parsed = legacyOwnerActivationSchema.safeParse(raw);
    if (!parsed.success) throw new LegacyOwnerError("INVALID_INPUT", 422);
    const input = parsed.data;
    const binding = bridgeBinding(bridge);
    const production = bridge.productionAuthority
      ? productionOwnerOperationBinding(db, bridge.productionAuthority)
      : undefined;
    if (
      production &&
      (production.record.action.kind !== "activate" ||
        canonical(production.record.action.input) !== canonical(input))
    )
      throw new LegacyOwnerError("FORBIDDEN");
    await production?.revalidate();
    // Validating old profile spelling does not touch or transfer password data.
    displayUsername(input.expectedFormerLogin, input.expectedFormerDisplay);
    displayUsername("destinyrr", input.expectedDestinyDisplay);
    const hash = await requestHash({ input, binding });
    const replay = async (stored: StoredOperation) => {
      const envelope = await confirmedEnvelope(db, stored, hash);
      const receipt = legacyOwnerActivationReceiptSchema.parse(
        envelope.receipt,
      );
      if (
        receipt.operationId !== input.operationId ||
        receipt.requestHash !== hash ||
        receipt.bindingRevision !== binding.bindingRevision ||
        receipt.formerAccountId !== binding.formerProvestAccountId ||
        receipt.destinyAccountId !== binding.destinyAccountId ||
        envelope.auditEvent.requestId !== input.operationId ||
        envelope.auditEvent.bindingRevision !== binding.bindingRevision ||
        envelope.auditEvent.action !== "owner_activation" ||
        envelope.auditEvent.phase !== "succeeded" ||
        envelope.auditEvent.targetId !== binding.formerProvestAccountId ||
        envelope.auditEvent.targetRevision !== binding.bindingRevision ||
        !(await readLegacyOwnerBinding(db))
      )
        throw unavailable();
      return receipt;
    };
    const existing = await readOperation(db, ACTIVATE_ROUTE, input.operationId);
    if (existing) return replay(existing);
    const productionChecks = production ? await production.checks() : [];
    if (production && !productionChecks.length) throw unavailable();
    const safetyChecks = production
      ? [
          ...productionChecks,
          {
            sql: `SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM account_lifecycle WHERE user_id IN (?,?) AND state!='active')
        AND (SELECT COUNT(*) FROM account_profiles WHERE user_id=?)=?
        AND (SELECT COUNT(*) FROM account_profiles WHERE user_id=?)=? THEN 1 ELSE 0 END`,
            bindings: [
              binding.formerProvestAccountId,
              binding.destinyAccountId,
              binding.formerProvestAccountId,
              Number(input.expectedFormerDisplay !== null),
              binding.destinyAccountId,
              Number(input.expectedDestinyDisplay !== null),
            ],
          },
        ]
      : [];
    const productionGate = safetyChecks.length
      ? checkPredicates(safetyChecks)
      : { sql: "1", bindings: [] };
    const time = (options.now?.() ?? new Date()).toISOString();
    const receipt: LegacyOwnerActivationReceipt = {
      contractVersion: "unnc-stage2-v1",
      operationId: input.operationId,
      subject: SUBJECT,
      bindingRevision: binding.bindingRevision,
      formerAccountId: binding.formerProvestAccountId,
      formerLogin: "provestx",
      formerDisplay: "Provestx",
      destinyAccountId: binding.destinyAccountId,
      requestHash: hash,
    };
    const event = auditEvent(
      binding,
      input.operationId,
      "owner_activation",
      binding.formerProvestAccountId,
      binding.bindingRevision,
      time,
    );
    const audit = legacyOwnerAuditInsert(event);
    const envelope = JSON.stringify({ receipt, auditEvent: event });
    const gate = operationValues(
      ACTIVATE_ROUTE,
      input.operationId,
      hash,
      envelope,
      binding,
    );
    const finalBinding = checkPredicates([
      ...legacyOwnerBindingChecks(db, binding),
      ...productionChecks,
    ]);
    const batch = [
      prepared(
        db,
        `INSERT INTO legacy_owner_operations(actor_subject,route,operation_id,request_hash,receipt,binding_revision,created_at)
        SELECT ?,?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM platform_owner)
        AND NOT EXISTS(SELECT 1 FROM platform_legacy_owner)
        AND NOT EXISTS(SELECT 1 FROM legacy_owner_operations WHERE route='owner_activation' AND binding_revision=?)
        AND EXISTS(SELECT 1 FROM auth_users WHERE id=? AND role='user' AND username=? COLLATE BINARY)
        AND (SELECT display_username FROM account_profiles WHERE user_id=?) IS ?
        AND EXISTS(SELECT 1 FROM auth_users WHERE id=? AND role='user' AND username='destinyrr' COLLATE BINARY)
        AND (SELECT display_username FROM account_profiles WHERE user_id=?) IS ?
        AND NOT EXISTS(SELECT 1 FROM auth_users WHERE username IN ('provest','provestx') COLLATE NOCASE AND id<>?)
        AND NOT EXISTS(SELECT 1 FROM account_profiles WHERE display_username='Provestx' COLLATE NOCASE AND user_id<>?)
        AND ${productionGate.sql}
        ON CONFLICT(actor_subject,route,operation_id) DO NOTHING`,
        [
          ...gate,
          time,
          binding.bindingRevision,
          binding.formerProvestAccountId,
          input.expectedFormerLogin,
          binding.formerProvestAccountId,
          input.expectedFormerDisplay,
          binding.destinyAccountId,
          binding.destinyAccountId,
          input.expectedDestinyDisplay,
          binding.formerProvestAccountId,
          binding.formerProvestAccountId,
          ...productionGate.bindings,
        ],
      ),
      prepared(
        db,
        `UPDATE auth_users SET username='provestx' WHERE id=? AND username=? COLLATE BINARY AND ${operationGate}`,
        [binding.formerProvestAccountId, input.expectedFormerLogin, ...gate],
      ),
      prepared(
        db,
        `INSERT INTO account_profiles(user_id,display_username) SELECT ?,'Provestx' WHERE ${operationGate}
        ON CONFLICT(user_id) DO UPDATE SET display_username=excluded.display_username`,
        [binding.formerProvestAccountId, ...gate],
      ),
      prepared(
        db,
        `INSERT INTO platform_legacy_owner(singleton,subject,revision,alias_enabled,former_account_id,destiny_account_id,evidence_ref)
        SELECT 1,'legacy:admin',?,1,?,?,? WHERE ${operationGate}`,
        [
          binding.bindingRevision,
          binding.formerProvestAccountId,
          binding.destinyAccountId,
          binding.evidenceRef,
          ...gate,
        ],
      ),
      prepared(
        db,
        `${auditSelectSql(audit.bindings)} WHERE ${operationGate} AND ${finalBinding.sql}`,
        [...audit.bindings, ...gate, ...finalBinding.bindings],
      ),
      prepared(
        db,
        `INSERT INTO legacy_owner_operations(actor_subject,route,operation_id,request_hash,receipt,binding_revision,created_at)
        SELECT ?,?,?,?,?,?,? WHERE ${operationGate} AND NOT(${finalBinding.sql}
        AND (SELECT display_username FROM account_profiles WHERE user_id=?) IS ?
        AND EXISTS(SELECT 1 FROM legacy_owner_audit WHERE ${legacyOwnerAuditColumns.map((column) => `${column} IS ?`).join(" AND ")}))`,
        [
          ...gate,
          time,
          ...gate,
          ...finalBinding.bindings,
          binding.destinyAccountId,
          input.expectedDestinyDisplay,
          ...audit.bindings,
        ],
      ),
    ];
    const results = production
      ? await production.batch(batch)
      : await db.batch(batch);
    if (results.some((result) => result.success !== true)) throw unavailable();
    const stored = await readOperation(db, ACTIVATE_ROUTE, input.operationId);
    if (!stored) throw new LegacyOwnerError("REVISION_CONFLICT", 409);
    return replay(stored);
  } catch (error) {
    return rethrow(error);
  }
}
