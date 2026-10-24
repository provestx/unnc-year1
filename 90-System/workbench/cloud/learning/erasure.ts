import { z } from "zod";
import {
  uuid,
  sha256,
  type TrustedPrincipal,
} from "../../lib/stage2-contracts";
import { canonical, requestHash } from "../../lib/intake/primitives";
import { AccessError } from "../access/grants";
import type { AccessIdentityPort } from "../access/identity";
import {
  learningErasureRequiredSchema,
  learningOperationGuards,
  normalizeErasureSql,
  operationUpdateGuard,
} from "./erasure-schema";
// Only read-only metadata/constants from the completed fixed operation. Never
// import or invoke its command runner to capture or validate recovery history.
import {
  fixedErasureSetup,
  fixedErasureTombstoneGuards,
} from "./fixed-erasure";
import fixedManifest from "./fixed-erasure-manifest.json" with { type: "json" };

export const erasureCategories = [
  "recall",
  "legacy_mastery",
  "drill",
  "understanding",
  "unknown",
] as const;
const categories = z
  .array(z.enum(erasureCategories))
  .min(1)
  .max(5)
  .refine((values) => new Set(values).size === values.length);
export const erasurePreviewInput = z
  .object({ ownerId: uuid, categories })
  .strict();
export const erasureExecuteInput = z
  .object({
    ownerId: uuid,
    planId: uuid,
    planHash: sha256,
    confirmation: z.string().max(200),
  })
  .strict();
export const erasureReceiptInput = z
  .object({ ownerId: uuid, planId: uuid })
  .strict();
export const erasureWarning =
  "永久擦除后不可恢复。重新预览会替代本人尚未执行的计划。保留课程资料、其他账号、账务和全站备份；线上正文清除不等于供应商备份销毁，不承诺备份已清。";
export const erasureConfirmation = (id: string, hash: string) =>
  `我确认不可恢复地永久擦除计划 ${id} ${hash}`;
const sqlNow =
  "(CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER))";
function fail(
  code:
    | "FORBIDDEN"
    | "INVALID_INPUT"
    | "REVISION_CONFLICT"
    | "UNAVAILABLE" = "UNAVAILABLE",
): never {
  throw new AccessError(
    code,
    code === "FORBIDDEN"
      ? 403
      : code === "INVALID_INPUT"
        ? 422
        : code === "REVISION_CONFLICT"
          ? 409
          : 503,
  );
}
const categorySql = `CASE json_extract(payload,'$.mode') WHEN 'recall' THEN 'recall' WHEN 'mastery' THEN 'legacy_mastery' WHEN 'drill' THEN 'drill' WHEN 'understanding' THEN 'understanding' ELSE 'unknown' END`;
type Check = { sql: string; bindings: readonly (string | number | null)[] };
const check = (condition: string, bindings: Check["bindings"] = []): Check => ({
  sql: `SELECT CASE WHEN (${condition}) THEN 1 ELSE json('learning-erasure-conflict') END`,
  bindings,
});
const statement = (sql: string, bindings: Check["bindings"] = []): Check => ({
  sql,
  bindings,
});
const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'";
const header = `json_object('version',1,'session',json_object('ownerId',owner_id,'sessionId',session_id,'revision',revision,'erased',json('true')))`;
const tombstoneHeader = `json_object('ownerId',owner_id,'sessionId',session_id,'revision',revision,'state','archived','createdAt',created_at,'updatedAt',updated_at,'erased',json('true'))`;
const callsSnapshotSql = `SELECT json_group_array(json_object('attempt_id',attempt_id,'owner_id',owner_id,'session_id',session_id,'state',state,'payload',payload)) FROM (SELECT * FROM private_learning_model_calls WHERE owner_id=? AND session_id IN (SELECT value FROM json_each(?)) ORDER BY attempt_id)`;

// One SELECT freezes the complete target set, all historical evidence, derived
// projections, billing and incoming links. Limits reject oversized plans rather
// than silently paginate. Body bytes are transient server memory, never a plan,
// log, response or audit payload. Already erased rows are excluded.
const snapshotSql = `WITH targets AS (
  SELECT * FROM private_learning_sessions WHERE owner_id=? AND json_extract(payload,'$.erased') IS NOT 1
    AND (${categorySql}) IN (SELECT value FROM json_each(?))
), ops AS (
  SELECT o.* FROM private_learning_operations o JOIN targets t ON t.owner_id=o.owner_id AND t.session_id=o.session_id
), ids AS (
  SELECT session_id AS id FROM targets
  UNION SELECT json_extract(a.value,'$.answerId') FROM targets t,json_each(t.payload,'$.answers') a
  UNION SELECT json_extract(a.value,'$.answerId') FROM ops o,json_each(o.evidence,'$.session.answers') a
), refs AS (
  SELECT s.owner_id,s.session_id,s.revision FROM private_learning_sessions s
    WHERE json_extract(s.payload,'$.erased') IS NOT 1 AND s.session_id NOT IN (SELECT session_id FROM targets)
      AND EXISTS(SELECT 1 FROM json_tree(s.payload) j WHERE j.type='text' AND j.value IN (SELECT id FROM ids))
  UNION SELECT o.owner_id,o.session_id,o.revision FROM private_learning_operations o
    WHERE o.session_id NOT IN (SELECT session_id FROM targets)
      AND EXISTS(SELECT 1 FROM json_tree(o.evidence) j WHERE j.type='text' AND j.value IN (SELECT id FROM ids))
)
SELECT json_object(
  'sessions',json((SELECT json_group_array(json_object('owner_id',owner_id,'session_id',session_id,'revision',revision,'state',state,'created_at',created_at,'updated_at',updated_at,'payload',payload)) FROM (SELECT * FROM targets ORDER BY session_id LIMIT 101))),
  'operations',json((SELECT json_group_array(json_object('owner_id',owner_id,'route',route,'operation_id',operation_id,'request_hash',request_hash,'session_id',session_id,'revision',revision,'receipt',receipt,'evidence',evidence)) FROM (SELECT * FROM ops ORDER BY route,operation_id LIMIT 1001))),
  'projections',json((SELECT json_group_array(json_object('owner_id',owner_id,'mastery_key',mastery_key,'revision',revision,'session_id',session_id,'payload',payload)) FROM (SELECT p.* FROM private_learning_mastery p JOIN targets t ON t.owner_id=p.owner_id AND t.session_id=p.session_id ORDER BY mastery_key LIMIT 1001))),
  'calls',json((SELECT json_group_array(json_object('attempt_id',attempt_id,'owner_id',owner_id,'session_id',session_id,'state',state,'payload',payload)) FROM (SELECT c.* FROM private_learning_model_calls c JOIN targets t ON t.owner_id=c.owner_id AND t.session_id=c.session_id ORDER BY attempt_id LIMIT 1001))),
  'incomingLinks',(SELECT COUNT(*) FROM refs),
  'taskLinks',(SELECT COUNT(*) FROM workbench_snapshot w WHERE EXISTS(SELECT 1 FROM json_tree(w.payload) j WHERE j.type='text' AND (j.value IN (SELECT id FROM ids) OR j.value IN (SELECT 'site_'||id FROM ids))))
) AS payload`;

type Row = Record<string, string>;
type Snapshot = {
  sessions: Row[];
  operations: Row[];
  projections: Row[];
  calls: Row[];
  incomingLinks: number;
  taskLinks: number;
};
const parsed = (value: string) => JSON.parse(value);
const classify = (mode: unknown): (typeof erasureCategories)[number] =>
  mode === "mastery"
    ? "legacy_mastery"
    : mode === "recall" || mode === "drill" || mode === "understanding"
      ? mode
      : "unknown";
function summarize(snapshot: Snapshot) {
  const blockers: string[] = [];
  const sessions = snapshot.sessions.map((row) => {
    const value = parsed(row.payload);
    if (
      !Array.isArray(value.answers) ||
      value.answers.some(
        (a: { answerId?: string }) => !uuid.safeParse(a?.answerId).success,
      )
    )
      fail();
    const job = value.job;
    if (
      job != null &&
      (!["complete", "failed", "cancelled"].includes(job.state) ||
        job.delivery === "possibly_sent")
    )
      blockers.push("BACKGROUND_UNSETTLED");
    return {
      sessionId: row.session_id,
      revision: row.revision,
      category: classify(value.mode),
      state: row.state,
      answers: value.answers.length,
      reports: value.answers.filter(
        (a: { grade?: { report?: unknown } }) => a.grade?.report != null,
      ).length,
    };
  });
  if (snapshot.calls.some((c) => c.state !== "complete"))
    blockers.push("MODEL_CALL_UNSETTLED");
  if (snapshot.incomingLinks) blockers.push("RELATED_RECORDS_OUTSIDE_PLAN");
  if (snapshot.taskLinks) blockers.push("RELATED_TASKS_PRESERVED");
  if (!sessions.length) blockers.push("EMPTY_SELECTION");
  return {
    sessions,
    counts: {
      sessions: sessions.length,
      answers: sessions.reduce((n, s) => n + s.answers, 0),
      reports: sessions.reduce((n, s) => n + s.reports, 0),
      evidenceSnapshots: snapshot.operations.length,
      evidenceAnswerCopies: snapshot.operations.reduce(
        (n, o) => n + (parsed(o.evidence).session?.answers?.length ?? 0),
        0,
      ),
      evidenceReportCopies: snapshot.operations.reduce(
        (n, o) =>
          n +
          (parsed(o.evidence).session?.answers?.filter(
            (a: { grade?: { report?: unknown } }) => a.grade?.report != null,
          ).length ?? 0),
        0,
      ),
      projections: snapshot.projections.length,
      preservedModelCalls: snapshot.calls.length,
      unknownModelCalls: snapshot.calls.filter((c) => c.state === "unknown")
        .length,
      pendingModelCalls: snapshot.calls.filter((c) => c.state === "pending")
        .length,
      incomingLinks: snapshot.incomingLinks,
      taskLinks: snapshot.taskLinks,
    },
    blockers: [...new Set(blockers)],
  };
}
type Summary = ReturnType<typeof summarize>;
const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const countsSchema = z
  .object({
    sessions: count.max(100),
    answers: count,
    reports: count,
    evidenceSnapshots: count.max(1000),
    evidenceAnswerCopies: count,
    evidenceReportCopies: count,
    projections: count.max(1000),
    preservedModelCalls: count.max(1000),
    unknownModelCalls: count,
    pendingModelCalls: count,
    incomingLinks: count,
    taskLinks: count,
  })
  .strict();
const manifestSchema = z
  .object({
    version: z.literal(1),
    planId: uuid,
    ownerId: uuid,
    sessionHash: sha256,
    authorityRevision: z.string().min(1).max(150),
    accessRevision: uuid,
    categories,
    createdMs: count,
    expiresMs: count,
    snapshotHash: sha256,
    callsHash: sha256,
    sessions: z
      .array(
        z
          .object({
            sessionId: uuid,
            revision: uuid,
            category: z.enum(erasureCategories),
            state: z.enum(["active", "archived"]),
            answers: count,
            reports: count,
          })
          .strict(),
      )
      .max(100),
    counts: countsSchema,
    blockers: z
      .array(
        z.enum([
          "BACKGROUND_UNSETTLED",
          "MODEL_CALL_UNSETTLED",
          "RELATED_RECORDS_OUTSIDE_PLAN",
          "RELATED_TASKS_PRESERVED",
          "EMPTY_SELECTION",
        ]),
      )
      .max(5),
  })
  .strict();
const receiptSchema = z
  .object({
    version: z.literal(1),
    status: z.literal("erased"),
    planId: uuid,
    planHash: sha256,
    ownerId: uuid,
    counts: countsSchema,
    erasedAt: z.string().datetime(),
    backupDisposition: z.literal("retained-not-destroyed"),
  })
  .strict();
type Manifest = Summary & {
  version: 1;
  planId: string;
  ownerId: string;
  sessionHash: string;
  authorityRevision: string;
  accessRevision: string;
  categories: (typeof erasureCategories)[number][];
  createdMs: number;
  expiresMs: number;
  snapshotHash: string;
  callsHash: string;
};
type PlanRow = {
  plan_id: string;
  owner_id: string;
  plan_hash: string;
  manifest: string;
  receipt: string | null;
};

export function createLearningErasure(
  db: D1Database,
  identity: AccessIdentityPort,
) {
  async function batch(checks: readonly Check[]) {
    const result = await db.batch(
      checks.map((s) => db.prepare(s.sql).bind(...s.bindings)),
    );
    if (result.length !== checks.length || result.some((s) => !s.success))
      fail();
  }
  async function ready() {
    const rows = await db
      .prepare(
        "SELECT name,sql FROM sqlite_schema WHERE type IN ('table','trigger')",
      )
      .all<{ name: string; sql: string }>();
    if (!rows.success) fail();
    const actual = new Map(
      rows.results.map((r) => [r.name, normalizeErasureSql(r.sql)]),
    );
    for (const sql of learningErasureRequiredSchema) {
      const name = sql.match(/^CREATE (?:TABLE|TRIGGER) ([a-z_]+)/)![1];
      if (actual.get(name) !== normalizeErasureSql(sql)) fail();
    }
    return learningErasureRequiredSchema.map((sql) => {
      const name = sql.match(/^CREATE (?:TABLE|TRIGGER) ([a-z_]+)/)![1];
      return check("(SELECT sql FROM sqlite_schema WHERE name=?) IS ?", [
        name,
        rows.results.find((r) => r.name === name)!.sql,
      ]);
    });
  }
  async function actor(principal: TrustedPrincipal, ownerId?: string) {
    const browserHash = await identity.browserSessionHash(principal);
    const fresh = await identity.revalidate(principal, "own:learning:write");
    if (
      fresh.kind !== "account" ||
      fresh.dataOwner !== fresh.accountId ||
      !uuid.safeParse(fresh.accountId).success ||
      (ownerId && ownerId !== fresh.accountId)
    )
      fail("FORBIDDEN");
    const guards = await identity.transactionChecks(fresh);
    // transactionChecks requires the original, server-issued principal context.
    if (!guards.length) fail("FORBIDDEN");
    return { fresh, guards, browserHash };
  }
  async function access(ownerId: string) {
    const row = await db
      .prepare(
        `SELECT revision,expires_ms,${sqlNow} AS now_ms FROM private_learning_erasure_access WHERE owner_id=?`,
      )
      .bind(ownerId)
      .first<{ revision: string; expires_ms: number; now_ms: number }>();
    if (
      !row ||
      !uuid.safeParse(row.revision).success ||
      !Number.isSafeInteger(row.expires_ms) ||
      row.expires_ms <= row.now_ms
    )
      fail("FORBIDDEN");
    return row;
  }
  const identityChecks = (guards: readonly Check[]) =>
    guards.map((g) => check(`(SELECT * FROM (${g.sql}))=1`, g.bindings));
  const accessCheck = (ownerId: string, revision: string) =>
    check(
      `EXISTS(SELECT 1 FROM private_learning_erasure_access WHERE owner_id=? AND revision=? AND expires_ms>${sqlNow})`,
      [ownerId, revision],
    );
  async function snapshot(ownerId: string, selected: Manifest["categories"]) {
    const bindings = [ownerId, JSON.stringify(selected)];
    const row = await db
      .prepare(snapshotSql)
      .bind(...bindings)
      .first<{ payload: string }>();
    if (!row || new TextEncoder().encode(row.payload).byteLength > 1_000_000)
      fail();
    const data = parsed(row.payload) as Snapshot;
    if (
      data.sessions.length > 100 ||
      data.operations.length > 1000 ||
      data.projections.length > 1000 ||
      data.calls.length > 1000
    )
      fail("INVALID_INPUT");
    return { data, raw: row.payload, bindings };
  }
  const readPlan = (id: string, ownerId: string) =>
    db
      .prepare(
        "SELECT * FROM private_learning_erasure_plans WHERE plan_id=? AND owner_id=?",
      )
      .bind(id, ownerId)
      .first<PlanRow>();
  async function verifiedPlan(row: PlanRow | null, ownerId: string) {
    if (!row || row.owner_id !== ownerId) fail("FORBIDDEN");
    const result = manifestSchema.safeParse(parsed(row.manifest));
    if (!result.success) fail();
    const manifest = result.data;
    if (
      manifest.planId !== row.plan_id ||
      manifest.ownerId !== ownerId ||
      (await requestHash(manifest)) !== row.plan_hash
    )
      fail();
    return { row, manifest };
  }
  const view = (m: Manifest, hash: string) => ({
    planId: m.planId,
    ownerId: m.ownerId,
    planHash: hash,
    categories: m.categories,
    expiresAt: new Date(m.expiresMs).toISOString(),
    sessions: m.sessions,
    counts: m.counts,
    blockers: m.blockers,
    executable: !m.blockers.length,
    warning: erasureWarning,
    confirmation: erasureConfirmation(m.planId, hash),
  });
  async function verifyResult(m: Manifest, receipt: string) {
    await ready();
    const result = receiptSchema.safeParse(parsed(receipt));
    if (!result.success) fail();
    const body = result.data;
    if (
      body.planId !== m.planId ||
      body.ownerId !== m.ownerId ||
      body.planHash !== (await requestHash(m)) ||
      canonical(body.counts) !== canonical(m.counts)
    )
      fail();
    const ids = m.sessions.map((s) => s.sessionId);
    const bindings = [m.ownerId, JSON.stringify(ids)];
    await batch([
      check(
        `(SELECT COUNT(*) FROM private_learning_sessions WHERE owner_id=? AND session_id IN (SELECT value FROM json_each(?)) AND state='archived' AND payload=${tombstoneHeader})=?`,
        [...bindings, ids.length],
      ),
      check(
        `(SELECT COUNT(*) FROM private_learning_operations WHERE owner_id=? AND session_id IN (SELECT value FROM json_each(?)) AND evidence=${header})=?`,
        [...bindings, m.counts.evidenceSnapshots],
      ),
      check(
        "NOT EXISTS(SELECT 1 FROM private_learning_mastery WHERE owner_id=? AND session_id IN (SELECT value FROM json_each(?)))",
        bindings,
      ),
      check(
        "(SELECT COUNT(*) FROM private_learning_model_calls WHERE owner_id=? AND session_id IN (SELECT value FROM json_each(?)))=?",
        [...bindings, m.counts.preservedModelCalls],
      ),
    ]);
    const calls = await db
      .prepare(callsSnapshotSql)
      .bind(...bindings)
      .first<Record<string, string>>();
    if (!calls || (await requestHash(Object.values(calls)[0])) !== m.callsHash)
      fail();
    return body;
  }
  return {
    async accounts(principal: TrustedPrincipal) {
      const { fresh } = await actor(principal);
      await ready();
      await access(fresh.accountId);
      const result = await db
        .prepare(
          `SELECT (${categorySql}) AS category,COUNT(*) AS count FROM private_learning_sessions WHERE owner_id=? AND json_extract(payload,'$.erased') IS NOT 1 GROUP BY category ORDER BY category`,
        )
        .bind(fresh.accountId)
        .all<{ category: string; count: number }>();
      if (!result.success) fail();
      return {
        accounts: [{ ownerId: fresh.accountId, username: fresh.username }],
        categories: erasureCategories.map((category) => ({
          category,
          count:
            result.results.find((s) => s.category === category)?.count ?? 0,
        })),
        warning: erasureWarning,
      };
    },
    async preview(principal: TrustedPrincipal, input: unknown) {
      const request = erasurePreviewInput.safeParse(input);
      if (!request.success) fail("INVALID_INPUT");
      const { ownerId } = request.data;
      const selected = [...request.data.categories].sort();
      const { fresh, guards, browserHash } = await actor(principal, ownerId);
      const schemaChecks = await ready();
      const grant = await access(ownerId);
      const snap = await snapshot(ownerId, selected);
      const manifest: Manifest = {
        version: 1,
        planId: crypto.randomUUID(),
        ownerId,
        sessionHash: browserHash,
        authorityRevision: fresh.grantRevision,
        accessRevision: grant.revision,
        categories: selected,
        createdMs: grant.now_ms,
        expiresMs: Math.min(grant.now_ms + 120000, grant.expires_ms),
        snapshotHash: await requestHash(snap.raw),
        callsHash: await requestHash(JSON.stringify(snap.data.calls)),
        ...summarize(snap.data),
      };
      const hash = await requestHash(manifest);
      await batch([
        ...identityChecks(guards),
        ...schemaChecks,
        accessCheck(ownerId, grant.revision),
        check(`(${snapshotSql})=?`, [...snap.bindings, snap.raw]),
        // A fresh preview supersedes only this owner's unexecuted plan. Keep
        // completed receipts immutable without retaining abandoned previews.
        statement(
          "DELETE FROM private_learning_erasure_plans WHERE owner_id=? AND receipt IS NULL",
          [ownerId],
        ),
        statement(
          "INSERT INTO private_learning_erasure_plans(plan_id,owner_id,plan_hash,manifest) VALUES(?,?,?,?)",
          [manifest.planId, ownerId, hash, canonical(manifest)],
        ),
      ]);
      return view(manifest, hash);
    },
    async execute(principal: TrustedPrincipal, input: unknown) {
      const request = erasureExecuteInput.safeParse(input);
      if (!request.success) fail("INVALID_INPUT");
      const { ownerId, planId, planHash, confirmation } = request.data;
      if (confirmation !== erasureConfirmation(planId, planHash))
        fail("INVALID_INPUT");
      const { fresh, guards, browserHash } = await actor(principal, ownerId);
      const schemaChecks = await ready();
      const grant = await access(ownerId);
      const { row, manifest: m } = await verifiedPlan(
        await readPlan(planId, ownerId),
        ownerId,
      );
      if (
        row.plan_hash !== planHash ||
        m.sessionHash !== browserHash ||
        m.authorityRevision !== fresh.grantRevision ||
        m.accessRevision !== grant.revision
      )
        fail("FORBIDDEN");
      if (row.receipt) return verifyResult(m, row.receipt);
      if (
        m.blockers.length ||
        m.expiresMs <= grant.now_ms ||
        m.expiresMs > m.createdMs + 120000 ||
        m.createdMs > grant.now_ms
      )
        fail("REVISION_CONFLICT");
      const snap = await snapshot(ownerId, m.categories);
      if (
        (await requestHash(snap.raw)) !== m.snapshotHash ||
        summarize(snap.data).blockers.length
      )
        fail("REVISION_CONFLICT");
      const ids = m.sessions.map((s) => quote(s.sessionId)).join(",");
      const scope = `owner_id=${quote(ownerId)} AND session_id IN (${ids})`;
      const gate = `EXISTS(SELECT 1 FROM private_learning_erasure_plans WHERE plan_id=${quote(planId)} AND plan_hash=${quote(planHash)} AND receipt IS NULL AND json_extract(manifest,'$.expiresMs')>${sqlNow})`;
      const receipt = canonical({
        version: 1,
        status: "erased",
        planId,
        planHash,
        ownerId,
        counts: m.counts,
        erasedAt: new Date(grant.now_ms).toISOString(),
        backupDisposition: "retained-not-destroyed",
      });
      const statements: Check[] = [
        ...identityChecks(guards),
        ...schemaChecks,
        accessCheck(ownerId, grant.revision),
        check(gate),
        check(
          `NOT EXISTS(SELECT 1 FROM study_writer_lease WHERE id='study' AND expires_at>${sqlNow})`,
        ),
        check(
          "NOT EXISTS(SELECT 1 FROM task_sync_state WHERE id='site:maintenance') OR EXISTS(SELECT 1 FROM task_sync_state WHERE id='site:maintenance' AND json_valid(payload) AND json_type(payload,'$.enabled')='false')",
        ),
        check("(SELECT COUNT(*) FROM pragma_foreign_key_check)=0"),
        check(`(${snapshotSql})=?`, [...snap.bindings, snap.raw]),
        // Same reviewed atomic guard replacement as PR179, scoped to this
        // exact server-stored, confirmed plan. DELETE/REPLACE remain blocked.
        statement("DROP TRIGGER private_learning_operations_immutable_update"),
        statement(`CREATE TRIGGER private_learning_operations_immutable_update BEFORE UPDATE ON private_learning_operations
          WHEN NOT(OLD.owner_id=${quote(ownerId)} AND OLD.session_id IN (${ids}) AND ${gate}
            AND NEW.owner_id IS OLD.owner_id AND NEW.route IS OLD.route AND NEW.operation_id IS OLD.operation_id
            AND NEW.request_hash IS OLD.request_hash AND NEW.session_id IS OLD.session_id AND NEW.revision IS OLD.revision AND NEW.receipt IS OLD.receipt
            AND NEW.evidence=json_object('version',1,'session',json_object('ownerId',OLD.owner_id,'sessionId',OLD.session_id,'revision',OLD.revision,'erased',json('true'))))
          BEGIN SELECT RAISE(ABORT,'private-learning-operation-evidence-is-immutable'); END`),
        statement(
          `UPDATE private_learning_operations SET evidence=${header} WHERE ${scope}`,
        ),
        check(`changes()=${m.counts.evidenceSnapshots}`),
        statement(`DELETE FROM private_learning_mastery WHERE ${scope}`),
        check(`changes()=${m.counts.projections}`),
      ];
      for (const session of m.sessions) {
        const revision = crypto.randomUUID();
        const now = new Date(grant.now_ms).toISOString();
        statements.push(
          statement(
            `UPDATE private_learning_sessions SET revision=?,state='archived',updated_at=?,payload=json_object('ownerId',owner_id,'sessionId',session_id,'revision',?,'state','archived','createdAt',created_at,'updatedAt',?,'erased',json('true')) WHERE owner_id=? AND session_id=? AND revision=?`,
            [
              revision,
              now,
              revision,
              now,
              ownerId,
              session.sessionId,
              session.revision,
            ],
          ),
          check("changes()=1"),
        );
      }
      statements.push(
        statement("DROP TRIGGER private_learning_operations_immutable_update"),
        statement(operationUpdateGuard),
        check(
          `(SELECT COUNT(*) FROM private_learning_sessions WHERE ${scope} AND state='archived' AND payload=${tombstoneHeader})=${m.counts.sessions}`,
        ),
        check(
          `NOT EXISTS(SELECT 1 FROM private_learning_operations WHERE ${scope} AND evidence<>${header})`,
        ),
        check(
          `NOT EXISTS(SELECT 1 FROM private_learning_mastery WHERE ${scope})`,
        ),
        check(
          `(SELECT COUNT(*) FROM private_learning_model_calls WHERE ${scope})=${m.counts.preservedModelCalls}`,
        ),
        check(`(${callsSnapshotSql})=?`, [
          ownerId,
          JSON.stringify(m.sessions.map((s) => s.sessionId)),
          JSON.stringify(snap.data.calls),
        ]),
        check("(SELECT COUNT(*) FROM pragma_foreign_key_check)=0"),
        statement(
          "UPDATE private_learning_erasure_plans SET receipt=? WHERE plan_id=? AND owner_id=? AND plan_hash=? AND receipt IS NULL",
          [receipt, planId, ownerId, planHash],
        ),
        check("changes()=1"),
      );
      try {
        await batch(statements);
      } catch {
        // A lost response never starts a new operation, model call or refund.
        const saved = await readPlan(planId, ownerId);
        if (!saved?.receipt) fail("REVISION_CONFLICT");
        return verifyResult(m, saved.receipt);
      }
      const saved = await readPlan(planId, ownerId);
      if (!saved?.receipt) fail();
      return verifyResult(m, saved.receipt);
    },
    async receipt(principal: TrustedPrincipal, input: unknown) {
      const request = erasureReceiptInput.safeParse(input);
      if (!request.success) fail("INVALID_INPUT");
      await actor(principal, request.data.ownerId);
      await ready();
      const { row, manifest } = await verifiedPlan(
        await readPlan(request.data.planId, request.data.ownerId),
        request.data.ownerId,
      );
      return row.receipt
        ? verifyResult(manifest, row.receipt)
        : { status: "not-executed", planId: row.plan_id };
    },
  };
}
export type LearningErasure = ReturnType<typeof createLearningErasure>;

const reusableRetentionSchema = z
  .object({
    kind: z.literal("reusable"),
    planId: uuid,
    ownerId: uuid,
    planHash: sha256,
    manifestHash: sha256,
    receiptHash: sha256,
  })
  .strict();
const fixedRetentionSchema = z
  .object({
    kind: z.literal("fixed"),
    ownerId: uuid,
    manifestSha256: sha256,
    commandHash: sha256,
    callsHash: sha256,
  })
  .strict();
const retentionSchema = z
  .array(
    z.discriminatedUnion("kind", [
      reusableRetentionSchema,
      fixedRetentionSchema,
    ]),
  )
  .max(10001);
export type LearningErasureRetention = z.infer<typeof retentionSchema>;

const fixedReceiptSchema = z
  .object({
    version: z.literal(1),
    status: z.literal("erased"),
    ownerId: uuid,
    manifestSha256: sha256,
    sessions: count,
    answers: count,
    reports: count,
    redactedEvidence: count,
    removedMasteryProjections: count,
    preservedModelCalls: count,
    unknownModelCalls: count,
    erasedAt: z.string().datetime(),
    sourceSha: z.string().regex(/^[a-f0-9]{40}$/),
  })
  .strict();
const fixedCounts = {
  sessions: fixedManifest.sessions.length,
  answers: fixedManifest.sessions.reduce((n, s) => n + s.answers, 0),
  reports: fixedManifest.sessions.reduce((n, s) => n + s.reports, 0),
  redactedEvidence: fixedManifest.sessions.reduce(
    (n, s) => n + s.operationSnapshots,
    0,
  ),
  removedMasteryProjections: fixedManifest.sessions.reduce(
    (n, s) => n + s.masteryProjections,
    0,
  ),
  preservedModelCalls: fixedManifest.sessions.reduce(
    (n, s) => n + s.modelCalls,
    0,
  ),
  unknownModelCalls: fixedManifest.sessions.reduce(
    (n, s) => n + s.unknownModelCalls,
    0,
  ),
};
const fixedScope = [
  fixedManifest.ownerId,
  JSON.stringify(fixedManifest.sessions.map((s) => s.sessionId)),
];

// One read-only SELECT observes the fixed completion metadata, every target
// header/evidence count, current billing and schema together. No answer/report
// body is selected, and no approved/complete command is modified or executed.
async function captureFixedRetention(
  db: D1Database,
): Promise<z.infer<typeof fixedRetentionSchema>> {
  const exists = await db
    .prepare(
      "SELECT COUNT(*) AS count FROM sqlite_schema WHERE type='table' AND name='private_learning_fixed_erasure'",
    )
    .first<{ count: number }>();
  if (exists?.count !== 1) fail();
  const row = await db
    .prepare(
      `SELECT json_object(
    'commands',json((SELECT json_group_array(json_object('manifest_sha',manifest_sha,'owner_id',owner_id,'source_sha',source_sha,'state',state,'created_at',created_at,'deadline_ms',deadline_ms,'completed_at',completed_at,'receipt',receipt)) FROM private_learning_fixed_erasure)),
    'validSessions',(SELECT COUNT(*) FROM private_learning_sessions WHERE owner_id=?1 AND session_id IN (SELECT value FROM json_each(?2)) AND state='archived' AND payload=${tombstoneHeader}),
    'evidence',(SELECT COUNT(*) FROM private_learning_operations WHERE owner_id=?1 AND session_id IN (SELECT value FROM json_each(?2))),
    'invalidEvidence',(SELECT COUNT(*) FROM private_learning_operations WHERE owner_id=?1 AND session_id IN (SELECT value FROM json_each(?2)) AND evidence<>${header}),
    'projections',(SELECT COUNT(*) FROM private_learning_mastery WHERE owner_id=?1 AND session_id IN (SELECT value FROM json_each(?2))),
    'calls',json((SELECT json_group_array(json_object('attempt_id',attempt_id,'owner_id',owner_id,'session_id',session_id,'state',state,'payload',payload)) FROM (SELECT * FROM private_learning_model_calls WHERE owner_id=?1 AND session_id IN (SELECT value FROM json_each(?2)) ORDER BY attempt_id))),
    'schema',json((SELECT json_group_array(json_object('name',name,'sql',sql)) FROM (SELECT name,sql FROM sqlite_schema WHERE type IN ('table','trigger') ORDER BY name)))
  ) AS payload`,
    )
    .bind(...fixedScope)
    .first<{ payload: string }>();
  if (!row) fail();
  const snapshot = parsed(row.payload) as {
    commands: Array<{
      manifest_sha: string;
      owner_id: string;
      source_sha: string;
      state: string;
      created_at: string;
      deadline_ms: number;
      completed_at: string | null;
      receipt: string | null;
    }>;
    validSessions: number;
    evidence: number;
    invalidEvidence: number;
    projections: number;
    calls: Row[];
    schema: Array<{ name: string; sql: string }>;
  };
  if (snapshot.commands.length !== 1) fail();
  const command = snapshot.commands[0];
  const receipt = fixedReceiptSchema.safeParse(
    command.receipt ? parsed(command.receipt) : null,
  );
  if (
    command.state !== "complete" ||
    command.manifest_sha !== fixedManifest.manifestSha256 ||
    command.owner_id !== fixedManifest.ownerId ||
    !receipt.success
  )
    fail();
  if (
    receipt.data.ownerId !== command.owner_id ||
    receipt.data.manifestSha256 !== command.manifest_sha ||
    receipt.data.sourceSha !== command.source_sha ||
    command.completed_at !== receipt.data.erasedAt ||
    !Number.isSafeInteger(command.deadline_ms) ||
    command.deadline_ms <= 0 ||
    !Number.isFinite(Date.parse(command.created_at))
  )
    fail();
  for (const key of Object.keys(fixedCounts) as Array<keyof typeof fixedCounts>)
    if (receipt.data[key] !== fixedCounts[key]) fail();
  if (
    snapshot.validSessions !== fixedCounts.sessions ||
    snapshot.evidence !== fixedCounts.redactedEvidence ||
    snapshot.invalidEvidence !== 0 ||
    snapshot.projections !== 0 ||
    snapshot.calls.length !== fixedCounts.preservedModelCalls
  )
    fail();
  const actual = new Map(
    snapshot.schema.map((s) => [s.name, normalizeErasureSql(s.sql)]),
  );
  for (const sql of [
    ...fixedErasureSetup,
    ...fixedErasureTombstoneGuards,
    ...learningOperationGuards,
  ]) {
    const name = sql.match(/^CREATE (?:TABLE|TRIGGER) ([a-z_]+)/)![1];
    if (actual.get(name) !== normalizeErasureSql(sql)) fail();
  }
  return {
    kind: "fixed",
    ownerId: command.owner_id,
    manifestSha256: command.manifest_sha,
    commandHash: await requestHash(command),
    callsHash: await requestHash(JSON.stringify(snapshot.calls)),
  };
}

// Trusted offline recovery seam, deliberately absent from HTTP. Capture from
// the current database BEFORE a restore, retain outside the restore target, and
// verify on the isolated restored copy before allowing it to serve. An older
// provider backup cannot prove its own erasure history. Exactly two known
// sources are supported: this API and PR179's REQUIRED fixed completion. A
// source predating that known completion cannot generate a valid empty proof.
// The trusted
// recovery workflow must hold its existing shared writer lease from capture
// through cutover and verify an isolated, quiescent copy. The whole multi-read
// helper is not an atomic database snapshot and does not acquire a lease,
// restore a database, delete backups or authorize out-of-band provider recovery.
export async function captureLearningErasureRetention(
  db: D1Database,
): Promise<LearningErasureRetention> {
  const result = await db
    .prepare(
      "SELECT plan_id,owner_id,plan_hash,manifest,receipt FROM private_learning_erasure_plans WHERE receipt IS NOT NULL ORDER BY plan_id LIMIT 10001",
    )
    .all<PlanRow>();
  if (!result.success || result.results.length > 10000) fail();
  const reusable = await Promise.all(
    result.results.map(async (row) => ({
      kind: "reusable" as const,
      planId: row.plan_id,
      ownerId: row.owner_id,
      planHash: row.plan_hash,
      manifestHash: await requestHash(row.manifest),
      receiptHash: await requestHash(row.receipt),
    })),
  );
  const fixed = await captureFixedRetention(db);
  return [...reusable, fixed];
}
export async function verifyLearningErasureRetention(
  db: D1Database,
  expected: LearningErasureRetention,
): Promise<void> {
  const input = retentionSchema.safeParse(expected);
  if (!input.success) fail("INVALID_INPUT");
  const actual = await captureLearningErasureRetention(db);
  const sorted = (entries: LearningErasureRetention) =>
    entries.map((entry) => canonical(entry)).sort();
  if (
    new Set(sorted(input.data)).size !== input.data.length ||
    canonical(sorted(actual)) !== canonical(sorted(input.data))
  )
    fail();
  for (const entry of input.data) {
    // captureFixedRetention already validates the exact frozen scope, guards,
    // counts and current billing, and the proof above binds its completion row.
    if (entry.kind === "fixed") continue;
    const row = await db
      .prepare(
        "SELECT manifest FROM private_learning_erasure_plans WHERE plan_id=? AND owner_id=?",
      )
      .bind(entry.planId, entry.ownerId)
      .first<{ manifest: string }>();
    if (!row) fail();
    const result = manifestSchema.safeParse(parsed(row.manifest));
    if (!result.success) fail();
    const m = result.data;
    if ((await requestHash(m)) !== entry.planHash) fail();
    for (const s of m.sessions) {
      const tombstone = await db
        .prepare(
          "SELECT payload FROM private_learning_sessions WHERE owner_id=? AND session_id=? AND json_extract(payload,'$.erased')=1",
        )
        .bind(entry.ownerId, s.sessionId)
        .first<{ payload: string }>();
      if (!tombstone) fail();
      const expectedKeys = [
        "ownerId",
        "sessionId",
        "revision",
        "state",
        "createdAt",
        "updatedAt",
        "erased",
      ].sort();
      if (
        canonical(Object.keys(parsed(tombstone.payload)).sort()) !==
        canonical(expectedKeys)
      )
        fail();
      const remaining = await db
        .prepare(
          `SELECT (SELECT COUNT(*) FROM private_learning_operations WHERE owner_id=?1 AND session_id=?2 AND evidence<>${header}) + (SELECT COUNT(*) FROM private_learning_mastery WHERE owner_id=?1 AND session_id=?2) AS count`,
        )
        .bind(entry.ownerId, s.sessionId)
        .first<{ count: number }>();
      if (remaining?.count !== 0) fail();
    }
    const ids = JSON.stringify(m.sessions.map((s) => s.sessionId));
    const evidence = await db
      .prepare(
        "SELECT COUNT(*) AS count FROM private_learning_operations WHERE owner_id=? AND session_id IN (SELECT value FROM json_each(?))",
      )
      .bind(entry.ownerId, ids)
      .first<{ count: number }>();
    if (evidence?.count !== m.counts.evidenceSnapshots) fail();
    const calls = await db
      .prepare(callsSnapshotSql)
      .bind(entry.ownerId, ids)
      .first<Record<string, string>>();
    if (!calls || (await requestHash(Object.values(calls)[0])) !== m.callsHash)
      fail();
  }
  const schema = await db
    .prepare(
      "SELECT name,sql FROM sqlite_schema WHERE type IN ('table','trigger')",
    )
    .all<{ name: string; sql: string }>();
  if (!schema.success) fail();
  for (const sql of learningErasureRequiredSchema) {
    const name = sql.match(/^CREATE (?:TABLE|TRIGGER) ([a-z_]+)/)![1];
    if (
      !schema.results.some(
        (row) =>
          row.name === name &&
          normalizeErasureSql(row.sql) === normalizeErasureSql(sql),
      )
    )
      fail();
  }
}
