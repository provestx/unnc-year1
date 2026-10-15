import { z } from "zod";
import { uuid } from "../../lib/stage2-contracts";
import { canonical, requestHash } from "../../lib/intake/primitives";
import {
  LegacyOwnerError,
  legacyOwnerActivationReceiptSchema,
  legacyOwnerAuditSchema,
  type LegacyOwnerAuditEvent,
} from "../../lib/access/legacy-owner";
import {
  ownerRollbackEnvelopeSchema,
  ownerRollbackManifestSchema,
  ownerRollbackManifestHash,
  ownerRollbackPhaseRequestHash,
  type OwnerRollbackEnvelope,
  type OwnerRollbackManifest,
  type OwnerRollbackPhase,
  type OwnerRollbackPreflightPort,
  type OwnerRollbackReceipt,
  type OwnerRollbackSqlCheck,
} from "../../lib/access/owner-rollback";
import {
  legacyOwnerAuditColumns,
  legacyOwnerAuditInsert,
  legacyOwnerAuditRowMatches,
} from "./legacy-owner";
import {
  assertReleaseOfflineAuthority,
  assertReleaseBackupPreflight,
  assertReleaseSyntheticAccountScope,
  executeMaintenanceBatch,
  maintenanceClosedChecks,
  type ReleaseOfflineAuthority,
} from "./release-maintenance";
import {
  productionOwnerOperationBinding,
  type ProductionOwnerOperationAuthority,
} from "../production-owner-operations";

export * from "../../lib/access/owner-rollback";
type AuthorityBinding = {
  db: D1Database;
  ids: readonly string[];
  preflight: OwnerRollbackPreflightPort;
  validate(): void;
  validateManifest?(manifest: OwnerRollbackManifest): void;
  execute(statements: readonly D1PreparedStatement[]): Promise<D1Result[]>;
};
export type OwnerRollbackAuthority = Readonly<object>;
const authorities = new WeakMap<object, AuthorityBinding>();
const SUBJECT = "legacy:admin";
const route = (phase: OwnerRollbackPhase) =>
  phase === "revoke" ? "owner_rollback_revoke" : "owner_rollback";
const unavailable = () => new LegacyOwnerError("UNAVAILABLE", 503, true);
type Predicate = { sql: string; bindings: readonly (string | number | null)[] };
type Operation = {
  actor_subject: string;
  route: string;
  operation_id: string;
  request_hash: string;
  binding_revision: string;
  receipt: string;
  created_at: string;
};
const operationColumns = [
  "actor_subject",
  "route",
  "operation_id",
  "request_hash",
  "binding_revision",
  "receipt",
  "created_at",
];
const operationPredicate = (op: Operation): Predicate => ({
  sql: `EXISTS(SELECT 1 FROM legacy_owner_operations WHERE ${operationColumns.map((c) => `${c} IS ?`).join(" AND ")})`,
  bindings: operationColumns.map((c) => op[c as keyof Operation]),
});
const and = (...items: readonly Predicate[]): Predicate => ({
  sql: items.map((p) => `(${p.sql})`).join(" AND "),
  bindings: items.flatMap((p) => [...p.bindings]),
});
const checksPredicate = (
  checks: readonly OwnerRollbackSqlCheck[],
): Predicate => {
  if (!checks.length) throw unavailable();
  return and(
    ...checks.map((check) => {
      if (
        !check ||
        !/^\s*SELECT\b/i.test(check.sql) ||
        check.sql.length > 25000 ||
        /;|--|\/\*|\*\//.test(check.sql) ||
        !Array.isArray(check.bindings) ||
        check.bindings.some(
          (v) =>
            v !== null &&
            typeof v !== "string" &&
            (typeof v !== "number" || !Number.isFinite(v)),
        )
      )
        throw unavailable();
      return { sql: `(${check.sql})=1`, bindings: check.bindings };
    }),
  );
};
const auditPredicate = (event: LegacyOwnerAuditEvent): Predicate => ({
  sql: `EXISTS(SELECT 1 FROM legacy_owner_audit WHERE ${legacyOwnerAuditColumns.map((c) => `${c} IS ?`).join(" AND ")})`,
  bindings: legacyOwnerAuditInsert(event).bindings,
});

// Explicit server-only construction. The opaque capability is not a principal,
// JSON field, username, environment switch or owner session. It is bound to the
// same isolated database and independently authorized maintenance controller.
export function bindOwnerRollbackAuthority(
  db: D1Database,
  options: {
    mode: "isolated-development";
    syntheticAccountIds: readonly string[];
    maintenanceAuthority: ReleaseOfflineAuthority;
    preflight: OwnerRollbackPreflightPort;
  },
): OwnerRollbackAuthority {
  if (
    options.mode !== "isolated-development" ||
    options.syntheticAccountIds.length !== 2 ||
    new Set(options.syntheticAccountIds).size !== 2 ||
    options.syntheticAccountIds.some((id) => !uuid.safeParse(id).success) ||
    typeof options.preflight?.checks !== "function"
  )
    throw new LegacyOwnerError("FORBIDDEN");
  assertReleaseOfflineAuthority(db, options.maintenanceAuthority);
  assertReleaseSyntheticAccountScope(
    db,
    options.maintenanceAuthority,
    options.syntheticAccountIds,
  );
  assertReleaseBackupPreflight(db, options.preflight);
  const authority = Object.freeze(
    Object.create(null),
  ) as OwnerRollbackAuthority;
  authorities.set(authority, {
    db,
    ids: Object.freeze([...options.syntheticAccountIds]),
    preflight: options.preflight,
    validate() {
      assertReleaseOfflineAuthority(db, options.maintenanceAuthority);
      assertReleaseBackupPreflight(db, options.preflight);
    },
    execute: (statements) =>
      executeMaintenanceBatch(db, options.maintenanceAuthority, statements),
  });
  return authority;
}
// The production path is fixed to one independently approved rollback plan.
// It does not expose the synthetic maintenance capability or accept a caller's
// arbitrary account scope, backup flags, SQL checks or replacement manifest.
export function bindProductionOwnerRollbackAuthority(
  db: D1Database,
  productionAuthority: ProductionOwnerOperationAuthority,
): OwnerRollbackAuthority {
  const approved = productionOwnerOperationBinding(db, productionAuthority);
  if (approved.record.action.kind !== "rollback")
    throw new LegacyOwnerError("FORBIDDEN");
  const manifest = approved.record.action.manifest;
  const token = Object.freeze(Object.create(null)) as OwnerRollbackAuthority;
  authorities.set(token, {
    db,
    ids: Object.freeze([
      manifest.binding.formerProvestAccountId,
      manifest.binding.destinyAccountId,
    ]),
    validate() {
      productionOwnerOperationBinding(db, productionAuthority);
    },
    validateManifest(value) {
      if (canonical(value) !== canonical(manifest))
        throw new LegacyOwnerError("FORBIDDEN");
    },
    preflight: Object.freeze({
      async checks(expected: { manifestHash: string; backupDigest: string }) {
        if (
          expected.manifestHash !== manifest.maintenance.manifestHash ||
          expected.backupDigest !== manifest.verifiedBackupDigest
        )
          throw new LegacyOwnerError("FORBIDDEN");
        // Existing independent assembly evidence certifies this backup digest;
        // the exact closed epoch is frozen in both winning and final SQL gates.
        return productionOwnerOperationBinding(
          db,
          productionAuthority,
        ).checks();
      },
    }),
    execute: (statements) =>
      productionOwnerOperationBinding(db, productionAuthority).batch(
        statements,
      ),
  });
  return token;
}
export function unbindOwnerRollbackAuthority(
  authority: OwnerRollbackAuthority,
) {
  authorities.delete(authority);
}
function bound(db: D1Database, authority: OwnerRollbackAuthority) {
  const binding = authorities.get(authority);
  if (!binding || binding.db !== db) throw new LegacyOwnerError("FORBIDDEN");
  binding.validate();
  return binding;
}

// No password, token hash, Secret, profile, answer or body participates in this
// digest. Enrollment removal and new phase history are checked independently,
// allowing the SAME authority fingerprint to fence both committed phases.
const metadataSql = `SELECT json_object(
  'grants',json((SELECT json_group_array(json_object('userId',user_id,'capability',capability,'revision',revision,'revokedAt',revoked_at))
    FROM (SELECT user_id,capability,revision,revoked_at FROM account_capability_grants ORDER BY user_id,capability))),
  'grantStates',json((SELECT json_group_array(json_object('userId',user_id,'revision',revision))
    FROM (SELECT user_id,revision FROM account_grant_state ORDER BY user_id))),
  'accountStates',json((SELECT json_group_array(json_object('userId',user_id,'state',state,'revision',revision,'updatedAt',updated_at))
    FROM (SELECT user_id,state,revision,updated_at FROM account_lifecycle WHERE user_id IN (?,?) ORDER BY user_id))),
  'nativeSessionCounts',json((SELECT json_group_array(json_object('userId',user_id,'role',role,'count',n))
    FROM (SELECT user_id,role,count(*) n FROM auth_sessions GROUP BY user_id,role ORDER BY COALESCE(user_id,''),role)))
) AS payload`;
export async function readOwnerRollbackAuthorityMetadata(
  db: D1Database,
  authority: OwnerRollbackAuthority | ReleaseOfflineAuthority,
  syntheticAccountIds?: readonly string[],
) {
  let ids: readonly string[];
  if (syntheticAccountIds) {
    if (
      syntheticAccountIds.length !== 2 ||
      new Set(syntheticAccountIds).size !== 2
    )
      throw new LegacyOwnerError("FORBIDDEN");
    assertReleaseSyntheticAccountScope(
      db,
      authority as ReleaseOfflineAuthority,
      syntheticAccountIds,
    );
    ids = syntheticAccountIds;
  } else ids = bound(db, authority).ids;
  const row = await db
    .prepare(metadataSql)
    .bind(...ids)
    .first<{ payload: string }>();
  if (!row || typeof row.payload !== "string") throw unavailable();
  let value: unknown;
  try {
    value = JSON.parse(row.payload);
  } catch {
    throw unavailable();
  }
  return { fingerprint: await requestHash(value), payload: row.payload };
}
const bindingPredicate = (manifest: OwnerRollbackManifest): Predicate => ({
  sql: `NOT EXISTS(SELECT 1 FROM platform_owner) AND
    (SELECT COUNT(*) FROM platform_legacy_owner)=1 AND EXISTS(
      SELECT 1 FROM platform_legacy_owner WHERE singleton=1 AND subject='legacy:admin'
      AND revision=? AND alias_enabled=1 AND former_account_id=? AND destiny_account_id=? AND evidence_ref=?)`,
  bindings: [
    manifest.binding.bindingRevision,
    manifest.binding.formerProvestAccountId,
    manifest.binding.destinyAccountId,
    manifest.binding.evidenceRef,
  ],
});
const namesPredicate = (
  manifest: OwnerRollbackManifest,
  restored: boolean,
): Predicate => {
  const b = manifest.binding,
    before = manifest.before;
  return {
    sql: `EXISTS(SELECT 1 FROM auth_users WHERE id=? AND role='user' AND username=? COLLATE BINARY)
      AND (SELECT COUNT(*) FROM account_profiles WHERE user_id=?)=?
      AND (SELECT display_username FROM account_profiles WHERE user_id=?) IS ?
      AND EXISTS(SELECT 1 FROM auth_users WHERE id=? AND role='user' AND username='destinyrr' COLLATE BINARY)
      AND (SELECT COUNT(*) FROM account_profiles WHERE user_id=?)=?
      AND (SELECT display_username FROM account_profiles WHERE user_id=?) IS ?
      AND NOT EXISTS(SELECT 1 FROM account_lifecycle WHERE user_id IN (?,?) AND state!='active')`,
    bindings: [
      b.formerProvestAccountId,
      restored ? before.formerLogin : "provestx",
      b.formerProvestAccountId,
      restored ? Number(before.formerProfileExists) : 1,
      b.formerProvestAccountId,
      restored ? before.formerDisplay : "Provestx",
      b.destinyAccountId,
      b.destinyAccountId,
      Number(before.destinyProfileExists),
      b.destinyAccountId,
      before.destinyDisplay,
      b.formerProvestAccountId,
      b.destinyAccountId,
    ],
  };
};
const enrollmentZero = (manifest: OwnerRollbackManifest): Predicate => ({
  sql: "NOT EXISTS(SELECT 1 FROM legacy_owner_sessions WHERE binding_revision=?)",
  bindings: [manifest.binding.bindingRevision],
});
const retired = (
  manifest: OwnerRollbackManifest,
  phase: OwnerRollbackPhase,
): Predicate => ({
  sql: "NOT EXISTS(SELECT 1 FROM legacy_owner_operations WHERE binding_revision=? AND route=?)",
  bindings: [manifest.binding.bindingRevision, route(phase)],
});
const collisionPredicate = (manifest: OwnerRollbackManifest): Predicate => ({
  sql: `NOT EXISTS(SELECT 1 FROM auth_users WHERE username=? COLLATE NOCASE AND id<>?)
    AND (? IS NULL OR NOT EXISTS(SELECT 1 FROM account_profiles WHERE display_username=? COLLATE NOCASE AND user_id<>?))`,
  bindings: [
    manifest.before.formerLogin,
    manifest.binding.formerProvestAccountId,
    manifest.before.formerDisplay,
    manifest.before.formerDisplay,
    manifest.binding.formerProvestAccountId,
  ],
});

export function createOwnerRollbackExecutor(
  db: D1Database,
  authority: OwnerRollbackAuthority,
) {
  bound(db, authority);
  const readOperation = (phase: OwnerRollbackPhase, operationId: string) =>
    db
      .prepare(
        "SELECT actor_subject,route,operation_id,request_hash,binding_revision,receipt,created_at FROM legacy_owner_operations WHERE actor_subject='legacy:admin' AND route=? AND operation_id=?",
      )
      .bind(route(phase), operationId)
      .first<Operation>();
  async function manifest(raw: OwnerRollbackManifest) {
    const binding = bound(db, authority);
    const parsed = ownerRollbackManifestSchema.safeParse(raw);
    if (!parsed.success) throw new LegacyOwnerError("INVALID_INPUT", 422);
    const value = parsed.data;
    binding.validateManifest?.(value);
    if (
      !binding.ids.includes(value.binding.formerProvestAccountId) ||
      !binding.ids.includes(value.binding.destinyAccountId)
    )
      throw new LegacyOwnerError("FORBIDDEN");
    if (
      (await ownerRollbackManifestHash(value)) !==
      value.maintenance.manifestHash
    )
      throw new LegacyOwnerError("INVALID_INPUT", 422);
    return value;
  }
  async function forward(value: OwnerRollbackManifest) {
    const op = await db
      .prepare(
        "SELECT actor_subject,route,operation_id,request_hash,binding_revision,receipt,created_at FROM legacy_owner_operations WHERE actor_subject='legacy:admin' AND route='owner_activation' AND operation_id=?",
      )
      .bind(value.forward.operationId)
      .first<Operation>();
    if (
      !op ||
      op.request_hash !== value.forward.requestHash ||
      op.binding_revision !== value.binding.bindingRevision
    )
      throw new LegacyOwnerError("REVISION_CONFLICT", 409);
    let envelope: {
      receipt: z.infer<typeof legacyOwnerActivationReceiptSchema>;
      auditEvent: LegacyOwnerAuditEvent;
    };
    try {
      envelope = z
        .object({
          receipt: legacyOwnerActivationReceiptSchema,
          auditEvent: legacyOwnerAuditSchema,
        })
        .strict()
        .parse(JSON.parse(op.receipt));
    } catch {
      throw unavailable();
    }
    const receipt = envelope.receipt,
      event = envelope.auditEvent;
    const expectedHash = await requestHash({
      input: {
        operationId: value.forward.operationId,
        expectedFormerLogin: value.before.formerLogin,
        expectedFormerDisplay: value.before.formerDisplay,
        expectedDestinyDisplay: value.before.destinyDisplay,
      },
      binding: value.binding,
    });
    if (
      expectedHash !== value.forward.requestHash ||
      receipt.operationId !== value.forward.operationId ||
      receipt.requestHash !== op.request_hash ||
      receipt.bindingRevision !== value.binding.bindingRevision ||
      receipt.formerAccountId !== value.binding.formerProvestAccountId ||
      receipt.destinyAccountId !== value.binding.destinyAccountId ||
      receipt.formerLogin !== "provestx" ||
      receipt.formerDisplay !== "Provestx" ||
      event.eventId === value.operationId ||
      event.requestId !== value.forward.operationId ||
      event.action !== "owner_activation" ||
      event.phase !== "succeeded" ||
      event.reason !== null ||
      event.bindingRevision !== value.binding.bindingRevision ||
      event.targetId !== value.binding.formerProvestAccountId ||
      event.targetOwner !== value.binding.formerProvestAccountId ||
      event.targetRevision !== value.binding.bindingRevision ||
      event.createdAt !== op.created_at
    )
      throw new LegacyOwnerError("REVISION_CONFLICT", 409);
    const row = await db
      .prepare("SELECT * FROM legacy_owner_audit WHERE event_id=?")
      .bind(event.eventId)
      .first();
    if (!legacyOwnerAuditRowMatches(event, row)) throw unavailable();
    return { op, event };
  }
  async function phaseEvidence(
    value: OwnerRollbackManifest,
    phase: OwnerRollbackPhase,
  ) {
    const op = await readOperation(phase, value.operationId);
    if (!op) return null;
    const hash = await ownerRollbackPhaseRequestHash(phase, value);
    if (op.request_hash !== hash)
      throw new LegacyOwnerError("IDEMPOTENCY_CONFLICT", 409);
    let envelope: OwnerRollbackEnvelope;
    try {
      envelope = ownerRollbackEnvelopeSchema.parse(JSON.parse(op.receipt));
    } catch {
      throw unavailable();
    }
    const receipt = envelope.receipt,
      event = envelope.auditEvent;
    if (
      canonical(envelope.manifest) !== canonical(value) ||
      op.actor_subject !== SUBJECT ||
      op.route !== route(phase) ||
      op.operation_id !== value.operationId ||
      op.binding_revision !== value.binding.bindingRevision ||
      receipt.operationId !== value.operationId ||
      receipt.planRevision !== value.planRevision ||
      receipt.phase !== phase ||
      receipt.requestHash !== hash ||
      receipt.manifestHash !== value.maintenance.manifestHash ||
      receipt.bindingRevision !== value.binding.bindingRevision ||
      receipt.formerAccountId !== value.binding.formerProvestAccountId ||
      receipt.destinyAccountId !== value.binding.destinyAccountId ||
      receipt.completedAt !== op.created_at ||
      event.requestId !== value.operationId ||
      event.action !== "owner_activation" ||
      event.phase !== "succeeded" ||
      event.reason !==
        (phase === "revoke" ? "OWNER_ROLLBACK_REVOKED" : "OWNER_ROLLBACK") ||
      event.bindingRevision !== value.binding.bindingRevision ||
      event.targetOwner !== value.binding.formerProvestAccountId ||
      event.targetId !== value.binding.formerProvestAccountId ||
      event.targetRevision !== value.planRevision ||
      event.createdAt !== op.created_at
    )
      throw unavailable();
    const audit = await db
      .prepare("SELECT * FROM legacy_owner_audit WHERE event_id=?")
      .bind(event.eventId)
      .first();
    if (!legacyOwnerAuditRowMatches(event, audit)) throw unavailable();
    return { op, envelope };
  }
  async function revokedProof(value: OwnerRollbackManifest) {
    const row = await db
      .prepare(
        "SELECT COUNT(*) remainingEnrollments FROM legacy_owner_sessions WHERE binding_revision=?",
      )
      .bind(value.binding.bindingRevision)
      .first<{ remainingEnrollments: number }>();
    if (row?.remainingEnrollments !== 0) throw unavailable();
    return {
      remainingEnrollments: 0 as const,
      ownerAuthorized: false as const,
    };
  }
  async function readback(
    value: OwnerRollbackManifest,
    phase: OwnerRollbackPhase,
  ) {
    const evidence = await phaseEvidence(value, phase);
    if (!evidence) return null;
    await revokedProof(value);
    if (phase === "restore") {
      const result = and(namesPredicate(value, true), {
        sql: "NOT EXISTS(SELECT 1 FROM platform_owner) AND NOT EXISTS(SELECT 1 FROM platform_legacy_owner)",
        bindings: [],
      });
      const checked = await db
        .prepare(`SELECT CASE WHEN ${result.sql} THEN 1 ELSE 0 END AS ready`)
        .bind(...result.bindings)
        .first<{ ready: number }>();
      if (checked?.ready !== 1) throw unavailable();
    }
    return evidence.envelope.receipt;
  }
  async function prepared(
    value: OwnerRollbackManifest,
    phase: OwnerRollbackPhase,
  ) {
    const binding = bound(db, authority);
    const closed = await maintenanceClosedChecks(db, value.maintenance);
    const backup = await binding.preflight.checks({
      manifestHash: value.maintenance.manifestHash,
      backupDigest: value.verifiedBackupDigest,
    });
    if (!backup.length) throw unavailable();
    const metadata = await readOwnerRollbackAuthorityMetadata(db, authority);
    if (metadata.fingerprint !== value.authorityMetadataFingerprint)
      throw new LegacyOwnerError("REVISION_CONFLICT", 409);
    const history = await forward(value);
    const first = await phaseEvidence(value, "revoke");
    if (phase === "restore" && !first)
      throw new LegacyOwnerError("REVISION_CONFLICT", 409);
    const historyAllowed = [
      history.event.eventId,
      ...(first ? [first.envelope.auditEvent.eventId] : []),
    ];
    const noNewHistory: Predicate = {
      sql: `NOT EXISTS(SELECT 1 FROM legacy_owner_operations WHERE binding_revision=? AND route NOT IN ('owner_activation','owner_rollback_revoke','owner_rollback'))
        AND NOT EXISTS(SELECT 1 FROM legacy_owner_audit WHERE binding_revision=? AND event_id NOT IN (${historyAllowed.map(() => "?").join(",")}))`,
      bindings: [
        value.binding.bindingRevision,
        value.binding.bindingRevision,
        ...historyAllowed,
      ],
    };
    const metadataPredicate: Predicate = {
      sql: `(${metadataSql})=?`,
      bindings: [...binding.ids, metadata.payload],
    };
    return {
      gate: and(
        checksPredicate(closed),
        checksPredicate(backup),
        metadataPredicate,
        operationPredicate(history.op),
        auditPredicate(history.event),
        bindingPredicate(value),
        namesPredicate(value, false),
        noNewHistory,
        retired(value, phase),
        ...(phase === "restore"
          ? [
              operationPredicate(first!.op),
              auditPredicate(first!.envelope.auditEvent),
              enrollmentZero(value),
              collisionPredicate(value),
            ]
          : []),
      ),
      closed: checksPredicate(closed),
      backup: checksPredicate(backup),
      metadata: metadataPredicate,
    };
  }
  async function inspect(raw: OwnerRollbackManifest) {
    const value = await manifest(raw);
    const revoked = await readback(value, "revoke");
    const restored = await readback(value, "restore");
    return {
      revoked,
      restored,
      nextPhase: restored
        ? ("complete" as const)
        : revoked
          ? ("restore" as const)
          : ("revoke" as const),
    };
  }
  async function dryRun(raw: OwnerRollbackManifest) {
    const value = await manifest(raw);
    const evidence = await inspect(value);
    if (evidence.nextPhase === "complete")
      return { mode: "dry_run" as const, ...evidence, ready: true };
    const p = await prepared(value, evidence.nextPhase);
    const row = await db
      .prepare(`SELECT CASE WHEN ${p.gate.sql} THEN 1 ELSE 0 END AS ready`)
      .bind(...p.gate.bindings)
      .first<{ ready: number }>();
    bound(db, authority);
    return { mode: "dry_run" as const, ...evidence, ready: row?.ready === 1 };
  }
  async function execute(
    raw: OwnerRollbackManifest,
    phase: OwnerRollbackPhase,
  ): Promise<OwnerRollbackReceipt> {
    const value = await manifest(raw);
    const old = await readback(value, phase);
    if (old) return old;
    const p = await prepared(value, phase);
    const hash = await ownerRollbackPhaseRequestHash(phase, value);
    const time = new Date().toISOString();
    const event: LegacyOwnerAuditEvent = legacyOwnerAuditSchema.parse({
      eventId: crypto.randomUUID(),
      requestId: value.operationId,
      action: "owner_activation",
      phase: "succeeded",
      actorSubject: SUBJECT,
      bindingRevision: value.binding.bindingRevision,
      targetOwner: value.binding.formerProvestAccountId,
      targetKind: "account",
      targetId: value.binding.formerProvestAccountId,
      targetRevision: value.planRevision,
      page: null,
      purpose: null,
      reason: phase === "revoke" ? "OWNER_ROLLBACK_REVOKED" : "OWNER_ROLLBACK",
      createdAt: time,
    });
    const receipt: OwnerRollbackReceipt = {
      schemaVersion: "unnc-owner-rollback-v1",
      operationId: value.operationId,
      planRevision: value.planRevision,
      phase,
      requestHash: hash,
      manifestHash: value.maintenance.manifestHash,
      bindingRevision: value.binding.bindingRevision,
      formerAccountId: value.binding.formerProvestAccountId,
      destinyAccountId: value.binding.destinyAccountId,
      remainingEnrollments: 0,
      ownerAuthorized: false,
      namesRestored: phase === "restore",
      completedAt: time,
    };
    const envelope = canonical(
      ownerRollbackEnvelopeSchema.parse({
        manifest: value,
        receipt,
        auditEvent: event,
      }),
    );
    const op: Operation = {
      actor_subject: SUBJECT,
      route: route(phase),
      operation_id: value.operationId,
      request_hash: hash,
      binding_revision: value.binding.bindingRevision,
      receipt: envelope,
      created_at: time,
    };
    const values = operationColumns.map((c) => op[c as keyof Operation]);
    const winning = operationPredicate(op);
    const statement = (sql: string, bindings: Predicate["bindings"]) =>
      db.prepare(sql).bind(...bindings);
    const insert = `INSERT INTO legacy_owner_operations(${operationColumns.join(",")}) SELECT ${values.map(() => "?").join(",")}`;
    const statements: D1PreparedStatement[] = [
      statement(`${insert} WHERE ${p.gate.sql}`, [
        ...values,
        ...p.gate.bindings,
      ]),
    ];
    if (phase === "revoke")
      statements.push(
        statement(
          `DELETE FROM legacy_owner_sessions WHERE binding_revision=? AND ${winning.sql}`,
          [value.binding.bindingRevision, ...winning.bindings],
        ),
      );
    else {
      statements.push(
        statement(
          `UPDATE auth_users SET username=? WHERE id=? AND role='user' AND username='provestx' COLLATE BINARY AND ${winning.sql}`,
          [
            value.before.formerLogin,
            value.binding.formerProvestAccountId,
            ...winning.bindings,
          ],
        ),
      );
      statements.push(
        value.before.formerProfileExists
          ? statement(
              `UPDATE account_profiles SET display_username=? WHERE user_id=? AND display_username='Provestx' COLLATE BINARY AND ${winning.sql}`,
              [
                value.before.formerDisplay,
                value.binding.formerProvestAccountId,
                ...winning.bindings,
              ],
            )
          : statement(
              `DELETE FROM account_profiles WHERE user_id=? AND display_username='Provestx' COLLATE BINARY AND ${winning.sql}`,
              [value.binding.formerProvestAccountId, ...winning.bindings],
            ),
      );
      statements.push(
        statement(
          `DELETE FROM platform_legacy_owner WHERE singleton=1 AND subject='legacy:admin' AND revision=? AND alias_enabled=1 AND former_account_id=? AND destiny_account_id=? AND evidence_ref=? AND ${winning.sql}`,
          [
            value.binding.bindingRevision,
            value.binding.formerProvestAccountId,
            value.binding.destinyAccountId,
            value.binding.evidenceRef,
            ...winning.bindings,
          ],
        ),
      );
    }
    const finalState = and(
      winning,
      enrollmentZero(value),
      p.closed,
      p.backup,
      p.metadata,
      namesPredicate(value, phase === "restore"),
      phase === "restore"
        ? {
            sql: "NOT EXISTS(SELECT 1 FROM platform_owner) AND NOT EXISTS(SELECT 1 FROM platform_legacy_owner)",
            bindings: [],
          }
        : bindingPredicate(value),
    );
    const audit = legacyOwnerAuditInsert(event);
    statements.push(
      statement(
        `INSERT INTO legacy_owner_audit(${legacyOwnerAuditColumns.join(",")}) SELECT ${audit.bindings.map(() => "?").join(",")} WHERE ${finalState.sql}`,
        [...audit.bindings, ...finalState.bindings],
      ),
    );
    const success = and(finalState, auditPredicate(event));
    // A zero-row winning INSERT is also a failure. Conditional INSERT of a NULL
    // NOT NULL actor forces SQL ABORT even when no new operation exists, rather
    // than relying on a successful SELECT returning false to undo earlier work.
    statements.push(
      statement(`${insert} WHERE NOT(${success.sql})`, [
        null,
        ...values.slice(1),
        ...success.bindings,
      ]),
    );
    bound(db, authority);
    try {
      const result = await bound(db, authority).execute(statements);
      if (result.some((row) => row.success !== true)) throw unavailable();
    } catch {
      // No automatic re-execution after unknown delivery. Exact immutable
      // evidence is the only way to recover an acknowledged result.
      bound(db, authority);
      const recovered = await readback(value, phase);
      if (recovered) return recovered;
      const competed = await db
        .prepare(
          "SELECT operation_id FROM legacy_owner_operations WHERE binding_revision=? AND route=?",
        )
        .bind(value.binding.bindingRevision, route(phase))
        .first();
      if (competed) throw new LegacyOwnerError("REVISION_CONFLICT", 409);
      throw unavailable();
    }
    const completed = await readback(value, phase);
    if (!completed) throw unavailable();
    return completed;
  }
  return {
    inspect,
    dryRun,
    revoke: (plan: OwnerRollbackManifest) => execute(plan, "revoke"),
    restore: (plan: OwnerRollbackManifest) => execute(plan, "restore"),
  };
}
