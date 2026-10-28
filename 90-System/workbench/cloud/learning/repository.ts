import { understandingContextSchema } from "../../lib/learning/understanding";
import { storedRecallModeSchema } from "../../lib/learning/legacy-mode";
import { learningHistoryStatus } from "../../lib/learning/history-status";
import { timeLearning } from "./timing";
import { z } from "zod";
import { sha256, uuid } from "../../lib/stage2-contracts";
import {
  gradeSchema,
  guidedSchema,
  LearningError,
  selectionSchema,
  learningQuestionSchema,
  type CommitPlan,
  type LearningRepository,
  type LearningHistorySnapshot,
  type LearningSession,
  type Receipt,
  type SqlCheck,
} from "../../lib/learning/domain";

const text = z.string().min(1).max(120);
const time = z.string().min(1).max(64);
const sourceSchema = z
  .object({
    selection: selectionSchema,
    fingerprint: sha256,
    qualificationRevision: uuid.optional(),
    questions: z.array(learningQuestionSchema).min(1).max(20),
  })
  .strict();
const sessionSchema = z
  .object({
    ownerId: uuid,
    sessionId: uuid,
    revision: uuid,
    source: sourceSchema,
    mode: z
      .union([storedRecallModeSchema, z.literal("understanding")])
      .optional(),
    guided: guidedSchema.optional(),
    understanding: understandingContextSchema.optional(),
    answers: z
      .array(
        z
          .object({
            answerId: uuid,
            questionId: text,
            text: z.string().min(0).max(8000),
            kind: z.enum(["text", "dont_know"]).optional(),
            savedAt: time,
            grade: gradeSchema.shape.items.element.nullable(),
          })
          .strict(),
      )
      .max(100),
    job: z
      .object({
        operationId: uuid,
        attemptId: uuid,
        requestHash: sha256,
        state: z.enum([
          "queued",
          "running",
          "validated",
          "complete",
          "failed",
          "unknown",
          "cancelled",
        ]),
        authorizationRevision: z.string().min(1).max(120).optional(),
        failureCode: z
          .string()
          .regex(/^[A-Z_]{1,40}$/)
          .optional(),
        answerIds: z.array(uuid).min(1).max(20),
        validatedGrade: gradeSchema.optional(),
        delivery: z.enum(["not_sent", "possibly_sent", "returned"]).optional(),
      })
      .strict()
      .nullable(),
    state: z.enum(["active", "archived"]),
    createdAt: time,
    updatedAt: time,
    archivedAt: time.nullable(),
    retentionUntil: time.nullable(),
  })
  .strict();
const receiptSchema = z
  .object({
    status: z.literal("saved"),
    operationId: uuid,
    requestHash: sha256,
    sessionId: uuid,
    revision: uuid,
  })
  .strict();
const evidenceSchema = z
  .object({
    version: z.literal(1),
    session: sessionSchema,
    // The v1 immutable envelope historically included a retired projection.
    mastery: z.unknown().optional(),
  })
  .strict()
  .transform(({ version, session }) => ({ version, session }));
type SessionRow = {
  owner_id: string;
  session_id: string;
  revision: string;
  state: string;
  created_at: string;
  updated_at: string;
  payload: string;
};
type OperationRow = {
  owner_id: string;
  route: string;
  operation_id: string;
  request_hash: string;
  session_id: string;
  revision: string;
  receipt: string;
  evidence: string;
};
type Evidence = {
  version: 1;
  session: LearningSession;
};
type StoredOperation = {
  row: OperationRow;
  receipt: Receipt;
  evidence: Evidence;
};

// Canonical snapshots make readback independent of object property order.
function json(value: unknown): string {
  return JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, item[key]]),
        )
      : item,
  );
}
const unavailable = () => new LearningError("UNAVAILABLE", 503, true);
const checkpoint = (
  condition: string,
  bindings: SqlCheck["bindings"],
): SqlCheck => ({
  sql: `SELECT CASE WHEN (${condition}) THEN 1 ELSE json('private-learning-transaction-guard-failed') END AS learning_guard`,
  bindings,
});

function owner(ownerId: string) {
  if (!uuid.safeParse(ownerId).success)
    throw new LearningError("FORBIDDEN", 403);
}
function parsed<T>(
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  payload: string,
): T {
  try {
    const result = schema.safeParse(JSON.parse(payload));
    if (!result.success) throw unavailable();
    return result.data;
  } catch {
    throw unavailable();
  }
}
function consistentSession(value: LearningSession) {
  const questions = new Set(value.source.questions.map((q) => q.questionId));
  const answers = new Map(value.answers.map((a) => [a.answerId, a]));
  if (
    (value.mode === "understanding") !== !!value.understanding ||
    (value.understanding &&
      (value.source.questions.length !== 1 || value.guided)) ||
    (value.mode === "drill") !== !!value.guided ||
    (value.guided &&
      (value.source.questions.length !== 1 ||
        value.guided.questionId !== value.source.questions[0].questionId)) ||
    questions.size !== value.source.questions.length ||
    questions.size !== value.source.selection.questionIds.length ||
    value.source.selection.questionIds.some((id) => !questions.has(id)) ||
    answers.size !== value.answers.length ||
    value.answers.some(
      (a) =>
        !questions.has(a.questionId) ||
        (a.kind === "dont_know" &&
          (a.text !== "" ||
            a.grade !== null ||
            value.mode === "drill" ||
            value.mode === "understanding")) ||
        (a.grade &&
          (a.grade.answerId !== a.answerId ||
            a.grade.questionId !== a.questionId)),
    ) ||
    (value.job &&
      (new Set(value.job.answerIds).size !== value.job.answerIds.length ||
        value.job.answerIds.some((id) => !answers.has(id)) ||
        value.job.answerIds.some(
          (id) => answers.get(id)?.kind === "dont_know",
        ) ||
        (value.job.validatedGrade &&
          (() => {
            const grade = value.job!.validatedGrade!;
            const results = [...grade.items, ...(grade.failures ?? [])];
            return (
              results.length !== value.job!.answerIds.length ||
              new Set(results.map((item) => item.answerId)).size !==
                results.length ||
              results.some(
                (item) =>
                  !value.job!.answerIds.includes(item.answerId) ||
                  answers.get(item.answerId)?.questionId !== item.questionId,
              )
            );
          })())))
  )
    throw unavailable();
}
// Server-only adapter. SQL checks come from a trusted LearningCommitGuard,
// never from HTTP input; a check may read/assert but may not mutate state.
export class D1LearningRepository implements LearningRepository {
  constructor(readonly db: D1Database) {}
  async followupCandidates(ownerId: string) {
    owner(ownerId);
    const rows = await timeLearning("db_read", () =>
      this.db
        .prepare(
          `
      WITH graded AS (
        SELECT s.owner_id,s.session_id,s.revision,s.state,s.created_at,s.updated_at,s.payload,
          json_extract(a.value,'$.answerId') AS answerId,
          json_extract(a.value,'$.grade.verdict') AS verdict,
          ROW_NUMBER() OVER (
            PARTITION BY json_extract(s.payload,'$.source.selection.materialVersionId'),
              json_extract(s.payload,'$.source.selection.setId'),json_extract(a.value,'$.questionId')
            -- Receipt order identifies the feedback event; archive/restore updates
            -- session.updated_at but must not revive superseded feedback.
            ORDER BY (SELECT MAX(o.rowid) FROM private_learning_operations o,
              json_each(o.evidence,'$.session.answers') prior
              WHERE o.owner_id=s.owner_id AND o.session_id=s.session_id AND o.route='grade.complete'
                AND json_extract(prior.value,'$.answerId')=json_extract(a.value,'$.answerId')
                AND json_extract(prior.value,'$.grade') IS NOT NULL) DESC,
              json_extract(a.value,'$.savedAt') DESC,s.rowid DESC,CAST(a.key AS INTEGER) DESC
          ) AS rank
        FROM private_learning_sessions s, json_each(s.payload,'$.answers') a
        WHERE s.owner_id=? AND COALESCE(json_extract(s.payload,'$.mode'),'recall') NOT IN ('drill','understanding')
          AND json_extract(a.value,'$.grade') IS NOT NULL
      )
      SELECT s.owner_id,s.session_id,s.revision,s.state,s.created_at,s.updated_at,s.payload,s.answerId
      FROM graded s WHERE s.rank=1 AND s.verdict IN ('partial','incorrect')
        AND NOT EXISTS (SELECT 1 FROM private_learning_sessions done WHERE done.owner_id=s.owner_id
          AND json_extract(done.payload,'$.guided.state')='passed'
          AND json_extract(done.payload,'$.guided.basis.sessionId')=s.session_id
          AND json_extract(done.payload,'$.guided.basis.answerId')=s.answerId)
      ORDER BY s.updated_at DESC,s.session_id,s.answerId LIMIT 20
    `,
        )
        .bind(ownerId)
        .all<SessionRow & { answerId: string }>(),
    );
    if (!rows.success) throw unavailable();
    return rows.results.map((row) => {
      if (row.owner_id !== ownerId || !uuid.safeParse(row.answerId).success)
        throw unavailable();
      return { session: this.decodeSession(row), answerId: row.answerId };
    });
  }
  async hasPassedFollowup(
    ownerId: string,
    basis: { sessionId: string; answerId: string },
  ) {
    owner(ownerId);
    uuid.parse(basis.sessionId);
    uuid.parse(basis.answerId);
    return !!(await timeLearning("db_read", () =>
      this.db
        .prepare(
          `SELECT 1 found FROM private_learning_sessions
      WHERE owner_id=? AND json_extract(payload,'$.mode')='drill'
      AND json_extract(payload,'$.guided.basis.sessionId')=?
      AND json_extract(payload,'$.guided.basis.answerId')=?
      AND json_extract(payload,'$.guided.state')='passed' LIMIT 1`,
        )
        .bind(ownerId, basis.sessionId, basis.answerId)
        .first(),
    ));
  }

  private async batch(statements: readonly SqlCheck[]) {
    const results = await timeLearning("db_write", () =>
      this.db.batch(
        statements.map((s) => this.db.prepare(s.sql).bind(...s.bindings)),
      ),
    );
    if (results.some((r) => !r.success)) throw unavailable();
  }
  private checks(checks: readonly SqlCheck[]): readonly SqlCheck[] {
    if (!checks?.length) throw unavailable();
    return checks.map((check) => {
      if (
        !check ||
        typeof check.sql !== "string" ||
        !/^\s*SELECT\b/i.test(check.sql) ||
        check.sql.length > 20000 ||
        /;|--|\/\*|\*\//.test(check.sql) ||
        !Array.isArray(check.bindings) ||
        check.bindings.some(
          (value) =>
            value !== null &&
            typeof value !== "string" &&
            (typeof value !== "number" || !Number.isFinite(value)),
        )
      )
        throw unavailable();
      // A plain false/empty SELECT must abort too, rather than silently count
      // as a successful D1 statement. Supplied guards return one scalar 1.
      return checkpoint(`(SELECT * FROM (${check.sql}))=1`, check.bindings);
    });
  }
  private decodeSession(row: SessionRow): LearningSession {
    const value = parsed(sessionSchema, row.payload);
    if (
      value.ownerId !== row.owner_id ||
      value.sessionId !== row.session_id ||
      value.revision !== row.revision ||
      value.state !== row.state ||
      value.createdAt !== row.created_at ||
      value.updatedAt !== row.updated_at
    )
      throw unavailable();
    consistentSession(value);
    return value;
  }
  async session(
    ownerId: string,
    sessionId: string,
  ): Promise<LearningSession | null> {
    owner(ownerId);
    if (!uuid.safeParse(sessionId).success)
      throw new LearningError("INVALID_INPUT");
    try {
      const row = await timeLearning("db_read", () =>
        this.db
          .prepare(
            "SELECT owner_id,session_id,revision,state,created_at,updated_at,payload FROM private_learning_sessions WHERE owner_id=? AND session_id=? AND json_extract(payload,'$.erased') IS NOT 1",
          )
          .bind(ownerId, sessionId)
          .first<SessionRow>(),
      );
      return row ? this.decodeSession(row) : null;
    } catch {
      throw unavailable();
    }
  }
  async answerSession(
    ownerId: string,
    answerId: string,
  ): Promise<LearningSession | null> {
    owner(ownerId);
    if (!uuid.safeParse(answerId).success)
      throw new LearningError("INVALID_INPUT");
    const row = await this.db
      .prepare(
        "SELECT owner_id,session_id,revision,state,created_at,updated_at,payload FROM private_learning_sessions s WHERE owner_id=? AND EXISTS(SELECT 1 FROM json_each(s.payload,'$.answers') a WHERE json_extract(a.value,'$.answerId')=?) LIMIT 1",
      )
      .bind(ownerId, answerId)
      .first<SessionRow>();
    return row ? this.decodeSession(row) : null;
  }
  async monitoringSessions(
    ownerId: string,
    limit: number,
  ): Promise<readonly LearningSession[]> {
    owner(ownerId);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw new LearningError("INVALID_INPUT");
    const result = await this.db
      .prepare(
        "SELECT owner_id,session_id,revision,state,created_at,updated_at,payload FROM private_learning_sessions WHERE owner_id=? AND json_extract(payload,'$.erased') IS NOT 1 AND state='active' AND COALESCE(json_extract(payload,'$.mode'),'recall') NOT IN ('drill','understanding') AND json_type(payload,'$.guided') IS NULL ORDER BY updated_at DESC,session_id LIMIT ?",
      )
      .bind(ownerId, limit)
      .all<SessionRow>();
    if (!result.success) throw unavailable();
    return result.results.map((row) => this.decodeSession(row));
  }
  async history(
    ownerId: string,
    limit: number,
    kind?: "practice" | "understanding",
  ): Promise<
    readonly Pick<
      LearningSession,
      "sessionId" | "revision" | "state" | "createdAt" | "updatedAt" | "mode"
    >[]
  > {
    owner(ownerId);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw new LearningError("INVALID_INPUT");
    try {
      const result = await timeLearning("db_read", () =>
        this.db
          .prepare(
            "SELECT owner_id,session_id,revision,state,created_at,updated_at,payload FROM private_learning_sessions WHERE owner_id=? AND json_extract(payload,'$.erased') IS NOT 1 AND (? IS NULL OR CASE WHEN json_extract(payload,'$.mode')='understanding' THEN 'understanding' ELSE 'practice' END=?) ORDER BY updated_at DESC,session_id LIMIT ?",
          )
          .bind(ownerId, kind ?? null, kind ?? null, limit)
          .all<SessionRow>(),
      );
      if (!result.success) throw unavailable();
      return result.results.map((row) => {
        const { sessionId, revision, state, createdAt, updatedAt, mode } =
          this.decodeSession(row);
        return {
          sessionId,
          revision,
          state,
          createdAt,
          updatedAt,
          ...(mode ? { mode } : {}),
        };
      });
    } catch {
      throw unavailable();
    }
  }
  async historySummaries(
    ownerId: string,
    limit: number,
    kind?: "practice" | "understanding",
  ): Promise<readonly LearningHistorySnapshot[]> {
    owner(ownerId);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw new LearningError("INVALID_INPUT");
    try {
      const result = await timeLearning("db_read", () =>
        this.db
          .prepare(
            "SELECT owner_id,session_id,revision,state,created_at,updated_at,payload FROM private_learning_sessions WHERE owner_id=? AND json_extract(payload,'$.erased') IS NOT 1 AND (? IS NULL OR CASE WHEN json_extract(payload,'$.mode')='understanding' THEN 'understanding' ELSE 'practice' END=?) ORDER BY updated_at DESC,session_id LIMIT ?",
          )
          .bind(ownerId, kind ?? null, kind ?? null, limit)
          .all<SessionRow>(),
      );
      if (!result.success) throw unavailable();
      return result.results.map((row) => {
        const session = this.decodeSession(row);
        const { sessionId, revision, state, createdAt, updatedAt, mode } =
          session;
        const latest = new Map(
          session.answers.map((answer) => [answer.questionId, answer]),
        );
        return {
          entry: {
            sessionId,
            revision,
            state,
            createdAt,
            updatedAt,
            ...(mode ? { mode } : {}),
          },
          source: session.source,
          status: learningHistoryStatus(session),
          ...(session.mode === "understanding" && session.understanding
            ? { understandingQuestion: session.understanding.question }
            : {}),
          answeredQuestions: session.source.questions.filter((question) =>
            latest.get(question.questionId)?.text.trim(),
          ).length,
          dontKnowQuestions: session.source.questions.filter(
            (question) => latest.get(question.questionId)?.kind === "dont_know",
          ).length,
          gradedQuestions: session.source.questions.filter((question) =>
            Boolean(latest.get(question.questionId)?.grade),
          ).length,
          totalQuestions: session.source.questions.length,
          hasFeedback: session.source.questions.every((question) =>
            Boolean(latest.get(question.questionId)?.grade),
          ),
        };
      });
    } catch {
      throw unavailable();
    }
  }
  private async storedOperation(
    ownerId: string,
    route: string,
    operationId: string,
  ): Promise<StoredOperation | null> {
    try {
      const row = await timeLearning("db_read", () =>
        this.db
          .prepare(
            "SELECT owner_id,route,operation_id,request_hash,session_id,revision,receipt,evidence FROM private_learning_operations WHERE owner_id=? AND route=? AND operation_id=?",
          )
          .bind(ownerId, route, operationId)
          .first<OperationRow>(),
      );
      if (!row) return null;
      const erased = z
        .object({
          version: z.literal(1),
          session: z
            .object({
              ownerId: uuid,
              sessionId: uuid,
              revision: uuid,
              erased: z.literal(true),
            })
            .strict(),
        })
        .strict()
        .safeParse(JSON.parse(row.evidence));
      if (
        erased.success &&
        erased.data.session.ownerId === ownerId &&
        erased.data.session.sessionId === row.session_id &&
        erased.data.session.revision === row.revision
      )
        throw new LearningError("NOT_FOUND", 404);
      const receipt = parsed(receiptSchema, row.receipt),
        evidence = parsed(evidenceSchema, row.evidence);
      if (
        row.owner_id !== ownerId ||
        row.route !== route ||
        row.operation_id !== operationId ||
        receipt.operationId !== operationId ||
        receipt.requestHash !== row.request_hash ||
        receipt.sessionId !== row.session_id ||
        receipt.revision !== row.revision ||
        evidence.session.ownerId !== ownerId ||
        evidence.session.sessionId !== receipt.sessionId ||
        evidence.session.revision !== receipt.revision
      )
        throw unavailable();
      consistentSession(evidence.session);
      return { row, receipt, evidence };
    } catch (error) {
      if (error instanceof LearningError && error.code === "NOT_FOUND")
        throw error;
      throw unavailable();
    }
  }
  private async readback(
    op: StoredOperation,
    exact: boolean,
  ): Promise<Receipt> {
    const { row, receipt, evidence } = op;
    const current = await this.session(row.owner_id, receipt.sessionId);
    if (!current) throw unavailable();
    if (current.revision === receipt.revision) {
      if (json(current) !== json(evidence.session)) throw unavailable();
    } else {
      if (exact) throw unavailable();
      // A later revision must itself have immutable same-transaction evidence.
      // An arbitrary replacement row is not proof the old write was saved.
      const proof = await timeLearning("db_read", () =>
        this.db
          .prepare(
            "SELECT evidence FROM private_learning_operations WHERE owner_id=? AND session_id=? AND revision=?",
          )
          .bind(row.owner_id, current.sessionId, current.revision)
          .first<{ evidence: string }>(),
      );
      if (
        !proof ||
        json(parsed(evidenceSchema, proof.evidence).session) !== json(current)
      )
        throw unavailable();
    }
    // Re-read the immutable receipt after reading the related projections.
    const confirmed = await this.storedOperation(
      row.owner_id,
      row.route,
      row.operation_id,
    );
    if (
      !confirmed ||
      confirmed.row.receipt !== row.receipt ||
      confirmed.row.evidence !== row.evidence
    )
      throw unavailable();
    return receipt;
  }
  async operation(
    ownerId: string,
    route: string,
    operationId: string,
  ): Promise<Receipt | null> {
    owner(ownerId);
    if (!text.safeParse(route).success || !uuid.safeParse(operationId).success)
      throw new LearningError("INVALID_INPUT");
    try {
      const op = await this.storedOperation(ownerId, route, operationId);
      return op ? await this.readback(op, false) : null;
    } catch (error) {
      if (error instanceof LearningError && error.code === "NOT_FOUND")
        throw error;
      throw unavailable();
    }
  }
  private validate(plan: CommitPlan): CommitPlan {
    owner(plan.ownerId);
    if (plan.session?.ownerId !== plan.ownerId)
      throw new LearningError("FORBIDDEN", 403);
    const session = sessionSchema.safeParse(plan.session);
    if (
      !session.success ||
      !text.safeParse(plan.route).success ||
      !uuid.safeParse(plan.operationId).success ||
      !sha256.safeParse(plan.requestHash).success ||
      !text.nullable().safeParse(plan.expectedRevision).success ||
      session.data.revision === plan.expectedRevision
    )
      throw new LearningError("INVALID_INPUT");
    if (
      plan.expectedRevision === null &&
      (session.data.answers.length || session.data.job)
    )
      throw new LearningError("INVALID_INPUT");
    try {
      consistentSession(session.data);
    } catch {
      throw new LearningError("INVALID_INPUT");
    }
    return {
      ...plan,
      session: session.data,
      checks: this.checks(plan.checks),
    };
  }
  private async replay(op: StoredOperation, checks: readonly SqlCheck[]) {
    await this.batch([
      ...checks,
      checkpoint(
        "EXISTS(SELECT 1 FROM private_learning_operations WHERE owner_id=? AND route=? AND operation_id=? AND request_hash=? AND receipt=? AND evidence=?)",
        [
          op.row.owner_id,
          op.row.route,
          op.row.operation_id,
          op.row.request_hash,
          op.row.receipt,
          op.row.evidence,
        ],
      ),
    ]);
    return { receipt: await this.readback(op, false), applied: false };
  }
  async commit(
    input: CommitPlan,
  ): Promise<{ receipt: Receipt; applied: boolean }> {
    const plan = this.validate(input),
      session = plan.session;
    const existing = await this.storedOperation(
      plan.ownerId,
      plan.route,
      plan.operationId,
    );
    if (existing) {
      if (existing.receipt.requestHash !== plan.requestHash)
        throw new LearningError("IDEMPOTENCY_CONFLICT", 409);
      try {
        return await this.replay(existing, plan.checks);
      } catch {
        throw unavailable();
      }
    }
    const receipt: Receipt = {
      status: "saved",
      operationId: plan.operationId,
      requestHash: plan.requestHash,
      sessionId: session.sessionId,
      revision: session.revision,
    };
    const evidence: Evidence = {
      version: 1,
      session,
    };
    const payload = json(session),
      receiptPayload = json(receipt),
      evidencePayload = json(evidence);
    const statements: SqlCheck[] = [
      ...plan.checks,
      plan.expectedRevision === null
        ? {
            sql: "INSERT INTO private_learning_sessions(owner_id,session_id,revision,state,created_at,updated_at,payload) VALUES(?,?,?,?,?,?,?) ON CONFLICT(session_id) DO NOTHING",
            bindings: [
              plan.ownerId,
              session.sessionId,
              session.revision,
              session.state,
              session.createdAt,
              session.updatedAt,
              payload,
            ],
          }
        : {
            sql: "UPDATE private_learning_sessions SET revision=?,state=?,updated_at=?,payload=? WHERE owner_id=? AND session_id=? AND revision=? AND created_at=?",
            bindings: [
              session.revision,
              session.state,
              session.updatedAt,
              payload,
              plan.ownerId,
              session.sessionId,
              plan.expectedRevision,
              session.createdAt,
            ],
          },
      checkpoint(
        "changes()=1 AND EXISTS(SELECT 1 FROM private_learning_sessions WHERE owner_id=? AND session_id=? AND revision=? AND payload=?)",
        [plan.ownerId, session.sessionId, session.revision, payload],
      ),
    ];
    statements.push(
      {
        sql: "INSERT INTO private_learning_operations(owner_id,route,operation_id,request_hash,session_id,revision,receipt,evidence) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(owner_id,route,operation_id) DO NOTHING",
        bindings: [
          plan.ownerId,
          plan.route,
          plan.operationId,
          plan.requestHash,
          session.sessionId,
          session.revision,
          receiptPayload,
          evidencePayload,
        ],
      },
      checkpoint(
        "changes()=1 AND EXISTS(SELECT 1 FROM private_learning_operations WHERE owner_id=? AND route=? AND operation_id=? AND request_hash=? AND session_id=? AND revision=? AND receipt=? AND evidence=?)",
        [
          plan.ownerId,
          plan.route,
          plan.operationId,
          plan.requestHash,
          session.sessionId,
          session.revision,
          receiptPayload,
          evidencePayload,
        ],
      ),
    );
    try {
      await this.batch(statements);
    } catch {
      const raced = await this.storedOperation(
        plan.ownerId,
        plan.route,
        plan.operationId,
      );
      if (raced) {
        if (raced.receipt.requestHash !== plan.requestHash)
          throw new LearningError("IDEMPOTENCY_CONFLICT", 409);
        try {
          return await this.replay(raced, plan.checks);
        } catch {
          throw unavailable();
        }
      }
      const current = await this.session(plan.ownerId, session.sessionId);
      if (
        current?.revision !== plan.expectedRevision &&
        !(current === null && plan.expectedRevision === null)
      )
        throw new LearningError("REVISION_CONFLICT", 409);
      throw unavailable();
    }
    try {
      const saved = await this.storedOperation(
        plan.ownerId,
        plan.route,
        plan.operationId,
      );
      if (
        !saved ||
        saved.row.receipt !== receiptPayload ||
        saved.row.evidence !== evidencePayload
      )
        throw unavailable();
      return { receipt: await this.readback(saved, true), applied: true };
    } catch {
      throw unavailable();
    }
  }
}
