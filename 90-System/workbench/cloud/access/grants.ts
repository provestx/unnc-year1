import {
  CONTRACT_VERSION,
  adminAssignmentSchema,
  capabilities as knownCapabilities,
  uuid,
  type Capability,
  type ErrorCode,
  type TrustedPrincipal,
} from "../../lib/stage2-contracts";
import { hasLegacyOwnerBridge, readLegacyOwnerBinding } from "./legacy-owner";
import {
  accountLifecycleEnabled,
  accountLifecycleState,
} from "./account-lifecycle";
import { inflightReadOn } from "./inflight-read";
import { accountDisplayNames } from "./account-names";
import { z } from "zod";
import {
  auditColumns,
  auditInsert,
  auditRowMatches,
  type AuditEvent,
} from "./audit-events.mjs";

export class AccessError extends Error {
  constructor(
    public readonly code: ErrorCode,
    public readonly status = 403,
    public readonly retryable = false,
    public readonly requestId: string = crypto.randomUUID(),
  ) {
    super(code);
  }
}
export function assertAccessReadActive(signal?: AbortSignal): void {
  if (signal?.aborted) throw new AccessError("UNAVAILABLE", 503, true);
}
export type AccountPrincipal = Extract<TrustedPrincipal, { kind: "account" }>;
export const OWN_CAPABILITIES: readonly Capability[] = [
  "own:tasks:write",
  "own:uploads:write",
  "own:intake:confirm",
  "own:learning:read",
  "own:learning:write",
  "own:learning:grade",
];
const BUSINESS = ["business:manage", "business:body:read"] as const;
const revisionValid = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{1,50}$/.test(value);
export const grantRevision = (state: string, owner: string | null) =>
  `g:${state}.o:${owner ?? "-"}`;

export type AuthorityRecord = {
  principal: AccountPrincipal;
  stateRevision: string;
  ownerRevision: string | null;
};

// One statement observes all current authority metadata; no session role is used
// to grant staff authority. Missing/corrupt schema never means ordinary access.
export async function readAccountAuthority(
  db: D1Database,
  accountId: string,
  signal?: AbortSignal,
): Promise<AuthorityRecord | null> {
  assertAccessReadActive(signal);
  if (!uuid.safeParse(accountId).success) return null;
  // Do not bind the first caller's AbortSignal into the shared D1 read.
  const record = await inflightReadOn(
    db,
    `account-authority:${accountId}`,
    () => readAccountAuthorityNow(db, accountId),
  );
  assertAccessReadActive(signal);
  return record;
}

export const authoritySql = `SELECT u.id,u.username,p.display_username,s.revision state_revision,
         (SELECT COUNT(*) FROM platform_owner) owner_count,
         (SELECT user_id FROM platform_owner WHERE singleton=1) owner_id,
         (SELECT revision FROM platform_owner WHERE singleton=1) owner_revision,
         (SELECT json_group_array(json_object('capability',capability,'revision',revision,'revokedAt',revoked_at))
          FROM account_capability_grants WHERE user_id=u.id) grants
         FROM auth_users u LEFT JOIN account_profiles p ON p.user_id=u.id
         LEFT JOIN account_grant_state s ON s.user_id=u.id WHERE u.id=? AND u.role='user'`;

export const sessionAuthoritySql = `SELECT s.user_id,s.role,s.created_at,s.last_seen_at,s.expires_at,
         u.username,u.role user_role,p.display_username,gs.revision state_revision,
         (SELECT COUNT(*) FROM platform_owner) owner_count,
         (SELECT user_id FROM platform_owner WHERE singleton=1) owner_id,
         (SELECT revision FROM platform_owner WHERE singleton=1) owner_revision,
         (SELECT json_group_array(json_object('capability',capability,'revision',revision,'revokedAt',revoked_at))
          FROM account_capability_grants WHERE user_id=u.id) grants
         FROM auth_sessions s LEFT JOIN auth_users u ON u.id=s.user_id
         LEFT JOIN account_profiles p ON p.user_id=u.id
         LEFT JOIN account_grant_state gs ON gs.user_id=u.id
         WHERE s.token_hash=?`;

export const sessionAuthorityLifecycleSql = `SELECT s.user_id,s.role,s.created_at,s.last_seen_at,s.expires_at,
         u.username,u.role user_role,p.display_username,gs.revision state_revision,
         lc.state lifecycle_state,lc.revision lifecycle_revision,
         (SELECT COUNT(*) FROM platform_owner) owner_count,
         (SELECT user_id FROM platform_owner WHERE singleton=1) owner_id,
         (SELECT revision FROM platform_owner WHERE singleton=1) owner_revision,
         (SELECT json_group_array(json_object('capability',capability,'revision',revision,'revokedAt',revoked_at))
          FROM account_capability_grants WHERE user_id=u.id) grants
         FROM auth_sessions s LEFT JOIN auth_users u ON u.id=s.user_id
         LEFT JOIN account_profiles p ON p.user_id=u.id
         LEFT JOIN account_grant_state gs ON gs.user_id=u.id
         LEFT JOIN account_lifecycle lc ON lc.user_id=u.id
         WHERE s.token_hash=?`;

type AuthoritySqlRow = {
  id?: string;
  user_id?: string | null;
  username: string | null;
  display_username: string | null;
  state_revision: string | null;
  owner_count: number;
  owner_id: string | null;
  owner_revision: string | null;
  grants: string;
};

function assembleAuthority(
  db: D1Database,
  accountId: string,
  row: AuthoritySqlRow,
  lifecycle: { state: "active" | "deactivated"; revision: string | null },
): AuthorityRecord | null {
  if (lifecycle.state !== "active") return null;
  if (
    Number(row.owner_count) > 1 ||
    (Number(row.owner_count) === 1 &&
      (!uuid.safeParse(row.owner_id).success ||
        !revisionValid(row.owner_revision))) ||
    (row.state_revision !== null && !revisionValid(row.state_revision))
  )
    throw new Error("invalid authority");
  const grants: unknown = JSON.parse(row.grants);
  if (!Array.isArray(grants) || (!row.state_revision && grants.length))
    throw new Error("invalid grants");
  const active = new Set<Capability>();
  for (const item of grants as Array<{
    capability: Capability;
    revision: string;
    revokedAt: string | null;
  }>) {
    if (
      !item ||
      typeof item !== "object" ||
      !knownCapabilities.includes(item.capability) ||
      item.capability === "platform:admins:assign" ||
      item.revision !== row.state_revision ||
      (item.revokedAt !== null &&
        (typeof item.revokedAt !== "string" ||
          !Number.isFinite(Date.parse(item.revokedAt))))
    )
      throw new Error("invalid grant");
    if (item.revokedAt === null) active.add(item.capability);
  }
  const ownerRevision = row.owner_id === accountId ? row.owner_revision : null;
  const role = ownerRevision
    ? "platform_owner"
    : BUSINESS.some((cap) => active.has(cap))
      ? "administrator"
      : "user";
  if (ownerRevision) {
    BUSINESS.forEach((cap) => active.add(cap));
    active.add("platform:admins:assign");
  }
  OWN_CAPABILITIES.forEach((cap) => active.add(cap));
  const stateRevision = row.state_revision ?? "ungranted";
  const principal: AccountPrincipal = Object.freeze({
    kind: "account",
    accountId,
    dataOwner: accountId,
    username: accountDisplayNames(db, {
      accountId,
      usernameNormalized: row.username ?? "",
      usernameDisplay: row.display_username,
    }).usernameDisplay!,
    role,
    capabilities: Object.freeze(
      knownCapabilities.filter((cap) => active.has(cap)),
    ),
    grantRevision: grantRevision(stateRevision, ownerRevision),
  });
  return { principal, stateRevision, ownerRevision };
}

export function lifecycleFromRow(row: {
  lifecycle_state?: string | null;
  lifecycle_revision?: string | null;
}): { state: "active" | "deactivated"; revision: string | null } {
  if (row.lifecycle_state == null && row.lifecycle_revision == null)
    return { state: "active", revision: null };
  if (
    !["active", "deactivated"].includes(row.lifecycle_state ?? "") ||
    !uuid.safeParse(row.lifecycle_revision).success
  )
    throw new AccessError("UNAVAILABLE", 503, true);
  return {
    state: row.lifecycle_state as "active" | "deactivated",
    revision: row.lifecycle_revision!,
  };
}

// Populate the request-scoped authority slot from a session JOIN that already
// observed grants. Callers still re-read after a live identity fence.
export function rememberAccountAuthorityRow(
  db: D1Database,
  accountId: string,
  row: AuthoritySqlRow & {
    lifecycle_state?: string | null;
    lifecycle_revision?: string | null;
  },
): Promise<AuthorityRecord | null> {
  if (!uuid.safeParse(accountId).success) return Promise.resolve(null);
  return inflightReadOn(db, `account-authority:${accountId}`, () => {
    try {
      return Promise.resolve(
        assembleAuthority(db, accountId, row, lifecycleFromRow(row)),
      );
    } catch (error) {
      if (error instanceof AccessError) throw error;
      throw new AccessError("UNAVAILABLE", 503, true);
    }
  });
}

async function readAccountAuthorityNow(
  db: D1Database,
  accountId: string,
  signal?: AbortSignal,
): Promise<AuthorityRecord | null> {
  assertAccessReadActive(signal);
  if (hasLegacyOwnerBridge(db)) await readLegacyOwnerBinding(db);
  assertAccessReadActive(signal);
  try {
    let lifecycle: Awaited<ReturnType<typeof accountLifecycleState>>;
    let row: AuthoritySqlRow | null;
    if (accountLifecycleEnabled(db)) {
      const [lifeRow, authRow] = await Promise.all([
        db
          .prepare(
            "SELECT state,revision FROM account_lifecycle WHERE user_id=?",
          )
          .bind(accountId)
          .first<{ state: string; revision: string }>(),
        db.prepare(authoritySql).bind(accountId).first<AuthoritySqlRow>(),
      ]);
      assertAccessReadActive(signal);
      if (!lifeRow) lifecycle = { state: "active" as const, revision: null };
      else if (
        !["active", "deactivated"].includes(lifeRow.state) ||
        !uuid.safeParse(lifeRow.revision).success
      )
        throw new AccessError("UNAVAILABLE", 503, true);
      else
        lifecycle = {
          state: lifeRow.state as "active" | "deactivated",
          revision: lifeRow.revision,
        };
      row = authRow;
    } else {
      lifecycle = await accountLifecycleState(db, accountId, signal);
      assertAccessReadActive(signal);
      row = await db.prepare(authoritySql).bind(accountId).first();
    }
    assertAccessReadActive(signal);
    if (!row) return null;
    return assembleAuthority(
      db,
      accountId,
      { ...row, id: accountId },
      lifecycle,
    );
  } catch {
    throw new AccessError("UNAVAILABLE", 503, true);
  }
}

// For TypeScript consumers. Reset's ESM service uses the same static predicates
// inside every read/sign/redeem/final CAS, never only in its displayed list.
export function unprivilegedAccountSql(alias = "auth_users") {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(alias))
    throw new Error("INVALID_SQL_ALIAS");
  return `NOT EXISTS(SELECT 1 FROM platform_owner WHERE user_id=${alias}.id)
    AND NOT EXISTS(SELECT 1 FROM account_capability_grants WHERE user_id=${alias}.id AND revoked_at IS NULL AND capability IN ('business:manage','business:body:read','platform:admins:assign'))
    AND NOT EXISTS(SELECT 1 FROM account_legacy_owner_map WHERE account_id=${alias}.id)`;
}

export type AdministratorAssignmentReceipt = {
  contractVersion: typeof CONTRACT_VERSION;
  operationId: string;
  targetAccountId: string;
  administrator: boolean;
  grantRevision: string;
  requestHash: string;
};
type Refresher = {
  revalidate(
    principal: TrustedPrincipal,
    capability?: Capability,
  ): Promise<AccountPrincipal>;
};
const receiptSchema = z
  .object({
    contractVersion: z.literal(CONTRACT_VERSION),
    operationId: uuid,
    targetAccountId: uuid,
    administrator: z.boolean(),
    grantRevision: z
      .string()
      .regex(/^g:[A-Za-z0-9_-]{1,50}\.o:[A-Za-z0-9_-]{1,50}$/),
    requestHash: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
export async function accessRequestHash(value: unknown) {
  const canonical = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(canonical);
    if (input && typeof input === "object")
      return Object.fromEntries(
        Object.keys(input)
          .sort()
          .map((key) => [
            key,
            canonical((input as Record<string, unknown>)[key]),
          ]),
      );
    return input;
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
const ASSIGN_ROUTE = "/api/local/v2/admins/assign";

export function createGrantManager(
  db: D1Database,
  identity: Refresher,
  options: { now?: () => Date } = {},
) {
  return {
    async assign(
      principal: TrustedPrincipal,
      raw: unknown,
    ): Promise<AdministratorAssignmentReceipt> {
      const actor = await identity.revalidate(
        principal,
        "platform:admins:assign",
      );
      const parsed = adminAssignmentSchema.safeParse(raw);
      if (!parsed.success) throw new AccessError("INVALID_INPUT", 422);
      const input = parsed.data;
      const requestHash = await accessRequestHash(input);
      try {
        const actorAuthority = await readAccountAuthority(db, actor.accountId);
        if (
          !actorAuthority ||
          actorAuthority.principal.role !== "platform_owner" ||
          actorAuthority.principal.grantRevision !== actor.grantRevision
        )
          throw new AccessError("FORBIDDEN");
        const readOperation = () =>
          db
            .prepare(
              "SELECT request_hash,receipt FROM account_access_operations WHERE actor_id=? AND route=? AND operation_id=?",
            )
            .bind(actor.accountId, ASSIGN_ROUTE, input.operationId)
            .first<{ request_hash: string; receipt: string }>();
        const receiptFrom = async (row: {
          request_hash: string;
          receipt: string;
        }) => {
          if (row.request_hash !== requestHash)
            throw new AccessError("IDEMPOTENCY_CONFLICT", 409);
          const envelope = JSON.parse(row.receipt);
          if (
            !envelope ||
            typeof envelope !== "object" ||
            Object.keys(envelope).length !== 2 ||
            !Object.hasOwn(envelope, "receipt") ||
            !Object.hasOwn(envelope, "auditEvent")
          )
            throw new AccessError("UNAVAILABLE", 503, true);
          const parsedReceipt = receiptSchema.safeParse(envelope.receipt);
          if (!parsedReceipt.success)
            throw new AccessError("UNAVAILABLE", 503, true);
          const receipt = parsedReceipt.data;
          if (
            !receipt ||
            receipt.contractVersion !== CONTRACT_VERSION ||
            receipt.operationId !== input.operationId ||
            receipt.targetAccountId !== input.targetAccountId ||
            receipt.administrator !== input.administrator ||
            receipt.requestHash !== requestHash ||
            typeof receipt.grantRevision !== "string" ||
            !envelope.auditEvent ||
            envelope.auditEvent.actorId !== actor.accountId ||
            envelope.auditEvent.targetId !== input.targetAccountId ||
            envelope.auditEvent.targetRevision !== receipt.grantRevision ||
            envelope.auditEvent.action !== "administrator_assignment" ||
            envelope.auditEvent.phase !== "succeeded"
          )
            throw new AccessError("UNAVAILABLE", 503, true);
          const audit = await db
            .prepare("SELECT * FROM account_admin_audit WHERE event_id=?")
            .bind(envelope.auditEvent.eventId)
            .first();
          if (!auditRowMatches(envelope.auditEvent, audit))
            throw new AccessError("UNAVAILABLE", 503, true);
          return receipt;
        };
        const existing = await readOperation();
        if (existing) return receiptFrom(existing);
        const target = await readAccountAuthority(db, input.targetAccountId);
        if (!target) throw new AccessError("NOT_FOUND", 404);
        if (target.principal.role === "platform_owner")
          throw new AccessError("FORBIDDEN");
        if (target.principal.grantRevision !== input.expectedRevision)
          throw new AccessError("REVISION_CONFLICT", 409);
        const next = crypto.randomUUID(),
          auditId = crypto.randomUUID(),
          time = (options.now?.() ?? new Date()).toISOString();
        const receipt: AdministratorAssignmentReceipt = {
          contractVersion: CONTRACT_VERSION,
          operationId: input.operationId,
          targetAccountId: input.targetAccountId,
          administrator: input.administrator,
          grantRevision: grantRevision(next, null),
          requestHash,
        };
        const auditEvent: AuditEvent = {
          eventId: auditId,
          requestId: input.operationId,
          action: "administrator_assignment",
          phase: "succeeded",
          actorId: actor.accountId,
          grantRevision: actor.grantRevision,
          targetOwner: input.targetAccountId,
          targetKind: "account",
          targetId: input.targetAccountId,
          targetRevision: receipt.grantRevision,
          page: null,
          purpose: null,
          reason: null,
          createdAt: time,
        };
        const auditPlan = auditInsert(auditEvent);
        const envelope = JSON.stringify({ receipt, auditEvent });
        const gate =
          "EXISTS(SELECT 1 FROM account_access_operations WHERE actor_id=? AND route=? AND operation_id=? AND request_hash=? AND receipt=?)";
        const gateValues = [
          actor.accountId,
          ASSIGN_ROUTE,
          input.operationId,
          requestHash,
          envelope,
        ];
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
        const statement = (sql: string, values: (string | number | null)[]) =>
          db.prepare(sql).bind(...values);
        // Only the operation which won BOTH authority/CAS checks creates the gate.
        // Every subsequent mutation is gated; zero-row CAS is not batch rollback.
        const batch = [
          statement(
            `INSERT INTO account_access_operations(actor_id,route,operation_id,request_hash,receipt,created_at)
           SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM platform_owner WHERE singleton=1 AND user_id=? AND revision=?)
           AND COALESCE((SELECT revision FROM account_grant_state WHERE user_id=?),'ungranted')=?
           AND EXISTS(SELECT 1 FROM auth_users WHERE id=? AND role='user'
             ${accountLifecycleEnabled(db) ? "AND NOT EXISTS(SELECT 1 FROM account_lifecycle WHERE user_id=auth_users.id AND state!='active')" : ""})
           AND NOT EXISTS(SELECT 1 FROM platform_owner WHERE user_id=?)
           AND COALESCE((SELECT revision FROM account_grant_state WHERE user_id=?),'ungranted')=?
           ON CONFLICT(actor_id,route,operation_id) DO NOTHING`,
            [
              ...gateValues.slice(0, 4),
              envelope,
              time,
              actor.accountId,
              actorAuthority.ownerRevision,
              actor.accountId,
              actorAuthority.stateRevision,
              input.targetAccountId,
              input.targetAccountId,
              input.targetAccountId,
              target.stateRevision,
            ],
          ),
          statement(
            `INSERT INTO account_grant_state(user_id,revision) SELECT ?,? WHERE ${gate} ON CONFLICT(user_id) DO UPDATE SET revision=excluded.revision`,
            [input.targetAccountId, next, ...gateValues],
          ),
        ];
        for (const capability of BUSINESS)
          batch.push(
            statement(
              `INSERT INTO account_capability_grants(user_id,capability,revision,revoked_at) SELECT ?,?,?,? WHERE ${gate} AND ${stateReady}
             ON CONFLICT(user_id,capability) DO UPDATE SET revision=excluded.revision,revoked_at=excluded.revoked_at`,
              [
                input.targetAccountId,
                capability,
                next,
                input.administrator ? null : time,
                ...gateValues,
                ...stateValues,
              ],
            ),
          );
        batch.push(
          statement(
            `UPDATE account_capability_grants SET revision=? WHERE user_id=? AND ${gate} AND ${stateReady}`,
            [next, input.targetAccountId, ...gateValues, ...stateValues],
          ),
          statement(
            // Tickets issued before a privilege transition must never revive
            // after a later demotion. Revoke in the same authority transaction.
            `DELETE FROM auth_password_reset_tokens WHERE user_id=? AND ${gate} AND ${stateReady} AND ${businessReady}`,
            [
              input.targetAccountId,
              ...gateValues,
              ...stateValues,
              ...businessValues,
            ],
          ),
          statement(
            `INSERT INTO account_admin_audit(${auditColumns.join(",")}) SELECT ${auditPlan.bindings.map(() => "?").join(",")} WHERE ${gate} AND ${stateReady} AND ${businessReady}`,
            [
              ...auditPlan.bindings,
              ...gateValues,
              ...stateValues,
              ...businessValues,
            ],
          ),
          statement(
            // Deliberately hit the operation's existing PK if any gated write was
            // ignored or altered. This aborts the entire D1 batch, not only reply.
            `INSERT INTO account_access_operations(actor_id,route,operation_id,request_hash,receipt,created_at)
           SELECT ?,?,?,?,?,? WHERE ${gate} AND NOT(${stateReady} AND ${businessReady}
           AND EXISTS(SELECT 1 FROM account_admin_audit WHERE ${auditColumns.map((column) => `${column} IS ?`).join(" AND ")})
           AND NOT EXISTS(SELECT 1 FROM auth_password_reset_tokens WHERE user_id=?))`,
            [
              actor.accountId,
              ASSIGN_ROUTE,
              input.operationId,
              requestHash,
              envelope,
              time,
              ...gateValues,
              ...stateValues,
              ...businessValues,
              ...auditPlan.bindings,
              input.targetAccountId,
            ],
          ),
        );
        const results = await db.batch(batch);
        if (results.some((result) => result.success !== true))
          throw new AccessError("UNAVAILABLE", 503, true);
        const saved = await readOperation();
        if (!saved) throw new AccessError("REVISION_CONFLICT", 409);
        return receiptFrom(saved);
      } catch (error) {
        if (error instanceof AccessError) throw error;
        throw new AccessError("UNAVAILABLE", 503, true);
      }
    },
  };
}
